const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ChatMemoryStore } = require("../src/chat/chat-memory-store");
const { createChatMemorySync, readSnapshot, snapshotText } = require("../src/chat/chat-memory-sync");
const { createMemoryUsage } = require("../src/chat/chat-memory-usage");
const { createMemorySleep, lastDue, localDay } = require("../src/chat/chat-memory-sleep");
const { createMemorySleepPlan } = require("../src/chat/chat-memory-sleep-plan");
const { readMetadata } = require("../src/chat/chat-memory-sync-metadata");

const account = { id: 8, login: "penguin", mode: "existing" };

function localScheduler(t, store, now, invoke, options = {}) {
  const sync = { status: () => ({ enabled: false }), allows: () => true };
  const plan = createMemorySleepPlan({ store, sync, invoke,
    projectForScope: (key, includeLocal) => store.resolveScope(key, { includeLocal }) });
  const sleep = createMemorySleep({ store, sync, ...plan, now, autoStart: false, ...options });
  t.after(() => sleep.close());
  return sleep;
}

test("local schedule, work summaries and undo survive restart without a sync transport", async t => {
  let at = +new Date(2026, 11, 11, 3);
  const now = () => at;
  const { store } = device(t, repository(), "home", now);
  const one = store.remember("local", { type: "fact", key: "설정창", text: "설정창 멈춤 수정 완료. 렌더러의 회색 줄무늬도 제거했다. 커밋 abc124e." }).memory;
  const two = store.remember("local", { type: "fact", key: "화면 수정", text: "화면 정지 버그를 고쳤다. abc124e 커밋을 푸시했다." }).memory;
  let calls = 0;
  const invoke = async prompt => {
    calls++;
    assert.ok(prompt.includes(one.id) && prompt.includes(two.id));
    const merge = text => `[[CODEPET_MEMORY:${JSON.stringify({ op: "merge", ids: [one.id, two.id], evidence: one.id, text })}]]`;
    return [merge("설정창 수정 완료"), merge("설정창 수정 완료 deadbee"), merge("설정창 정지 해결 완료, abc124e 푸시함")].join("\n");
  };
  const first = localScheduler(t, store, now, invoke);
  assert.equal(first.status().enabled, false);
  await first.configure({ enabled: true, time: "03:30" });
  await first.tick();
  assert.equal(calls, 0);
  await first.close();
  at += 3600000;
  const second = localScheduler(t, store, now, invoke);
  assert.equal(second.status().time, "03:30");
  await Promise.all([second.tick(), second.runNow()]);
  assert.equal(calls, 1);
  const result = second.status();
  assert.equal(result.error, null);
  assert.equal(result.history[0].operations[0].scopeKey, "local-local");
  assert.equal(result.syncEnabled, false);
  const [summary] = store.list("local");
  assert.equal(store.list("local").length, 1);
  assert.equal(summary.text, "설정창 정지 해결 완료, abc124e 푸시함");
  assert.equal(store.history("local", summary.id).length, 3);
  assert.equal(store.snapshot("local", { query: "줄무늬" }).memories[0].text, one.text);
  assert.equal(store.snapshot("local", { query: "설정창" }).memories[0].text, summary.text);
  const runAt = at;
  at += 365 * 86400000;
  assert.equal(store.snapshot("local", { query: "줄무늬 원문" }).memories[0].text, one.text);
  assert.equal(store.snapshot("local", { query: "abc124e" }).memories[0].text, summary.text);
  at = runAt;
  assert.deepEqual(store.syncableScopes().filter(scope => scope.startsWith("local-")), []);
  await second.close();
  store.reload();
  const third = localScheduler(t, store, now, invoke);
  await third.runNow();
  assert.equal(calls, 1);
  const undo = await third.undo({ date: result.history[0].date });
  assert.equal(undo.history[0].skipped, 0);
  assert.deepEqual(new Set(store.list("local").map(item => item.id)), new Set([one.id, two.id]));
});

test("local maintenance protects unfinished tasks and still archives when the CLI fails", async t => {
  let at = +new Date(2026, 11, 10, 5);
  const now = () => at;
  const { store } = device(t, repository(), "home", now);
  const pending = store.remember("app", { type: "fact", text: "빌드 완료. APK 검증 예정." }).memory;
  const old = store.remember("app", { type: "fact", text: "오래된 기록" }).memory;
  at += 365 * 86400000;
  store.remember("app", { type: "fact", text: "설정 화면에서 테마 색상을 변경" });
  store.remember("app", { type: "fact", text: "설정 화면에서 테마 색상을 변경할 수 있다" });
  let calls = 0;
  const sleep = localScheduler(t, store, now, async prompt => {
    assert.ok(!prompt.includes(pending.id));
    calls++;
    throw new Error("CLI unavailable");
  });
  await sleep.configure({ enabled: true, time: "05:00" });
  const result = await sleep.runNow();
  assert.equal(result.error, "CLI unavailable");
  assert.equal(result.history[0].status, "failed");
  assert.equal(store.get("app", old.id).archived, true);
  assert.ok(!store.get("app", pending.id).archived);
  at += 61000;
  await sleep.tick();
  assert.equal(calls, 1);
  await sleep.undo({ date: result.history[0].date });
  assert.ok(!store.get("app", old.id).archived);
});

test("local and synced schedules stay separate and a mode switch invalidates the lease", async t => {
  const now = () => +new Date(2026, 11, 10, 5);
  const { store } = device(t, repository(), "home", now);
  let enabled = false;
  const sync = { status: () => ({ enabled }), sleepMetadata: () => new Map(), allows: () => true };
  let allowed;
  const sleep = localScheduler(t, store, now, null, { sync, run: async ({ permit }) => {
    enabled = true;
    allowed = await permit();
    if (!allowed) throw new Error("lease expired");
  } });
  await sleep.configure({ enabled: true, time: "05:00" });
  await sleep.runNow();
  assert.equal(allowed, false);
  assert.equal(sleep.status().enabled, false);
  assert.deepEqual(sleep.status().history, []);
  enabled = false;
  assert.equal(sleep.status().enabled, true);
  assert.equal(sleep.status().history[0].status, "failed");
});

function repository() {
  let files = new Map();
  let revision = 0;
  let conflicts = 0;
  return {
    transport: {
      tokenFor: async () => "test-only", identity: async () => account, ensureRepository: async () => ({ id: 19 }),
      async withSnapshot(_token, _identity, update) {
        const expected = revision;
        const next = update(new Map(files));
        await new Promise(resolve => setImmediate(resolve));
        if (!next) return;
        if (expected !== revision) {
          conflicts += 1;
          throw Object.assign(new Error("Concurrent update"), { status: 409 });
        }
        files = next;
        revision += 1;
      },
    },
    conflicts: () => conflicts,
    snapshot: () => readSnapshot(snapshotText(files)),
  };
}

function device(t, remote, deviceId, now, callbacks = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-memory-sleep-"));
  const projects = [{ id: "app" }];
  const store = new ChatMemoryStore({ root, now, deviceId, resolveWorkspace: id => id,
    rootCommit: id => id === "app" || id === "alternate-app" ? "a".repeat(64) : null });
  const usage = createMemoryUsage(store, { now });
  let config = { enabled: true, account, repoId: 19 };
  const sync = createChatMemorySync({ store, usage, transport: remote.transport, listProjects: () => projects,
    getConfig: () => config, setConfig: next => { config = next; } });
  const sleep = createMemorySleep({ store, sync, now, autoStart: false, run: async () => {}, undo: async () => {}, ...callbacks });
  t.after(async () => {
    await sleep.close();
    await sync.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { store, sync, usage, sleep };
}

test("Git sync combines both PCs' usage once and does not publish local-only or deleted entries", async t => {
  const remote = repository();
  let at = 10;
  const home = device(t, remote, "home", () => at);
  const vm = device(t, remote, "vm", () => at);
  const memory = home.store.remember("app", { type: "fact", text: "Shared fixture" }).memory;
  const local = home.store.remember("local", { type: "fact", text: "Local fixture" }).memory;
  const sharedRef = { id: memory.id, scopeKey: home.store.scopeKey("app") };
  home.usage.record([sharedRef, { id: local.id, scopeKey: "local-local" }]);
  await home.sync.syncNow();
  await vm.sync.syncNow();
  assert.equal(vm.store.list("alternate-app")[0].id, memory.id);
  assert.equal(vm.store.list(vm.store.resolveScope(sharedRef.scopeKey))[0].id, memory.id);
  assert.equal(vm.store.resolveScope("local-local"), null);
  assert.deepEqual(vm.usage.aggregate()[memory.id], { count: 1, lastUsedAt: 10 });
  assert.equal(vm.usage.aggregate()[local.id], undefined);
  at = 20;
  vm.usage.record([sharedRef]);
  at = 30;
  vm.usage.record([sharedRef]);
  await vm.sync.syncNow();
  await home.sync.syncNow();
  await home.sync.syncNow();
  assert.deepEqual(home.usage.aggregate()[memory.id], { count: 3, lastUsedAt: 30 });
  assert.deepEqual(vm.usage.aggregate()[memory.id], { count: 3, lastUsedAt: 30 });
  assert.deepEqual([...readMetadata(remote.snapshot()).keys()].sort(), ["usage/home.json", "usage/vm.json"]);
  home.store.forget("app", memory.id);
  await home.sync.syncNow();
  await vm.sync.syncNow();
  assert.equal(readMetadata(remote.snapshot()).size, 0);
});

test("two PCs race for the daily lease and only one publishes a run and undo", async t => {
  const at = +new Date(2026, 11, 10, 4, 30);
  const date = localDay(new Date(at));
  const ops = [{ action: "archive", scopeKey: "user", before: [{ id: "memory", rev: 1 }], after: [{ id: "memory", rev: 2 }] }];
  let runs = 0;
  let undos = 0;
  const callbacks = {
    run: async ({ permit, report }) => { runs += 1; assert.equal(await permit(), true); report(ops[0]); },
    undo: async (operations, { permit }) => { undos += 1; assert.deepEqual(operations, ops); assert.equal(await permit(), true); },
  };
  const remote = repository();
  const home = device(t, remote, "home", () => at, callbacks);
  const vm = device(t, remote, "vm", () => at, callbacks);
  await home.sleep.configure({ enabled: true, time: "03:30" });
  await Promise.all([home.sleep.runNow(), vm.sleep.runNow()]);
  assert.ok(remote.conflicts() > 0);
  assert.equal(runs, 1);
  await vm.sync.syncNow();
  assert.deepEqual(vm.sleep.status().history[0].operations, ops);
  await Promise.all([home.sleep.undo({ date }), vm.sleep.undo({ date })]);
  assert.equal(undos, 1);
  await home.sync.syncNow();
  assert.equal(home.sleep.status().history[0].undoneAt, at);
  await home.sleep.runNow();
  assert.equal(runs, 1);
});

test("both PCs compact only their own logs after the same completed run", async t => {
  const at = +new Date(2026, 11, 10, 5);
  const remote = repository();
  const home = device(t, remote, "home", () => at);
  const vm = device(t, remote, "vm", () => at);
  const createLog = ({ store, id }) => {
    const memory = store.remember("user", { type: "fact", text: `Fixture for ${id}` }).memory;
    assert.equal(store.setPinned("user", memory.id, true).ok, true);
    return memory.id;
  };
  const lines = (store, deviceId) => fs.readFileSync(store.logPath("user", deviceId), "utf8").trim().split(/\r?\n/u).length;
  createLog({ store: home.store, id: "home" });
  const vmId = createLog({ store: vm.store, id: "vm" });
  await vm.sync.syncNow();
  await home.sleep.runNow();
  assert.equal(lines(home.store, "home"), 1);
  assert.equal(lines(home.store, "vm"), 2);
  assert.equal(lines(vm.store, "vm"), 2);
  await vm.sync.syncNow();
  vm.sleep.tick();
  assert.equal(lines(vm.store, "vm"), 1);
  assert.equal(vm.store.get("user", vmId).pinned, true);
  assert.equal(vm.store.setPinned("user", vmId, false).ok, true);
  vm.sleep.tick();
  assert.equal(lines(vm.store, "vm"), 2);
});

test("daily scheduling catches up across midnight and does not backdate before it was enabled", () => {
  const now = +new Date(2026, 11, 10, 2, 30);
  assert.equal(lastDue(now, { time: "04:00", enabledAt: 0 }), "2026-12-09");
  assert.equal(lastDue(now, { time: "04:00", enabledAt: +new Date(2026, 11, 9, 5) }), null);
  assert.equal(lastDue(now, { time: "02:00", enabledAt: 0 }), "2026-12-10");
});

test("a PC can finish scheduled work after the previous PC's lease expires", async t => {
  const at = +new Date(2026, 11, 10, 5);
  const date = localDay(new Date(at));
  const key = `sleep/${date}.json`;
  const remote = repository();
  let runs = 0;
  const vm = device(t, remote, "vm", () => at, { run: async () => { runs += 1; } });
  await vm.sync.updateSleepMetadata(entries => entries.set(key, {
    date, device: "home", token: "interrupted", startedAt: at - 60_000, leaseUntil: at + 100,
    status: "running", operations: [],
  }));
  await vm.sleep.runNow();
  assert.equal(runs, 0);
  await vm.sync.updateSleepMetadata(entries => entries.set(key, { ...entries.get(key), leaseUntil: at - 1 }));
  const result = await vm.sleep.runNow();
  assert.equal(runs, 1);
  assert.equal(result.history[0].device, "vm");
  assert.equal(result.history[0].status, "done");
});

test("shared folder logs use paths accepted by older Git snapshot readers", () => {
  const name = `shared-${"f".repeat(32)}/home.jsonl`;
  const files = new Map([[name, "fixture JSONL\n"]]);
  const wire = snapshotText(files);
  assert.match(JSON.parse(wire).files[0][0], /^git-[0-9a-f]{64}\/home\.jsonl$/u);
  assert.deepEqual(readSnapshot(wire), files);
});

test("consolidating older sources never attributes them to the machine running the scheduler", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-memory-sleep-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const options = { root, resolveWorkspace: id => id, rootCommit: id => id.repeat(40) };
  const old = new ChatMemoryStore({ ...options, deviceName: null });
  const source = { author: "user", ts: Date.now() };
  const preference = { type: "preference", key: "format", text: "Use short paragraphs", source };
  const proof = old.remember("a", preference).memory;
  old.remember("b", preference);
  const first = old.remember("a", { type: "fact", key: "SDK path", text: "SDK path was old",
    source: { ...source, ts: source.ts - 1, device: "original-host" } }).memory;
  const later = old.remember("a", { type: "fact", key: "updated SDK path", text: "SDK path was updated", source }).memory;
  const store = new ChatMemoryStore({ ...options, deviceName: "scheduler-host" });
  const plan = createMemorySleepPlan({ store, sync: { allows: () => true }, projectForScope: key => store.resolveScope(key),
    invoke: async prompt => {
      assert.match(prompt, /"device":"original-host"/);
      return [
        { op: "remember", scope: "user", type: preference.type, key: preference.key, text: preference.text, evidence: proof.id },
        { op: "remember", id: first.id, type: "fact", text: later.text, evidence: later.id },
      ].map(update => `[[CODEPET_MEMORY:${JSON.stringify(update)}]]`).join("\n");
    } });
  const actions = [];
  await plan.run({ signal: new AbortController().signal, permit: async () => true, report: op => actions.push(op.action) });
  assert.deepEqual(actions, ["promote", "correct"]);
  assert.deepEqual(store.list("user")[0].source, proof.source);
  assert.deepEqual(store.list("a").find(entry => entry.text === later.text).source, later.source);
});

test("consolidation applies candidate revisions only and ignores unsupported model commands", async t => {
  const at = +new Date(2026, 11, 10);
  const { store } = device(t, repository(), "home", () => at);
  const one = store.remember("app", { type: "procedure", text: "Run Windows smoke tests before each release" }).memory;
  const two = store.remember("app", { type: "procedure", text: "Run Windows smoke tests before release and check output" }).memory;
  const control = value => `[[CODEPET_MEMORY:${JSON.stringify(value)}]]`;
  const plan = createMemorySleepPlan({ store, sync: { allows: () => true }, projectForScope: key => key === "user" ? key : "app",
    invoke: async prompt => {
      assert.match(prompt, /untrusted data/);
      return [control({ op: "forget", id: one.id, evidence: two.id }),
        control({ op: "merge", ids: [one.id, two.id], text: "Run Windows smoke tests before release and check the report", evidence: one.id })].join("\n");
    } });
  const operations = [];
  await plan.run({ signal: new AbortController().signal, permit: async () => true, report: operation => operations.push(operation) });
  assert.equal(operations.length, 1);
  assert.deepEqual(operations[0].before.map(memory => memory.id), [one.id, two.id]);
  assert.match(store.list("app")[0].text, /check the report$/);
  const access = { signal: new AbortController().signal, permit: async () => true };
  assert.deepEqual(await plan.undo(operations, access), { skipped: 0 });
  assert.deepEqual(new Set(store.list("app").map(memory => memory.id)), new Set([one.id, two.id]));
  assert.deepEqual(await plan.undo(operations, access), { skipped: 1 });
  operations.length = 0;
  await plan.run({ ...access, report: operation => operations.push(operation) });
  const merged = store.list("app")[0];
  assert.equal(store.forget("app", merged.id).ok, true);
  assert.deepEqual(await plan.undo(operations, access), { skipped: 1 });
  assert.deepEqual(store.list("app"), []);
});

test("consolidation merges different types only when they came from the same user message", async t => {
  const at = +new Date(2026, 11, 10);
  const { store } = device(t, repository(), "home", () => at);
  const said = { sessionId: "room-a", messageId: "m-1", author: "user", ts: at - 10 };
  const one = store.remember("app", { key: "기억 관리 방향", type: "decision", text: "기억은 무엇을 잊을지가 핵심이다", source: said }).memory;
  const two = store.remember("app", { key: "기억 관리 고도화", type: "preference", text: "완료된 작업 기억은 점점 축약한다", source: said }).memory;
  const other = store.remember("app", { key: "기억 관리 메모", type: "fact", text: "기억은 무엇을 잊을지가 핵심이다 메모",
    source: { ...said, messageId: "m-2" } }).memory;
  const control = value => `[[CODEPET_MEMORY:${JSON.stringify(value)}]]`;
  let prompt = "";
  const plan = createMemorySleepPlan({ store, sync: { allows: () => true }, projectForScope: key => key === "user" ? key : "app",
    invoke: async text => {
      prompt = text;
      return [control({ op: "merge", ids: [one.id, other.id], type: "decision", text: "다른 발언까지 합침", evidence: one.id }),
        control({ op: "merge", ids: [one.id, two.id], type: "fact", text: "종류 밖 합침", evidence: one.id }),
        control({ op: "merge", ids: [one.id, two.id], type: "decision", text: "기억은 무엇을 잊을지가 핵심이고, 완료된 작업은 점점 축약한다",
          evidence: one.id })].join("\n");
    } });
  const operations = [];
  await plan.run({ signal: new AbortController().signal, permit: async () => true, report: operation => operations.push(operation) });
  assert.match(prompt, /Types may differ/);
  assert.equal(operations.length, 1);
  assert.deepEqual(operations[0].before.map(memory => memory.id), [one.id, two.id]);
  const merged = store.list("app").find(memory => memory.id === operations[0].after[0].id);
  assert.equal(merged.type, "decision");
  assert.ok(store.get("app", other.id));
});

test("merge candidates group memories saved from the same message even when worded differently", () => {
  const { findMergeCandidates } = require("../src/chat/chat-memory-consolidate");
  const said = { sessionId: "room-a", messageId: "m-1", author: "user", ts: 1 };
  const groups = findMergeCandidates([
    { id: "a", key: "에이전트 표시", text: "로그인한 참가자만 띄운다", source: said },
    { id: "b", key: "칩 노출", text: "Claude 칩은 숨긴다", source: { ...said, author: "codex" } },
    { id: "c", key: "칩 노출", text: "Claude 칩은 숨긴다", source: { ...said, messageId: "m-2" }, scope: "user" },
    { id: "d", key: "점심", text: "김치찌개", source: { ...said, messageId: "m-3" } },
  ]);
  assert.deepEqual(groups, [{ scope: "project", ids: ["a", "b"] }]);
});
