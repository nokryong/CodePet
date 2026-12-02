const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const capabilities = require("../src/providers/provider-capabilities");
const { changeLocalModels, listLocalModels, runLocalModel } = require("../src/chat/local-models");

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

test("bulk registration skips existing models and validates the whole change before adding", () => {
  const first = changeLocalModels([], { action: "add", baseUrl: "http://localhost:11434", model: "one", label: "첫 모델" });
  const next = changeLocalModels(first, { action: "addMany", baseUrl: "http://localhost:11434/v1/", models: ["one", " two ", "two", "three"] });
  assert.equal(next[0], first[0]);
  assert.deepEqual(next.map(profile => profile.model), ["one", "two", "three"]);
  assert.equal(new Set(next.map(profile => profile.key)).size, 3);
  assert.deepEqual(changeLocalModels(next, { action: "addMany", baseUrl: "http://localhost:11434", models: ["two"] }), next);
  for (const models of [[], ["valid", "bad\nmodel"], ["valid", 8]]) {
    assert.throws(() => changeLocalModels(first, { action: "addMany", baseUrl: "http://localhost:11434", models }));
    assert.equal(first.length, 1);
  }
});

test("updating a model preserves its key and settings and rejects duplicates atomically", () => {
  const profiles = changeLocalModels([], { action: "addMany", baseUrl: "http://localhost:11434", models: ["one", "two"] });
  profiles[0].customSetting = "preserved";
  const updated = changeLocalModels(profiles, { action: "update", key: profiles[0].key, baseUrl: "http://127.0.0.1:1234/", label: "새 이름" });
  assert.deepEqual(updated[0], { ...profiles[0], baseUrl: "http://127.0.0.1:1234/v1", label: "새 이름" });
  assert.equal(updated[1], profiles[1]);
  assert.throws(() => changeLocalModels(profiles, { action: "update", key: profiles[0].key, model: "two" }), /이미/);
  assert.throws(() => changeLocalModels(profiles, { action: "update", key: "missing", model: "one" }), /찾지/);
  assert.equal(profiles[0].baseUrl, "http://localhost:11434/v1");
  assert.equal(profiles[0].model, "one");
});

test("model discovery normalizes local endpoints and filters duplicate or invalid model IDs", async () => {
  const models = await listLocalModels("http://localhost:1234/", async (url, options) => {
    assert.equal(url, "http://localhost:1234/v1/models");
    assert.equal(options.method, "GET");
    assert.equal(options.redirect, "error");
    assert.equal(options.signal.aborted, false);
    return Response.json({ data: [{ id: "one" }, { id: " one " }, { id: "two" }, { id: "" }, { id: "bad\nmodel" }, { id: 7 }, {}, null] });
  });
  assert.deepEqual(models, ["one", "two"]);
  assert.deepEqual(await listLocalModels("http://127.0.0.1/v1", async () => Response.json({ data: [] })), []);
  await assert.rejects(listLocalModels("http://example.org/v1", () => assert.fail("remote request")), /루프백/);
});

test("model discovery reports unavailable servers and malformed or oversized responses", async () => {
  const baseUrl = "http://localhost:1234/v1";
  await assert.rejects(listLocalModels(baseUrl, async () => new Response("missing", { status: 404 })), /HTTP 404/);
  await assert.rejects(listLocalModels(baseUrl, async () => { throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } }); }), /주소와 포트/);
  await assert.rejects(listLocalModels(baseUrl, async () => new Response(null)), /빈 응답/);
  await assert.rejects(listLocalModels(baseUrl, async () => new Response("invalid")), /JSON/);
  await assert.rejects(listLocalModels(baseUrl, async () => Response.json({ models: [] })), /data/);
  await assert.rejects(listLocalModels(baseUrl, async () => new Response("x".repeat(1024 * 1024 + 1))), /너무 큽니다/);
});

test("model discovery aborts a connection that exceeds its timeout", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = listLocalModels("http://localhost:1234/v1", (_url, { signal }) =>
    new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason))));
  const rejection = assert.rejects(pending, /연결 시간이 초과/);
  t.mock.timers.tick(8000);
  await rejection;
});

test("local participants can join a room, answer separate mentions and survive reopening", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "codepet-local-chat-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(options.method, "POST");
    assert.equal(options.redirect, "error");
    const body = JSON.parse(options.body);
    calls.push({ url: new URL(url).pathname, origin: new URL(url).origin, model: body.model, messages: body.messages });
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
  const originalKey = profiles[0].key;
  const pinned = await invoke("agent:configure", { sessionId, agentId: ids[0], patch: { model: "one" } });
  assert.ok(pinned.ok, pinned.error);
  profiles = changeLocalModels(profiles, { action: "update", key: originalKey, baseUrl: "http://127.0.0.1:1234", model: "one-updated" });
  assert.equal(profiles[0].key, originalKey);
  feature.refreshAgents();
  const current = (await invoke("state")).session.agents.find(agent => agent.id === ids[0]);
  assert.equal(current.model, "one-updated");
  assert.equal(current.available, true);
  const updatedSend = await invoke("send", { sessionId, text: "@" + ids[0] + " 주소 수정 뒤 이어서" });
  assert.ok(updatedSend.ok, updatedSend.error);
  for (let n = 0; n < 200; n++) {
    const { session } = await invoke("state");
    if (session.messages.some(message => message.author === ids[0] && message.text === "답변 one-updated")) break;
    if (n === 199) assert.fail("주소 수정 후 기존 참가자의 답변 미수신");
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(calls[2].origin, "http://127.0.0.1:1234");
  assert.equal(calls[2].model, "one-updated");
  assert.ok(calls[2].messages.some(message => message.content.includes("답변 one")));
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
