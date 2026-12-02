const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { accountDiagnostic, probeAccountShell, probeAccountGeneralShell } = require("../src/chat/chat-account-diagnostics");

const record = { id: "codex-2", providerId: "codex", name: "Codex 2", accountLabel: "Second login",
  status: "cli", authStatus: "authenticated", catalogStatus: "ready", commandPath: "codex" };

test("account diagnostics identify each login and describe unsupported checks accurately", () => {
  const row = accountDiagnostic(record, { name: "Second pet" }, "workspace-write", "win32");
  assert.equal(row.agentId, "codex-2");
  assert.equal(row.name, "Second pet");
  assert.equal(row.accountLabel, "Second login");
  assert.equal(row.permissionMode, "workspace-write");
  assert.equal(row.shellProbe.supported, true);
  assert.equal(accountDiagnostic(record, {}, "chat", "linux").shellProbe.supported, false);
  const approved = accountDiagnostic(record, { autoApprove: true }, "workspace-write", "win32");
  assert.equal(approved.shellProbe.supported, true);
  assert.equal(approved.shellProbe.separate, true);
  assert.equal(approved.generalProbe.supported, true);
  assert.match(approved.shellProbe.message, /별도로/);
  assert.equal(accountDiagnostic({ ...record, providerId: "claude" }, {}, "chat", "win32").shellProbe.supported, false);
  assert.equal(accountDiagnostic({ ...record, providerId: "local" }, {}, "chat", "win32").loggedIn, null);
  const staleAccount = accountDiagnostic({ ...record, catalogStatus: "unavailable", reason: "Saved login lookup failed" }, {}, "chat", "win32");
  assert.equal(staleAccount.loggedIn, null);
  assert.equal(staleAccount.message, "Saved login lookup failed");
});

test("shell checks use the account's existing runtime and selected permission without preparing files", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-account-probe-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "isolated");
  const calls = [];
  const runtime = { homeFor(source, identity) { assert.equal(source, "selected-home"); assert.equal(identity, "account-b"); return home; },
    sandbox: { verify: async (...args) => { calls.push(args); } } };
  const input = { runtime, sourceHome: "selected-home", identity: "account-b", record,
    cwd: "current-workspace", permissionMode: "workspace-write", env: { MARKER: "selected-account" } };
  assert.equal((await probeAccountShell(input)).status, "uninitialized");
  assert.equal(calls.length, 0);
  assert.equal(fs.existsSync(home), false);
  fs.mkdirSync(home);
  assert.equal((await probeAccountShell(input)).status, "ready");
  assert.deepEqual(calls[0], [home, record, "current-workspace", ":workspace", input.env, { force: true, timeoutMs: 15000 }]);
  await probeAccountShell({ ...input, permissionMode: "workspace-read" });
  assert.equal(calls[1][3], ":read-only");
  assert.deepEqual(fs.readdirSync(home), []);
  runtime.sandbox.verify = async () => { throw new Error(`failure at ${home} from selected-home OPENAI_API_KEY=sk-test-private`); };
  const failed = await probeAccountShell(input);
  assert.equal(failed.status, "failed");
  assert.doesNotMatch(failed.message, /isolated|selected-home|sk-test-private/);
  const separateFailed = await probeAccountShell({ ...input, separate: true });
  assert.match(separateFailed.message, /자동 승인 작업의 실패를 뜻하지 않아요/);
});

test("approved-mode general shell probe runs only a fixed echo in the selected account environment", async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-general-shell-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const input = { runtime: { homeFor: () => home }, sourceHome: "selected", identity: "account-b",
    cwd: "selected-workspace", env: { ACCOUNT: "B", CODEX_HOME: "source" } };
  const calls = [];
  const run = args => { calls.push(args); return { promise: Promise.resolve({ ok: true, text: "CODEPET_SHELL_READY\r\n" }) }; };
  assert.equal((await probeAccountGeneralShell(input, run)).status, "ready");
  assert.deepEqual(calls[0].argv, ["/d", "/c", "echo", "CODEPET_SHELL_READY"]);
  assert.match(calls[0].commandPath, /[\\/]System32[\\/]cmd\.exe$/);
  assert.equal(calls[0].cwd, "selected-workspace");
  assert.equal(calls[0].env.CODEX_HOME, home);
  assert.equal(calls[0].env.ACCOUNT, "B");
  assert.equal(input.env.CODEX_HOME, "source");
  assert.equal(calls[0].needsShell, false);
  assert.equal(calls[0].timeoutMs, 15000);
  const failed = await probeAccountGeneralShell(input, () => ({ promise: Promise.resolve({ ok: false }) }));
  assert.equal(failed.status, "failed");
  assert.match(failed.message, /일반 Windows 셸/);
  assert.deepEqual(fs.readdirSync(home), []);
});

test("IPC probes bind saved and default accounts to their own runtime and reject other participants", async t => {
  const capabilities = require("../src/providers/provider-capabilities");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-probe-ipc-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const base = { ...record, id: "codex", name: "Codex", providerId: undefined, aliases: ["codex"],
    models: ["fixture"], modelOptions: [{ id: "fixture", isDefault: true }], permissions: { chat: { supported: true } } };
  t.mock.method(capabilities, "createCapabilityService", () => ({ defs: [base],
    getRecord: id => id === "codex" ? base : null, discover: async () => [base] }));
  const defaultHome = path.join(root, "default"), savedHome = path.join(root, "saved");
  fs.mkdirSync(defaultHome); fs.mkdirSync(savedHome);
  const calls = [];
  const runtime = { homeFor: (source, identity) => {
    calls.push({ source, identity }); return identity === "account-b" ? savedHome : defaultHome;
  }, sandbox: { verify: async (...args) => { calls.push({ verify: args }); } } };
  const accounts = { list: () => [{ key: "account-b", label: "Saved B" }],
    discover: async () => base, record: () => base,
    environment: key => { assert.equal(key, "account-b"); return { env: { CODEX_HOME: savedHome, ACCOUNT: "B" } }; },
    prepare() { assert.fail("diagnostics must not prepare or change the account"); } };
  const modulePath = require.resolve("../src/chat/chat-ipc");
  delete require.cache[modulePath];
  t.after(() => { delete require.cache[modulePath]; });
  const handlers = new Map();
  const feature = require(modulePath).createChatFeature({ storeRoot: path.join(root, "store"),
    platform: "win32", codexAccounts: accounts, codexRuntime: runtime, env: { CODEX_HOME: defaultHome },
    electron: { ipcMain: { handle: (name, handler) => handlers.set(name, handler), on() {} },
      dialog: {}, BrowserWindow: class {}, shell: {} } });
  t.after(() => feature.shutdown());
  feature.registerIpcHandlers();
  const invoke = (name, value) => handlers.get(name)({}, value);
  const state = await invoke("chat:state");
  const sessionId = state.activeSessionId;
  const added = await invoke("chat:agent:add", { sessionId, providerId: "codex", profileKey: "account-b", name: "Second pet" });
  assert.equal(added.ok, true);
  const refreshed = await invoke("chat:state");
  assert.deepEqual(refreshed.diagnostics.map(row => row.agentId), ["codex", "codex-2"]);
  assert.equal(refreshed.diagnostics[1].name, "Second pet");
  assert.equal(refreshed.diagnostics[1].accountLabel, "Saved B");
  assert.equal((await invoke("chat:diagnostics:probe", { sessionId, agentId: "codex-2" })).shellProbe.status, "ready");
  assert.equal(calls[0].identity, "account-b");
  assert.equal(calls[0].source, savedHome);
  assert.equal(calls[1].verify[0], savedHome);
  assert.equal(calls[1].verify[3], ":read-only");
  assert.equal(calls[1].verify[4].ACCOUNT, "B");
  assert.equal((await invoke("chat:diagnostics:probe", { sessionId, agentId: "codex" })).shellProbe.status, "ready");
  assert.equal(calls[2].source, defaultHome);
  assert.equal(calls[3].verify[0], defaultHome);
  const forbidden = await invoke("chat:diagnostics:probe", { sessionId, agentId: "codex-99" });
  assert.equal(forbidden.ok, false);
  assert.equal((await invoke("chat:diagnostics:probe", { sessionId, agentId: "codex", check: "general" })).ok, false);
  assert.equal((await invoke("chat:diagnostics:probe", { sessionId, agentId: "codex", check: "user-command" })).ok, false);
  assert.equal(calls.length, 4);
});
