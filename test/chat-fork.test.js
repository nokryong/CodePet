const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ChatStore } = require("../src/chat/chat-store");
const { NativeSessionLink } = require("../src/chat/chat-native-sessions");
const capabilities = require("../src/providers/provider-capabilities");
const { readChatRenderer } = require("./helpers/chat-renderer");

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-fork-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspaceDir = path.join(root, "workspace");
  fs.mkdirSync(workspaceDir, { recursive: true });
  const workspace = fs.realpathSync(workspaceDir);
  const storeRoot = path.join(root, "store");
  return { workspace, storeRoot };
}

function forkIpc(t, storeRoot) {
  t.mock.method(capabilities, "createCapabilityService", () => ({
    defs: [],
    getRecord: () => null,
    discover: async () => [],
  }));
  const ipcModule = require.resolve("../src/chat/chat-ipc");
  const { createChatFeature } = require(ipcModule);
  const handlers = new Map();
  const feature = createChatFeature({
    storeRoot,
    electron: {
      ipcMain: { handle: (name, handler) => handlers.set(name, handler), on() {} },
      dialog: {},
      BrowserWindow: class {},
      shell: {},
    },
  });
  t.after(() => {
    feature.shutdown();
    delete require.cache[ipcModule];
  });
  feature.registerIpcHandlers();
  return (channel, data) => handlers.get(`chat:${channel}`)({}, data);
}

test("forkSession copies messages up to untilMessageId, settings, and referenced attachments without CLI session links", (t) => {
  const { workspace, storeRoot } = fixture(t);
  let clock = 1000;
  const store = new ChatStore({ root: storeRoot, now: () => (clock += 100) }).init();
  t.after(() => store.close());

  const project = store.createProject(workspace);
  const source = store.createSession({
    title: "API 설계 논의",
    projectId: project.id,
    permissionMode: "workspace-write",
    agents: {
      claude: { name: "클", mention: "클", enabled: true, model: "claude-sonnet-4-6", effort: "high" },
      codex: { name: "짚", mention: "짚", enabled: false },
    },
  });
  store.updateMeta(source.id, { fastMode: true });

  // Original attachments (one before fork point, one after)
  fs.writeFileSync(path.join(store.attachmentsDir(source.id), "a1.txt"), "before-fork", "utf8");
  fs.writeFileSync(path.join(store.attachmentsDir(source.id), "a2.txt"), "after-fork", "utf8");

  // Original CLI session link + cli-session transcript event
  const scope = { providerId: "codex", workspace };
  const originalLink = new NativeSessionLink(store, source.id, "codex", scope);
  originalLink.observe("11111111-2222-3333-4444-555555555555");
  originalLink.delivered("m2");

  store.appendEvent(source.id, {
    kind: "message",
    message: {
      id: "m1",
      ts: 10,
      authorType: "user",
      author: "user",
      text: "첫 질문",
      attachments: [{ id: "att-1", name: "a1.txt", mime: "text/plain", kind: "text", size: 11, fileName: "a1.txt" }],
    },
  });
  store.appendEvent(source.id, {
    kind: "cli-session",
    providerId: "codex",
    cliSessionId: "11111111-2222-3333-4444-555555555555",
  });
  store.appendEvent(source.id, {
    kind: "message",
    message: { id: "m2", ts: 20, authorType: "agent", author: "claude", text: "첫 답변" },
  });
  store.appendEvent(source.id, {
    kind: "message",
    message: {
      id: "m3",
      ts: 30,
      authorType: "user",
      author: "user",
      text: "분기 이후 질문",
      attachments: [{ id: "att-2", name: "a2.txt", mime: "text/plain", kind: "text", size: 10, fileName: "a2.txt" }],
    },
  });

  const forked = store.forkSession(source.id, { untilMessageId: "m2" });
  assert.notEqual(forked.id, source.id);
  assert.equal(forked.title, "API 설계 논의 (분기)");
  assert.equal(forked.autoTitle, false);
  assert.equal(forked.projectId, project.id);
  assert.equal(forked.workspace, workspace);
  assert.equal(forked.permissionMode, "workspace-write");
  assert.equal(forked.fastMode, true);
  assert.equal(forked.preview, "첫 답변");
  assert.deepEqual(forked.forkedFrom, { sessionId: source.id, messageId: "m2" });
  assert.deepEqual(forked.agents, store.readMeta(source.id).agents);

  // Deep clone check: mutating forked agents does not mutate source
  store.updateMeta(forked.id, { agents: { ...forked.agents, claude: { ...forked.agents.claude, name: "다른이름" } } });
  assert.equal(store.readMeta(source.id).agents.claude.name, "클");

  // Transcript only contains m1 and m2, and NO cli-session events
  const forkedEvents = store.readTranscript(forked.id);
  assert.equal(forkedEvents.some((event) => event.kind === "cli-session"), false);
  assert.deepEqual(store.readMessages(forked.id).map((m) => m.id), ["m1", "m2"]);

  // Only attachments from copied messages are copied
  assert.equal(fs.existsSync(path.join(store.attachmentsDir(forked.id), "a1.txt")), true);
  assert.equal(fs.existsSync(path.join(store.attachmentsDir(forked.id), "a2.txt")), false);

  // CLI native session link is NOT copied: forked thread starts a fresh CLI session
  assert.equal(fs.existsSync(path.join(store.sessionDir(forked.id), "native-sessions.json")), false);
  const freshLink = new NativeSessionLink(store, forked.id, "codex", scope);
  assert.equal(freshLink.cliSessionId, null);
  assert.equal(freshLink.lastMessageId, null);
});

test("forkSession supports full fork, long titles, and rejects invalid inputs", (t) => {
  const { storeRoot } = fixture(t);
  const store = new ChatStore({ root: storeRoot }).init();
  t.after(() => store.close());

  const longTitle = "가".repeat(80);
  const source = store.createSession({ title: longTitle });
  const forked = store.forkSession(source.id);
  assert.equal(forked.title.endsWith(" (분기)"), true);
  assert.ok(forked.title.length <= 80);
  assert.deepEqual(store.readMessages(forked.id), []);

  assert.throws(() => store.forkSession("missing-session"), /분기할 스레드를 찾을 수 없습니다/);
  assert.throws(() => store.forkSession(source.id, { untilMessageId: "missing-msg" }), /분기할 메시지를 찾을 수 없습니다/);

  store.readOnly = true;
  assert.throws(() => store.forkSession(source.id), /읽기 전용/);
});

test("chat:sessions:fork IPC creates and activates the forked thread in the same project", async (t) => {
  const { workspace, storeRoot } = fixture(t);
  const seed = new ChatStore({ root: storeRoot }).init();
  const project = seed.createProject(workspace);
  seed.updateProject(project.id, { collapsed: true });
  const source = seed.createSession({ title: "원본 스레드", projectId: project.id, permissionMode: "workspace-read" });
  seed.appendEvent(source.id, { kind: "message", message: { id: "m1", ts: 100, authorType: "user", author: "user", text: "하나" } });
  seed.appendEvent(source.id, { kind: "message", message: { id: "m2", ts: 200, authorType: "agent", author: "agy", text: "둘" } });
  seed.appendEvent(source.id, { kind: "message", message: { id: "m3", ts: 300, authorType: "user", author: "user", text: "셋" } });
  seed.close();

  const invoke = forkIpc(t, storeRoot);
  const result = await invoke("sessions:fork", { sessionId: source.id, untilMessageId: "m2" });
  assert.equal(result.ok, true);
  assert.notEqual(result.activeSessionId, source.id);
  assert.equal(result.session.meta.title, "원본 스레드 (분기)");
  assert.equal(result.session.meta.projectId, project.id);
  assert.equal(result.session.meta.permissionMode, "workspace-read");
  assert.deepEqual(result.session.messages.map((m) => m.id), ["m1", "m2"]);
  assert.equal(result.projects.find((p) => p.id === project.id)?.collapsed, false);

  // Source thread stays intact
  const original = await invoke("sessions:select", { sessionId: source.id });
  assert.deepEqual(original.session.messages.map((m) => m.id), ["m1", "m2", "m3"]);
});

test("분기 UI가 헤더 메뉴, 메시지 액션, preload, 렌더러에 연결된다", () => {
  const root = path.join(__dirname, "..");
  const html = fs.readFileSync(path.join(root, "src", "chat.html"), "utf8");
  const css = require("./helpers/chat-css").readChatCss();
  const preload = fs.readFileSync(path.join(root, "src", "chat-preload.js"), "utf8");
  const renderer = readChatRenderer();

  assert.match(html, /id="btn-fork-session"[\s\S]*?여기서 분기/);
  assert.match(css, /\.message:hover \.message-fork[\s\S]*?opacity:\s*1/);
  assert.match(preload, /SESSIONS_FORK:\s*"chat:sessions:fork"/);
  assert.match(preload, /sessionsFork:\s*\(sessionId, untilMessageId = null\)\s*=>\s*ipcRenderer\.invoke\(INVOKE\.SESSIONS_FORK/);
  assert.match(renderer, /window\.chatApi\.sessionsFork\(sessionId, untilMessageId\)/);
  assert.match(renderer, /forkButton\.className = "message-fork"/);
  assert.match(renderer, /forkButton\.textContent = uiText\("여기서 분기"\)/);
});
