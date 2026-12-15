const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { createWorkspaceFiles } = require("../src/chat/chat-workspace-tools");

function tempFolder(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "codepet-text-search-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

const locations = (result) => result.entries.map(({ path: file, line }) => [file, line]).sort();

test("text search follows .gitignore in Git folders and returns previewable line matches", async (t) => {
  const workspace = tempFolder(t);
  execFileSync("git", ["init", "-q"], { cwd: workspace, windowsHide: true });
  fs.mkdirSync(path.join(workspace, "src"));
  fs.mkdirSync(path.join(workspace, "dist"));
  fs.writeFileSync(path.join(workspace, ".gitignore"), "dist/\n");
  fs.writeFileSync(path.join(workspace, "src", "app.js"), "const a = 1;\n// 에이전트룸 열기\nconst b = 'Needle';\n");
  fs.writeFileSync(path.join(workspace, "dist", "bundle.js"), "needle 에이전트룸\n");
  fs.writeFileSync(path.join(workspace, "data.bin"), Buffer.from([110, 101, 101, 100, 108, 101, 0, 1]));
  fs.writeFileSync(path.join(workspace, "long.txt"), `${"x".repeat(500)}needle${"y".repeat(500)}\n`);
  const files = createWorkspaceFiles(workspace);

  const korean = await files.searchText("에이전트룸");
  assert.equal(korean.engine, "git");
  assert.deepEqual(locations(korean), [["src/app.js", 2]]);
  const [hit] = korean.entries;
  assert.equal(hit.text.slice(hit.column, hit.column + hit.length), "에이전트룸");

  const needle = await files.searchText("needle");
  assert.deepEqual(locations(needle), [["long.txt", 1], ["src/app.js", 3]]);
  const long = needle.entries.find((entry) => entry.path === "long.txt");
  assert.equal(long.clippedStart, true);
  assert.equal(long.clippedEnd, true);
  assert.ok(long.text.length <= 240);
  assert.equal(long.text.slice(long.column, long.column + long.length), "needle");
  const app = needle.entries.find((entry) => entry.path === "src/app.js");
  assert.match((await files.preview(app.id)).text, /Needle/);

  // Option-like queries are searched as text, and a new search drops old result handles.
  assert.deepEqual((await files.searchText("--version")).entries, []);
  assert.deepEqual((await files.searchText("   ")).entries, []);
  await assert.rejects(files.preview(app.id), /목록에서/);
});

test("text search scans plain folders without Git and skips binary or dependency folders", async (t) => {
  const workspace = tempFolder(t);
  for (const dir of ["node_modules", "src"]) fs.mkdirSync(path.join(workspace, dir));
  fs.writeFileSync(path.join(workspace, "node_modules", "lib.js"), "findme\n");
  fs.writeFileSync(path.join(workspace, "src", "b.txt"), "one\nFindMe two\n");
  fs.writeFileSync(path.join(workspace, "a.txt"), "findme\n");
  fs.writeFileSync(path.join(workspace, "blob"), Buffer.from([102, 105, 110, 100, 109, 101, 0]));
  const files = createWorkspaceFiles(workspace);
  const found = await files.searchText("findme");
  assert.equal(found.engine, "scan");
  assert.deepEqual(locations(found), [["a.txt", 1], ["src/b.txt", 2]]);
  const nested = found.entries.find((entry) => entry.path === "src/b.txt");
  assert.match((await files.preview(nested.id)).text, /FindMe/);
});

test("text search stops at the result limit and marks the list as partial", async (t) => {
  const workspace = tempFolder(t);
  execFileSync("git", ["init", "-q"], { cwd: workspace, windowsHide: true });
  fs.writeFileSync(path.join(workspace, "many.txt"), "hit\n".repeat(1000));
  const files = createWorkspaceFiles(workspace);
  const result = await files.searchText("hit");
  assert.equal(result.entries.length, 300);
  assert.equal(result.truncated, true);
  assert.equal(new Set(result.entries.map((entry) => entry.id)).size, 1);
});
