const { t: uiText } = require("../ui-i18n");
const { execFile } = require("node:child_process");
const { createHash } = require("node:crypto");
const path = require("node:path");

// Git queries and hunk actions for the changes panel.
// No dependencies; every call is bounded by a timeout and an output cap.
const GIT_TIMEOUT_MS = 5000;
const MAX_STATUS_BYTES = 512 * 1024;
const MAX_DIFF_BYTES = 256 * 1024;
const MAX_FILES = 500;
const DIFF_ARGS = ["--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--full-index", "--unified=3", "--src-prefix=a/", "--dst-prefix=b/"];
const applying = new Set();
// Git's well-known empty tree: diff base for repositories without a first commit.
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

function runGit(cwd, args, { maxBuffer = MAX_STATUS_BYTES, okCodes = [], execFileImpl = execFile, timeout = GIT_TIMEOUT_MS, input } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFileImpl(
      "git",
      ["--literal-pathspecs", "-c", "core.quotepath=off", "-c", "core.fsmonitor=false", "--no-optional-locks", ...args],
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
    if (input !== undefined) {
      child.stdin.on("error", () => {});
      child.stdin.end(input, "utf8");
    }
  });
}

async function gitRoot(cwd, options) {
  const result = await runGit(cwd, ["rev-parse", "--show-toplevel"], options);
  return result.stdout.replace(/\r?\n$/, "");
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
  const normalized = path.posix.normalize(process.platform === "win32" ? file.replace(/\\/g, "/") : file);
  if ([".", ".."].includes(normalized) || normalized.startsWith("../")) throw new Error("Invalid file path.");
  return normalized;
}

async function listChanges(cwd, options = {}) {
  if (typeof cwd !== "string" || !cwd) return { isRepo: false, files: [] };
  let root;
  try {
    root = await gitRoot(cwd, options);
  } catch {
    return { isRepo: false, files: [] };
  }
  const base = await diffBase(root, options);
  const [status, branch, numstat] = await Promise.all([
    runGit(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"], options),
    runGit(root, ["branch", "--show-current"], options).catch(() => ({ stdout: "" })),
    runGit(root, ["diff", "--no-ext-diff", "--no-textconv", "--numstat", "-z", base], options).catch(() => ({ stdout: "" })),
  ]);
  const stats = parseNumstat(numstat.stdout);
  const files = parseStatus(status.stdout).map((file) => ({
    ...file,
    ...(stats.get(file.path) || { added: null, removed: null }),
  }));
  return { isRepo: true, root, branch: branch.stdout.trim(), files, truncated: status.truncated };
}

async function unstagedDiff(root, file, options) {
  const result = await runGit(root, ["diff", ...DIFF_ARGS, "--", file], options);
  if (result.stdout || result.truncated) return result;
  const untracked = await runGit(root, ["ls-files", "--others", "--exclude-standard", "-z", "--", file], options);
  if (untracked.stdout !== `${file}\0`) return result;
  return runGit(root, ["diff", "--no-index", ...DIFF_ARGS, "--", "/dev/null", file], { ...options, okCodes: [1] });
}

function reviewSnapshot(root, file, { stdout, truncated }) {
  if (truncated || !stdout || stdout.includes("\ufffd")) return null;
  const lines = stdout.split("\n");
  const positions = [];
  for (const [line, text] of lines.entries()) {
    if (text.startsWith("@@ ")) positions.push(line);
  }
  if (!positions.length) return null;
  const header = lines.slice(0, positions[0]).join("\n");
  if (!header.startsWith("diff --git ") || /^(?:old mode |new mode |(?:index \S+|new file mode|deleted file mode) (?:120000|160000)$)/m.test(header)) return null;
  const token = createHash("sha256").update(root).update("\0").update(file).update("\0").update(stdout).digest("hex");
  return { token, lines, positions };
}

async function fileDiff(cwd, file, options = {}) {
  const relative = assertRelativePath(file);
  const root = await gitRoot(cwd, options);
  const diffOptions = { ...options, maxBuffer: MAX_DIFF_BYTES };
  const [working, staged] = await Promise.all([
    unstagedDiff(root, relative, diffOptions),
    runGit(root, ["diff", "--cached", ...DIFF_ARGS, "--", relative], diffOptions),
  ]);
  const commentTokens = {};
  for (const [scope, value] of [["working", working], ["staged", staged]]) {
    if (value.stdout && !value.truncated && !value.stdout.includes("\ufffd")) {
      commentTokens[scope] = createHash("sha256").update(JSON.stringify([root, relative, scope, value.stdout])).digest("hex");
    }
  }
  if (!working.stdout && !working.truncated) {
    return { path: relative, diff: staged.stdout, truncated: staged.truncated, kind: "staged", commentTokens };
  }
  const review = reviewSnapshot(root, relative, working);
  return { path: relative, diff: working.stdout, truncated: working.truncated, kind: "working", commentTokens,
    ...(staged.stdout ? { stagedDiff: staged.stdout, stagedTruncated: staged.truncated } : {}),
    ...(review ? { review: { token: review.token, positions: review.positions } } : {}),
  };
}

async function applyFileHunk(cwd, file, { token, hunk, action }, assertCurrent, options = {}) {
  if (!Number.isSafeInteger(hunk) || hunk < 0 || typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)
    || !["stage", "revert"].includes(action)) throw new Error(uiText("변경 묶음이나 작업이 올바르지 않습니다."));
  const relative = assertRelativePath(file);
  const root = await gitRoot(cwd, options);
  const key = process.platform === "win32" ? root.toLowerCase() : root;
  if (applying.has(key)) throw new Error(uiText("다른 변경 묶음을 반영하고 있습니다. 잠시 후 다시 시도해 주세요."));
  applying.add(key);
  try {
    const diffOptions = { ...options, maxBuffer: MAX_DIFF_BYTES };
    const read = async () => reviewSnapshot(root, relative, await unstagedDiff(root, relative, diffOptions));
    const review = await read();
    if (review?.token !== token) return { stale: true };
    const start = review.positions[hunk];
    if (start === undefined) throw new Error(uiText("변경 묶음을 찾을 수 없습니다."));
    const patch = [...review.lines.slice(0, review.positions[0]), ...review.lines.slice(start, review.positions[hunk + 1])].join("\n");
    const input = patch.endsWith("\n") ? patch : `${patch}\n`;
    assertCurrent();
    try {
      await runGit(root, ["-c", "apply.ignoreWhitespace=no", "apply", "--whitespace=nowarn", action === "stage" ? "--cached" : "--reverse", "-"], { ...options, input });
    } catch {
      if ((await read())?.token !== token) return { stale: true };
      throw new Error(uiText("Git이 변경 묶음을 반영하지 못했습니다. 변경 상태와 파일 형식을 확인해 주세요."));
    }
    return { changed: true };
  } finally {
    applying.delete(key);
  }
}

module.exports = { listChanges, fileDiff, applyFileHunk, parseStatus, parseNumstat, runGit, MAX_DIFF_BYTES };
