const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const capabilities = require("../src/providers/provider-capabilities");
const runner = require("../src/chat/chat-agent-runner");
const { ChatStore } = require("../src/chat/chat-store");

test("chat opens and switches during CLI discovery, then updates providers without replacing the transcript", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-startup-"));
  t.after(() => { assert.ok(fs.realpathSync(root).startsWith(fs.realpathSync(os.tmpdir()) + path.sep)); fs.rmSync(root, { recursive: true, force: true }); });
  const record = { id: "codex", name: "Codex", status: "cli", aliases: ["codex"], commandPath: "fixture", catalogStatus: "ready", modelOptions: [{ id: "fixture" }], models: ["fixture"], permissions: { chat: { supported: true, enforcement: "sandbox" } } };
  let resolveDiscovery, ready = false;
  const discovery = new Promise(resolve => { resolveDiscovery = () => { ready = true; resolve([record]); }; });
  let discoveryCalls = 0;
  t.mock.method(capabilities, "createCapabilityService", () => ({ defs: [record], getRecord: () => ready ? record : null, discover: () => { discoveryCalls++; return discovery; } }));
  const messages = [], pet = [];
  class Window extends EventEmitter {
    constructor() { super(); this.webContents = { send: (channel, payload) => messages.push({ channel, payload }) }; }
    loadFile() {} setMenuBarVisibility() {} isDestroyed() { return false; }
  }
  const nativeId = "11111111-2222-4333-8444-555555555555";
  let finish;
  t.mock.method(runner, "runAgentProcess", (input) => {
    assert.ok(!input.argv.includes("--ephemeral"));
    const line = JSON.stringify({ type: "thread.started", thread_id: nativeId });
    input.parseLine(line); input.parseLine(line);
    input.onEvent({ kind: "status", label: "실행: fixture" });
    return { promise: new Promise(resolve => { finish = resolve; }), cancel() { finish({ cancelled: true }); } };
  });
  const modulePath = require.resolve("../src/chat/chat-ipc");
  delete require.cache[modulePath];
  t.after(() => { delete require.cache[modulePath]; });
  const { createChatFeature } = require(modulePath);
  const handlers = new Map();
  let threshold = 10;
  const defaults = {};
  const feature = createChatFeature({ storeRoot: root, platform: "linux", getDefaultIdentities: () => defaults,
    getAutoDelegate: () => ({ threshold }), env: { CODEX_HOME: path.join(root, "source-codex") }, onActivity: state => pet.push(state), electron: { ipcMain: { handle: (name, handler) => handlers.set(name, handler), on() {} }, dialog: {}, BrowserWindow: Window, shell: {} } });
  t.after(() => feature.shutdown());
  feature.registerIpcHandlers(); feature.openWindow();
  const invoke = (name, input) => handlers.get(name)({}, input);
  const beforeDiscovery = promise => Promise.race([promise, new Promise((_, reject) => { const timer = setTimeout(() => reject(new Error("UI waited for CLI discovery")), 1000); timer.unref(); })]);
  const initial = await beforeDiscovery(invoke("chat:state", { backgroundProviders: true }));
  assert.equal(initial.providersLoading, true);
  assert.equal(initial.session.agents.length, 0);
  const usage = { providers: [
    { id: "codex", label: "Codex", gauges: [{ usedPercent: 25 }, { usedPercent: 70 }], account: "private" },
    { id: "agy", label: "AGY", gauges: [{ usedPercent: 42 }, { usedPercent: 97, optional: true }], stale: false },
    { id: "claude", label: "Claude", gauges: [{ usedPercent: 0 }] },
    { id: "grok", label: "Grok", gauges: [{ usedPercent: 100 }], stale: true },
  ] };
  feature.updateUsageMini(usage);
  feature.updateUsageMini({ providers: usage.providers.map((row) => ({ ...row, updatedAt: 123 })) });
  const usageUpdates = messages.filter(({ channel }) => channel === "chat:usage-mini");
  assert.equal(usageUpdates.length, 1);
  assert.deepEqual(usageUpdates[0].payload.map(({ id, label, remaining, stale }) => ({ id, label, remaining, stale })), [
    { id: "codex", label: "Codex", remaining: 30, stale: false },
    { id: "agy", label: "Antigravity", remaining: 58, stale: false },
    { id: "claude", label: "Claude", remaining: 100, stale: false },
    { id: "grok", label: "Grok", remaining: 0, stale: true },
  ]);
  assert.ok(usageUpdates[0].payload.every(row => Array.isArray(row.windows) && row.warningThreshold === 10));
  threshold = 15; feature.updateUsageWarningThreshold();
  assert.ok(messages.filter(event => event.channel === 'chat:usage-mini').at(-1).payload.every(row => row.warningThreshold === 15));
  assert.equal((await invoke('chat:state', { backgroundProviders: true })).usageWarningThreshold, 15);
  feature.updateUsageMini({ providers: [{ id: 'agy', label: 'AGY', gauges: [
    { label: '7일', usedPercent: 40 }, { label: '5시간', usedPercent: 90 },
    { label: '5시간', usedPercent: 99, optional: true },
  ] }] });
  const mini = messages.filter(event => event.channel === 'chat:usage-mini').at(-1).payload[0];
  assert.equal(mini.remaining, 10, 'legacy balance continues excluding optional model groups');
  assert.equal(mini.window, '5시간');
  assert.deepEqual(mini.windows, [{ label: '7일', remaining: 60 }, { label: '5시간', remaining: 10 }]);
  feature.updateUsageMini({ providers: [
    { id: "codex", connected: true, gauges: [{ usedPercent: 100 }] },
    { id: "agy", connected: true, gauges: [] },
    { id: "claude", connected: false, gauges: [{ usedPercent: 20 }] },
    { id: "loading", loading: true, gauges: [] },
  ] });
  const visible = () => messages.filter(event => event.channel === "chat:usage-mini").at(-1).payload;
  assert.deepEqual(visible().map(row => row.remaining), [0, null]);
  defaults.agy = { hidden: true };
  feature.refreshAgents();
  assert.deepEqual(visible().map(row => row.id), ["codex"]);
  delete defaults.agy;
  feature.refreshAgents();
  assert.deepEqual(visible().map(row => row.id), ["codex", "agy"]);
  const created = await beforeDiscovery(invoke("chat:sessions:create"));
  assert.notEqual(created.activeSessionId, initial.activeSessionId);
  const selected = await beforeDiscovery(invoke("chat:sessions:select", { sessionId: initial.activeSessionId }));
  assert.equal(selected.activeSessionId, initial.activeSessionId);
  await new Promise(setImmediate);
  assert.equal(discoveryCalls, 1);
  const mainChoices = feature.mainAgentChoices();
  resolveDiscovery();
  assert.deepEqual(await mainChoices, [{ id: "codex", name: "Codex", available: true }]);
  await new Promise(setImmediate);
  const update = messages.findLast(({ channel }) => channel === "chat:providers-changed");
  assert.equal(update.payload.sessionId, initial.activeSessionId);
  assert.equal(update.payload.providers[0].id, "codex");
  assert.equal(Object.hasOwn(update.payload, "messages"), false);
  assert.ok(messages.some(({ channel, payload }) => channel === "chat:agents" && payload.agents[0]?.available && payload.agents[0].isMain));
  await invoke("chat:send", { sessionId: initial.activeSessionId, text: "@codex test" });
  for (let i = 0; i < 100 && !finish; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(finish);
  assert.deepEqual(pet, ["review", "running"]);
  const rows = fs.readFileSync(path.join(root, "sessions", initial.activeSessionId, "transcript.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  const saved = rows.filter(row => row.kind === "cli-session");
  assert.equal(saved.length, 1);
  assert.equal(saved[0].cliSessionId, nativeId);
  assert.equal(saved[0].agentId, "codex");
  assert.equal(saved[0].profileKey, null);
  await invoke("chat:stop", { sessionId: initial.activeSessionId });
  assert.equal(pet.at(-1), null);
});

test("chat reloads existing sessions when the store becomes available", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-startup-lock-"));
  const writer = new ChatStore({ root }).init();
  const { id } = writer.createSession({ title: "Existing conversation" });
  t.mock.method(capabilities, "createCapabilityService", () => ({
    defs: [], getRecord: () => null, discover: async () => [],
  }));
  const modulePath = require.resolve("../src/chat/chat-ipc");
  delete require.cache[modulePath];
  const { createChatFeature } = require(modulePath);
  const handlers = new Map();
  const feature = createChatFeature({ storeRoot: root, electron: {
    ipcMain: { handle: (name, handler) => handlers.set(name, handler), on() {} }, dialog: {}, shell: {},
  } });
  t.after(async () => {
    await feature.shutdown();
    writer.close();
    delete require.cache[modulePath];
    assert.ok(fs.realpathSync(root).startsWith(fs.realpathSync(os.tmpdir()) + path.sep));
    fs.rmSync(root, { recursive: true, force: true });
  });
  feature.registerIpcHandlers();
  const openState = () => handlers.get("chat:state")({}, { backgroundProviders: true });
  const blocked = await openState();
  assert.match(blocked.error, /다른 writer/);
  assert.equal(blocked.readOnly, true);
  assert.deepEqual(blocked.sessions, []);
  writer.close();
  const recovered = await openState();
  assert.equal(recovered.error, null);
  assert.equal(recovered.readOnly, false);
  assert.deepEqual(recovered.sessions.map((session) => session.id), [id]);
  assert.equal(recovered.activeSessionId, id);
  assert.equal((await handlers.get("chat:sessions:create")({}, {})).ok, true);
});
