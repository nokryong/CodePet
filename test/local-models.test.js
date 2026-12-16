const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const capabilities = require("../src/providers/provider-capabilities");
const {
  API_PRESETS,
  apiKeyCredentialTarget,
  changeLocalModels,
  deleteApiModelKey,
  inferPreset,
  listLocalModels,
  localModelRecord,
  readApiModelKey,
  runLocalModel,
  saveApiModelKey,
} = require("../src/chat/local-models");

test("manual and multi-model registration persist each character and support old ID lists", () => {
  const baseUrl = "http://localhost:11434/v1";
  const one = changeLocalModels([], { action: "add", baseUrl, model: "first", character: "pepper" });
  const all = changeLocalModels(one, { action: "addMany", baseUrl, models: [
    { model: "first", character: "claude" }, { model: "second", character: "songyi" },
    "legacy", { model: "third", character: "deepseek" },
  ] });
  assert.deepEqual(all.map(m => m.character), ["pepper", "songyi", undefined, "deepseek"]);
  const update = { action: "update", key: one[0].key };
  assert.equal(changeLocalModels(all, { ...update, label: "renamed" })[0].character, "pepper");
  assert.equal(changeLocalModels(all, { ...update, character: "nokryong" })[0].character, "nokryong");
  assert.equal(changeLocalModels(all, { ...update, character: "" })[0].character, undefined);
  assert.throws(() => changeLocalModels(all, { ...update, character: "invalid" }));
  assert.throws(() => changeLocalModels([], { action: "addMany", baseUrl, models: [{ model: "bad", character: "../bad" }] }));
});

function sseResponse(events) {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      for (const event of events) {
        const line = typeof event === "string" ? event : `data: ${JSON.stringify(event)}\n\n`;
        controller.enqueue(encoder.encode(line));
      }
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

test("local and HTTPS remote API registrations have stable keys and reject plaintext remote HTTP", () => {
  const first = { action: "add", baseUrl: "http://localhost:11434/v1/", model: "family:a" };
  const profiles = changeLocalModels(changeLocalModels([], first), { ...first, model: "family:b" });
  assert.equal(new Set(profiles.map(p => p.key)).size, 2);
  assert.equal(profiles[0].baseUrl, "http://localhost:11434/v1");
  assert.equal(profiles[0].kind, "local");
  assert.equal(profiles[0].preset, "local");
  assert.throws(() => changeLocalModels(profiles, first), /이미/);
  assert.throws(() => changeLocalModels(profiles, { ...first, baseUrl: "http://localhost:11434" }), /이미/);
  assert.throws(() => changeLocalModels([], { ...first, baseUrl: "http://example.org/v1" }), /HTTPS/);
  assert.deepEqual(changeLocalModels(profiles, { action: "remove", key: profiles[0].key }), [profiles[1]]);

  const deepseek = changeLocalModels([], {
    action: "add",
    baseUrl: "https://api.deepseek.com",
    model: "deepseek-chat",
    hasApiKey: true,
  });
  assert.equal(deepseek[0].baseUrl, "https://api.deepseek.com/v1");
  assert.equal(deepseek[0].kind, "api");
  assert.equal(deepseek[0].preset, "deepseek");
  assert.equal(deepseek[0].hasApiKey, true);
  assert.equal(deepseek[0].apiKey, undefined);

  const exaone = changeLocalModels([], {
    action: "add",
    baseUrl: "https://api.exaone.ai/v1/",
    model: "k-exaone",
    preset: "exaone",
    hasApiKey: true,
  });
  assert.equal(exaone[0].baseUrl, "https://api.exaone.ai/v1");
  assert.equal(exaone[0].kind, "api");
  assert.equal(exaone[0].preset, "exaone");
  assert.equal(localModelRecord(exaone[0]).permissions["workspace-write"].enforcement, "tool-policy");
  assert.ok(API_PRESETS.some(p => p.id === "deepseek"));
  assert.ok(API_PRESETS.some(p => p.id === "exaone"));
});

test("named services use official endpoints and IDs, never substring matches", () => {
  const byId = Object.fromEntries(API_PRESETS.map(p => [p.id, p]));
  assert.deepEqual(byId.exaone.suggestedModels, ["k-exaone"]);
  assert.deepEqual(byId.deepseek.suggestedModels, ["deepseek-flash", "deepseek-v4-pro"]);
  for (const [id, url] of Object.entries({
    exaone: "https://api.exaone.ai/v1", deepseek: "https://api.deepseek.com/v1",
    openrouter: "https://openrouter.ai/api/v1", custom: "https://api.openai.com/v1",
    responses: "https://api.openai.com/v1", anthropic: "https://api.anthropic.com/v1",
    gemini: "https://generativelanguage.googleapis.com/v1beta", local: "http://localhost:11434/v1",
  })) assert.equal(byId[id].baseUrl, url);
  assert.equal(inferPreset(byId.exaone.baseUrl), "exaone");
  for (const host of ["api.friendli.ai", "api.exaone.ai.example.com", "mydeepseek.example", "openrouter.ai.example"]) {
    assert.equal(inferPreset("https://" + host), "custom");
  }
});

test("old EXAONE profiles cannot fetch, save or run against Friendli, even with a stored key", async () => {
  const profile = { key: "old", preset: "exaone", baseUrl: "https://api.friendli.ai/serverless/v1", model: "old", hasApiKey: true };
  let calls = 0;
  const forbidden = () => { calls++; throw new Error("unexpected access"); };
  await assert.rejects(listLocalModels(profile.baseUrl, { ...profile, apiKey: "test", fetchImpl: forbidden }), /프리셋/);
  for (const action of ["add", "addMany", "update"]) {
    assert.throws(() => changeLocalModels([profile], { ...profile, action, models: ["other"] }), /프리셋/);
  }
  const run = await runLocalModel(profile, [], [], { getApiKey: forbidden, fetchImpl: forbidden }).promise;
  assert.equal(run.ok, false);
  assert.match(run.error, /프리셋/);
  assert.equal(calls, 0);
  const [fixed] = changeLocalModels([profile], { action: "update", key: profile.key, baseUrl: "https://api.exaone.ai/v1", model: "k-exaone" });
  assert.equal(fixed.key, profile.key);
  assert.equal(profile.baseUrl, "https://api.friendli.ai/serverless/v1");
});

test("settings IPC isolates stored credentials when repairing an old EXAONE connection", async () => {
  const source = await fs.readFile(path.join(__dirname, "../src/main.js"), "utf8");
  const start = source.indexOf('  ipcMain.handle("settings:local-model"');
  const end = source.indexOf('  ipcMain.handle("settings:save"', start);
  const old = { key: "existing", preset: "exaone", baseUrl: "https://api.friendli.ai/serverless/v1", model: "old", hasApiKey: true };
  let handler, reads = 0, writes = [], saved;
  require("node:vm").runInNewContext(source.slice(start, end), {
    ...require("../src/chat/local-models"),
    ipcMain: { handle(_name, fn) { handler = fn; } }, uiText: s => s,
    readSettings: () => ({ localModels: [old] }), writeSettings: next => saved = next.localModels,
    readApiModelKey: async () => { reads++; return "old"; },
    saveApiModelKey: async (key, value, _store, base) => writes.push([key, value, base]),
    chatFeature: { refreshAgents() {} },
  });
  const fix = { ...old, baseUrl: "https://api.exaone.ai/v1", model: "k-exaone" };
  for (const [action, profile] of [["list", old], ["list", fix], ["update", fix], ["update", { ...old, preset: "custom" }]]) {
    assert.equal((await handler(null, { ...profile, action })).ok, false);
  }
  assert.equal(reads, 0);
  assert.deepEqual(writes, []);
  assert.equal(saved, undefined);
  assert.equal((await handler(null, { ...fix, action: "update", apiKey: "new" })).ok, true);
  assert.deepEqual(writes, [[old.key, "new", fix.baseUrl]]);
  assert.equal(saved[0].model, "k-exaone");
  assert.equal(saved[0].apiKey, undefined);
});

test("EXAONE checks the documented chat endpoint and rejects empty keys, unrelated catalogs and errors", async () => {
  const url = "https://api.exaone.ai/v1";
  const opts = { preset: "exaone", apiKey: "test" };
  await assert.rejects(listLocalModels(url, { preset: "exaone", fetchImpl: assert.fail }), /키를 입력/);
  const ids = await listLocalModels(url, { ...opts, fetchImpl: async (endpoint, init) => {
    assert.equal(endpoint, url + "/chat/completions");
    assert.equal(init.method, "POST");
    assert.equal(init.headers.Authorization, "Bearer test");
    assert.equal(init.redirect, "error");
    assert.deepEqual(JSON.parse(init.body), { model: "k-exaone", stream: false, max_tokens: 1,
      reasoning_effort: "low", messages: [{ role: "user", content: "Hi" }] });
    return Response.json({ model: "k-exaone", choices: [{ finish_reason: "length", message: { role: "assistant", content: "" } }] });
  } });
  assert.deepEqual(ids, ["k-exaone"]);
  for (const response of [Response.json({ data: [{ id: "glm" }] }), Response.json({ error: { message: "oops" } }), new Response(null, { status: 401 })]) {
    await assert.rejects(listLocalModels(url, { ...opts, fetchImpl: async () => response }), /API/);
  }
});

test("OpenRouter verifies the key before browsing public text models without credentials", async () => {
  const base = "https://openrouter.ai/api/v1";
  const calls = [];
  const opts = { preset: "openrouter", apiKey: "test" };
  for (const response of [new Response(null, { status: 403 }), Response.json({ data: [] })]) {
    await assert.rejects(listLocalModels(base, { ...opts, fetchImpl: async url => { calls.push(url); return response; } }));
  }
  const models = await listLocalModels(base, { ...opts, fetchImpl: async (url, init) => {
    calls.push(url);
    if (url === base + "/key") {
      assert.equal(init.headers.Authorization, "Bearer test");
      return Response.json({ data: { label: "test key" } });
    }
    assert.equal(init.headers.Authorization, undefined);
    return Response.json({ data: [{ id: "text" }, { id: "music", architecture: { output_modalities: ["audio"] } }] });
  } });
  assert.deepEqual(calls, ["/key", "/key", "/key", "/models"].map(path => base + path));
  assert.deepEqual(models, ["text"]);
});

test("Gemini and Claude follow same-origin paginated catalogs and Gemini skips embeddings", async () => {
  for (const preset of ["gemini", "anthropic"]) {
    const base = API_PRESETS.find(p => p.id === preset).baseUrl;
    const gemini = preset === "gemini";
    const paths = [];
    const models = await listLocalModels(base, { apiKey: "test", preset, fetchImpl: async (url, init) => {
      paths.push(url);
      assert.equal(init.headers[gemini ? "x-goog-api-key" : "x-api-key"], "test");
      if (paths.length > 1) return Response.json(gemini ? { models: [{ name: "models/b" }] } : { data: [{ id: "b" }] });
      return Response.json(gemini ? { models: [{ name: "models/a", supportedGenerationMethods: ["generateContent"] },
        { name: "models/embed", supportedGenerationMethods: ["embedContent"] }], nextPageToken: "a/b" }
        : { data: [{ id: "a" }], has_more: true, last_id: "a/b" });
    } });
    assert.deepEqual(paths, [base + "/models", base + "/models?" + (gemini ? "pageToken" : "after_id") + "=a%2Fb"]);
    assert.deepEqual(models, ["a", "b"]);
  }
});

test("API keys are stored only in credential store and never leak into profile objects", async () => {
  const vault = new Map();
  const fakeStore = {
    async writeCredential(target, value) { vault.set(target, JSON.stringify(value)); },
    async readCredential(target) {
      if (!vault.has(target)) throw new Error("missing");
      return vault.get(target);
    },
    async deleteCredential(target) { vault.delete(target); },
  };
  const key = "profile-deepseek-1";
  assert.equal(apiKeyCredentialTarget(key), "code-pet/api-model/profile-deepseek-1");
  assert.equal(await saveApiModelKey(key, " sk-live-secret-123 ", fakeStore), true);
  assert.equal(await readApiModelKey(key, fakeStore), "sk-live-secret-123");
  await deleteApiModelKey(key, fakeStore);
  assert.equal(await readApiModelKey(key, fakeStore), "");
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
  assert.deepEqual(updated[0], { ...profiles[0], baseUrl: "http://127.0.0.1:1234/v1", label: "새 이름", kind: "local", preset: "local" });
  assert.equal(updated[1], profiles[1]);
  assert.throws(() => changeLocalModels(profiles, { action: "update", key: profiles[0].key, model: "two" }), /이미/);
  assert.throws(() => changeLocalModels(profiles, { action: "update", key: "missing", model: "one" }), /찾지/);
  assert.equal(profiles[0].baseUrl, "http://localhost:11434/v1");
  assert.equal(profiles[0].model, "one");
});

test("model discovery supports local and HTTPS API endpoints with Bearer authentication", async () => {
  const models = await listLocalModels("http://localhost:1234/", async (url, options) => {
    assert.equal(url, "http://localhost:1234/v1/models");
    assert.equal(options.method, "GET");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.Authorization, undefined);
    return Response.json({ data: [{ id: "one" }, { id: " one " }, { id: "two" }, { id: "" }, { id: "bad\nmodel" }, { id: 7 }, {}, null] });
  });
  assert.deepEqual(models, ["one", "two"]);

  const remoteModels = await listLocalModels("https://api.deepseek.com", {
    apiKey: "sk-test-token",
    fetchImpl: async (url, options) => {
      assert.equal(url, "https://api.deepseek.com/v1/models");
      assert.equal(options.headers.Authorization, "Bearer sk-test-token");
      return Response.json({ data: [{ id: "deepseek-chat" }, { id: "deepseek-reasoner" }] });
    },
  });
  assert.deepEqual(remoteModels, ["deepseek-chat", "deepseek-reasoner"]);

  await assert.rejects(
    listLocalModels("https://api.deepseek.com/v1", {
      apiKey: "bad-key",
      fetchImpl: async () => new Response("unauthorized", { status: 401 }),
    }),
    /API 키 인증/
  );
  await assert.rejects(listLocalModels("http://example.org/v1", () => assert.fail("plaintext remote request")), /HTTPS/);
});

test("model discovery reports unavailable servers and malformed or oversized responses", async () => {
  const baseUrl = "http://localhost:1234/v1";
  await assert.rejects(listLocalModels(baseUrl, async () => new Response("missing", { status: 404 })), /HTTP 404/);
  await assert.rejects(listLocalModels(baseUrl, async () => { throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } }); }), /주소와 포트/);
  await assert.rejects(listLocalModels(baseUrl, async () => new Response(null)), /빈 응답/);
  await assert.rejects(listLocalModels(baseUrl, async () => new Response("invalid")), /JSON/);
  await assert.rejects(listLocalModels(baseUrl, async () => Response.json({ models: [] })), /data/);
  await assert.rejects(listLocalModels(baseUrl, async () => new Response("x".repeat(2 * 1024 * 1024 + 1))), /너무 큽니다/);
});

test("model discovery aborts a connection that exceeds its timeout", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = listLocalModels("http://localhost:1234/v1", (_url, { signal }) =>
    new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason))));
  const rejection = assert.rejects(pending, /연결 시간이 초과/);
  t.mock.timers.tick(10000);
  await rejection;
});

test("runLocalModel streams SSE deltas, reasoning steps, and approved workspace tool calls", async (t) => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "codepet-api-stream-"));
  t.after(() => fs.rm(workspace, { recursive: true, force: true }));
  await fs.writeFile(path.join(workspace, "hello.txt"), "before\n", "utf8");

  const requests = [];
  const events = [];
  const approvals = [];
  const fetchImpl = async (url, options) => {
    assert.equal(url, "https://api.deepseek.com/v1/chat/completions");
    assert.equal(options.headers.Authorization, "Bearer sk-deepseek-demo");
    const body = JSON.parse(options.body);
    requests.push(body);
    if (requests.length === 1) {
      assert.equal(body.stream, true);
      assert.ok(body.tools.some(tool => tool.function.name === "edit_file"));
      return sseResponse([
        { choices: [{ delta: { reasoning_content: "checking file first" } }] },
        {
          choices: [{
            delta: {
              tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "edit_file", arguments: "{\"path\":\"hello.txt\"," } }],
            },
          }],
        },
        {
          choices: [{
            delta: {
              tool_calls: [{ index: 0, function: { arguments: "\"target\":\"before\",\"replacement\":\"after\"}" } }],
            },
          }],
        },
        "data: [DONE]\n\n",
      ]);
    }
    // Verify reasoning_content and tool output are preserved for multi-round tool calls.
    const assistantMsg = body.messages.find(m => m.role === "assistant");
    assert.equal(assistantMsg.reasoning_content, "checking file first");
    const toolMsg = body.messages.find(m => m.role === "tool");
    assert.equal(toolMsg.tool_call_id, "call_1");
    assert.equal(JSON.parse(toolMsg.content).ok, true);
    return sseResponse([
      { choices: [{ delta: { content: "수정 " } }] },
      { choices: [{ delta: { content: "완료했어요." } }] },
      "data: [DONE]\n\n",
    ]);
  };

  const run = runLocalModel(
    { baseUrl: "https://api.deepseek.com/v1", model: "deepseek-reasoner" },
    [{ role: "user", content: "hello.txt를 after로 바꿔줘" }],
    [],
    {
      apiKey: "sk-deepseek-demo",
      permissionMode: "workspace-write",
      workspace,
      autoApprove: false,
      emitEvent: (event) => events.push(event),
      onCommandApproval: async (approval) => {
        approvals.push(approval);
        return true;
      },
      fetchImpl,
    }
  );

  const result = await run.promise;
  assert.equal(result.ok, true);
  assert.equal(result.text, "수정 완료했어요.");
  assert.equal(result.sideEffectsPossible, true);
  assert.equal(approvals.length, 1);
  assert.equal(await fs.readFile(path.join(workspace, "hello.txt"), "utf8"), "after\n");
  assert.deepEqual(events.filter(e => e.kind === "delta").map(e => e.text), ["수정 ", "완료했어요."]);
  assert.ok(events.some(e => e.kind === "step" && e.step.type === "think" && e.step.status === "done"));
  assert.ok(events.some(e => e.kind === "step" && e.step.type === "edit" && e.step.status === "done"));
});

test("runLocalModel falls back to chat mode when server rejects tool definitions with HTTP 400", async () => {
  let attempts = 0;
  const events = [];
  const run = runLocalModel(
    { baseUrl: "https://api.exaone.ai/v1", model: "k-exaone", preset: "exaone" },
    [{ role: "user", content: "안녕" }],
    [],
    {
      apiKey: "fl-secret",
      permissionMode: "workspace-read",
      workspace: os.tmpdir(),
      emitEvent: (event) => events.push(event),
      fetchImpl: async (_url, options) => {
        attempts += 1;
        const body = JSON.parse(options.body);
        if (attempts === 1) {
          assert.ok(Array.isArray(body.tools));
          return new Response("tools are not supported for this model", { status: 400 });
        }
        assert.equal(body.tools, undefined);
        return Response.json({ choices: [{ message: { content: "도구 없이 답했어요." } }] });
      },
    }
  );
  const result = await run.promise;
  assert.equal(attempts, 2);
  assert.equal(result.ok, true);
  assert.equal(result.text, "도구 없이 답했어요.");
  assert.ok(events.some(e => e.kind === "status" && /대화 모드/.test(e.label)));
});

test("local and API participants can join a room, answer separate mentions with stored keys, and survive reopening", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "codepet-local-chat-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(options.method, "POST");
    assert.equal(options.redirect, "error");
    const body = JSON.parse(options.body);
    calls.push({
      url: new URL(url).pathname,
      origin: new URL(url).origin,
      auth: options.headers.Authorization || null,
      model: body.model,
      messages: body.messages,
    });
    return Response.json({ choices: [{ message: { content: "답변 " + body.model + "\n[[CODEPET_EMOTE:검토완료]]" } }] });
  });
  let profiles = [];
  profiles = changeLocalModels(profiles, { action: "add", baseUrl: "http://127.0.0.1:11434/v1", model: "one" });
  profiles = changeLocalModels(profiles, { action: "add", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", hasApiKey: true });
  const keyMap = new Map([[profiles[1].key, "sk-stored-key"]]);
  profiles = changeLocalModels(profiles, { action: "character", key: profiles[1].key, character: "deepseek" });
  assert.equal(profiles[1].hasApiKey, true);
  assert.throws(() => changeLocalModels(profiles, { action: "character", key: profiles[1].key, character: "grok" }));

  t.mock.method(capabilities, "createCapabilityService", () => ({ defs: [], getRecord: () => null, discover: async () => [] }));
  const modulePath = require.resolve("../src/chat/chat-ipc");
  delete require.cache[modulePath];
  const { createChatFeature } = require(modulePath);
  t.after(() => { delete require.cache[modulePath]; });
  const handlers = new Map();
  const options = {
    storeRoot: root,
    getLocalModels: () => profiles,
    getApiModelKey: async (key) => keyMap.get(key) || "",
    electron: {
      ipcMain: { handle: (channel, fn) => handlers.set(channel, fn), on() {} },
      BrowserWindow: class {},
      dialog: {},
      shell: {},
    },
  };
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
  assert.ok((await invoke("agent:configure", { sessionId, agentId: ids[0], patch: { character: "exaone" } })).ok);
  await feature.shutdown();
  feature = createChatFeature(options);
  feature.registerIpcHandlers();
  const reopened = (await invoke("state")).session.agents;
  assert.deepEqual(ids.map(id => reopened.find(agent => agent.id === id).character), ["exaone", "deepseek"]);
  profiles = changeLocalModels(profiles, { action: "character", key: profiles[1].key, character: "nokryong" });
  feature.refreshAgents();
  assert.equal((await invoke("state")).session.agents.find(agent => agent.id === ids[1]).character, "nokryong");
  for (const [i, id] of ids.entries()) {
    const sent = await invoke("send", { sessionId, text: "@" + id + " 안녕" });
    assert.ok(sent.ok, sent.error);
    for (let n = 0; n < 200; n++) {
      const { session } = await invoke("state");
      const answer = session.messages.find(m => m.author === id && m.text === "답변 " + profiles[i].model);
      if (answer) {
        const character = ["exaone", "nokryong"][i];
        assert.equal(answer.agentMeta.character, character);
        assert.equal(answer.emoticons[0].folder, character);
        assert.equal(answer.contentParts.at(-1).folder, character);
        break;
      }
      if (n === 199) assert.fail("모델 답변 미수신: " + JSON.stringify(session.messages.at(-1)));
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  }
  assert.deepEqual(calls.map(c => c.model), ["one", "deepseek-chat"]);
  assert.equal(calls[0].auth, null);
  assert.equal(calls[1].auth, "Bearer sk-stored-key");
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
  const removedAgent = session.agents.find(a => a.id === ids[0]);
  assert.ok(!removedAgent || removedAgent.available === false);
  assert.equal((await invoke("agent:remove", { sessionId, agentId: ids[0] })).ok, true);
});

test("stopping a model response aborts the request", async () => {
  const run = runLocalModel({ baseUrl: "http://127.0.0.1/v1", model: "fixture" }, [{ role: "user", content: "hello" }], [],
    (_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason))));
  run.cancel();
  assert.equal((await run.promise).cancelled, true);
});
