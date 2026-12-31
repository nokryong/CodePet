const test = require("node:test");
const assert = require("node:assert/strict");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const capabilities = require("../src/providers/provider-capabilities");
const { methods } = require("../src/remote/desktop-chat-contract");

test("only the desktop contract channels are registered for remote invocation", (t) => {
  const remote = require("../src/chat/chat-remote-api");
  const create = remote.createChatRemoteApi;
  let handlers;
  t.mock.method(remote, "createChatRemoteApi", options => {
    handlers = options.desktopHandlers;
    return create(options);
  });
  const modulePath = require.resolve("../src/chat/chat-ipc");
  delete require.cache[modulePath];
  t.after(() => { delete require.cache[modulePath]; });
  const local = new Map();
  const feature = require(modulePath).createChatFeature({ electron: {
    ipcMain: { handle: (name, fn) => local.set(name, fn), on() {} }, shell: {}, dialog: {},
  } });
  t.after(() => feature.shutdown());
  feature.registerIpcHandlers();
  assert.deepEqual(new Set(handlers.keys()), new Set(Object.values(methods).map(([channel]) => channel)));
  for (const [channel, fn] of handlers) assert.equal(fn, local.get(channel), channel);
});

test("participant, refresh, hand-off and diff review actions reach their handlers from a remote device", async (t) => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "codepet-remote-ipc-"));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  const base = { id: "codex", name: "Codex", aliases: ["codex"], status: "cli", commandPath: "fixture-cli", catalogStatus: "ready",
    modelOptions: [], permissions: { chat: { supported: true } } };
  t.mock.method(capabilities, "createCapabilityService", () => ({ defs: [base], getRecord: id => id === "codex" ? base : null,
    discover: async () => [base] }));
  const modulePath = require.resolve("../src/chat/chat-ipc");
  delete require.cache[modulePath];
  const { createChatFeature } = require(modulePath);
  t.after(() => { delete require.cache[modulePath]; });
  const handlers = new Map();
  const feature = createChatFeature({ storeRoot: root, platform: "linux", remote: false, electron: {
    ipcMain: { handle: (name, handler) => handlers.set(name, handler), on() {} }, dialog: {}, BrowserWindow: class {}, shell: {},
  } });
  t.after(() => feature.shutdown());
  feature.registerIpcHandlers();
  const { activeSessionId: sessionId } = await handlers.get("chat:state")({}, {});
  const context = { pendingAttachments: new Map(), activeSessionId: sessionId };
  // Remote calls have no IPC event; desktopInvoke passes the device context instead.
  const remote = (channel, args) => handlers.get(channel)(undefined, args, context);
  const localOnly = "채팅창에서만 이 기능을 사용할 수 있습니다.";

  const accounts = await remote("chat:accounts:list", {});
  assert.equal(accounts.ok, true);
  assert.ok(Array.isArray(accounts.accounts));
  assert.equal((await remote("chat:providers:refresh", {})).ok, true);
  for (const [channel, args] of [
    ["chat:agent:add", { sessionId, profileKey: "missing", providerId: "codex" }],
    ["chat:agent:remove", { sessionId, agentId: "missing" }],
    ["chat:work-continue", { sessionId, id: "missing", targetId: "codex" }],
    ["chat:workspace:hunk", { sessionId, path: "a.txt", token: "t", hunk: 0, action: "stage" }],
    ["chat:workspace:comment", { sessionId, path: "a.txt", comment: { scope: "working", token: "t", row: 0, text: "x" } }],
  ]) {
    const result = await remote(channel, args);
    assert.notEqual(result.error, localOnly, channel);
  }
  const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
  const upload = await remote("chat:attachments:add-pasted", { sessionId, images: [{ name: "screen.png", data: bytes }] });
  assert.equal(upload.ok, true, upload.error);
  const attachmentId = upload.attachments[0].id;
  const imageArgs = { sessionId, attachmentId, raw: true };
  const original = await remote("chat:attachments:preview", imageArgs);
  assert.equal(original.mime, "image/png");
  assert.deepEqual(Buffer.from(original.base64, "base64"), bytes);
  assert.equal((await handlers.get("chat:attachments:preview")(undefined, imageArgs,
    { pendingAttachments: new Map(), activeSessionId: sessionId })).ok, false, "another device cannot read this pending upload");
  await remote("chat:attachments:remove", { sessionId, attachmentId });
  assert.equal((await remote("chat:attachments:preview", imageArgs)).ok, false);
  // The local window check still applies to ordinary IPC calls without a trusted sender.
  const local = await handlers.get("chat:workspace:hunk")({}, { sessionId, path: "a.txt" });
  assert.equal(local.error, localOnly);
});
