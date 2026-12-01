const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { listChanges, fileDiff, parseStatus, parseNumstat } = require("../src/chat/chat-workspace-git");

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-git-"));
  const git = (...args) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  git("init", "-q");
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "test");
  git("config", "commit.gpgsign", "false");
  fs.writeFileSync(path.join(dir, "a.txt"), "one\ntwo\n");
  git("add", ".");
  git("commit", "-qm", "init");
  return dir;
}

test("parseStatus handles renames and untracked files", () => {
  const files = parseStatus("R  new.js\0old.js\0?? fresh.txt\0 M edit.js\0");
  assert.deepEqual(files.map((f) => [f.path, f.status, f.staged]), [
    ["new.js", "renamed", true],
    ["fresh.txt", "untracked", false],
    ["edit.js", "modified", false],
  ]);
  assert.equal(files[0].from, "old.js");
});

test("parseNumstat reads counts and binary markers", () => {
  const stats = parseNumstat("3\t1\ta.txt\0-\t-\timg.png\0");
  assert.deepEqual(stats.get("a.txt"), { added: 3, removed: 1 });
  assert.deepEqual(stats.get("img.png"), { added: null, removed: null });
});

test("listChanges and fileDiff report modified and untracked files", async () => {
  const dir = makeRepo();
  try {
    fs.writeFileSync(path.join(dir, "a.txt"), "one\nTWO\nthree\n");
    fs.writeFileSync(path.join(dir, "b.txt"), "new\n");
    const result = await listChanges(dir);
    assert.equal(result.isRepo, true);
    const byPath = Object.fromEntries(result.files.map((f) => [f.path, f]));
    assert.equal(byPath["a.txt"].status, "modified");
    assert.equal(byPath["a.txt"].added, 2);
    assert.equal(byPath["a.txt"].removed, 1);
    assert.equal(byPath["b.txt"].status, "untracked");

    const modified = await fileDiff(dir, "a.txt");
    assert.match(modified.diff, /\+TWO/);
    const untracked = await fileDiff(dir, "b.txt");
    assert.match(untracked.diff, /\+new/);
    await assert.rejects(fileDiff(dir, "../outside.txt"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("listChanges returns isRepo=false outside a repository", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-nogit-"));
  try {
    assert.deepEqual(await listChanges(dir), { isRepo: false, files: [] });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("fileDiff works in a repository without a first commit", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-nohead-"));
  try {
    execFileSync("git", ["init", "-q"], { cwd: dir, stdio: "pipe" });
    fs.writeFileSync(path.join(dir, "a.txt"), "hello\n");
    execFileSync("git", ["add", "a.txt"], { cwd: dir, stdio: "pipe" });
    fs.writeFileSync(path.join(dir, "b.txt"), "draft\n");
    const result = await listChanges(dir);
    const byPath = Object.fromEntries(result.files.map((f) => [f.path, f]));
    assert.equal(byPath["a.txt"].status, "added");
    assert.equal(byPath["a.txt"].added, 1);
    assert.match((await fileDiff(dir, "a.txt")).diff, /\+hello/);
    assert.match((await fileDiff(dir, "b.txt")).diff, /\+draft/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
