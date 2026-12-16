const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
const { pathToFileURL } = require("node:url");
const { EventEmitter } = require("node:events");
const { execFileSync } = require("node:child_process");
const { ChatStore } = require("../src/chat/chat-store");
const capabilities = require("../src/providers/provider-capabilities");
const runner = require("../src/chat/chat-agent-runner");
const { createCompetition } = require("../src/chat/chat-competition");

function setup(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "codepet-round-")));
  const repo = path.join(root, "repo");
  fs.mkdirSync(repo);
  const git = (...args) => execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
    "-c", "commit.gpgsign=false", ...args], { cwd: repo, encoding: "utf8", windowsHide: true, stdio: "pipe" }).trim();
  git("init", "-q");
  fs.writeFileSync(path.join(repo, "readme.txt"), "hello\n");
  git("add", ".");
  git("commit", "-qm", "start");
  const store = new ChatStore({ root: path.join(root, "store") }).init();
  const project = store.createProject(repo);
  const parent = store.createSession({ projectId: project.id, permissionMode: "workspace-write" });
  store.patchConfig({ activeSessionId: parent.id });
  let shutdown = () => store.close();
  t.after(async () => {
    await shutdown();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  return { repo, root, parent, git, store, setShutdown: fn => { shutdown = fn; } };
}

test("desktop competition launches only the chosen participants and adopts a single reviewed result", async t => {
  const { repo, root, parent, store, git, setShutdown } = setup(t);
  const records = ["codex", "agy"].map(id => ({
    id, name: id, aliases: [id], status: "cli", commandPath: "fixture-" + id, version: "1.0.0",
    catalogStatus: "ready", modelOptions: [{ id: "fixture" }], models: ["fixture"],
    permissions: { "workspace-write": { supported: true } },
  }));
  t.mock.method(capabilities, "createCapabilityService", () => ({
    defs: records, getRecord: id => records.find(record => record.id === id), discover: async () => records,
  }));
  const calls = [];
  t.mock.method(runner, "runAgentProcess", options => {
    const call = { ...options };
    calls.push(call);
    fs.writeFileSync(path.join(call.cwd, "choice.txt"), call.provider);
    return { promise: new Promise(resolve => { call.resolve = resolve; }), cancel() { call.resolve({ cancelled: true }); } };
  });
  const modulePath = require.resolve("../src/chat/chat-ipc");
  delete require.cache[modulePath];
  t.after(() => { delete require.cache[modulePath]; });
  const { createChatFeature } = require(modulePath);
  const handlers = new Map();
  class Window extends EventEmitter {
    constructor() { super(); this.webContents = { mainFrame: {}, send() {} }; }
    loadFile(file) { this.webContents.mainFrame.url = pathToFileURL(file).href; }
    setMenuBarVisibility() {}
    isVisible() { return true; }
    isDestroyed() { return false; }
  }
  const feature = createChatFeature({
    store, platform: "linux", env: { CODEX_HOME: path.join(root, "source-codex") },
    electron: { ipcMain: { handle: (name, handler) => handlers.set(name, handler), on() {} }, dialog: {}, BrowserWindow: Window, shell: {} },
  });
  setShutdown(() => feature.shutdown());
  feature.registerIpcHandlers();
  const sender = feature.openWindow().webContents;
  const event = { sender, senderFrame: sender.mainFrame };
  const invoke = (action, input = {}, from = event) => handlers.get("chat:competition")(from, { sessionId: parent.id, action, input });
  store.updateMeta(parent.id, { agents: { codex: { autoApprove: true } } });
  await handlers.get("chat:state")(event, {});
  const task = { agentIds: ["codex", "agy"], text: "Develop a feature, including @codex in the literal request" };
  assert.equal((await invoke("start", task, {})).ok, false);
  assert.equal((await invoke("start", { ...task, agentIds: ["agy", "agy"] })).competitionError, "agents");
  assert.equal((await invoke("start", { ...task, agentIds: ["unknown", "agy"] })).competitionError, "agents");
  assert.equal((await invoke("list")).rounds.length, 0);
  assert.equal(calls.length, 0);
  const started = await invoke("start", task);
  assert.equal(started.ok, true, JSON.stringify(started));
  const { id } = started;
  assert.equal((await invoke("list")).rounds[0].id, id);
  const until = async predicate => {
    for (let i = 0; i < 200; i++) {
      if (await predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.fail(JSON.stringify(await invoke("status", { id })));
  };
  await until(() => calls.length === 2);
  assert.deepEqual(calls.map(c => c.provider).sort(), task.agentIds.slice().sort());
  assert.equal(new Set(calls.map(c => c.cwd)).size, 2);
  assert.ok(calls.every(c => c.cwd !== repo && c.prompt.includes(task.text) && c.prompt.includes("경쟁 모드의 독립 후보")));
  const running = await invoke("status", { id });
  assert.ok(running.rows.every(row => row.status === "running"));
  assert.equal(store.readMeta(parent.id).agents.codex.autoApprove, true);
  assert.ok(running.rows.every(row => store.readMeta(row.id).agents[row.agentId].autoApprove === false));
  assert.equal((await invoke("compare", { id })).competitionError, "busy");
  assert.equal((await invoke("start", task)).competitionError, "busy");
  for (const call of calls) call.resolve({ ok: true, text: "Done." });
  await until(async () => (await invoke("status", { id })).rows.every(row => row.status === "completed"));
  const review = await invoke("compare", { id });
  assert.equal(review.ok, true, JSON.stringify(review));
  assert.deepEqual(review.comparisons[0].conflicts, ["choice.txt"]);
  assert.equal(fs.existsSync(path.join(repo, "choice.txt")), false);
  const winner = review.rows.find(row => row.agentId === "agy");
  const choice = { id, candidateId: winner.id, token: winner.token };
  assert.equal((await invoke("apply", { ...choice, candidateId: parent.id })).ok, false);
  assert.equal((await invoke("apply", choice)).applied, winner.id);
  assert.equal(fs.readFileSync(path.join(repo, "choice.txt"), "utf8"), "agy");
  assert.equal(git("diff", "--cached"), "");
  assert.equal((await invoke("apply", choice)).ok, false);
  assert.equal((await invoke("status", { id })).adopted, winner.id);
  assert.equal(store.getConfig().activeSessionId, parent.id);
  assert.ok(review.rows.every(row => fs.existsSync(store.readMeta(row.id).workspace)));
  assert.equal(calls.length, 2);
});

test("no permission escalation or half-started competition when the source changes during preparation", async t => {
  const { store, parent, git } = setup(t);
  const agents = ["one", "two"].map(id => ({ id, name: id, available: true }));
  const locks = new Set();
  const before = git("branch", "--list");
  let changed = false;
  const run = createCompetition({
    store, locked: locks, busy: () => false, getRoom: () => ({ publicAgents: () => agents }),
    assertActive: () => { if (changed && locks.size > 1) throw new Error("switched"); },
  });
  const task = { agentIds: ["one", "two"], text: "fixture" };
  store.updateMeta(parent.id, { permissionMode: "chat" });
  await assert.rejects(run(parent.id, "start", task), { competitionCode: "permission" });
  store.updateMeta(parent.id, { permissionMode: "workspace-write" });
  changed = true;
  await assert.rejects(run(parent.id, "start", task), /switched/);
  assert.equal(store.listSessions().length, 1);
  assert.equal(locks.size, 0);
  assert.equal(git("branch", "--list"), before);
  assert.equal(git("worktree", "list").split("\n").length, 1);
});
