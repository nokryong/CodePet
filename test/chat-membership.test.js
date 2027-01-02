const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ChatStore } = require("../src/chat/chat-store");
const capabilities = require("../src/providers/provider-capabilities");
const { ChatRoom } = require("../src/chat/chat-room");

function fixture(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-members-"));
  const store = new ChatStore({ root }).init();
  const defs = ["claude", "codex", "agy"].map(id => ({
    id, name: id, status: "cli", commandPath: "fixture", catalogStatus: "ready", authStatus: "authenticated",
    aliases: [id], models: ["fixture"], modelOptions: [{ id: "fixture" }],
  }));
  const defaults = { claude: { mention: "클" }, codex: { mention: "짚" } };
  const local = ["api", "local"].map(kind => ({ key: kind, label: "엑사원", model: "model", kind }));
  const settings = { main: "codex" };
  t.mock.method(capabilities, "createCapabilityService", () => ({
    defs, getRecord: id => defs.find(record => record.id === id), discover: async () => defs,
  }));
  const modulePath = require.resolve("../src/chat/chat-ipc");
  delete require.cache[modulePath];
  const { createChatFeature } = require(modulePath);
  const handlers = new Map();
  const feature = createChatFeature({ store, ...options, getGeneralSettings: () => settings, getMainAgent: () => settings.main, getAdditionalAgents: () => settings.additional, getDefaultIdentities: () => defaults,
    getLocalModels: () => local, electron: { ipcMain: { handle: (key, fn) => handlers.set(key, fn), on() {} },
      BrowserWindow: class {}, WebContentsView: options.testView, dialog: {}, shell: {} } });
  t.after(async () => {
    await feature.shutdown();
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
    delete require.cache[modulePath];
  });
  feature.registerIpcHandlers();
  const invoke = (method, input, win) => handlers.get("chat:" + method)(win ? { sender: win.webContents, senderFrame: win.webContents.mainFrame } : {}, input);
  return { store, invoke, defs, settings, defaults, feature };
}

test("CLI tool approval follows the current default until overridden, even across forks and read-only mode", async t => {
  const { invoke, store, settings, feature } = fixture(t);
  const { id: projectId } = store.createProject(store.root);
  settings.defaultPermissionMode = "workspace-write";
  settings.defaultToolAutoApprove = true;
  const { activeSessionId: sessionId, session } = await invoke("sessions:create", { projectId });
  const choose = (agentId, patch) => invoke("agent:configure", { sessionId, agentId, patch });
  const view = async id => (await invoke("sessions:select", { sessionId: id })).session.agents
    .map(a => [a.id, a.toolApprovalChoice, a.toolApproval]);
  assert.equal(session.agents[0].toolApproval, "auto");
  assert.equal((await choose("codex", { toolApproval: "full" })).ok, false);
  assert.equal((await choose("codex", { toolApproval: "full", autoApprove: false, confirmToolApproval: "full" })).ok, false);
  assert.equal((await choose("codex", { toolApproval: "unknown" })).ok, false);
  assert.equal((await choose("codex", { autoApprove: false })).ok, true);
  await invoke("agent:add", { sessionId, providerId: "claude", profileKey: "" });
  await invoke("agent:add", { sessionId, providerId: "agy", profileKey: "" });
  await invoke("agent:add", { sessionId, providerId: "local", profileKey: "api" });
  assert.equal((await choose("local-1", { toolApproval: "full", confirmToolApproval: "full" })).ok, false);
  assert.equal((await choose("agy", { toolApproval: "auto" })).ok, true);
  settings.defaultToolApproval = "full";
  feature.refreshAgents();
  const expected = [["claude", "default", "full"], ["codex", "manual", "manual"], ["agy", "auto", "auto"], ["local-1", undefined, undefined]];
  assert.deepEqual(await view(sessionId), expected);
  assert.equal((await choose("codex", { toolApproval: "default" })).ok, false);
  assert.equal((await choose("codex", { toolApproval: "default", confirmToolApproval: "full" })).ok, true);
  assert.equal((await choose("agy", { toolApproval: "full", confirmToolApproval: "full" })).ok, true);
  assert.equal(store.readMeta(sessionId).agents.agy.confirmToolApproval, undefined);
  const fork = (await invoke("sessions:fork", { sessionId })).activeSessionId;
  settings.defaultToolApproval = "manual";
  feature.refreshAgents();
  for (const id of [fork, sessionId]) {
    assert.deepEqual((await view(id)).slice(0, 3), [["claude", "default", "manual"], ["codex", "default", "manual"], ["agy", "full", "full"]]);
  }
  for (const mode of ["workspace-read", "chat"]) {
    await invoke("permission:set", { sessionId, mode });
    assert.equal((await choose("codex", { toolApproval: "full", confirmToolApproval: "full" })).ok, false);
    assert.ok((await view(sessionId)).slice(0, 3).every(a => a[2] === "manual"));
  }
  assert.equal((await choose("agy", { autoApprove: false })).ok, true);
  await invoke("permission:set", { sessionId, mode: "workspace-write" });
  assert.equal((await view(sessionId))[2][2], "manual");
});

test("legacy rooms stay at their saved permission and a later workspace choice resolves the default", async t => {
  const { invoke, store, settings } = fixture(t);
  const { id: projectId } = store.createProject(store.root);
  settings.defaultPermissionMode = "workspace-write";
  settings.defaultToolApproval = "full";
  const old = store.createSession({ projectId, permissionMode: "workspace-write", mainAgentId: "codex",
    agents: { codex: {}, claude: { autoApprove: true }, agy: { autoApprove: false } } });
  const selected = await invoke("sessions:select", { sessionId: old.id });
  assert.deepEqual(Object.fromEntries(selected.session.agents.map(a => [a.id, a.toolApproval])), { codex: "manual", claude: "auto", agy: "manual" });
  const { activeSessionId: sessionId, session } = await invoke("sessions:create");
  assert.equal(session.agents[0].toolApproval, "manual");
  await invoke("sessions:set-project", { sessionId, projectId });
  assert.equal((await invoke("sessions:select", { sessionId })).session.agents[0].toolApproval, "full");
});

test("a writable auto-approved thread prepares the Codex sandbox before starting the CLI", async t => {
  const calls = [];
  const runner = require("../src/chat/chat-agent-runner");
  t.mock.method(runner, "runAgentProcess", input => {
    calls.push({ stage: "run", autoApprove: input.autoApprove, sandbox: input.argv[input.argv.indexOf("--sandbox") + 1] });
    return { promise: Promise.resolve({ ok: true, text: "finished" }), cancel() {} };
  });
  const { invoke, settings, store, defs } = fixture(t, {
    codexRuntime: {
      async prepareSandbox({ cwd, permissionMode }) { calls.push({ stage: "prepare", cwd, permissionMode }); },
      prepare() { return { home: store.root, env: {}, argv: [], finish() {} }; },
    },
  });
  defs.find(record => record.id === "codex").permissions = { "workspace-write": { supported: true } };
  const { id: projectId } = store.createProject(store.root);
  settings.defaultPermissionMode = "workspace-write";
  settings.defaultToolAutoApprove = true;
  const { activeSessionId: sessionId } = await invoke("sessions:create", { projectId });
  assert.equal((await invoke("send", { sessionId, text: "check" })).ok, true);
  for (let i = 0; i < 100 && calls.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(calls, [
    { stage: "prepare", cwd: store.root, permissionMode: "workspace-write" },
    { stage: "run", autoApprove: true, sandbox: "workspace-write" },
  ]);
});

test("new threads use one default CLI, membership and main changes stay with the thread and its forks", async t => {
  const { invoke, store, settings, defs, feature } = fixture(t);
  defs[2].authStatus = "unauthenticated";
  const { activeSessionId: sessionId, session } = await invoke("state");
  assert.deepEqual(session.agents.map(a => [a.id, a.isMain]), [["codex", true]]);
  const add = (providerId, profileKey = "") => invoke("agent:add", { sessionId, providerId, profileKey });
  const patch = (agentId, patch) => invoke("agent:configure", { sessionId, agentId, patch });
  const remove = agentId => invoke("agent:remove", { sessionId, agentId });
  assert.deepEqual((await invoke("accounts:list")).accounts.map(a => [a.providerId, a.kind]),
    [["claude", "cli"], ["codex", "cli"], ["local", "api"], ["local", "local"]]);
  assert.equal((await add("agy")).ok, false);
  assert.equal((await add("codex")).ok, false);
  assert.equal((await patch("claude", { enabled: true })).ok, false);
  assert.equal((await patch("codex", { mention: "클" })).ok, false);
  assert.equal((await add("claude")).ok, true);
  assert.equal((await add("local", "api")).ok, true);
  const joined = await add("local", "local");
  assert.deepEqual(joined.session.agents.filter(a => a.providerId === "local").map(a => a.mention), ["엑사원", "엑사원-2"]);
  assert.equal((await patch("local-1", { isMain: true })).ok, false);
  assert.equal((await remove("codex")).ok, false);
  assert.equal((await patch("claude", { isMain: true })).ok, true);
  assert.equal((await remove("codex")).ok, true);
  defs[2].authStatus = "authenticated";
  feature.refreshAgents();
  const fork = await invoke("sessions:fork", { sessionId });
  assert.deepEqual(fork.session.agents.map(a => a.id), ["claude", "local-1", "local-2"]);
  assert.equal(fork.session.meta.mainAgentId, "claude");
  assert.equal((await add("codex")).ok, true);
  assert.equal(store.readMeta(fork.session.meta.id).agents.codex, undefined);
  settings.main = "agy";
  const next = await invoke("sessions:create");
  assert.deepEqual(next.session.agents.map(a => a.id), ["agy"]);
  const original = await invoke("sessions:select", { sessionId });
  assert.equal(original.session.agents.find(a => a.isMain).id, "claude");
  assert.equal(original.session.agents.length, 4);
});

test("additional default CLIs join new threads once without changing main, forks or existing rosters", async t => {
  const { invoke, store, settings, defs, defaults, feature } = fixture(t);
  settings.additional = ["claude", "codex", "agy", "claude", "local-1", "__proto__"];
  defs[2].authStatus = "unauthenticated";
  const first = await invoke("sessions:create");
  assert.deepEqual(first.session.agents.map(a => [a.id, a.isMain]), [["claude", false], ["codex", true]]);
  assert.deepEqual(store.readMeta(first.activeSessionId).agents, { codex: { toolApproval: "default" }, claude: { toolApproval: "default" } });
  defs[2].authStatus = "authenticated";
  defaults.claude = { hidden: true };
  feature.refreshAgents();
  const second = await invoke("sessions:create");
  assert.deepEqual(second.session.agents.map(a => [a.id, a.isMain]), [["codex", true], ["agy", false]]);
  settings.additional = [];
  const third = await invoke("sessions:create");
  assert.deepEqual(third.session.agents.map(a => a.id), ["codex"]);
  const fork = await invoke("sessions:fork", { sessionId: first.activeSessionId });
  assert.deepEqual(Object.keys(fork.session.meta.agents).sort(), ["claude", "codex"]);
  assert.equal(fork.session.meta.mainAgentId, "codex");
  assert.deepEqual(Object.keys(store.readMeta(first.activeSessionId).agents).sort(), ["claude", "codex"]);
});

test("empty new roster applies additional defaults once capability discovery becomes ready", async t => {
  const { invoke, settings, defs, feature } = fixture(t);
  settings.additional = ["claude", "agy"];
  for (const record of defs) record.authStatus = "unauthenticated";
  const initial = await invoke("sessions:create");
  assert.deepEqual(initial.session.agents, []);
  for (const record of defs) record.authStatus = "authenticated";
  await feature.loadModelCatalog(true);
  const loaded = await invoke("state");
  assert.deepEqual(loaded.session.agents.map(a => [a.id, a.isMain]), [["claude", false], ["codex", true], ["agy", false]]);
  settings.additional = [];
  assert.equal((await invoke("state")).session.agents.length, 3);
});

test("opening a legacy room preserves CLI settings, profiles, history and timestamp without enrolling future logins", async t => {
  const { store, invoke, defaults, feature } = fixture(t);
  defaults.agy = { hidden: true };
  const legacy = store.createSession({ agents: { claude: { enabled: false, name: "검토" },
    "local-1": { profileKey: "api", providerId: "local", name: "엑사원" } } });
  store.appendEvent(legacy.id, { kind: "message", message: { id: "m1", authorType: "user", author: "user", text: "history" } });
  const before = store.readMeta(legacy.id);
  const { session } = await invoke("state");
  assert.equal(session.messages[0].text, "history");
  assert.equal(session.agents.find(a => a.isMain).id, "codex");
  assert.equal(session.agents.find(a => a.id === "local-1").mention, "엑사원");
  assert.equal(store.readMeta(legacy.id).updatedAt, before.updatedAt);
  assert.deepEqual(session.meta.agents.claude, before.agents.claude);
  delete defaults.agy;
  feature.refreshAgents();
  assert.deepEqual((await invoke("state")).session.agents.map(a => a.id), ["claude", "codex", "local-1"]);
});

test("CLI choices follow login and visibility, including AGY's model probe, without changing existing rooms", async t => {
  const { invoke, feature, defs, defaults, settings } = fixture(t);
  defs[0].authStatus = "unknown";
  defs[1].authStatus = "unauthenticated";
  defs[2].authStatus = "unknown";
  const candidates = async () => (await feature.loadModelCatalog(true)).filter(p => p.mainEligible).map(p => p.id);
  assert.deepEqual(await candidates(), ["agy"]);
  const first = await invoke("state");
  assert.deepEqual(first.session.agents.map(a => a.id), ["agy"]);
  defaults.agy = { hidden: true };
  assert.deepEqual(await candidates(), []);
  assert.equal((await invoke("accounts:list")).accounts.some(a => a.kind === "cli"), false);
  const empty = await invoke("sessions:create");
  assert.deepEqual(empty.session.agents, []);
  defs[0].authStatus = defs[1].authStatus = "authenticated";
  settings.main = "codex";
  assert.deepEqual(await candidates(), ["claude", "codex"]);
  const loaded = await invoke("state");
  assert.deepEqual(loaded.session.agents.map(a => a.id), ["codex"]);
  delete defaults.agy;
  const restored = await invoke("sessions:select", { sessionId: first.activeSessionId });
  assert.deepEqual(restored.session.agents.map(a => a.id), ["agy"]);
});

test("a missing CLI or a named nonmember never redirects the message to a different participant", async () => {
  const calls = [];
  const agent = { id: "codex", aliases: ["codex"], isMain: true, available: true, enabled: true };
  const room = new ChatRoom({ agents: [agent], meta: { mainAgentId: "codex",
    excludedClis: [{ id: "claude", aliases: ["클"], available: false }] },
    runAgent({ agent }) { calls.push(agent.id); return { promise: Promise.resolve({ ok: true, text: "ok" }) }; } });
  room.sendUserMessage("@클 확인해");
  room.setAgents([{ id: "local-1", available: true, enabled: true, aliases: ["엑사원"] }]);
  room.sendUserMessage("안녕");
  await room.waitForIdle();
  assert.deepEqual(calls, []);
  room.sendUserMessage("@엑사원 확인해");
  await room.waitForIdle();
  assert.deepEqual(calls, ["local-1"]);
});

test("reusable CLI presets snapshot identity and independent model settings without changing account or permissions", async t => {
  let presets = {};
  const { invoke, store, defs, feature, defaults, settings } = fixture(t, { getAgentPresets: () => presets });
  const ids = ["10000000-0000-4000-8000-000000000001", "10000000-0000-4000-8000-000000000002"];
  const codex = defs.find(record => record.id === "codex");
  codex.models = ["quick-model", "review-model"];
  codex.modelOptions = [{ id: "quick-model", efforts: ["low"] }, { id: "review-model", efforts: ["high"] }];
  const fast = { providerId: "codex", name: "Quick", mention: "Quick", model: "quick-model",
    effort: "low", character: "agy", includeInGroup: true };
  const review = { providerId: "codex", name: "Review", mention: "Review", model: "review-model",
    effort: "high", character: "claude", includeInGroup: false };
  presets = feature.validateAgentPresets(presets, { [ids[0]]: { ...fast, profileKey: "other-account", toolApproval: "full" }, [ids[1]]: review }, defaults);
  assert.equal(presets[ids[0]].profileKey, undefined);
  assert.equal(presets[ids[0]].toolApproval, undefined);
  for (const mention of ["@all", "CoDeX", "클", "QUICK"]) {
    assert.throws(() => feature.validateAgentPresets(presets, { [ids[1]]: { ...review, mention } }, defaults));
  }
  assert.throws(() => feature.validateAgentPresets(presets, { [ids[1]]: { ...review, effort: "bogus" } }, defaults));
  assert.deepEqual((await invoke("accounts:list")).presets.map(p => p.id), ids);
  const { activeSessionId: sessionId } = await invoke("sessions:create");
  const add = (presetId, providerId = "codex", profileKey = "") => invoke("agent:add", { sessionId, providerId, profileKey, presetId });
  assert.equal((await add(ids[0], "claude")).ok, false);
  assert.equal((await add(ids[0], "codex", "other-account")).ok, false);
  const first = await add(ids[0]);
  assert.equal(first.ok, true, JSON.stringify(first));
  const second = await add(ids[1]);
  assert.equal(second.ok, true, JSON.stringify(second));
  const snapshot = second.session.agents.filter(a => a.presetId).map(a =>
    [a.id, a.mention, a.model, a.effort, a.character, a.includeInGroup, a.toolApproval]);
  assert.deepEqual(snapshot, [["codex-2", "Quick", "quick-model", "low", "agy", true, "manual"],
    ["codex-3", "Review", "review-model", "high", "claude", false, "manual"]]);
  assert.equal(store.readMeta(sessionId).agents["codex-2"].profileKey, undefined);
  assert.equal((await add(ids[0])).ok, false);
  assert.equal((await invoke("agent:configure", { sessionId, agentId: "codex-3", patch: { includeInGroup: "yes" } })).ok, false);
  assert.equal((await invoke("agent:configure", { sessionId, agentId: "codex-3", patch: { enabled: false } })).ok, true);
  assert.equal((await add(ids[1])).ok, false);
  // Changes to the library are not implicit updates to existing rooms.
  presets = feature.validateAgentPresets(presets, { [ids[0]]: { ...fast, name: "New Quick", mention: "new-quick" }, [ids[1]]: null }, defaults);
  const fork = (await invoke("sessions:fork", { sessionId })).session;
  assert.equal(fork.agents.find(a => a.id === "codex-2").mention, "Quick");
  assert.equal(fork.agents.find(a => a.id === "codex-3").enabled, false);
  const next = await invoke("sessions:create");
  assert.equal((await invoke("agent:add", { sessionId: next.activeSessionId, providerId: "codex", profileKey: "", presetId: ids[0] })).ok, true);
  assert.equal(store.readMeta(next.activeSessionId).agents["codex-2"].name, "New Quick");
  assert.equal((await invoke("agent:add", { sessionId: next.activeSessionId, providerId: "codex", profileKey: "", presetId: ids[1] })).ok, false);
});

test("desktop send builds separate model and effort CLI invocations for two presets, excluding paid review from group calls", async t => {
  const calls = [];
  const runner = require("../src/chat/chat-agent-runner");
  t.mock.method(runner, "runAgentProcess", input => {
    calls.push({ model: input.argv[input.argv.indexOf("--model") + 1],
      effort: input.argv.find(arg => arg.startsWith("model_reasoning_effort=")),
      sandbox: input.argv[input.argv.indexOf("--sandbox") + 1],
      autoApprove: input.autoApprove });
    return { promise: Promise.resolve({ ok: true, text: "finished" }), cancel() {} };
  });
  const ids = ["10000000-0000-4000-8000-000000000001", "10000000-0000-4000-8000-000000000002"];
  const presets = {
    [ids[0]]: { providerId: "codex", name: "Quick", mention: "quick", model: "quick-model", effort: "low", includeInGroup: true },
    [ids[1]]: { providerId: "codex", name: "Review", mention: "review", model: "review-model", effort: "high", includeInGroup: false },
  };
  const { invoke, store, defs, settings } = fixture(t, { getAgentPresets: () => presets,
    codexRuntime: { async prepareSandbox() {}, prepare() { return { home: store.root, env: {}, argv: [], finish() {} }; } } });
  defs.find(record => record.id === "codex").modelOptions = [{ id: "quick-model", efforts: ["low"] }, { id: "review-model", efforts: ["high"] }];
  defs.find(record => record.id === "codex").permissions = { "workspace-write": { supported: true } };
  const { id: projectId } = store.createProject(store.root);
  settings.defaultPermissionMode = "workspace-write";
  const { activeSessionId: sessionId } = await invoke("sessions:create", { projectId });
  for (const presetId of ids) assert.equal((await invoke("agent:add", { sessionId, providerId: "codex", profileKey: "", presetId })).ok, true);
  await invoke("agent:configure", { sessionId, agentId: "codex", patch: { includeInGroup: false } });
  async function send(text, expectedCount) {
    assert.equal((await invoke("send", { sessionId, text })).ok, true);
    for (let i = 0; i < 100 && store.readMessagesPage(sessionId).messages.filter(m => m.authorType === "agent").length < expectedCount; i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(calls.length, expectedCount, JSON.stringify(store.readMessagesPage(sessionId).messages));
  }
  await send("@all quick job", 1);
  await send("@review paid review", 2);
  assert.deepEqual(calls, [
    { model: "quick-model", effort: "model_reasoning_effort=low", sandbox: "workspace-write", autoApprove: false },
    { model: "review-model", effort: "model_reasoning_effort=high", sandbox: "workspace-write", autoApprove: false },
  ]);
});

test("preset defaults create separate participants and isolate current role text in real desktop send invocations", async t => {
  const calls = [];
  const runner = require("../src/chat/chat-agent-runner");
  t.mock.method(runner, "runAgentProcess", input => {
    calls.push({ prompt: input.prompt, model: input.argv[input.argv.indexOf("--model") + 1] });
    return { promise: Promise.resolve({ ok: true, text: "finished" }), cancel() {} };
  });
  const ids = ["10000000-0000-4000-8000-000000000001", "10000000-0000-4000-8000-000000000002"];
  let presets = {};
  const { invoke, store, defs, settings, feature, defaults } = fixture(t, { getAgentPresets: () => presets,
    codexRuntime: { async prepareSandbox() {}, prepare() { return { home: store.root, env: {}, argv: [], finish() {} }; } } });
  defs.find(record => record.id === "codex").modelOptions = [{ id: "fixture", efforts: ["high"] }];
  defs.find(record => record.id === "codex").permissions = { "workspace-write": { supported: true } };
  const base = { providerId: "codex", model: "fixture", effort: "high" };
  presets = feature.validateAgentPresets({}, {
    [ids[0]]: { ...base, name: "Developer", mention: "dev", roleInstructions: "DEV_ONLY_LINE\r\nDEV_SECOND" },
    [ids[1]]: { ...base, name: "Tester", mention: "tester", roleInstructions: "QA_ONLY_LINE" },
  }, defaults);
  assert.throws(() => feature.validateAgentPresets(presets, { [ids[0]]: { ...presets[ids[0]], roleInstructions: "x".repeat(8001) } }, defaults));
  assert.equal(presets[ids[0]].roleInstructions, "DEV_ONLY_LINE\nDEV_SECOND");
  assert.equal(feature.canSelectDefaultAgent(ids[0]), true);
  settings.defaultPermissionMode = "workspace-write";
  settings.main = ids[0];
  settings.additional = [ids[0], ids[1], ids[1]];
  const { id: projectId } = store.createProject(store.root);
  const { activeSessionId: sessionId, session } = await invoke("sessions:create", { projectId });
  assert.deepEqual(session.agents.map(a => [a.id, a.presetId, a.isMain]), [
    ["codex-2", ids[0], true], ["codex-3", ids[1], false],
  ]);
  async function send(text, expected) {
    assert.equal((await invoke("send", { sessionId, text })).ok, true);
    for (let i = 0; i < 100 && store.readMessagesPage(sessionId).messages.filter(m => m.authorType === "agent").length < expected; i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(calls.length, expected, JSON.stringify(store.readMessagesPage(sessionId).messages));
    return calls[expected - 1];
  }
  const dev = await send("implement", 1);
  assert.match(dev.prompt, /DEV_ONLY_LINE\nDEV_SECOND/);
  assert.doesNotMatch(dev.prompt, /QA_ONLY_LINE/);
  const qa = await send("@tester verify", 2);
  assert.match(qa.prompt, /QA_ONLY_LINE/);
  assert.doesNotMatch(qa.prompt, /DEV_ONLY_LINE/);
  presets = feature.validateAgentPresets(presets, { [ids[0]]: { ...presets[ids[0]], roleInstructions: "DEV_NEW_ROLE" } }, defaults);
  const revised = await send("@dev continue", 3);
  assert.match(revised.prompt, /DEV_NEW_ROLE/);
  assert.doesNotMatch(revised.prompt, /QA_ONLY_LINE|DEV_ONLY_LINE/);
  assert.equal(store.readMeta(sessionId).agents["codex-2"].roleInstructions, "DEV_ONLY_LINE\nDEV_SECOND");
  presets = feature.validateAgentPresets(presets, { [ids[0]]: { ...presets[ids[0]], roleInstructions: "" } }, defaults);
  const cleared = await send("@dev cleared", 4);
  assert.doesNotMatch(cleared.prompt, /DEV_NEW_ROLE|DEV_ONLY_LINE/);
  defs.find(record => record.id === "codex").authStatus = "unauthenticated";
  assert.equal(feature.canSelectDefaultAgent(ids[0]), false);
});

test("desktop browser IPC retains each conversation's live view without navigating on return", async t => {
  const { EventEmitter } = require("node:events");
  const { pathToFileURL } = require("node:url");
  const session = new EventEmitter();
  session.setPermissionRequestHandler = () => {};
  session.setPermissionCheckHandler = () => {};
  const views = [];
  class View {
    constructor() {
      const contents = this.webContents = new EventEmitter();
      contents.session = session;
      contents.url = "about:blank";
      contents.loads = 0;
      contents.destroyed = false;
      contents.navigationHistory = { canGoBack: () => contents.loads > 1, canGoForward: () => false };
      contents.isDestroyed = () => contents.destroyed;
      contents.isCrashed = () => false;
      contents.isLoading = () => false;
      contents.getURL = () => contents.url;
      contents.setWindowOpenHandler = () => {};
      contents.loadURL = async url => { contents.url = url; contents.loads++; };
      contents.close = () => { contents.destroyed = true; };
      views.push(this);
    }
    setVisible(value) { this.visible = value; }
    setBounds(bounds) { this.bounds = bounds; }
  }
  const win = new EventEmitter();
  win.isDestroyed = () => false;
  win.contentView = { addChildView() {}, removeChildView() {} };
  win.getContentBounds = () => ({ width: 900, height: 700 });
  win.webContents = new EventEmitter();
  win.webContents.mainFrame = { url: pathToFileURL(path.join(__dirname, "../src/chat.html")).href };
  win.webContents.getZoomFactor = () => 1;
  win.webContents.send = () => {};
  t.mock.method(require("../src/chat/chat-window"), "createChatWindow", () => win);
  const { store, feature, invoke } = fixture(t, { testView: View });
  feature.openWindow();
  const { activeSessionId: a } = await invoke("sessions:create");
  assert.equal((await invoke("tools:activate", { sessionId: a, tab: "browser" }, win)).ok, true);
  const browser = (id, action, extra = {}) => invoke("tools:browser", { sessionId: id, action, ...extra }, win);
  const activate = (id, tab) => invoke("tools:activate", { sessionId: id, tab }, win);
  await browser(a, "navigate", { url: "https://example.org/one" });
  await browser(a, "navigate", { url: "https://example.org/two" });
  await browser(a, "bounds", { bounds: { x: 10, y: 10, width: 100, height: 100 } });
  const first = views[0];
  first.webContents.form = "unsubmitted";
  assert.equal(first.visible, true);
  const { activeSessionId: b } = await invoke("sessions:create");
  assert.equal(first.visible, false);
  assert.equal(first.webContents.destroyed, false);
  assert.equal((await activate(b, "browser-restore")).retained, false);
  await activate(b, "browser");
  await browser(b, "navigate", { url: "https://example.net/" });
  assert.equal(views.length, 2);
  assert.equal(session.listenerCount("will-download"), 1);
  await activate(a, null);
  assert.equal(first.webContents.destroyed, false, "stale outgoing close ignored");
  assert.equal((await browser(a, "bounds")).ok, false);
  await invoke("sessions:select", { sessionId: a });
  const restored = await activate(a, "browser-restore");
  assert.equal(restored.retained, true);
  assert.equal(restored.browserState.url, "https://example.org/two");
  assert.equal(restored.browserState.back, true);
  assert.equal(first.webContents.loads, 2);
  assert.equal(first.webContents.form, "unsubmitted");
  assert.equal(views.length, 2);
  assert.equal(views[1].visible, false);
  await activate(a, null);
  assert.equal(first.webContents.destroyed, true);
  assert.equal((await activate(a, "browser-restore")).retained, false);
  assert.equal(views.length, 2, "no silent recreation");
  await invoke("sessions:set-archived", { sessionId: b, archived: true });
  assert.equal(views[1].webContents.destroyed, true);
  await feature.shutdown();
  assert.equal(session.listenerCount("will-download"), 0);
});
