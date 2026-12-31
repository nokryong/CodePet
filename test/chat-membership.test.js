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
      BrowserWindow: class {}, dialog: {}, shell: {} } });
  t.after(async () => {
    await feature.shutdown();
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
    delete require.cache[modulePath];
  });
  feature.registerIpcHandlers();
  const invoke = (method, input) => handlers.get("chat:" + method)({}, input);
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
