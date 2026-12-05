const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const runner = require("../src/chat/chat-agent-runner");
const capabilities = require("../src/providers/provider-capabilities");
const { ChatStore } = require("../src/chat/chat-store");

test("attention marks survive a reload and never move the thread in the sidebar order", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-attention-store-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new ChatStore({ root }).init();
  const id = store.createSession({}).id;
  const before = store.listSessions().find((entry) => entry.id === id).updatedAt;
  assert.equal(store.listSessions()[0].attention, undefined);
  assert.equal(store.setSessionAttention(id, "done"), true);
  assert.equal(store.setSessionAttention(id, "done"), false, "an unchanged mark is not rewritten");
  assert.equal(store.setSessionAttention(id, "bogus"), true, "an unknown kind clears the mark");
  assert.equal(store.setSessionAttention(id, "failed"), true);
  store.close();
  const reopened = new ChatStore({ root }).init();
  t.after(() => reopened.close());
  const reloaded = reopened.listSessions().find((entry) => entry.id === id);
  assert.equal(reloaded.attention, "failed");
  assert.equal(reloaded.updatedAt, before);
  assert.equal(reopened.setSessionAttention(id, null), true);
  assert.equal(reopened.listSessions().find((entry) => entry.id === id).attention, undefined);
});

async function feature(t, reply) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "codepet-attention-ipc-"));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  const records = [{
    id: "codex", name: "codex", status: "cli", commandPath: "codex-fixture", models: ["fixture"], catalogStatus: "ready",
    modelOptions: [{ id: "fixture", isDefault: true }], efforts: ["medium"],
    permissions: { chat: { supported: true, enforcement: "tool-policy" } },
  }];
  t.mock.method(capabilities, "createCapabilityService", () => ({
    defs: records, getRecord: (id) => records.find((record) => record.id === id), discover: async () => records,
  }));
  t.mock.method(runner, "runAgentProcess", input => {
    const plan = reply.shift();
    return { promise: Promise.resolve(typeof plan === "function" ? plan(input) : plan), cancel() {} };
  });
  const modulePath = require.resolve("../src/chat/chat-ipc");
  delete require.cache[modulePath];
  const { createChatFeature } = require(modulePath);
  t.after(() => { delete require.cache[modulePath]; });
  const events = [];
  class Window extends EventEmitter {
    constructor() { super(); this.focusedState = true; this.flashes = []; this.webContents = { send: (channel, payload) => events.push({ channel, payload }) }; }
    loadFile() {} setMenuBarVisibility() {} isDestroyed() { return false; } isMinimized() { return false; }
    isVisible() { return true; } isFocused() { return this.focusedState; } show() {} focus() {} restore() {}
    flashFrame(value) { this.flashes.push(value); }
  }
  const handlers = new Map();
  const attentions = [];
  const chat = createChatFeature({ storeRoot: root, platform: "linux", env: { CODEX_HOME: path.join(root, "codex") },
    onChatAttention: (attention) => attentions.push(attention),
    electron: { ipcMain: { handle: (name, handler) => handlers.set(name, handler), on() {} }, dialog: {}, BrowserWindow: Window, shell: {} } });
  t.after(() => chat.shutdown());
  chat.registerIpcHandlers();
  const invoke = (name, data) => handlers.get(name)({}, data);
  const settle = async (sessionId, count, attention) => {
    for (let i = 0; i < 300; i += 1) {
      const state = await invoke("chat:state");
      const done = state.session.messages.filter((message) => message.authorType === "agent").length >= count;
      const entry = state.sessions.find((item) => item.id === sessionId);
      if (done && entry.status !== "running" && entry.attention === attention) return entry;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("the agent turn did not finish");
  };
  return { chat, invoke, settle, attentions, events };
}

test("a turn finished behind other windows marks the thread, notifies once, and opening it clears the mark", async (t) => {
  const f = await feature(t, [{ ok: true, text: "다 끝냈어요." }, { ok: false, error: "fixture failure" }]);
  const { sessionId } = { sessionId: (await f.invoke("chat:state")).activeSessionId };
  const win = f.chat.openWindow();
  win.focusedState = false;
  assert.equal((await f.invoke("chat:send", { sessionId, text: "@codex 작업해줘." })).ok, true);
  let entry = await f.settle(sessionId, 1, "done");
  assert.equal(entry.attention, "done");
  assert.equal(f.attentions.length, 1);
  assert.equal(f.attentions[0].kind, "done");
  assert.equal(f.attentions[0].sessionId, sessionId);
  assert.match(f.attentions[0].text, /다 끝냈어요/);
  assert.deepEqual(win.flashes, [true]);

  win.focusedState = true;
  win.emit("focus");
  assert.equal((await f.invoke("chat:state")).sessions.find((item) => item.id === sessionId).attention, undefined);
  assert.deepEqual(win.flashes, [true, false]);

  win.focusedState = false;
  assert.equal((await f.invoke("chat:send", { sessionId, text: "@codex 한 번 더." })).ok, true);
  entry = await f.settle(sessionId, 2, "failed");
  assert.equal(entry.attention, "failed");
  assert.equal(f.attentions.at(-1).kind, "failed");
  const selected = await f.invoke("chat:sessions:select", { sessionId });
  assert.equal(selected.sessions.find((item) => item.id === sessionId).attention, undefined);
});

test("a turn that finishes while its thread is open in the focused window leaves no mark", async (t) => {
  const f = await feature(t, [{ ok: true, text: "보고 있는 동안 끝났어요." }]);
  const sessionId = (await f.invoke("chat:state")).activeSessionId;
  f.chat.openWindow();
  assert.equal((await f.invoke("chat:send", { sessionId, text: "@codex 작업해줘." })).ok, true);
  const entry = await f.settle(sessionId, 1, undefined);
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal((await f.invoke("chat:state")).sessions.find((item) => item.id === sessionId).attention, undefined);
  assert.equal(entry.attention, undefined);
  assert.equal(f.attentions.length, 0);
});

test("a pending approval stays marked in the open thread and clears when resolved", async t => {
  const f = await feature(t, [async ({ onCommandApproval }) => {
    await onCommandApproval({ kind: "command-approval", detail: "fixture" });
    return { ok: true, text: "Done" };
  }]);
  const sessionId = (await f.invoke("chat:state")).activeSessionId;
  f.chat.openWindow(sessionId);
  assert.equal((await f.invoke("chat:send", { sessionId, text: "@codex check" })).ok, true);
  let pending;
  for (let i = 0; i < 100 && !pending; i++) {
    pending = f.events.find(event => event.channel === "chat:approval-request")?.payload;
    if (!pending) await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.ok(pending);
  const opened = await f.invoke("chat:sessions:select", { sessionId });
  assert.equal(opened.sessions.find(item => item.id === sessionId).attention, "approval");
  assert.equal(f.attentions.length, 0);
  assert.equal((await f.invoke("chat:approval:respond", { sessionId, approvalId: pending.approvalId, decision: "approve" })).ok, true);
  assert.equal((await f.settle(sessionId, 1, undefined)).attention, undefined);
});
