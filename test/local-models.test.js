const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const capabilities = require("../src/providers/provider-capabilities");
const { changeLocalModels, runLocalModel } = require("../src/chat/local-models");

test("local registrations have stable independent keys and reject remote endpoints", () => {
  const first = { action: "add", baseUrl: "http://localhost:11434/v1/", model: "family:a" };
  const profiles = changeLocalModels(changeLocalModels([], first), { ...first, model: "family:b" });
  assert.equal(new Set(profiles.map(p => p.key)).size, 2);
  assert.equal(profiles[0].baseUrl, "http://localhost:11434/v1");
  assert.throws(() => changeLocalModels(profiles, first), /이미/);
  assert.throws(() => changeLocalModels(profiles, { ...first, baseUrl: "http://localhost:11434" }), /이미/);
  assert.throws(() => changeLocalModels([], { ...first, baseUrl: "https://example.org/v1" }), /루프백/);
  assert.deepEqual(changeLocalModels(profiles, { action: "remove", key: profiles[0].key }), [profiles[1]]);
});

test("local participants can join a room, answer separate mentions and survive reopening", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "codepet-local-chat-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(options.method, "POST");
    assert.equal(options.redirect, "error");
    const body = JSON.parse(options.body);
    calls.push({ url: new URL(url).pathname, model: body.model, messages: body.messages });
    return Response.json({ choices: [{ message: { content: "답변 " + body.model } }] });
  });
  let profiles = [];
  for (const model of ["one", "two"]) {
    profiles = changeLocalModels(profiles, { action: "add", baseUrl: "http://127.0.0.1:11434/v1", model });
  }
  t.mock.method(capabilities, "createCapabilityService", () => ({ defs: [], getRecord: () => null, discover: async () => [] }));
  const modulePath = require.resolve("../src/chat/chat-ipc");
  delete require.cache[modulePath];
  const { createChatFeature } = require(modulePath);
  t.after(() => { delete require.cache[modulePath]; });
  const handlers = new Map();
  const options = { storeRoot: root, getLocalModels: () => profiles, electron: {
    ipcMain: { handle: (channel, fn) => handlers.set(channel, fn), on() {} }, BrowserWindow: class {}, dialog: {}, shell: {},
  } };
  const invoke = (name, data) => handlers.get("chat:" + name)({}, data);
  let feature = createChatFeature(options);
  feature.registerIpcHandlers();
  t.after(() => feature.shutdown());
  const { activeSessionId: sessionId } = await invoke("state");
  assert.equal((await invoke("accounts:list")).accounts.length, 2);
  const ids = [];
  for (const profile of profiles) {
    const joined = await invoke("agent:add", { sessionId, providerId: "local", profileKey: profile.key });
    assert.ok(joined.ok, joined.error);
    ids.push(joined.session.agents.find(agent => agent.name === profile.label).id);
  }
  assert.equal((await invoke("agent:add", { sessionId, providerId: "local", profileKey: profiles[0].key })).ok, false);
  await feature.shutdown();
  feature = createChatFeature(options);
  feature.registerIpcHandlers();
  for (const [i, id] of ids.entries()) {
    const sent = await invoke("send", { sessionId, text: "@" + id + " 안녕" });
    assert.ok(sent.ok, sent.error);
    for (let n = 0; n < 200; n++) {
      const { session } = await invoke("state");
      if (session.messages.some(m => m.author === id && m.text === "답변 " + profiles[i].model)) break;
      if (n === 199) assert.fail("로컬 답변 미수신: " + JSON.stringify(session.messages.at(-1)));
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  }
  assert.deepEqual(calls.map(c => c.model), ["one", "two"]);
  for (const [index, call] of calls.entries()) {
    assert.equal(call.url, "/v1/chat/completions");
    assert.equal(call.messages[0].role, "system");
    assert.deepEqual(call.messages.at(-1), { role: "user", content: "@" + ids[index] + " 안녕" });
  }
  assert.ok(calls[1].messages.some(m => m.role === "assistant" && m.content.includes("답변 one")));
  profiles = profiles.slice(1);
  const { session } = await invoke("state");
  assert.equal(session.agents.find(a => a.id === ids[0]).available, false);
  assert.equal((await invoke("agent:remove", { sessionId, agentId: ids[0] })).ok, true);
});

test("stopping a local response aborts the request", async () => {
  const run = runLocalModel({ baseUrl: "http://127.0.0.1/v1", model: "fixture" }, [{ role: "user", content: "hello" }], [],
    (_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason))));
  run.cancel();
  assert.equal((await run.promise).cancelled, true);
});
