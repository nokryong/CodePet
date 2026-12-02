const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { ChatStore } = require("../src/chat/chat-store");
const { createChatFeature } = require("../src/chat/chat-ipc");

function makeRepo(root, folder, names) {
  const cwd = path.join(root, folder);
  fs.mkdirSync(cwd);
  const git = (...args) => execFileSync("git", args, { cwd, stdio: "pipe" });
  git("init", "-q");
  for (const name of names) fs.writeFileSync(path.join(cwd, name), "Original\n");
  git("add", ".");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "Initial");
  for (const name of names) fs.writeFileSync(path.join(cwd, name), `Edited ${name}\n`);
  return cwd;
}

test("changed files and diff IPC resolve the current project and allow only listed files", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-workspace-panel-"));
  const projectFolder = makeRepo(root, "project", ["file[1].txt", "file1.txt"]);
  const otherFolder = makeRepo(root, "other", ["other.txt"]);
  const store = new ChatStore({ root: path.join(root, "store") }).init();
  const project = store.createProject(projectFolder);
  const session = store.createSession({ projectId: project.id });
  const other = store.createSession({ workspace: otherFolder });
  store.patchConfig({ activeSessionId: session.id });
  const handlers = new Map();
  const feature = createChatFeature({ store, electron: {
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler), on() {} },
    dialog: {}, BrowserWindow: class {}, shell: {},
  } });
  t.after(() => {
    feature.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  });
  feature.registerIpcHandlers();
  const invoke = (action, input) => handlers.get(`chat:workspace:${action}`)({}, input);

  assert.equal((await invoke("diff", { sessionId: session.id, path: "file[1].txt" })).ok, false);
  const changes = await invoke("changes", { sessionId: session.id, workspace: otherFolder, path: otherFolder });
  assert.equal(changes.ok, true);
  assert.equal(changes.isRepo, true);
  assert.equal(changes.root, undefined);
  assert.deepEqual(changes.files.map((file) => file.path).sort(), ["file1.txt", "file[1].txt"]);

  const diff = await invoke("diff", { sessionId: session.id, path: "file[1].txt", workspace: otherFolder });
  assert.equal(diff.ok, true);
  assert.match(diff.diff, /\+Edited file\[1\]\.txt/);
  assert.doesNotMatch(diff.diff, /\+Edited file1\.txt/);
  const rejected = await invoke("hunk", { sessionId: session.id, path: "file[1].txt", token: diff.review.token, hunk: 0, action: "revert" });
  assert.equal(rejected.ok, false);
  assert.equal(fs.readFileSync(path.join(projectFolder, "file[1].txt"), "utf8"), "Edited file[1].txt\n");
  for (const file of ["../other/other.txt", path.join(otherFolder, "other.txt"), "other.txt", "missing.txt"]) {
    assert.equal((await invoke("diff", { sessionId: session.id, path: file })).ok, false);
  }
  assert.equal((await invoke("changes", { sessionId: other.id })).ok, false);

  store.patchConfig({ activeSessionId: other.id });
  assert.equal((await invoke("diff", { sessionId: session.id, path: "file[1].txt" })).ok, false);
  const otherChanges = await invoke("changes", { sessionId: other.id, workspace: projectFolder });
  assert.deepEqual(otherChanges.files.map((file) => file.path), ["other.txt"]);
  store.updateMeta(other.id, { workspace: null });
  assert.equal((await invoke("diff", { sessionId: other.id, path: "other.txt" })).ok, false);
  const noWorkspace = await invoke("changes", { sessionId: other.id, workspace: projectFolder });
  assert.equal(noWorkspace.isRepo, false);
  assert.deepEqual(noWorkspace.files, []);
});

test("work panel allows unrestricted width resizing up to full window width", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "src", "chat.html"), "utf8");
  const css = fs.readFileSync(path.join(__dirname, "..", "src", "chat.css"), "utf8");
  const js = fs.readFileSync(path.join(__dirname, "..", "src", "chat.js"), "utf8");

  assert.match(html, /id="btn-side-panel-expand"/);
  assert.match(html, /id="btn-side-panel-close"/);
  assert.match(css, /\.app\.is-side-panel-full\s+\.side-panel/);
  assert.doesNotMatch(js, /CHAT_MIN_WIDTH\s*=\s*300/);
  assert.match(js, /function setSidePanelFullWidth/);
});
