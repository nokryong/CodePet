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
