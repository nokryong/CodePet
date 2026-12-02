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
