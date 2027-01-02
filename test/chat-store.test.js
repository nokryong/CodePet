const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
  ChatStore,
  STORE_SCHEMA_VERSION,
  defaultRoot,
  readJsonlTolerant,
} = require("../src/chat/chat-store");

function makeRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "codepet-store-"));
}

test("crashed writer ownership is recovered without taking a live writer", () => {
  const root = makeRoot();
  const modulePath = require.resolve('../src/chat/chat-store');
  const script = `const {ChatStore}=require(${JSON.stringify(modulePath)});new ChatStore({root:${JSON.stringify(root)}}).init();process.kill(process.pid,'SIGKILL')`;
  require('node:child_process').spawnSync(process.execPath, ['-e',script], {windowsHide:true});
  const store = new ChatStore({root}).init();
  assert.throws(()=>new ChatStore({root}).init(), /writer/);
  store.close();
});

function makeStore(options = {}) {
  const root = options.root || makeRoot();
  const store = new ChatStore({ root, ...options });
  store.init();
  return store;
}

test("sidebar pins and each list order survive restart without changing session data", () => {
  let time = 1000;
  const store = makeStore({ now: () => ++time });
  const first = store.createProject(path.join(store.root, "project-a"));
  const second = store.createProject(path.join(store.root, "project-b"));
  const a = store.createSession({ title: "a", projectId: first.id });
  const b = store.createSession({ title: "b", projectId: first.id });
  const c = store.createSession({ title: "c", projectId: second.id });
  const d = store.createSession({ title: "d" });
  const e = store.createSession({ title: "e" });
  const worktree = { path: path.join(store.root, "worktree-a"), branch: "codex/a" };
  store.updateMeta(a.id, { worktree });
  const original = fs.readFileSync(store.metaPath(a.id));
  const move = (type, id, targetId, before = true) => store.updateSidebarLayout({ type, id, targetId, before });
  const pin = (id, pinned) => store.updateSidebarLayout({ type: "pin", id, pinned });

  assert.deepEqual(store.getSidebarLayout(), { pinned: [], projects: [], threads: {} });
  move("projects", second.id, first.id);
  move("threads", a.id, b.id);
  move("threads", d.id, e.id);
  pin(a.id, true);
  pin(c.id, true);
  move("pinned", c.id, a.id);
  const expected = { pinned: [c.id, a.id], projects: [second.id, first.id],
    threads: { [first.id]: [a.id, b.id], standalone: [d.id, e.id] } };
  assert.deepEqual(store.getSidebarLayout(), expected);
  assert.throws(() => move("threads", b.id, d.id), /같은 목록/);
  assert.throws(() => move("threads", a.id, b.id), /같은 목록/);
  assert.throws(() => move("pinned", d.id, a.id), /같은 목록/);
  assert.throws(() => pin("deleted-thread", true), /대화를 찾지/);
  assert.deepEqual(store.getSidebarLayout(), expected);
  assert.deepEqual(fs.readFileSync(store.metaPath(a.id)), original);
  assert.deepEqual(store.listProjects().map(({ id }) => id), [first.id, second.id]);
  assert.equal(store.readMeta(a.id).projectId, first.id);
  assert.deepEqual(store.readMeta(a.id).worktree, worktree);
  store.close();

  const reopened = makeStore({ root: store.root });
  try {
    assert.deepEqual(reopened.getSidebarLayout(), expected);
    reopened.updateSidebarLayout({ type: "pin", id: a.id, pinned: false });
    assert.deepEqual(reopened.getSidebarLayout().pinned, [c.id]);
    assert.deepEqual(reopened.getSidebarLayout().threads[first.id], [a.id, b.id]);
    assert.equal(reopened.readMeta(a.id).projectId, first.id);
  } finally { reopened.close(); }
});

test("append repairs final boundaries without losing valid prefix messages", () => {
  const first = JSON.stringify({ kind: "message", message: { id: "first", text: "Korean" } });
  for (const tail of [Buffer.from(""), Buffer.from(first + "\n"), Buffer.from(first + "\r\n"),
    Buffer.from(first), Buffer.from(first + '\n{"cut":'), Buffer.concat([Buffer.from(first + '\n{"cut":"'), Buffer.from([0xe3, 0x81])])]) {
    const store = makeStore();
    const session = store.createSession();
    fs.writeFileSync(store.transcriptPath(session.id), tail);
    store.appendEvent(session.id, { kind: "message", message: { id: "new", text: "new" } });
    const messages = store.readMessages(session.id);
    assert.deepEqual(messages.map(m => m.id), tail.length ? ["first", "new"] : ["new"]);
    assert.deepEqual(store.readMessagesPage(session.id).messages, messages);
    store.close();
  }
});

test("same root refuses a second writer; separate roots and explicit close work", () => {
  const first = makeStore();
  assert.throws(() => new ChatStore({ root: first.root }).init(), /writer/);
  const other = makeStore(); other.close();
  first.close();
  new ChatStore({ root: first.root }).init().close();
});

test("valid but incomplete index recovers live sessions and never trash", () => {
  const store = makeStore();
  const live = store.createSession();
  const deleted = store.createSession(); store.deleteSession(deleted.id);
  fs.writeFileSync(store.indexPath(), JSON.stringify({ schemaVersion: 1, sessions: [] }));
  store.close();
  const reopened = new ChatStore({ root: store.root }).init();
  assert.deepEqual(reopened.listSessions().map(s => s.id), [live.id]);
  reopened.close();
});

test("index write errors are not reported as success", () => {
  const store = makeStore();
  fs.rmSync(store.indexPath()); fs.mkdirSync(store.indexPath());
  assert.throws(() => store.createSession());
  store.close();
});

test("CODE_PET_HOME이 기본 루트를 대체한다", () => {
  const override = makeRoot();
  assert.equal(defaultRoot({ CODE_PET_HOME: override }), path.resolve(override));
  assert.equal(defaultRoot({}), path.join(os.homedir(), ".code-pet"));
});

test("초기화가 디렉터리 구조와 config를 만든다", () => {
  const store = makeStore();
  assert.ok(fs.existsSync(path.join(store.root, "sessions")));
  assert.ok(fs.existsSync(path.join(store.root, "trash")));
  assert.ok(fs.existsSync(store.runtimeChatDir()));
  const config = JSON.parse(fs.readFileSync(store.configPath(), "utf8"));
  assert.equal(config.schemaVersion, STORE_SCHEMA_VERSION);
});

test("세션 생성/조회/이름변경/목록", () => {
  const store = makeStore();
  const meta = store.createSession({ title: "  테스트   방 " });
  assert.equal(meta.title, "테스트 방");
  assert.ok(fs.existsSync(store.attachmentsDir(meta.id)));

  const renamed = store.renameSession(meta.id, "새 이름");
  assert.equal(renamed.title, "새 이름");

  const list = store.listSessions();
  assert.equal(list.length, 1);
  assert.equal(list[0].title, "새 이름");
});

test("메시지 추가가 미리보기/자동 제목/updatedAt을 갱신한다", () => {
  let clock = 1000;
  const store = makeStore({ now: () => (clock += 1) });
  const meta = store.createSession({});
  assert.equal(meta.title, "새 스레드");
  assert.equal(meta.autoTitle, true);
  store.appendEvent(meta.id, {
    kind: "message",
    message: { id: "m1", ts: 1, authorType: "user", author: "user", text: "안녕하세요 오늘 코드 리뷰 부탁해요" },
  });
  const session = store.getSession(meta.id);
  assert.equal(session.messages.length, 1);
  assert.ok(session.meta.title.startsWith("안녕하세요"));
  assert.equal(session.meta.autoTitle, false);
  assert.ok(session.meta.preview.includes("코드 리뷰"));
  assert.ok(session.meta.updatedAt > meta.updatedAt);
});

test("기존 새 채팅 제목과 저장된 자동 제목 설정을 유지한다", (t) => {
  const store = makeStore();
  const fixed = store.createSession({ title: "새 채팅" });
  const automatic = store.createSession();
  store.updateMeta(automatic.id, { title: "새 채팅" });
  store.close();

  const reopened = makeStore({ root: store.root });
  t.after(() => reopened.close());
  assert.deepEqual(reopened.listSessions().map((session) => session.title), ["새 채팅", "새 채팅"]);
  const firstMessage = { kind: "message", message: { authorType: "user", text: "첫 메시지" } };
  reopened.appendEvent(fixed.id, firstMessage);
  reopened.appendEvent(automatic.id, firstMessage);
  assert.equal(reopened.readMeta(fixed.id).title, "새 채팅");
  assert.equal(reopened.readMeta(automatic.id).title, "첫 메시지");
});

test("원자적 쓰기: 임시 파일이 남아도 원본 메타는 유효하다", () => {
  const store = makeStore();
  const meta = store.createSession({ title: "유지" });
  // 크래시 시나리오: 다른 프로세스가 남긴 임시 파일이 있어도 로드에 지장이 없어야 한다.
  fs.writeFileSync(path.join(store.sessionDir(meta.id), ".meta.json.999.1.tmp"), "{broken", "utf8");
  store.close();
  const reloaded = new ChatStore({ root: store.root }).init();
  assert.equal(reloaded.getSession(meta.id).meta.title, "유지");
});

test("찢긴 JSONL 마지막 줄은 버리고 나머지를 복구한다", () => {
  const store = makeStore();
  const meta = store.createSession({});
  store.appendEvent(meta.id, { kind: "message", message: { id: "m1", authorType: "user", author: "user", text: "hello" } });
  store.appendEvent(meta.id, { kind: "message", message: { id: "m2", authorType: "agent", author: "codex", text: "world" } });
  fs.appendFileSync(store.transcriptPath(meta.id), '{"v":1,"kind":"message","mess', "utf8");

  const events = readJsonlTolerant(store.transcriptPath(meta.id));
  assert.equal(events.length, 2);
  const messages = store.readMessages(meta.id);
  assert.deepEqual(messages.map((m) => m.id), ["m1", "m2"]);
});

test("Grok 메시지와 실행 메타는 기존 세션 스키마로 왕복한다", () => {
  const store = makeStore();
  const meta = store.createSession({ title: "Grok 대화" });
  store.appendEvent(meta.id, {
    kind: "message",
    message: {
      id: "g1",
      ts: 123,
      authorType: "agent",
      author: "grok",
      text: "Grok 응답",
      agentMeta: { model: "grok-4.5", effort: "medium", version: "grok 1.0.0" },
    },
  });

  store.close();
  const [message] = new ChatStore({ root: store.root }).init().readMessages(meta.id);
  assert.equal(message.author, "grok");
  assert.equal(message.text, "Grok 응답");
  assert.deepEqual(message.agentMeta, {
    model: "grok-4.5",
    effort: "medium",
    version: "grok 1.0.0",
  });
});

test("index.json이 깨지면 메타에서 재구축한다", () => {
  const store = makeStore();
  const a = store.createSession({ title: "A" });
  const b = store.createSession({ title: "B" });
  fs.writeFileSync(store.indexPath(), "not json at all", "utf8");

  store.close();
  const reloaded = new ChatStore({ root: store.root }).init();
  const ids = reloaded.listSessions().map((entry) => entry.id).sort();
  assert.deepEqual(ids, [a.id, b.id].sort());
});

test("더 새로운 스키마의 저장소는 읽기 전용으로 열린다", () => {
  const root = makeRoot();
  const store = makeStore({ root });
  const meta = store.createSession({ title: "미래" });
  const config = JSON.parse(fs.readFileSync(store.configPath(), "utf8"));
  fs.writeFileSync(store.configPath(), JSON.stringify({ ...config, schemaVersion: STORE_SCHEMA_VERSION + 5 }), "utf8");

  store.close();
  const reloaded = new ChatStore({ root }).init();
  assert.equal(reloaded.readOnly, true);
  assert.throws(() => reloaded.createSession({}));
  // 읽기는 계속 가능하다.
  assert.equal(reloaded.getSession(meta.id).meta.title, "미래");
  // 쓰기는 거부된다.
  assert.equal(reloaded.appendEvent(meta.id, { kind: "message", message: { text: "x" } }), null);
});

test("더 새로운 스키마의 세션 메타는 세션 단위로 읽기 전용이 된다", () => {
  const store = makeStore();
  const meta = store.createSession({ title: "future-session" });
  const raw = JSON.parse(fs.readFileSync(store.metaPath(meta.id), "utf8"));
  fs.writeFileSync(
    store.metaPath(meta.id),
    JSON.stringify({ ...raw, schemaVersion: STORE_SCHEMA_VERSION + 1 }),
    "utf8"
  );
  const read = store.readMeta(meta.id);
  assert.equal(read.readOnly, true);
  assert.equal(store.appendEvent(meta.id, { kind: "message", message: { text: "x" } }), null);
});

test("읽기 전용 세션 삭제는 메타·메시지·첨부와 목록을 보존한다", (t) => {
  const store = makeStore();
  t.after(() => fs.rmSync(store.root, { recursive: true, force: true }));
  const meta = store.createSession({ title: "future-session" });
  store.appendEvent(meta.id, { kind: "message", message: { id: "m1", text: "보존할 메시지" } });
  const attachment = path.join(store.attachmentsDir(meta.id), "note.txt");
  fs.writeFileSync(attachment, "보존할 첨부");
  const raw = JSON.stringify({ ...store.readMeta(meta.id), schemaVersion: STORE_SCHEMA_VERSION + 1, future: { keep: true } });
  fs.writeFileSync(store.metaPath(meta.id), raw);
  const index = fs.readFileSync(store.indexPath(), "utf8");

  assert.equal(store.deleteSession(meta.id), false);
  assert.equal(fs.readFileSync(store.metaPath(meta.id), "utf8"), raw);
  assert.equal(fs.readFileSync(store.indexPath(), "utf8"), index);
  assert.equal(store.readMessages(meta.id)[0].text, "보존할 메시지");
  assert.equal(fs.readFileSync(attachment, "utf8"), "보존할 첨부");
  assert.deepEqual(store.listTrash(), []);
});

test("소프트 삭제는 trash로 이동하고 복원할 수 있다", () => {
  const store = makeStore();
  const meta = store.createSession({ title: "삭제 대상" });
  store.appendEvent(meta.id, { kind: "message", message: { id: "m1", authorType: "user", author: "user", text: "내용" } });

  assert.equal(store.deleteSession(meta.id), true);
  assert.equal(store.listSessions().length, 0);
  assert.ok(fs.existsSync(path.join(store.trashRoot(), meta.id, "transcript.jsonl")));
  assert.equal(store.listTrash()[0].id, meta.id);

  const restored = store.restoreSession(meta.id);
  assert.equal(restored.id, meta.id);
  assert.equal(store.listSessions().length, 1);
  assert.equal(store.readMessages(meta.id).length, 1);
});

test("보존 기간이 지난 휴지통 항목은 정리된다", () => {
  let clock = 1_000_000;
  const store = makeStore({ now: () => clock, trashRetentionMs: 1000 });
  const meta = store.createSession({});
  store.deleteSession(meta.id);
  clock += 5000;
  store.purgeTrash();
  assert.equal(store.listTrash().length, 0);
  assert.ok(!fs.existsSync(path.join(store.trashRoot(), meta.id)));
});

test("running 상태 세션은 재시작 시 interrupted로 표시된다", () => {
  const root = makeRoot();
  const store = makeStore({ root });
  const meta = store.createSession({});
  store.setSessionStatus(meta.id, "running");

  store.close();
  const reloaded = new ChatStore({ root }).init();
  const session = reloaded.getSession(meta.id);
  assert.equal(session.meta.status, "interrupted");
  const last = session.messages.at(-1);
  assert.equal(last.authorType, "system");
  assert.ok(last.text.includes("중단"));
});

test("세션 메타 patch가 워크스페이스/권한/에이전트 설정을 저장한다", () => {
  const store = makeStore();
  const meta = store.createSession({});
  store.updateMeta(meta.id, {
    workspace: "D:/work/project",
    permissionMode: "workspace-read",
    agents: { claude: { enabled: false, model: "fable", effort: "high" } },
  });
  store.close();
  const reloaded = new ChatStore({ root: store.root }).init();
  const loaded = reloaded.getSession(meta.id).meta;
  assert.equal(loaded.workspace, "D:/work/project");
  assert.equal(loaded.permissionMode, "workspace-read");
  assert.equal(loaded.agents.claude.model, "fable");
  assert.equal(reloaded.listSessions()[0].permissionMode, "workspace-read");
});

test("a committed transcript event survives metadata sharing failure exactly once", t => {
  const store = makeStore();
  t.after(() => store.close());
  const meta = store.createSession({ title: "keep me" });
  const rename = fs.renameSync;
  const saved = fs.readFileSync(store.metaPath(meta.id));
  t.mock.method(fs, "renameSync", (from, to) => {
    if (to === store.metaPath(meta.id)) throw Object.assign(new Error("locked"), { code: "EPERM" });
    return rename(from, to);
  });
  const event = { kind: "message", message: { id: "stored", authorType: "agent", text: "answer" } };
  assert.equal(store.appendEvent(meta.id, event).message.id, "stored");
  assert.deepEqual(store.readMessages(meta.id), [event.message]);
  assert.deepEqual(fs.readFileSync(store.metaPath(meta.id)), saved);
  assert.ok(!fs.readdirSync(path.dirname(store.metaPath(meta.id))).some(name => name.endsWith(".tmp")));
  assert.throws(() => store.renameSession(meta.id, "not saved"), { code: "EPERM" });
  assert.deepEqual(fs.readFileSync(store.metaPath(meta.id)), saved);
});
