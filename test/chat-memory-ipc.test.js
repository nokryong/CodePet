const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { ChatStore } = require("../src/chat/chat-store");
const { ChatMemoryStore } = require("../src/chat/chat-memory-store");
const { createChatFeature } = require("../src/chat/chat-ipc");

test("the active desktop chat can edit a memory without overwriting an intervening correction", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-memory-ipc-"));
  const store = new ChatStore({ root }).init();
  const sessionId = store.createSession({}).id;
  const saved = ChatMemoryStore.forChatStore(store).remember("user", {
    key: "review style", type: "preference", text: "리뷰에는 테스트 결과를 표시한다.",
  }).memory;
  const handlers = new Map();
  const events = [];
  class BrowserWindow {
    constructor() {
      this.webContents = { mainFrame: {}, send: (name, payload) => events.push({ name, payload }) };
    }
    on() {}
    once() {}
    isDestroyed() { return false; }
    setMenuBarVisibility() {}
    loadFile(file) { this.webContents.mainFrame.url = pathToFileURL(file).href; }
  }
  const feature = createChatFeature({ store, electron: {
    ipcMain: { handle: (name, handler) => handlers.set(name, handler), on() {} },
    BrowserWindow, dialog: {}, shell: {},
  } });
  t.after(async () => {
    await feature.shutdown();
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  feature.registerIpcHandlers();
  const { webContents } = feature.openWindow(sessionId);
  const sender = { sender: webContents, senderFrame: webContents.mainFrame };
  const invoke = handlers.get("chat:memory:correct");
  const update = { sessionId, scope: "user", id: saved.id, rev: saved.rev, text: "리뷰에는 실패한 테스트만 표시한다." };
  assert.equal((await invoke({}, update)).ok, false);
  assert.equal((await invoke(sender, { ...update, rev: saved.rev + 1 })).ok, false);
  assert.equal((await invoke(sender, { ...update, text: " ".repeat(3) })).ok, false);

  const result = await invoke(sender, update);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.memory.text, update.text);
  assert.equal(result.memory.key, saved.key);
  assert.equal(result.memory.source.author, "user");
  assert.equal(result.memory.supersedes, saved.id);
  assert.equal((await invoke(sender, update)).ok, false);
  assert.equal(events.filter(event => event.name === "chat:memory:changed").length, 1);
});
