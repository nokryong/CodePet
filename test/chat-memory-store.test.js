const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ChatStore } = require("../src/chat/chat-store");
const { ChatMemoryStore, MEMORY_SCHEMA_VERSION, MAX_TEXT_LENGTH, USER_SCOPE, queryTerms } = require("../src/chat/chat-memory-store");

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

function readScopeLogs(root) {
  const memory = path.join(root, "memory");
  return fs.readdirSync(memory, { withFileTypes: true }).filter(entry => entry.isDirectory())
    .flatMap(entry => fs.readdirSync(path.join(memory, entry.name)).map(name => fs.readFileSync(path.join(memory, entry.name, name), "utf8")))
    .join("\n");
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

test("old completed work uses a short result for general questions and full text for detail queries", t => {
  const now = clock();
  const store = new ChatMemoryStore({ root: temporaryRoot(t), now });
  const text = "검색창의 멈춤 문제를 수정했다. 초기화 과정에서 비어 있던 목록과 캐시를 정리하고 재시작 시 자동으로 마지막 필터를 복원하도록 변경했다. 커밋 abc1234.";
  const item = store.remember(PROJECT, { type: "fact", key: "검색창", text }).memory;
  const find = (query, options) => store.snapshot(PROJECT, { query, ...options }).memories.find(m => m.id === item.id);
  assert.equal(find("검색창").text, text);
  now.advance();
  store.remember(PROJECT, { type: "fact", text: "다음 작업 완료" });
  const short = find("검색창", { maxChars: 40 });
  assert.equal(short.text, "검색창의 멈춤 문제를 수정했다. (abc1234)");
  assert.equal(short.summarized, true);
  const { applyMemoryUpdates, memoryContext } = require("../src/chat/chat-memory-protocol");
  const memory = { projectId: PROJECT, entries: [short], writable: true };
  assert.match(memoryContext(memory), /"summarized":true/);
  const results = [];
  applyMemoryUpdates(store, "session", { memory, userMessages: [],
    responseMessage: { id: "m", author: "codex", text: "간단한 결과", ts: now() },
    updates: [{ op: "remember", id: item.id, type: "fact", text: "간단한 결과", evidence: "간단한 결과" }],
    onResult: (_update, result) => results.push(result) });
  assert.equal(results[0].code, "conflict");
  assert.equal(find("검색창 자세히").text, text);
  assert.equal(find("필터 복원").text, text);
  assert.equal(find("검색창", { usage: { [item.id]: { count: 1, lastUsedAt: now() } } }).text, text);
  assert.equal(store.get(PROJECT, item.id).text, text);
  assert.equal(store.get(PROJECT, item.id).rev, 1);
  store.setPinned(PROJECT, item.id, true);
  now.advance(10 * 86400000);
  assert.equal(find("검색창").text, text);
});

test("aging alone can shorten work, never instructions, milestones or incomplete work", t => {
  const now = clock();
  const store = new ChatMemoryStore({ root: temporaryRoot(t), now });
  const text = "배경화면 수정 완료. 버튼에 가려졌던 배경의 오른쪽 상단을 복원하고 밝은 화면과 어두운 화면에 각각 어울리는 색상을 다시 선택했다.";
  const items = [{ type: "fact" }, { type: "procedure" }, { type: "decision" }, { type: "fact", importance: 4 },
    { type: "fact", suffix: " 테스트 예정." }, { type: "fact", suffix: " 배포하지 않았다." }];
  items.forEach(({ suffix = "", ...fields }, i) => store.remember(PROJECT, { ...fields, key: "항목" + i, text: text + i + suffix }));
  now.advance(8 * 86400000);
  const result = store.snapshot(PROJECT, { query: "배경화면" }).memories;
  assert.equal(result.length, items.length);
  assert.deepEqual(result.filter(item => item.summarized).map(item => item.key), ["항목0"]);
});

test("remembers fragments with provenance and survives restart", t => {
  const root = temporaryRoot(t);
  const now = clock();
  const store = new ChatMemoryStore({ root, now, deviceName: "work-laptop" });
  const saved = store.remember(PROJECT, { type: "decision", text: "  릴리스 전에   Windows 스모크 테스트를 돌린다. ", source: source(1_000) });
  assert.equal(saved.ok, true);
  assert.equal(saved.memory.text, "릴리스 전에 Windows 스모크 테스트를 돌린다.");
  // 저장한 컴퓨터 이름이 출처에 붙습니다. 이미 기기가 적힌 출처는 그대로 둡니다.
  assert.deepEqual(saved.memory.source, { sessionId: "room-a", messageId: "m1000", author: "claude", ts: 1_000, device: "work-laptop" });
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
  assert.doesNotMatch(readScopeLogs(root), /alpha|beta|room-a/);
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
  assert.equal(forClaude.ids.length, 1);

  const small = store.snapshot(PROJECT, { limit: 1 });
  assert.deepEqual(small.memories, []);
  const budget = store.snapshot(PROJECT, { query: "PostgreSQL 배포 커밋", maxChars: 15 });
  assert.ok(budget.memories.reduce((sum, memory) => sum + memory.text.length, 0) <= 15);
  assert.equal(store.snapshot("bad/id").ids.length, 0);
});

test("pins and recent user context add relevant memories without a latest-memory fallback", t => {
  const store = new ChatMemoryStore({ root: temporaryRoot(t), now: clock() });
  const remote = store.remember(PROJECT, { key: "모바일 원격", type: "decision", text: "집 PC가 켜져 있어야 원격 연결된다" }).memory;
  const pinned = store.remember(PROJECT, { key: "계정", type: "preference", text: "프로젝트 계정을 따로 쓴다", pinned: true }).memory;
  store.remember(PROJECT, { key: "테스트", type: "procedure", text: "배포 전 스모크 테스트를 실행한다" });

  assert.deepEqual(store.snapshot(PROJECT, { query: "Kubernetes" }).ids, [pinned.id]);
  assert.deepEqual(store.snapshot(PROJECT, { query: "그거 이어서 하자", context: ["밖에서 집 컴 쓰는 거"] }).ids, [pinned.id, remote.id]);
  assert.deepEqual(store.snapshot(PROJECT, { query: "집 컴 원격", excludeKeys: [" 모바일   원격 ", "계정"] }).ids, []);
  assert.deepEqual(store.snapshot(PROJECT, { query: "Kubernetes", context: ["집 PC 원격"] }).ids, [pinned.id]);
});

test("merges active memories with provenance, rejects stale revisions, and preserves pins on correction", t => {
  const root = temporaryRoot(t);
  const now = clock();
  const store = new ChatMemoryStore({ root, now });
  const first = store.remember(PROJECT, { key: "원격", type: "decision", text: "집 PC로 연결", trust: "inferred", source: source(now()) }).memory;
  now.advance();
  const second = store.remember(PROJECT, { key: "절전", type: "fact", text: "PC는 켜져 있어야 연결", source: source(now()) }).memory;
  assert.equal(first.trust, "inferred");
  assert.equal(first.pinned, false);
  const pinned = store.setPinned(PROJECT, second.id, true, { baseRev: second.rev }).memory;
  const input = { text: "켜져 있는 집 PC로 원격 연결", baseRevs: { [first.id]: first.rev, [second.id]: second.rev } };
  assert.equal(store.merge(PROJECT, [first.id, second.id], input).code, "conflict");
  assert.equal(store.list(PROJECT).length, 2);
  input.baseRevs[second.id] = pinned.rev;
  const merged = store.merge(PROJECT, [first.id, second.id], input);
  assert.equal(merged.ok, true);
  assert.deepEqual(merged.mergedIds, [first.id, second.id]);
  assert.equal(merged.memory.trust, "inferred");
  assert.equal(merged.memory.pinned, true);
  assert.deepEqual(merged.memory.source, pinned.source);
  const reopened = new ChatMemoryStore({ root, now });
  assert.deepEqual(reopened.list(PROJECT), [merged.memory]);
  assert.deepEqual(reopened.history(PROJECT, merged.memory.id).map(memory => memory.id), [first.id, second.id, merged.memory.id]);
  assert.equal(reopened.get(PROJECT, first.id).supersededBy, merged.memory.id);

  now.advance();
  const correction = reopened.correct(PROJECT, merged.memory.id, { text: merged.memory.text, source: source(now(), { author: "user" }) });
  assert.equal(correction.memory.trust, "conversation");
  assert.equal(correction.memory.pinned, true);
  assert.equal(reopened.setPinned(PROJECT, merged.memory.id, false, { baseRev: merged.memory.rev }).code, "conflict");
  const forgotten = reopened.forget(PROJECT, correction.memory.id);
  assert.deepEqual(new Set(forgotten.deleted), new Set([first.id, second.id, merged.memory.id, correction.memory.id]));
  assert.doesNotMatch(readScopeLogs(root), /켜져 있는 집 PC|집 PC로 연결|PC는 켜져 있어야/);
});

test("old evidence and inferred rewrites cannot bring back a forgotten memory after restarting", t => {
  const root = temporaryRoot(t);
  const now = clock();
  const store = new ChatMemoryStore({ root, now });
  const input = { key: "원격", text: "휴대폰에서 로그인", type: "procedure", source: source(now(), { author: "user" }) };
  const original = store.remember(PROJECT, input).memory;
  now.advance();
  store.forget(PROJECT, original.id);
  const reopened = new ChatMemoryStore({ root, now });
  assert.equal(reopened.remember(PROJECT, { ...input, key: "재로그인" }).code, "forgotten");
  assert.equal(reopened.remember(PROJECT, { ...input, text: "폰에서 다시 로그인" }).code, "forgotten");
  now.advance();
  assert.equal(reopened.remember(PROJECT, { ...input, trust: "inferred", source: source(now()) }).code, "forgotten");
  assert.equal(reopened.remember(PROJECT, { ...input, source: source(now(), { author: "user" }) }).ok, true);
});

test("two devices merging the same sources independently converge on one result", t => {
  const root = temporaryRoot(t);
  const now = clock();
  const home = new ChatMemoryStore({ root, now, deviceId: "home" });
  const laptop = new ChatMemoryStore({ root, now, deviceId: "laptop" });
  const first = home.remember(PROJECT, { key: "첫째", type: "fact", text: "첫 번째 기록" }).memory;
  const second = home.remember(PROJECT, { key: "둘째", type: "fact", text: "두 번째 기록" }).memory;
  laptop.list(PROJECT);
  const mergedAtHome = home.merge(PROJECT, [first.id, second.id], { key: "집", text: "집에서 합친 기록" }).memory;
  now.advance();
  const mergedAtLaptop = laptop.merge(PROJECT, [second.id, first.id], { key: "노트북", text: "노트북에서 합친 기록" }).memory;
  home.reload();
  laptop.reload();
  assert.deepEqual(home.list(PROJECT), [mergedAtLaptop]);
  assert.deepEqual(home.list(PROJECT), laptop.list(PROJECT));
  assert.equal(home.get(PROJECT, mergedAtHome.id).supersededBy, mergedAtLaptop.id);
});

test("legacy v1 files migrate into the device log and newer logs stay read-only", t => {
  const root = temporaryRoot(t);
  const dir = path.join(root, "memory");
  fs.mkdirSync(dir, { recursive: true });
  const legacy = {
    schemaVersion: 1, projectId: PROJECT, revision: 2, memories: [
      { id: "a", type: "fact", text: "예전 기억", status: "active", trust: "conversation", rev: 1, createdAt: 1, updatedAt: 1, source: source(1), supersedes: null, supersededBy: null, reason: null },
      { id: "b", status: "deleted", text: "", rev: 2, createdAt: 1, updatedAt: 2, source: null },
    ],
  };
  fs.writeFileSync(path.join(dir, `${PROJECT}.json`), JSON.stringify(legacy), "utf8");
  const store = new ChatMemoryStore({ root, now: clock(5), deviceId: "home" });
  assert.deepEqual(store.list(PROJECT).map(memory => memory.text), ["예전 기억"]);
  assert.ok(fs.existsSync(path.join(dir, `${PROJECT}.json.migrated-5`)));
  assert.ok(fs.existsSync(path.join(dir, `local-${PROJECT}`, "home.jsonl")));

  fs.mkdirSync(path.join(dir, `local-${OTHER}`), { recursive: true });
  fs.writeFileSync(path.join(dir, `local-${OTHER}`, "future.jsonl"), `${JSON.stringify({ v: MEMORY_SCHEMA_VERSION + 1, record: {} })}\n`, "utf8");
  assert.equal(store.remember(OTHER, { type: "fact", text: "쓰면 안 됨" }).code, "read_only");
  assert.equal(fs.existsSync(path.join(dir, `local-${OTHER}`, "home.jsonl")), false);
});

test("follows the chat store's read-only state and root", t => {
  const root = temporaryRoot(t);
  const chatStore = new ChatStore({ root }).init();
  const memory = ChatMemoryStore.forChatStore(chatStore);
  assert.equal(memory.remember(PROJECT, { type: "fact", text: "쓰기 가능" }).ok, true);
  chatStore.close();
  assert.equal(memory.remember(PROJECT, { type: "fact", text: "닫힌 뒤" }).code, "read_only");
  assert.equal(memory.dropProject(PROJECT), false);
  assert.match(readScopeLogs(root), /쓰기 가능/);
});

test("devices sharing a synced folder converge on the same memory", t => {
  const root = temporaryRoot(t);
  const now = clock();
  const home = new ChatMemoryStore({ root, now, deviceId: "home" });
  const laptop = new ChatMemoryStore({ root, now, deviceId: "laptop" });
  const base = home.remember(PROJECT, { type: "decision", key: "port", text: "포트는 3000", source: source(1_000) }).memory;
  laptop.reload();
  assert.equal(laptop.get(PROJECT, base.id).text, "포트는 3000");

  // 동기화 전 두 기기가 같은 기억을 따로 고쳤습니다. 나중에 한 말이 현재 값입니다.
  now.advance(5);
  home.correct(PROJECT, base.id, { text: "포트는 4000", source: source(1_010) });
  laptop.correct(PROJECT, base.id, { text: "포트는 5000", source: source(1_020) });
  home.reload();
  laptop.reload();
  assert.deepEqual(home.list(PROJECT).map(memory => memory.text), ["포트는 5000"]);
  assert.deepEqual(laptop.list(PROJECT).map(memory => memory.text), ["포트는 5000"]);
  assert.deepEqual(home.snapshot(PROJECT), laptop.snapshot(PROJECT));
  assert.ok(home.list(PROJECT, { includeHistory: true }).some(memory => memory.text === "포트는 4000"));

  // 각 기기는 자기 로그 파일에만 씁니다.
  const files = fs.readdirSync(path.join(root, "memory", `local-${PROJECT}`)).sort();
  assert.deepEqual(files, ["home.jsonl", "laptop.jsonl"]);
});

test("forgetting on one device wins over edits elsewhere and each device scrubs its own log", t => {
  const root = temporaryRoot(t);
  const now = clock();
  const home = new ChatMemoryStore({ root, now, deviceId: "home" });
  const laptop = new ChatMemoryStore({ root, now, deviceId: "laptop" });
  const base = home.remember(PROJECT, { type: "preference", text: "비밀 alpha", source: source(1_000) }).memory;
  laptop.reload();
  now.advance();
  laptop.correct(PROJECT, base.id, { text: "비밀 beta", source: source(1_005) });
  home.forget(PROJECT, base.id);
  home.reload();
  laptop.reload();
  assert.deepEqual(home.list(PROJECT, { includeHistory: true }), []);
  assert.deepEqual(laptop.list(PROJECT, { includeHistory: true }), []);
  assert.doesNotMatch(readScopeLogs(root), /alpha|beta/);
});

test("the same git repository shares memory across project ids, and local memory upgrades on first commit", t => {
  const root = temporaryRoot(t);
  const sha = "a".repeat(40);
  let committed = false;
  const workspaces = { [PROJECT]: "C:/work/codepet", [OTHER]: "D:/clone/codepet" };
  const store = new ChatMemoryStore({
    root, now: clock(), deviceId: "home",
    resolveWorkspace: id => workspaces[id] || null,
    rootCommit: workspace => (committed && workspace ? sha : null),
  });
  store.remember(PROJECT, { type: "fact", text: "커밋 전 기억" });
  assert.ok(fs.existsSync(path.join(root, "memory", `local-${PROJECT}`)));

  committed = true;
  store.reload();
  assert.deepEqual(store.list(PROJECT).map(memory => memory.text), ["커밋 전 기억"]);
  assert.deepEqual(store.list(OTHER).map(memory => memory.text), ["커밋 전 기억"]);
  assert.equal(store.snapshot(OTHER).scopeKey, `git-${sha}`);
  assert.deepEqual(store.syncableScopes(), [`git-${sha}`]);
  assert.equal(store.dropProject(PROJECT), false);
  assert.ok(fs.existsSync(path.join(root, "memory", `git-${sha}`)));
});

test("personal memory lives in the user scope, separate from projects", t => {
  const root = temporaryRoot(t);
  const store = new ChatMemoryStore({ root, now: clock(), deviceId: "home" });
  store.remember(USER_SCOPE, { type: "preference", text: "답변은 짧게" });
  store.remember(PROJECT, { type: "decision", text: "이 프로젝트 리뷰는 자세히" });
  assert.deepEqual(store.list(USER_SCOPE).map(memory => memory.text), ["답변은 짧게"]);
  assert.deepEqual(store.list(PROJECT).map(memory => memory.text), ["이 프로젝트 리뷰는 자세히"]);
  assert.equal(store.snapshot(USER_SCOPE).scopeKey, "user");
  assert.deepEqual(store.syncableScopes(), ["user"]);
});

test("memory weight favours used, user-backed, recent memories and never fades pinned ones", () => {
  const { score, shouldArchive } = require("../src/chat/chat-memory-weight");
  const day = 24 * 60 * 60 * 1000;
  const now = 400 * day;
  const base = { status: "active", type: "fact", createdAt: 0, updatedAt: 0, source: { author: "claude", ts: 0 } };
  const fresh = { ...base, createdAt: now, updatedAt: now, source: { author: "claude", ts: now } };
  assert.ok(score(fresh, null, now) > score(base, null, now));
  assert.ok(score(base, { count: 20, lastUsedAt: now - day }, now) > score(base, null, now));
  assert.ok(score({ ...base, source: { author: "user", ts: 0 } }, null, now) > score(base, null, now));
  assert.ok(score({ ...base, type: "preference" }, null, now) > score({ ...base, type: "error" }, null, now));
  assert.equal(score({ ...base, pinned: true }, null, now), 1);
  assert.equal(shouldArchive({ ...base, type: "error", trust: "inferred" }, null, now), true);
  assert.equal(shouldArchive({ ...base, type: "preference", source: { author: "user", ts: 0 } }, null, now), false);
  assert.equal(shouldArchive({ ...base, type: "error", pinned: true }, null, now), false);
});

test("faded memories sleep instead of being deleted, stay searchable, and wake when used or repeated", t => {
  const day = 24 * 60 * 60 * 1000;
  const now = clock(1_000);
  const store = new ChatMemoryStore({ root: temporaryRoot(t), now });
  let usage = {};
  store.setUsageSource(() => usage);
  const old = store.remember(PROJECT, { key: "빌드 오류", type: "error", text: "예전 빌드 캐시 오류는 캐시 삭제로 해결", trust: "inferred", source: source(1_000) }).memory;
  const kept = store.remember(PROJECT, { key: "말투", type: "preference", text: "설명은 짧게", source: source(1_000, { author: "user" }) }).memory;
  now.advance(300 * day);

  const first = store.rebalance(PROJECT);
  assert.deepEqual(first.archived, [old.id]);
  assert.equal(store.get(PROJECT, old.id).archived, true);
  assert.equal(store.get(PROJECT, kept.id).archived, undefined);
  // 잠든 기억은 평소 매칭에서 빠지지만, 질문과 여러 낱말이 맞으면 더듬어 꺼냅니다.
  assert.ok(!store.snapshot(PROJECT, { query: "빌드 속도" }).ids.includes(old.id));
  const recalled = store.snapshot(PROJECT, { query: "빌드 캐시 오류" }).memories.find(memory => memory.id === old.id);
  assert.equal(recalled?.selectedBy, "recall");
  assert.equal(store.search(PROJECT, "빌드 캐시 오류").results[0].id, old.id);
  assert.equal(store.list(PROJECT, { includeArchived: false }).some(memory => memory.id === old.id), false);
  const weighted = store.list(PROJECT, { withWeight: true }).find(memory => memory.id === old.id);
  assert.ok(weighted.score < weighted.usage.count + 1 && weighted.usage.count === 0);

  now.advance(day);
  usage = { [old.id]: { count: 1, lastUsedAt: now() } };
  assert.deepEqual(store.rebalance(PROJECT).restored, [old.id]);
  assert.equal(store.get(PROJECT, old.id).archived, undefined);

  usage = {};
  now.advance(300 * day);
  assert.deepEqual(store.rebalance(PROJECT).archived, [old.id]);
  const again = store.remember(PROJECT, { type: "error", text: "예전 빌드 캐시 오류는 캐시 삭제로 해결", source: source(now()) });
  assert.equal(again.restored, true);
  assert.equal(store.get(PROJECT, old.id).archived, undefined);
  assert.equal(store.setArchived(PROJECT, kept.id, true).ok, true);
  assert.equal(store.setPinned(PROJECT, kept.id, true).ok, true);
  assert.equal(store.get(PROJECT, kept.id).archived, undefined);
});

test("snapshots add well-used core memories but only count query matches as use", t => {
  const now = clock(1_000);
  const store = new ChatMemoryStore({ root: temporaryRoot(t), now });
  const told = store.remember(PROJECT, { key: "말투", type: "preference", text: "설명은 짧게 한다", source: source(1_000, { author: "user" }) }).memory;
  const agent = store.remember(PROJECT, { key: "배포", type: "decision", text: "배포는 금요일에 하지 않는다", source: source(1_000) }).memory;
  const match = store.remember(PROJECT, { key: "원격", type: "fact", text: "원격 연결은 tsnet으로 한다", source: source(1_000) }).memory;

  const plain = store.snapshot(PROJECT, { query: "원격 연결" });
  assert.deepEqual(plain.ids, [match.id, told.id]);
  assert.deepEqual(plain.memories.map(memory => memory.selectedBy), ["match", "core"]);

  const used = store.snapshot(PROJECT, { query: "원격 연결", usage: { [agent.id]: { count: 5, lastUsedAt: now() } } });
  assert.ok(used.ids.includes(agent.id));
  assert.equal(used.memories.find(memory => memory.id === agent.id).selectedBy, "core");
});

test("older work results fade as later work piles up, but unfinished work and lasting user rules stay", () => {
  const { score, shouldArchive, episodeClock } = require("../src/chat/chat-memory-weight");
  const day = 24 * 60 * 60 * 1000;
  const now = 30 * day;
  const work = ts => ({ status: "active", type: "fact", createdAt: ts, updatedAt: ts, source: { author: "claude", ts } });
  const first = work(day);
  const later = Array.from({ length: 30 }, (_, index) => work(day + (index + 1) * 1000));
  const episodes = episodeClock([first, ...later]);
  // 같은 나이라도 뒤에 다른 작업이 많이 쌓이면 먼저 끝난 작업이 더 흐려집니다.
  assert.ok(score(first, null, now, episodes) < score(later.at(-1), null, now, episodes));
  assert.ok(score(first, null, now, episodes) < score(first, null, now));
  assert.equal(shouldArchive(first, null, now, episodes), true);
  // 다시 쓰인 뒤로는 그 뒤에 쌓인 작업만 셉니다.
  assert.equal(shouldArchive(first, { count: 1, lastUsedAt: now - 1000 }, now, episodes), false);
  // 아직 남은 작업은 다른 작업이 쌓여도 끝날 때까지 추가로 흐려지지 않습니다.
  const pending = { ...first, text: "Android APK 서명은 아직 못 했다" };
  assert.equal(score(pending, null, now, episodes), score(pending, null, now));
  // 직접 말한 선호는 오래 지나도 잠들지 않고, 에이전트가 남긴 결정은 결국 잠듭니다.
  const old = 3650 * day;
  const told = { ...work(0), type: "preference", source: { author: "user", ts: 0 } };
  assert.equal(shouldArchive(told, null, old), false);
  assert.equal(shouldArchive({ ...work(0), type: "decision" }, null, old), true);
  assert.equal(shouldArchive({ ...work(0), type: "decision", importance: 5 }, null, old), false);
});

test("faded memories stay out of snapshots without a sleep run and bring linked details when recalled", t => {
  const day = 24 * 60 * 60 * 1000;
  const now = clock(1_000);
  const store = new ChatMemoryStore({ root: temporaryRoot(t), now });
  const event = { sessionId: "room-x", messageId: "m-launch", author: "user", ts: 1_000 };
  const launch = store.remember(PROJECT, { key: "첫 출시", type: "decision", text: "첫 출시는 금요일 저녁 데모로 진행한다",
    source: event }).memory;
  const lunch = store.remember(PROJECT, { key: "출시 점심", type: "fact", text: "그날 팀 점심은 김치찌개였다",
    source: { ...event, author: "claude", messageId: "m-lunch", ts: 2_000 } }).memory;
  const stranger = store.remember(PROJECT, { key: "다른 방", type: "fact", text: "다른 방 메모",
    source: { sessionId: "room-y", messageId: "m-other", author: "claude", ts: 2_000 } }).memory;
  now.advance(400 * day);

  // 수면 정리를 돌리지 않아도 흐려진 기억은 평소 매칭에서 빠집니다.
  assert.equal(store.get(PROJECT, lunch.id).archived, undefined);
  assert.ok(!store.snapshot(PROJECT, { query: "점심" }).ids.includes(lunch.id));
  assert.equal(store.search(PROJECT, "점심", { includeArchived: false }).results.length, 0);
  assert.equal(store.search(PROJECT, "점심").results[0].dormant, true);

  // 같은 자리에서 생긴 중요한 사건이 떠오르면 잊힌 세부도 함께 떠오릅니다.
  const recalled = store.snapshot(PROJECT, { query: "첫 출시 데모" });
  assert.equal(recalled.memories.find(memory => memory.id === launch.id).selectedBy, "match");
  assert.equal(recalled.memories.find(memory => memory.id === lunch.id)?.selectedBy, "linked");
  assert.ok(!recalled.ids.includes(stranger.id));
});

test("search ranks a sharper memory above a faded one that matches the same words", t => {
  const day = 24 * 60 * 60 * 1000;
  const now = clock(1_000);
  const store = new ChatMemoryStore({ root: temporaryRoot(t), now });
  const old = store.remember(PROJECT, { key: "빌드 방법", type: "fact", text: "예전 빌드는 Go 없이 했다", source: source(1_000) }).memory;
  now.advance(100 * day);
  const fresh = store.remember(PROJECT, { key: "빌드 방법 새", type: "fact", text: "지금 빌드는 Go 임시 폴더로 한다", source: source(now()) }).memory;
  assert.deepEqual(store.search(PROJECT, "빌드 방법").results.map(memory => memory.id), [fresh.id, old.id]);
});

test("compaction keeps one current line per memory in my own log and changes nothing else", t => {
  const root = temporaryRoot(t);
  const now = clock(1_000);
  const store = new ChatMemoryStore({ root, now, deviceId: "device-a" });
  const other = new ChatMemoryStore({ root, now, deviceId: "device-b" });
  const first = store.remember(PROJECT, { key: "계정", type: "decision", text: "nokryong 계정으로 커밋한다", source: source(now.advance()) }).memory;
  const second = store.correct(PROJECT, first.id, { text: "nokryong noreply 주소로 커밋한다", source: source(now.advance()) }).memory;
  store.setPinned(PROJECT, second.id, true);
  store.setPinned(PROJECT, second.id, false);
  const gone = store.remember(PROJECT, { type: "fact", text: "지울 기억", source: source(now.advance()) }).memory;
  store.forget(PROJECT, gone.id);
  other.remember(PROJECT, { type: "fact", text: "다른 PC 기억", source: source(now.advance()) });
  const key = store.scopeKey(PROJECT);
  const otherLog = fs.readFileSync(other.logPath(key, "device-b"), "utf8");
  store.reload();
  const before = new ChatMemoryStore({ root, now, deviceId: "device-a" }).list(PROJECT, { includeHistory: true });

  const result = store.compactScope(key);
  assert.ok(result.after < result.before);
  const lines = fs.readFileSync(store.logPath(key, "device-a"), "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.equal(new Set(lines.map(line => line.record.id)).size, lines.length);
  assert.ok(lines.some(line => line.record.id === gone.id && line.record.status === "deleted" && !line.record.text));
  assert.equal(fs.readFileSync(other.logPath(key, "device-b"), "utf8"), otherLog);
  assert.deepEqual(new ChatMemoryStore({ root, now, deviceId: "device-a" }).list(PROJECT, { includeHistory: true }), before);
  assert.deepEqual(store.compactScope(key), { before: result.after, after: result.after });
});

test("non-git project folders get a synced name tag so every PC shares one project memory", t => {
  const root = temporaryRoot(t);
  const homeFolder = path.join(root, "drive-home", "My project");
  const vmFolder = path.join(root, "drive-vm", "My project");
  fs.mkdirSync(homeFolder, { recursive: true });
  fs.mkdirSync(vmFolder, { recursive: true });
  fs.mkdirSync(path.join(root, "repo", ".git"), { recursive: true });
  const now = clock(1_000);
  const home = new ChatMemoryStore({ root: path.join(root, "home"), now, deviceId: "home-pc", rootCommit: () => null,
    resolveWorkspace: id => (id === PROJECT ? homeFolder : path.join(root, "repo")) });

  // 이 PC에만 있던 기억은 이름표가 생기면 공유 범위로 옮겨집니다.
  const before = new ChatMemoryStore({ root: path.join(root, "home"), now, deviceId: "home-pc", rootCommit: () => null,
    resolveWorkspace: () => null });
  const local = before.remember(PROJECT, { type: "decision", text: "원고는 드라이브 폴더에 둔다", source: source(now.advance()) }).memory;
  assert.equal(before.scopeKey(PROJECT), `local-${PROJECT}`);

  const keys = home.adoptProjects([PROJECT, OTHER]);
  assert.match(keys[PROJECT], /^shared-[0-9a-f]{32}$/);
  assert.equal(keys[OTHER], `local-${OTHER}`);
  assert.equal(fs.existsSync(path.join(root, "repo", ".codepet")), false);
  assert.equal(home.get(PROJECT, local.id).text, "원고는 드라이브 폴더에 둔다");
  assert.ok(home.syncableScopes().includes(keys[PROJECT]));

  // 구글 드라이브가 이름표를 다른 PC로 옮겨 준 상황입니다. 드라이브 문자나 경로가 달라도 같은 범위가 됩니다.
  fs.mkdirSync(path.join(vmFolder, ".codepet"));
  fs.copyFileSync(path.join(homeFolder, ".codepet", "project.json"), path.join(vmFolder, ".codepet", "project.json"));
  const vm = new ChatMemoryStore({ root: path.join(root, "vm"), now, deviceId: "vm-pc", rootCommit: () => null,
    resolveWorkspace: () => vmFolder });
  assert.equal(vm.scopeKey(OTHER), keys[PROJECT]);

  // 두 PC가 동시에 이름표를 만들어 드라이브가 한쪽으로 정리하면, 사라진 이름표의 기억도 가져옵니다.
  const replaced = "0123456789abcdef0123456789abcdef";
  fs.writeFileSync(path.join(homeFolder, ".codepet", "project.json"), JSON.stringify({ format: "CodePet project", version: 1, id: replaced }));
  const later = new ChatMemoryStore({ root: path.join(root, "home"), now, deviceId: "home-pc", rootCommit: () => null,
    resolveWorkspace: () => homeFolder });
  assert.equal(later.scopeKey(PROJECT), `shared-${replaced}`);
  assert.equal(later.get(PROJECT, local.id).text, "원고는 드라이브 폴더에 둔다");
});

test("a source that already names its computer keeps it, and a store without a name adds none", t => {
  const store = new ChatMemoryStore({ root: temporaryRoot(t), now: clock(), deviceName: "work-laptop" });
  const kept = store.remember(PROJECT, { type: "fact", text: "다른 컴퓨터에서 저장한 기억", source: source(1_000, { device: "home-pc" }) });
  assert.equal(kept.memory.source.device, "home-pc");
  const unnamed = new ChatMemoryStore({ root: temporaryRoot(t), now: clock(), deviceName: null });
  assert.equal("device" in unnamed.remember(PROJECT, { type: "fact", text: "이름 없는 컴퓨터", source: source(1_000) }).memory.source, false);
});

test("a user instruction survives four ordinary matches without manufacturing usage", t => {
  const store = new ChatMemoryStore({ root: temporaryRoot(t) });
  const add = (key, type, text, extra) => store.remember(USER_SCOPE, { key, type, text, source: { author: "user" }, ...extra }).memory;
  const guide = add("화면 원칙", "procedure", "기존 배치와 대조한다", { importance: 5 });
  for (let i = 0; i < 5; i++) add("로그 " + i, "fact", "설정 색상 변경 " + i);
  const result = store.snapshot(USER_SCOPE, { query: "설정 색상", limit: 4, maxChars: 900 });
  assert.equal(result.ids.length, 4);
  assert.equal(result.memories[0].id, guide.id);
  assert.equal(result.memories[0].selectedBy, "core");
  assert.equal(store.snapshot(USER_SCOPE, { query: "화면" }).memories[0].selectedBy, "match");
});

test("Korean retrieval expands spacing and technical synonyms while keeping identifiers intact", t => {
  const store = new ChatMemoryStore({ root: temporaryRoot(t) });
  const add = (key, text) => store.remember(PROJECT, { key, type: "fact", text }).memory.id;
  const release = add("절차", "배포 전에는 Windows에서 스모크 테스트를 실행한다.");
  const policy = add("안내", "자동 승인을 허용하지 않는다.");
  const version = add("버전", "v1.8.21 src/ui/a.js alpha_PC abc1234");
  add("별개", "v18.2.1 other/ui/a.js alpha_PC2 abc12345");
  const find = query => store.search(PROJECT, query).results.map(r => r.id);
  for (const q of ["배포전에 뭐 해?", "릴리스 직전에 윈도우에서 뭘 돌리기로 했지?"]) assert.equal(find(q)[0], release);
  assert.equal(find("자동승인 허용돼?")[0], policy);
  for (const q of ["v1.8.21", "src/ui/a.js", "alpha_PC", "abc1234"]) assert.deepEqual(find(q), [version]);
  assert.deepEqual(find("v1.8.2"), []);
});
