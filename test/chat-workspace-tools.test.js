const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createWorkspaceFiles, startWorkspaceCommand } = require("../src/chat/chat-workspace-tools");
const { inputUrl } = require("../src/chat/chat-workspace-browser");

function tempFolder(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "codepet-workspace-tools-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test("workspace files use listed opaque IDs and bound text previews", async (t) => {
  const root = tempFolder(t);
  const workspace = path.join(root, "workspace");
  fs.mkdirSync(workspace);
  for (const dir of [".git", "node_modules", "src"]) fs.mkdirSync(path.join(workspace, dir));
  fs.writeFileSync(path.join(workspace, "src", "large.txt"), Buffer.alloc(256 * 1024 + 1, 65));
  fs.writeFileSync(path.join(workspace, "binary"), Buffer.from([0, 128, 255]));
  const outside = path.join(root, "outside");
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(workspace, "link"), process.platform === "win32" ? "junction" : "dir");
  const files = createWorkspaceFiles(workspace);
  const { entries } = await files.list();
  assert.deepEqual(entries.map((entry) => entry.name), ["src", "binary"]);
  const folder = entries.find((entry) => entry.directory);
  const [{ id }] = (await files.list(folder.id)).entries;
  const preview = await files.preview(id);
  assert.equal(preview.text.length, 256 * 1024);
  assert.equal(preview.truncated, true);
  await assert.rejects(files.preview("../outside"), /목록에서/);
  await assert.rejects(files.preview(entries[1].id), /텍스트/);
  fs.renameSync(path.join(workspace, "src"), path.join(workspace, "moved"));
  fs.symlinkSync(outside, path.join(workspace, "src"), process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(files.list(folder.id), /일반 파일과 폴더/);
});

test("workspace file search matches nested paths without exposing ignored or linked directories", async (t) => {
  const root = tempFolder(t);
  const workspace = path.join(root, "workspace");
  const outside = path.join(root, "outside");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "Readme.md"), "outside");
  for (const directory of [".git", "node_modules", "docs/한글", "src"]) {
    fs.mkdirSync(path.join(workspace, directory), { recursive: true });
    fs.writeFileSync(path.join(workspace, directory, "Readme.md"), directory);
  }
  fs.writeFileSync(path.join(workspace, "readme.md.bak"), "backup");
  fs.symlinkSync(outside, path.join(workspace, "link"), process.platform === "win32" ? "junction" : "dir");
  const files = createWorkspaceFiles(workspace);
  const listed = (await files.list()).entries.find((entry) => entry.name === "readme.md.bak");

  const { entries, truncated } = await files.search("README.MD");
  assert.deepEqual(entries.map((entry) => entry.path), ["docs/한글/Readme.md", "src/Readme.md", "readme.md.bak"]);
  assert.equal(truncated, false);
  assert.equal((await files.preview(entries[0].id)).text, "docs/한글");
  assert.deepEqual((await files.search("DOCS\\한글".normalize("NFD"))).entries.map((entry) => entry.path), ["docs/한글/Readme.md"]);
  await assert.rejects(files.preview(entries[0].id), /목록에서/);
  assert.equal((await files.preview(listed.id)).text, "backup");

  for (let index = 0; index < 85; index++) {
    fs.writeFileSync(path.join(workspace, "src", `result-${index}.txt`), "");
  }
  const limited = await files.search("result-");
  assert.equal(limited.entries.length, 80);
  assert.equal(limited.truncated, true);
  const pending = files.search("result-");
  assert.deepEqual(await files.search(""), { entries: [], truncated: false });
  assert.deepEqual(await pending, { entries: [], truncated: false });
  await assert.rejects(files.preview(limited.entries[0].id), /목록에서/);
});

test("terminal streams from the workspace and reports exit or stop", { timeout: 15000 }, async (t) => {
  const workspace = tempFolder(t);
  const executable = JSON.stringify(process.execPath).replaceAll("\\\\", "\\");
  let output = "";
  const done = await new Promise((resolve) => {
    startWorkspaceCommand(workspace, `${executable} -e "console.log(process.cwd())"`, (event) => {
      if (event.text) output += event.text;
      if (event.done) resolve(event);
    });
  });
  assert.equal(done.code, 0, output);
  assert.equal(path.relative(workspace, output.trim()), "");
  const stopped = await new Promise((resolve) => {
    const run = startWorkspaceCommand(workspace, `${executable} -e "console.log('ready');setInterval(()=>{},1000)"`, (event) => {
      if (event.text?.includes("ready")) run.stop();
      if (event.done) resolve(event);
    });
  });
  assert.equal(stopped.stopped, true);
});

test("browser addresses accept HTTP(s), normalize loopback and reject privileged protocols", () => {
  assert.equal(inputUrl("localhost:3000"), "http://localhost:3000/");
  assert.equal(inputUrl("example.com/path"), "https://example.com/path");
  assert.equal(inputUrl("https://127.0.0.1:443/test"), "https://127.0.0.1/test");
  for (const url of ["file:///test", "javascript:1", "data:text/html,x", "https://user@example.com"]) {
    assert.equal(inputUrl(url), null);
  }
});
