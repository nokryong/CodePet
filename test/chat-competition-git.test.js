const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { compareWorktrees } = require("../src/chat/chat-competition-git");
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
  "-c", "commit.gpgsign=false", ...args], { cwd, windowsHide: true, stdio: "pipe", encoding: "utf8" }).trim();
const write = (cwd, file, value) => fs.writeFileSync(path.join(cwd, file), value);
const read = (cwd, file) => fs.readFileSync(path.join(cwd, file), "utf8").replace(/\r\n/g, "\n");

function setup(t) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "codepet-competition-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  const root = path.join(dir, "project");
  fs.mkdirSync(root);
  git(root, "init", "-q");
  git(root, "config", "core.autocrlf", "false");
  write(root, "a.txt", "one\ntwo\nthree\nfour\nfive\n");
  write(root, "b.txt", "other\n");
  write(root, ".gitignore", "skip.txt\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "base");
  const base = git(root, "rev-parse", "HEAD");
  const entries = ["first", "second"].map(id => {
    const folder = path.join(dir, id);
    git(root, "worktree", "add", "-qb", id, folder, base);
    return { path: folder, id };
  });
  return { root, base, entries };
}

test("virtual merges distinguish overlapping files from conflicts without editing either checkout or index", async t => {
  const options = setup(t);
  const { root, entries: [a, b] } = options;
  write(a.path, "a.txt", "A\ntwo\nthree\nfour\nfive\n");
  write(a.path, "skip.txt", "ignored");
  write(b.path, "a.txt", "one\ntwo\nthree\nfour\nB\n");
  git(b.path, "add", "a.txt");
  git(b.path, "commit", "-qm", "update B");
  const first = await compareWorktrees(options);
  assert.deepEqual(first.comparisons, [{ left: a.id, right: b.id, overlap: ["a.txt"], conflicts: [] }]);
  assert.deepEqual(first.results[0].files, ["a.txt"]);
  assert.match(first.results[1].diff, /\+B/);
  write(b.path, "a.txt", "B\ntwo\nthree\nfour\nfive\n");
  write(root, "a.txt", "local\ntwo\nthree\nfour\nfive\n");
  const review = await compareWorktrees(options);
  assert.deepEqual(review.comparisons[0].conflicts, ["a.txt"]);
  assert.deepEqual(review.results[0].conflicts, ["a.txt"]);
  await assert.rejects(compareWorktrees({ ...options, entries: [a], apply: review.results[0] }), { code: "conflict" });
  assert.match(read(root, "a.txt"), /^local/);
  assert.equal(git(root, "diff", "--cached"), "");
  assert.equal(git(a.path, "diff", "--cached"), "");
});

test("only the reviewed result is applied, including new binary files and deletions, without staging", async t => {
  const { root, base, entries: [a, b] } = setup(t);
  write(root, "a.txt", "one\ntwo\nthree\nfour\nlocal\n");
  git(root, "add", "a.txt");
  write(root, "keep.txt", "user draft");
  const index = git(root, "write-tree");
  write(a.path, "a.txt", "A\ntwo\nthree\nfour\nfive\n");
  fs.unlinkSync(path.join(a.path, "b.txt"));
  write(a.path, "한 글.bin", Buffer.from([0, 255, 15]));
  write(b.path, "ignored-choice.txt", "B");
  const options = { root, base, entries: [a] };
  const [apply] = (await compareWorktrees(options)).results;
  assert.deepEqual(apply.files, ["a.txt", "b.txt", "한 글.bin"]);
  await compareWorktrees({ ...options, apply });
  assert.equal(read(root, "a.txt"), "A\ntwo\nthree\nfour\nlocal\n");
  assert.equal(read(root, "keep.txt"), "user draft");
  assert.equal(git(root, "write-tree"), index);
  assert.equal(git(root, "rev-parse", "HEAD"), base);
  assert.equal(fs.existsSync(path.join(root, "ignored-choice.txt")), false);
  assert.equal(fs.existsSync(path.join(root, "b.txt")), false);
  assert.deepEqual(fs.readFileSync(path.join(root, "한 글.bin")), Buffer.from([0, 255, 15]));
});

test("stale review, replaced checkout and cancelled apply never overwrite existing work", async t => {
  const { root, base, entries: [a] } = setup(t);
  const options = { root, base, entries: [a] };
  write(a.path, "a.txt", "new\n");
  const [apply] = (await compareWorktrees(options)).results;
  write(a.path, "a.txt", "different\n");
  await assert.rejects(compareWorktrees({ ...options, apply }), { code: "stale" });
  write(a.path, "a.txt", "new\n");
  await assert.rejects(compareWorktrees({ ...options, apply, assertCurrent() { throw new Error("paused"); } }), /paused/);
  write(root, "b.txt", "user\n");
  await assert.rejects(compareWorktrees({ ...options, apply }), { code: "stale" });
  assert.equal(read(root, "b.txt"), "user\n");
  assert.equal(read(root, "a.txt"), "one\ntwo\nthree\nfour\nfive\n");
  const other = setup(t);
  await assert.rejects(compareWorktrees({ ...options, entries: other.entries }), { code: "wrongRepo" });
});

test("adoption rejects a switched branch even when both branches have identical contents", async t => {
  const { root, base, entries: [a] } = setup(t);
  const options = { root, base, entries: [{ ...a, branch: a.id }] };
  write(a.path, "a.txt", "new\n");
  const [apply] = (await compareWorktrees(options)).results;
  git(root, "checkout", "-qb", "other-branch");
  await assert.rejects(compareWorktrees({ ...options, apply }), { code: "stale" });
  git(a.path, "checkout", "-qb", "other-candidate");
  await assert.rejects(compareWorktrees(options), { code: "wrongRepo" });
  assert.equal(read(root, "a.txt"), "one\ntwo\nthree\nfour\nfive\n");
});
