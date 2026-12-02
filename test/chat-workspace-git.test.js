const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { listChanges, fileDiff, applyFileHunk, parseStatus, parseNumstat } = require("../src/chat/chat-workspace-git");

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

test("stage and revert only the selected working hunk, with stale and repeated requests rejected", async () => {
  const dir = makeRepo();
  const git = (...args) => execFileSync("git", args, { cwd: dir, stdio: "pipe", encoding: "utf8" });
  const file = "file [1].txt";
  const target = path.join(dir, file);
  const content = Array.from({ length: 42 }, (_, i) => `line ${i + 1}`).join("\r\n") + "\r\n";
  const stage = (review, hunk) => applyFileHunk(dir, file, { action: "stage", token: review.token, hunk }, () => {});
  const revert = (review, hunk) => applyFileHunk(dir, file, { action: "revert", token: review.token, hunk }, () => {});
  try {
    git("config", "core.autocrlf", "false");
    fs.writeFileSync(target, content);
    git("add", "--", file);
    git("commit", "-qm", "CRLF file");
    const first = content.replace("line 2\r\n", "FIRST\r\n");
    const both = first.replace("line 38\r\n", "LAST\r\n");
    fs.writeFileSync(target, both);
    const original = (await fileDiff(dir, file)).review;
    assert.equal(original.positions.length, 2);
    assert.deepEqual(await stage(original, 0), { changed: true });
    assert.deepEqual(await stage(original, 0), { stale: true });
    assert.equal(fs.readFileSync(target, "utf8"), both);
    assert.equal(git("show", `:${file}`), first);
    const remaining = await fileDiff(dir, file);
    assert.equal(remaining.kind, "working");
    assert.match(remaining.stagedDiff, /\+FIRST/);
    assert.match(remaining.diff, /\+LAST/);
    assert.doesNotMatch(remaining.diff, /\+FIRST/);

    fs.writeFileSync(target, both.replace("LAST", "NEW LAST"));
    assert.deepEqual(await revert(remaining.review, 0), { stale: true });
    assert.match(fs.readFileSync(target, "utf8"), /NEW LAST/);
    const fresh = (await fileDiff(dir, file)).review;
    assert.deepEqual(await revert(fresh, 0), { changed: true });
    assert.equal(fs.readFileSync(target, "utf8"), first);
    assert.equal(git("show", `:${file}`), first);
    assert.equal((await fileDiff(dir, file)).kind, "staged");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("new and deleted text changes can be reviewed, binary data has no hunk actions", async () => {
  const dir = makeRepo();
  const apply = (file, review, action) => applyFileHunk(dir, file, { token: review.token, hunk: 0, action }, () => {});
  try {
    const text = path.join(dir, "새 파일.txt");
    fs.writeFileSync(text, "new text without a newline");
    const untracked = await fileDiff(dir, "새 파일.txt");
    assert.equal(untracked.review.positions.length, 1);
    assert.deepEqual(await apply("새 파일.txt", untracked.review, "stage"), { changed: true });
    assert.equal((await fileDiff(dir, "새 파일.txt")).kind, "staged");
    fs.unlinkSync(path.join(dir, "a.txt"));
    const deleted = await fileDiff(dir, "a.txt");
    assert.deepEqual(await apply("a.txt", deleted.review, "revert"), { changed: true });
    assert.equal((await fileDiff(dir, "a.txt")).diff, "");
    fs.writeFileSync(path.join(dir, "binary.img"), Buffer.from([1, 0, 2]));
    assert.equal((await fileDiff(dir, "binary.img")).review, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
