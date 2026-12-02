const { execFile } = require("node:child_process");
const path = require("node:path");

// Read-only git queries for the side panel (changed files + per-file diff).
// No dependencies; every call is bounded by a timeout and an output cap.
const GIT_TIMEOUT_MS = 5000;
const MAX_STATUS_BYTES = 512 * 1024;
const MAX_DIFF_BYTES = 256 * 1024;
const MAX_FILES = 500;
// Git's well-known empty tree: diff base for repositories without a first commit.
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

function runGit(cwd, args, { maxBuffer = MAX_STATUS_BYTES, okCodes = [], execFileImpl = execFile, timeout = GIT_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    execFileImpl(
      "git",
      ["-c", "core.quotepath=off", "--no-optional-locks", ...args],
      { cwd, timeout, maxBuffer, windowsHide: true, encoding: "utf8" },
      (error, stdout) => {
        if (error) {
          if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
            resolve({ stdout: String(stdout || ""), truncated: true });
            return;
          }
          if (okCodes.includes(error.code)) {
            resolve({ stdout: String(stdout || ""), truncated: false });
            return;
          }
          reject(error);
          return;
        }
        resolve({ stdout: String(stdout || ""), truncated: false });
      },
    );
  });
}

function statusLabel(code) {
  if (code === "??") return "untracked";
  if (code.includes("U") || code === "AA" || code === "DD") return "conflict";
  if (code.includes("R")) return "renamed";
  if (code.includes("A")) return "added";
  if (code.includes("D")) return "deleted";
  return "modified";
}

// Parses `git status --porcelain=v1 -z` output.
async function diffBase(root, options) {
  try {
    await runGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"], options);
    return "HEAD";
  } catch {
    return EMPTY_TREE;
  }
}

function parseStatus(stdout) {
  const parts = stdout.split("\0");
  const files = [];
  for (let i = 0; i < parts.length; i += 1) {
    const entry = parts[i];
    if (entry.length < 4) continue;
    const code = entry.slice(0, 2);
    const file = { path: entry.slice(3), status: statusLabel(code), staged: code[0] !== " " && code[0] !== "?" };
    if (code[0] === "R" || code[0] === "C") {
      file.from = parts[i + 1] || "";
      i += 1;
    }
    files.push(file);
    if (files.length >= MAX_FILES) break;
  }
  return files;
}

// Parses `git diff --numstat -z HEAD` output into { path: { added, removed } }.
function parseNumstat(stdout) {
  const stats = new Map();
  const parts = stdout.split("\0");
  for (let i = 0; i < parts.length; i += 1) {
    const match = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(parts[i]);
    if (!match) continue;
    let file = match[3];
    if (file === "") {
      // Rename: next two entries are old and new paths.
      file = parts[i + 2] || "";
      i += 2;
    }
    stats.set(file, {
      added: match[1] === "-" ? null : Number(match[1]),
      removed: match[2] === "-" ? null : Number(match[2]),
    });
  }
  return stats;
}

function assertRelativePath(file) {
  if (typeof file !== "string" || !file || file.includes("\0") || path.isAbsolute(file)) {
    throw new Error("Invalid file path.");
  }
  const normalized = path.posix.normalize(file.replace(/\\/g, "/"));
  if (normalized.startsWith("../") || normalized === "..") throw new Error("Invalid file path.");
  return normalized;
}

async function listChanges(cwd, options = {}) {
  if (typeof cwd !== "string" || !cwd) return { isRepo: false, files: [] };
  let root;
  try {
    root = (await runGit(cwd, ["rev-parse", "--show-toplevel"], options)).stdout.trim();
  } catch {
    return { isRepo: false, files: [] };
  }
  const base = await diffBase(root, options);
  const [status, branch, numstat] = await Promise.all([
    runGit(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"], options),
    runGit(root, ["branch", "--show-current"], options).catch(() => ({ stdout: "" })),
    runGit(root, ["diff", "--numstat", "-z", base], options).catch(() => ({ stdout: "" })),
  ]);
  const stats = parseNumstat(numstat.stdout);
  const files = parseStatus(status.stdout).map((file) => ({
    ...file,
    ...(stats.get(file.path) || { added: null, removed: null }),
  }));
  return { isRepo: true, root, branch: branch.stdout.trim(), files, truncated: status.truncated };
}

async function fileDiff(cwd, file, options = {}) {
  const relative = assertRelativePath(file);
  const root = (await runGit(cwd, ["rev-parse", "--show-toplevel"], options)).stdout.trim();
  const diffOptions = { ...options, maxBuffer: MAX_DIFF_BYTES };
  const base = await diffBase(root, options);
  let result = await runGit(root, ["diff", "--no-color", "--no-ext-diff", base, "--", relative], diffOptions);
  if (!result.stdout) {
    // Untracked file: diff against nothing. Exit code 1 means "differences found".
    result = await runGit(root, ["diff", "--no-color", "--no-index", "--", "/dev/null", relative], { ...diffOptions, okCodes: [1] });
  }
  return { path: relative, diff: result.stdout, truncated: result.truncated };
}

module.exports = { listChanges, fileDiff, parseStatus, parseNumstat, runGit, MAX_DIFF_BYTES };
