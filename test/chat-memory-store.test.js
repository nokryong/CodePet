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
  assert.equal(forClaude.ids.length, 3);

  const small = store.snapshot(PROJECT, { limit: 1 });
  assert.deepEqual(small.memories.map(memory => memory.text), ["커밋 메시지는 영어로"]);
  const budget = store.snapshot(PROJECT, { maxChars: 15 });
  assert.ok(budget.memories.reduce((sum, memory) => sum + memory.text.length, 0) <= 15);
  assert.equal(store.snapshot("bad/id").ids.length, 0);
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

// 두 PC가 각자 폴더를 쓰고, sync()는 동기화 저장소처럼 자기 로그 파일만 서로에게 복사합니다.
function devices(t) {
  const now = clock();
  const roots = { home: temporaryRoot(t), laptop: temporaryRoot(t) };
  const home = new ChatMemoryStore({ root: roots.home, now, deviceId: "home" });
  const laptop = new ChatMemoryStore({ root: roots.laptop, now, deviceId: "laptop" });
  const sync = () => {
    for (const [from, to] of [["home", "laptop"], ["laptop", "home"]]) {
      const base = path.join(roots[from], "memory");
      if (!fs.existsSync(base)) continue;
      for (const scope of fs.readdirSync(base, { withFileTypes: true }).filter(entry => entry.isDirectory())) {
        const file = path.join(base, scope.name, `${from}.jsonl`);
        if (!fs.existsSync(file)) continue;
        fs.mkdirSync(path.join(roots[to], "memory", scope.name), { recursive: true });
        fs.copyFileSync(file, path.join(roots[to], "memory", scope.name, `${from}.jsonl`));
      }
    }
    home.reload();
    laptop.reload();
  };
  return { roots, now, home, laptop, sync };
}

test("a direct user edit on one PC beats a later agent edit made on another PC", t => {
  const { home, laptop, sync } = devices(t);
  const base = home.remember(PROJECT, { type: "decision", key: "port", text: "포트는 3000", source: source(1_000) }).memory;
  sync();
  home.correct(PROJECT, base.id, { text: "포트는 4000", origin: "manual", source: { author: "user", ts: 1_010 } });
  laptop.correct(PROJECT, base.id, { text: "포트는 5000", source: source(1_020, { author: "codex" }) });
  sync();
  for (const store of [home, laptop]) {
    const [current] = store.list(PROJECT);
    assert.equal(current.text, "포트는 4000");
    assert.equal(current.origin, "manual");
  }
});

test("a later user statement still beats an earlier direct edit made elsewhere", t => {
  const { home, laptop, sync } = devices(t);
  const base = home.remember(PROJECT, { type: "decision", key: "port", text: "포트는 3000", source: source(1_000) }).memory;
  sync();
  home.correct(PROJECT, base.id, { text: "포트는 4000", origin: "manual", source: { author: "user", ts: 1_010 } });
  laptop.correct(PROJECT, base.id, { text: "포트는 6000", source: source(1_030, { author: "user" }) });
  sync();
  assert.deepEqual(home.list(PROJECT).map(memory => memory.text), ["포트는 6000"]);
  assert.deepEqual(laptop.list(PROJECT).map(memory => memory.text), ["포트는 6000"]);
});

test("a deletion is not undone by an unsynced PC re-saving the same memory from older evidence", t => {
  const { roots, now, home, laptop, sync } = devices(t);
  const base = home.remember(PROJECT, { type: "procedure", key: "배포 검증", text: "배포 전에 스모크 테스트", source: source(1_000) }).memory;
  // 노트북은 아직 동기화 전이라 집 PC의 기억도 삭제도 모른 채, 삭제 전의 대화를 근거로 같은 key와 같은 문장을 저장합니다.
  laptop.remember(PROJECT, { type: "procedure", key: "배포 검증", text: "배포 직전 스모크 테스트 필수", source: source(1_030) });
  laptop.remember(PROJECT, { type: "procedure", text: "배포 전에 스모크 테스트.", source: source(1_040) });
  now.advance(100);
  home.forget(PROJECT, base.id);
  sync();
  assert.deepEqual(home.list(PROJECT), []);
  assert.deepEqual(laptop.list(PROJECT), []);
  // 각 PC는 다음에 기억을 읽을 때 자기 로그의 본문을 지우고, 다음 동기화로 상대에게도 전해집니다.
  sync();
  home.list(PROJECT);
  laptop.list(PROJECT);
  assert.doesNotMatch(readScopeLogs(roots.home), /스모크/);
  assert.doesNotMatch(readScopeLogs(roots.laptop), /스모크/);

  // 지운 뒤에 사용자가 다시 말한 기억은 살아납니다.
  const again = laptop.remember(PROJECT, { type: "procedure", key: "배포 검증", text: "배포 전에 스모크 테스트", source: source(now() + 50) });
  assert.equal(again.ok, true);
  sync();
  assert.deepEqual(home.list(PROJECT).map(memory => memory.text), ["배포 전에 스모크 테스트"]);
});

test("re-saving a deleted memory from evidence older than the deletion is refused locally", t => {
  const now = clock();
  const store = new ChatMemoryStore({ root: temporaryRoot(t), now });
  const base = store.remember(PROJECT, { type: "fact", key: "DB", text: "DB는 PostgreSQL 15", source: source(1_000) }).memory;
  now.advance(10);
  store.forget(PROJECT, base.id);
  assert.equal(store.remember(PROJECT, { type: "fact", key: "DB", text: "DB는 PostgreSQL 16", source: source(1_005) }).code, "deleted");
  assert.equal(store.remember(PROJECT, { type: "fact", text: "db는 postgresql 15", source: source(1_005) }).code, "deleted");
  assert.equal(store.remember(PROJECT, { type: "fact", key: "DB", text: "DB는 PostgreSQL 16", source: source(now() + 1) }).ok, true);
  assert.equal(store.latestDeletionAt(PROJECT, { key: "DB" }), 1_010);
});

test("duplicates that differ only by spacing, quotes, or ending punctuation merge, keeping the direct edit", t => {
  const { home, laptop, sync } = devices(t);
  home.remember(PROJECT, { type: "fact", text: "테스트는 node --test로 실행", source: source(1_000) });
  assert.equal(home.remember(PROJECT, { type: "fact", text: "테스트는  node --test로 실행.", source: source(1_001) }).deduped, true);
  // "3.0"과 "30"은 다른 기억입니다.
  home.remember(PROJECT, { type: "fact", text: "버전 3.0", source: source(1_002) });
  assert.equal(home.remember(PROJECT, { type: "fact", text: "버전 30", source: source(1_003) }).ok, true);
  assert.equal(home.list(PROJECT).length, 3);

  laptop.remember(PROJECT, { type: "fact", text: "\"테스트는 node --test로 실행!\"", origin: "manual", source: { author: "user", ts: 1_004 } });
  sync();
  const tests = home.list(PROJECT).filter(memory => memory.text.includes("node --test"));
  assert.equal(tests.length, 1);
  assert.equal(tests[0].origin, "manual");
  assert.deepEqual(home.snapshot(PROJECT).ids, laptop.snapshot(PROJECT).ids);
});

test("deleted tombstones keep only short fingerprints, never the text or key", t => {
  const root = temporaryRoot(t);
  const store = new ChatMemoryStore({ root, now: clock(), deviceId: "home" });
  const base = store.remember(PROJECT, { type: "preference", key: "비밀 키워드", text: "아주 비밀스러운 취향", source: source(1_000) }).memory;
  store.forget(PROJECT, base.id);
  const logs = readScopeLogs(root);
  assert.doesNotMatch(logs, /비밀/);
  assert.match(logs, /"keyHash":"[0-9a-f]{24}"/);
  assert.match(logs, /"textHash":"[0-9a-f]{24}"/);
});
