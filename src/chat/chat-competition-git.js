// Inspect the actual contents of all worktrees (including uncommitted changes).
// The temporary index and object store never touch a participant's real index.
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs/promises");
const { execFile } = require("node:child_process");
const { createHash } = require("node:crypto");

const MAX_PATCH = 12 * 1024 * 1024;
const MAX_FILES = 500;
const SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const diffArgs = ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames"];
const splitPaths = (raw) => raw.toString("utf8").split("\0").filter(Boolean);
const fingerprint = (...args) => createHash("sha256").update(args.join("\0")).digest("hex");
const fail = (code) => { throw Object.assign(new Error(code), { code }); };

function git(cwd, args, { env, input, conflict = false, cap = MAX_PATCH } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile("git", ["--literal-pathspecs", "--no-optional-locks", "-c", "core.fsmonitor=false",
      "-c", "core.hooksPath=/dev/null", "-c", "core.quotepath=off", ...args],
    { cwd, env, windowsHide: true, encoding: "buffer", timeout: 30000, maxBuffer: cap }, (error, stdout) => {
      if (!error || (conflict && error.code === 1 && !error.killed)) resolve({ data: stdout, conflict: Boolean(error) });
      else {
        const code = error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? "tooLarge" : "gitFailed";
        reject(Object.assign(new Error(code), { code, cause: error }));
      }
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

async function compareWorktrees({ root, base, entries, apply, assertCurrent = () => {} }) {
  if (!SHA.test(base) || !Array.isArray(entries) || !entries.length || entries.length > 4) fail("invalid");
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "codepet-compare-"));
  try {
    const env = { ...process.env };
    for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"]) delete env[key];
    const text = async (cwd, args) => (await git(cwd, args, { env })).data.toString("utf8").trimEnd();
    const common = async (cwd) => fs.realpath(await text(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]));
    const commonDir = await common(root);
    const objects = path.join(commonDir, "objects");
    if (objects.includes(path.delimiter)) fail("invalid");
    env.GIT_OBJECT_DIRECTORY = path.join(scratch, "objects");
    env.GIT_ALTERNATE_OBJECT_DIRECTORIES = objects;
    await fs.mkdir(env.GIT_OBJECT_DIRECTORY);
    const snapshot = async (cwd, index) => {
      const actual = await fs.realpath(cwd);
      if (path.relative(cwd, actual) || path.relative(actual, await fs.realpath(await text(cwd, ["rev-parse", "--show-toplevel"]))) ||
          path.relative(commonDir, await common(cwd))) fail("wrongRepo");
      const head = await text(cwd, ["rev-parse", "--verify", "HEAD^{commit}"]);
      if (!SHA.test(head) || await text(cwd, ["merge-base", base, head]) !== base) fail("wrongRepo");
      const branch = await text(cwd, ["branch", "--show-current"]);
      if (await text(cwd, ["ls-files", "--unmerged"])) fail("unmerged");
      const tracked = await git(cwd, [...diffArgs, "--name-only", "-z", head], { env });
      const fresh = await git(cwd, ["ls-files", "-z", "--others", "--exclude-standard"], { env });
      const paths = [...new Set([...splitPaths(tracked.data), ...splitPaths(fresh.data)])];
      if (paths.length > MAX_FILES) fail("tooLarge");
      let bytes = 0;
      for (const file of paths) {
        const stat = await fs.lstat(path.join(cwd, file)).catch((e) => { if (e.code !== "ENOENT") throw e; });
        if (stat?.isDirectory()) fail("unsupported");
        bytes += stat?.size || 0;
        if (bytes > MAX_PATCH) fail("tooLarge");
      }
      const local = { ...env, GIT_INDEX_FILE: path.join(scratch, "index-" + index) };
      await git(cwd, ["read-tree", head], { env: local });
      if (paths.length) {
        // Only add the enumerated files. Don't absorb a new, potentially large file created during review.
        await git(cwd, ["add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul"],
          { env: local, input: Buffer.from(paths.join("\0") + "\0") });
      }
      const tree = (await git(cwd, ["write-tree"], { env: local })).data.toString().trim();
      if (!SHA.test(tree)) fail("gitFailed");
      return { tree, head, branch };
    };
    const merge = async (left, right) => {
      const result = await git(root, ["merge-tree", "--write-tree", "--name-only", "-z", "--merge-base=" + base, left, right],
        { env, conflict: true });
      const [tree, ...fields] = result.data.toString("utf8").split("\0");
      const conflicts = fields.slice(0, fields.indexOf(""));
      if (!SHA.test(tree) || (result.conflict && !conflicts.length)) fail("gitFailed");
      return { tree, conflicts };
    };
    const target = await snapshot(root, 0);
    const results = [];
    const comparisons = [];
    const trees = [];
    for (const [index, entry] of entries.entries()) {
      const { tree, branch } = await snapshot(entry.path, index + 1);
      if (entry.branch && entry.branch !== branch) fail("wrongRepo");
      const files = splitPaths((await git(root, [...diffArgs, "--name-only", "-z", base, tree], { env })).data);
      if (files.length > MAX_FILES) fail("tooLarge");
      const token = fingerprint(root, base, entry.id, tree, branch, target.branch, target.head, target.tree);
      const merged = await merge(target.tree, tree);
      const row = { id: entry.id, files, conflicts: merged.conflicts, token, identical: merged.tree === target.tree };
      if (apply) {
        if (entries.length !== 1 || apply.id !== entry.id || apply.token !== token) fail("stale");
        if (merged.conflicts.length || row.identical || !files.length) fail("conflict");
        const raw = await text(root, [...diffArgs, "--raw", target.tree, merged.tree]);
        if (/^:(?:1[26]0000 |[0-7]{6} 1[26]0000 )/m.test(raw)) fail("unsupported");
        const patch = (await git(root, [...diffArgs, "--binary", "--full-index", target.tree, merged.tree], { env })).data;
        const args = ["apply", "--whitespace=nowarn", "--binary"];
        await git(root, [...args, "--check"], { env, input: patch });
        const choice = await snapshot(entry.path, 1);
        const fresh = await snapshot(root, 0);
        if (fresh.tree !== target.tree || fresh.head !== target.head || fresh.branch !== target.branch ||
            choice.tree !== tree || choice.branch !== branch) fail("stale");
        assertCurrent();
        // No --index, --3way or --reject. The existing staging area stays intact and conflicts abort the patch.
        await git(root, args, { env, input: patch });
        return { applied: entry.id };
      }
      if (files.length) {
        const patch = (await git(root, [...diffArgs, "--full-index", base, tree], { env })).data;
        row.truncated = patch.length > 256 * 1024;
        row.diff = patch.subarray(0, 256 * 1024).toString("utf8");
      }
      for (const other of trees) {
        const overlap = files.filter(file => other.files.has(file));
        const { conflicts } = await merge(other.tree, tree);
        if (overlap.length || conflicts.length) comparisons.push({ left: other.id, right: entry.id, overlap, conflicts });
      }
      trees.push({ id: entry.id, tree, files: new Set(files) });
      results.push(row);
    }
    return { results, comparisons };
  } finally {
    await fs.rm(scratch, { recursive: true, force: true, maxRetries: 5 });
  }
}

module.exports = { compareWorktrees };
