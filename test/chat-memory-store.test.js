const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ChatStore } = require("../src/chat/chat-store");
const { ChatMemoryStore, MEMORY_SCHEMA_VERSION, MAX_TEXT_LENGTH, queryTerms } = require("../src/chat/chat-memory-store");

const PROJECT = "11111111-2222-4333-8444-555555555555";
const OTHER = "66666666-7777-4888-9999-000000000000";

function temporaryRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-memory-"));
  t.after(() => {
    assert.ok(fs.realpathSync(root).startsWith(fs.realpathSync(os.tmpdir()) + path.sep));
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

function clock(start = 1_000) {
  let value = start;
  const now = () => value;
  now.advance = (ms = 1) => { value += ms; return value; };
  return now;
}

function source(ts, extra = {}) {
  return { sessionId: "room-a", messageId: `m${ts}`, author: "claude", ts, ...extra };
}

test("remembers fragments with provenance and survives restart", t => {
  const root = temporaryRoot(t);
  const now = clock();
  const store = new ChatMemoryStore({ root, now });
  const saved = store.remember(PROJECT, { type: "decision", text: "  릴리스 전에   Windows 스모크 테스트를 돌린다. ", source: source(1_000) });
  assert.equal(saved.ok, true);
  assert.equal(saved.memory.text, "릴리스 전에 Windows 스모크 테스트를 돌린다.");
  assert.deepEqual(saved.memory.source, { sessionId: "room-a", messageId: "m1000", author: "claude", ts: 1_000 });
  assert.equal(saved.memory.trust, "conversation");
  assert.equal(store.revision(PROJECT), 1);

  const reopened = new ChatMemoryStore({ root, now });
  assert.deepEqual(reopened.list(PROJECT), [saved.memory]);
  assert.equal(reopened.revision(PROJECT), 1);
});

test("rejects invalid input and deduplicates identical active memories", t => {
  const store = new ChatMemoryStore({ root: temporaryRoot(t), now: clock() });
  assert.equal(store.remember("../escape", { type: "fact", text: "x" }).code, "invalid_project");
  assert.equal(store.remember(PROJECT, { type: "rumor", text: "x" }).code, "invalid_type");
  assert.equal(store.remember(PROJECT, { type: "fact", text: "   " }).code, "empty_text");
  const long = store.remember(PROJECT, { type: "fact", text: "a".repeat(MAX_TEXT_LENGTH + 50) });
  assert.equal(long.memory.text.length, MAX_TEXT_LENGTH);

  const first = store.remember(PROJECT, { type: "fact", text: "테스트는 Vitest로 돌린다" });
  const again = store.remember(PROJECT, { type: "fact", text: "테스트는  vitest로 돌린다" });
  assert.equal(again.deduped, true);
  assert.equal(again.memory.id, first.memory.id);
  assert.equal(store.list(PROJECT).length, 2);
});

test("projects are isolated from each other", t => {
  const store = new ChatMemoryStore({ root: temporaryRoot(t), now: clock() });
  store.remember(PROJECT, { type: "fact", text: "DB는 PostgreSQL 15" });
  assert.equal(store.search(OTHER, "PostgreSQL").status, "no_evidence");
  assert.equal(store.list(OTHER).length, 0);
  assert.equal(store.search(PROJECT, "PostgreSQL").status, "found");
});

test("search reports found, partial, and no_evidence with Korean particles stripped", t => {
  const store = new ChatMemoryStore({ root: temporaryRoot(t), now: clock() });
  store.remember(PROJECT, { type: "procedure", text: "배포 전에 Windows 스모크 테스트 실행" });
  store.remember(PROJECT, { type: "error", text: "Electron 창이 깜빡이는 문제는 GPU 플래그로 해결" });

  const found = store.search(PROJECT, "배포는 어떻게 해?");
  assert.equal(found.results[0].text, "배포 전에 Windows 스모크 테스트 실행");

  const partial = store.search(PROJECT, "배포 Linux");
  assert.equal(partial.status, "partial");
  assert.deepEqual(partial.uncoveredTerms, ["linux"]);

  const none = store.search(PROJECT, "Kubernetes");
  assert.equal(none.status, "no_evidence");
  assert.deepEqual(none.results, []);
  assert.deepEqual(queryTerms("테스트는 Vitest로"), ["테스트", "vitest"]);
});

test("conversation corrections supersede the old value and keep history", t => {
  const now = clock();
  const store = new ChatMemoryStore({ root: temporaryRoot(t), now });
  const old = store.remember(PROJECT, { type: "decision", text: "배포 전에 Linux 스모크 테스트", source: source(1_000) }).memory;
  now.advance(10);
  const fixed = store.correct(PROJECT, old.id, {
    text: "배포 전에 Windows 스모크 테스트", reason: "주인님 정정", source: source(1_010, { author: "user" }),
  });
  assert.equal(fixed.ok, true);
  assert.equal(fixed.previous.status, "superseded");
  assert.equal(fixed.previous.supersededBy, fixed.memory.id);
  assert.equal(fixed.memory.supersedes, old.id);

  assert.deepEqual(store.list(PROJECT).map(memory => memory.text), ["배포 전에 Windows 스모크 테스트"]);
  assert.equal(store.search(PROJECT, "Linux").status, "no_evidence");
  assert.deepEqual(store.history(PROJECT, old.id).map(memory => memory.text),
    ["배포 전에 Linux 스모크 테스트", "배포 전에 Windows 스모크 테스트"]);
  assert.equal(store.list(PROJECT, { includeHistory: true }).length, 2);

  const same = store.correct(PROJECT, fixed.memory.id, { text: "배포 전에 windows 스모크 테스트", source: source(1_020) });
  assert.equal(same.unchanged, true);
});

test("concurrent corrections never let an older edit overwrite the newer value", t => {
  const now = clock();
  const store = new ChatMemoryStore({ root: temporaryRoot(t), now });
  const base = store.remember(PROJECT, { type: "decision", text: "포트는 3000", source: source(1_000) }).memory;

  // 두 에이전트가 같은 rev를 보고 동시에 고치려는 상황입니다.
  const fromCodex = store.correct(PROJECT, base.id, { text: "포트는 4000", baseRev: base.rev, source: source(1_020) });
  const fromAgy = store.correct(PROJECT, base.id, { text: "포트는 5000", baseRev: base.rev, source: source(1_030) });
  assert.equal(fromCodex.ok, true);
  assert.equal(fromAgy.ok, false);
  assert.equal(fromAgy.code, "conflict");
  assert.equal(fromAgy.current.text, "포트는 4000");

  // 더 먼저 한 말이 늦게 처리돼도 최신 값을 덮지 않습니다.
  const late = store.correct(PROJECT, fromCodex.memory.id, { text: "포트는 2000", source: source(1_010) });
  assert.equal(late.code, "stale");
  assert.deepEqual(store.list(PROJECT).map(memory => memory.text), ["포트는 4000"]);

  // 최신 rev를 기준으로 다시 고치면 반영됩니다.
  const retry = store.correct(PROJECT, fromAgy.current.id, { text: "포트는 5000", baseRev: fromAgy.current.rev, source: source(1_030) });
  assert.equal(retry.ok, true);
  assert.deepEqual(store.list(PROJECT).map(memory => memory.text), ["포트는 5000"]);
});

test("forget removes the whole chain and its text from disk", t => {
  const root = temporaryRoot(t);
  const now = clock();
  const store = new ChatMemoryStore({ root, now });
  const first = store.remember(PROJECT, { type: "preference", text: "비밀 메모 alpha", source: source(1_000) }).memory;
  const second = store.correct(PROJECT, first.id, { text: "비밀 메모 beta", source: source(1_001) }).memory;
  const result = store.forget(PROJECT, first.id);
  assert.deepEqual(result.deleted, [first.id, second.id]);
  assert.equal(store.list(PROJECT, { includeHistory: true }).length, 0);
  assert.equal(store.get(PROJECT, second.id), null);
  assert.deepEqual(store.history(PROJECT, first.id), []);
  assert.equal(store.forget(PROJECT, second.id).code, "not_found");
  assert.equal(store.correct(PROJECT, second.id, { text: "되살리기" }).code, "not_found");
  const disk = fs.readFileSync(path.join(root, "memory", `${PROJECT}.json`), "utf8");
  assert.doesNotMatch(disk, /alpha|beta|room-a/);
});

test("forget with a stale base revision reports the current value instead", t => {
  const store = new ChatMemoryStore({ root: temporaryRoot(t), now: clock() });
  const base = store.remember(PROJECT, { type: "fact", text: "앱 이름은 CodePet", source: source(1_000) }).memory;
  store.correct(PROJECT, base.id, { text: "앱 이름은 CodePet 2", source: source(1_001) });
  const result = store.forget(PROJECT, base.id, { baseRev: base.rev });
  assert.equal(result.code, "conflict");
  assert.equal(result.current.text, "앱 이름은 CodePet 2");
  assert.equal(store.list(PROJECT).length, 1);
});

test("snapshot is identical for every reader of the same revision and respects budgets", t => {
  const now = clock();
  const store = new ChatMemoryStore({ root: temporaryRoot(t), now });
  store.remember(PROJECT, { type: "fact", text: "DB는 PostgreSQL 15", source: source(now()) });
  now.advance();
  store.remember(PROJECT, { type: "procedure", text: "배포 전에 Windows 스모크 테스트", source: source(now()) });
  now.advance();
  store.remember(PROJECT, { type: "preference", text: "커밋 메시지는 영어로", source: source(now()) });

  const forClaude = store.snapshot(PROJECT, { query: "PostgreSQL 버전?" });
  const forCodex = store.snapshot(PROJECT, { query: "PostgreSQL 버전?" });
  assert.deepEqual(forClaude, forCodex);
  assert.equal(forClaude.revision, 3);
  assert.equal(forClaude.memories[0].text, "DB는 PostgreSQL 15");
  assert.equal(forClaude.ids.length, 3);

  const small = store.snapshot(PROJECT, { limit: 1 });
  assert.deepEqual(small.memories.map(memory => memory.text), ["커밋 메시지는 영어로"]);
  const budget = store.snapshot(PROJECT, { maxChars: 15 });
  assert.ok(budget.memories.reduce((sum, memory) => sum + memory.text.length, 0) <= 15);
  assert.equal(store.snapshot("bad/id").ids.length, 0);
});

test("corrupt files are set aside and newer schemas stay read-only", t => {
  const root = temporaryRoot(t);
  const dir = path.join(root, "memory");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${PROJECT}.json`), "{broken", "utf8");
  const store = new ChatMemoryStore({ root, now: clock(5) });
  assert.equal(store.remember(PROJECT, { type: "fact", text: "새 기억" }).ok, true);
  assert.ok(fs.existsSync(path.join(dir, `${PROJECT}.json.corrupt-5`)));

  const newer = { schemaVersion: MEMORY_SCHEMA_VERSION + 1, projectId: OTHER, revision: 7, memories: [] };
  fs.writeFileSync(path.join(dir, `${OTHER}.json`), JSON.stringify(newer), "utf8");
  assert.equal(store.remember(OTHER, { type: "fact", text: "쓰면 안 됨" }).code, "read_only");
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, `${OTHER}.json`), "utf8")), newer);
});

test("follows the chat store's read-only state and root", t => {
  const root = temporaryRoot(t);
  const chatStore = new ChatStore({ root }).init();
  const memory = ChatMemoryStore.forChatStore(chatStore);
  assert.equal(memory.remember(PROJECT, { type: "fact", text: "쓰기 가능" }).ok, true);
  chatStore.close();
  assert.equal(memory.remember(PROJECT, { type: "fact", text: "닫힌 뒤" }).code, "read_only");
  assert.equal(memory.dropProject(PROJECT), false);
  assert.ok(fs.existsSync(path.join(root, "memory", `${PROJECT}.json`)));
});
