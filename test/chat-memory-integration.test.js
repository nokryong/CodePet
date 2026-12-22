const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ChatRoom } = require("../src/chat/chat-room");
const { ChatMemoryStore } = require("../src/chat/chat-memory-store");
const { applyMemoryUpdates, extractMemoryUpdates, finishMemoryTurn, memoryContext, memoryEventFilter, memoryInstructions } = require("../src/chat/chat-memory-protocol");
const { findMergeCandidates } = require("../src/chat/chat-memory-consolidate");

const agents = ["claude", "codex", "agy"].map(id => ({ id, name: id, available: true, enabled: true }));
const control = input => `[[CODEPET_MEMORY:${JSON.stringify(input)}]]`;

test("project memory flows to every participant in a new room and accepts a conversational correction", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-project-memory-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let store = new ChatMemoryStore({ root, deviceName: "work-laptop" });
  const prompts = [];
  const invocations = [];
  const usage = [];
  function roomFor(sessionId, projectId, answer) {
    const room = new ChatRoom({
      sessionId,
      agents,
      readMemory: query => {
        if (!projectId) return null;
        const snapshot = store.snapshot(projectId, { query });
        return { ...snapshot, entries: snapshot.memories, writable: true };
      },
      writeMemory: input => applyMemoryUpdates(store, sessionId, input),
      recordMemoryUse: (_snapshot, entries) => usage.push(...entries.map(entry => entry.id)),
      runAgent: ({ agent, prompt }) => {
        prompts.push({ id: agent.id, prompt });
        return { promise: Promise.resolve({ ok: true, text: answer(agent) }), cancel() {} };
      },
    });
    room.on("invocation", event => { if (event.action === "start") invocations.push(event.invocation.memorySnapshot); });
    return room;
  }

  const original = "배포 전에 Windows 스모크 테스트를 돌려";
  const first = roomFor("room-a", "project-a", () => `알겠어요.\n${control({
    op: "remember", type: "procedure", key: "배포 검증", text: original, importance: 5, evidence: original,
  })}`);
  const origin = first.sendUserMessage(`@claude ${original}`);
  await first.waitForIdle();
  const initialMemory = store.list("project-a")[0];
  assert.equal(initialMemory.key, "배포 검증");
  assert.equal(initialMemory.importance, 5);
  assert.deepEqual(initialMemory.source, { sessionId: "room-a", messageId: origin.id, author: "user", ts: origin.ts, device: "work-laptop" });
  assert.equal(first.messages.at(-1).text, "알겠어요.");

  store = new ChatMemoryStore({ root });
  prompts.length = 0;
  invocations.length = 0;
  const corrected = "배포 전에는 Linux 스모크 테스트를 돌려";
  const second = roomFor("room-b", "project-a", agent => agent.id === "codex" ? `Linux로 고칠게요.\n${control({
    op: "remember", id: initialMemory.id, type: "procedure", text: corrected, evidence: corrected,
  })}` : "확인했어요.");
  second.sendUserMessage(`@모두 아니, ${corrected}`);
  await second.waitForIdle();
  assert.deepEqual(prompts.map(run => run.id).sort(), ["agy", "claude", "codex"]);
  assert.ok(prompts.every(run => run.prompt.includes(original)));
  assert.ok(prompts.every(run => run.prompt.includes('"importance":5')));
  assert.deepEqual(invocations, Array(3).fill({ revision: 1, ids: [initialMemory.id] }));
  assert.deepEqual(usage, [initialMemory.id]);

  prompts.length = 0;
  const third = roomFor("room-c", "project-a", () => "확인했어요.");
  third.sendUserMessage("@모두 배포 전에 뭐 했지?");
  await third.waitForIdle();
  assert.equal(prompts.length, 3);
  assert.ok(prompts.every(run => run.prompt.includes(corrected) && !run.prompt.includes(original)));
  const saved = store.list("project-a")[0];
  assert.equal(saved.importance, 5);
  assert.deepEqual(store.history("project-a", saved.id).map(entry => entry.text), [original, corrected]);

  prompts.length = 0;
  const isolated = roomFor("room-d", "project-b", () => "확인했어요.");
  isolated.sendUserMessage("@claude 배포 전에 뭐 했지?");
  await isolated.waitForIdle();
  assert.ok(!prompts[0].prompt.includes(corrected));
  assert.deepEqual(store.list("project-b"), []);
});

test("late replies and unverified decision claims cannot overwrite a newer user correction", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-memory-order-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new ChatMemoryStore({ root });
  const projectId = "project-a";
  const type = "decision";
  const key = "test command";
  const memory = { projectId, entries: [] };
  const remember = (text, id) => ({ op: "remember", type, key, id, text, evidence: text });
  const reply = { id: "reply", author: "agy", text: "Switch to pnpm", ts: 100 };
  const apply = (snapshot, update, userMessages = []) => applyMemoryUpdates(store, "room", {
    memory: snapshot, updates: [update], userMessages, responseMessage: reply,
  });
  const user = (text, ts) => ({ id: `u${ts}`, author: "user", text, ts });
  assert.equal(apply(memory, remember("Use npm"), [user("Use npm", 1)]), true);
  assert.equal(apply({ projectId, entries: store.list(projectId) }, remember("Switch to pnpm")), false);
  assert.equal(apply(memory, remember("Run npm", null), [user("Use npm. Run npm.", 1)]), false);
  const first = { projectId, entries: store.list(projectId) };
  const id = first.entries[0].id;
  assert.equal(apply(first, remember("Use Yarn", id), [user("Use Yarn", 3)]), true);
  assert.equal(apply(first, remember("Use Bun", id), [user("Use Bun", 2)]), false);
  assert.equal(apply(first, remember("Use pnpm", id), [user("Use pnpm", 4)]), true);
  assert.deepEqual(store.list(projectId).map(entry => entry.text), ["Use pnpm"]);
});

test("memory control lines are hidden from streaming output and unsupported entries are ignored", () => {
  const delta = [];
  const emit = memoryEventFilter(event => delta.push(event.text));
  const row = control({ op: "remember", key: "테스트", type: "fact", text: "테스트 완료", evidence: "테스트 완료" });
  emit({ kind: "delta", text: `테스트 완료\n${row.slice(0, 10)}` });
  emit({ kind: "delta", text: row.slice(10) });
  emit({ kind: "final", text: `테스트 완료\n${row}` });
  assert.deepEqual(delta, ["테스트 완료\n", "테스트 완료"]);
  assert.equal(extractMemoryUpdates(`${row}\n본문`).updates.length, 0);
  assert.deepEqual(extractMemoryUpdates("본문\n[[CODEPET_MEMORY:{bad}]]"), { text: "본문", updates: [] });
});

test("one reply persists every supported memory change in order and still checks evidence", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-memory-batch-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new ChatMemoryStore({ root });
  const many = Array.from({ length: 12 }, (_, index) => ({
    op: "remember", key: `항목 ${index}`, type: "fact", text: `내용 ${index}`, evidence: "정리",
  }));
  const unsupported = { ...many[0], key: "근거 없음", evidence: "없는 문구" };
  const { text, updates } = extractMemoryUpdates(["정리", ...many.map(control), control(unsupported)].join("\n"),
    () => assert.fail("valid control lines were dropped"));
  assert.equal(text, "정리");
  assert.deepEqual(updates.map(update => update.key), [...many, unsupported].map(update => update.key));
  const result = finishMemoryTurn(store, "room", {
    memory: { projectId: "project-a", entries: [], writable: true }, updates,
    userMessages: [{ id: "q", author: "user", text: "기억 정리", ts: 1 }],
    responseMessage: { id: "a", author: "claude", text, ts: 2 },
  });
  assert.equal(result.changed, true);
  assert.equal(result.reason, "failed");
  const saved = new ChatMemoryStore({ root }).list("project-a");
  assert.deepEqual(saved.map(entry => entry.key).sort(), many.map(entry => entry.key).sort());
});

test("remembers a user's unfinished project idea and everyday preferences with low importance", t => {
  const { store, projectId, snapshot, user, reply } = memoryHarness(t);
  const instructions = memoryInstructions(true).join("\n");
  assert.match(instructions, /설계가 확정되지 않은 아이디어는 본문에 '구상 중'/);
  assert.match(instructions, /작업을 끝내지 못했거나 막혔다면.*무엇이 남았는지, 왜 막혔는지, 어떻게 이어가면 되는지/);
  assert.match(instructions, /에이전트별 바람에는 "scope":"user"/);
  assert.match(instructions, /지나가는 아이디어나 일상은 1~2, 중요한 지시는 4~5/);

  const idea = "지침도 PC끼리 동기화하면 좋지 않을까";
  const preference = "쉬는 날엔 도서관 가는 걸 좋아해";
  const rows = [
    { op: "remember", scope: "project", key: "지침 동기화", type: "decision", text: "PC 간 지침 동기화 구상 중", evidence: idea, importance: 1 },
    { op: "remember", scope: "user", key: "쉬는 날", type: "preference", text: preference, evidence: preference, importance: 2 },
  ];
  const responseMessage = reply("이어서 얘기해요.");
  const { updates } = extractMemoryUpdates(rows.map(control).join("\n"));
  applyMemoryUpdates(store, "room", { memory: snapshot(), updates, userMessages: [user(idea, 1), user(preference, 2)], responseMessage });
  const [savedIdea] = store.list(projectId, { withWeight: true });
  assert.equal(savedIdea.importance, 1);
  assert.ok(savedIdea.score < 0.2);
  assert.match(savedIdea.text, /구상 중/);
  assert.equal(store.list("user")[0].importance, 2);

  const escalation = user("그 구상은 중요하니까 꼭 챙겨", 3);
  const reweighted = extractMemoryUpdates(control({ ...rows[0], importance: 4, evidence: escalation.text })).updates;
  assert.equal(applyMemoryUpdates(store, "room", {
    memory: snapshot(), updates: reweighted, userMessages: [escalation], responseMessage,
  }), true);
  assert.equal(store.list(projectId)[0].importance, 4);

  for (const importance of [0, 6, 2.5, "5", null, true]) {
    assert.deepEqual(extractMemoryUpdates(control({ ...rows[0], importance })).updates, []);
  }
  assert.equal(Object.hasOwn(extractMemoryUpdates(control({ ...rows[0], importance: undefined })).updates[0], "importance"), false);
});

function memoryHarness(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-memory-rules-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new ChatMemoryStore({ root });
  const projectId = "project-a";
  const snapshot = () => ({ projectId, entries: store.list(projectId).map(entry => ({ ...entry, scope: "project" })), writable: true });
  const user = (text, ts) => ({ id: `u${ts}`, author: "user", text, ts });
  const reply = (text, ts = 1000) => ({ id: `r${ts}`, author: "claude", text, ts });
  const apply = (update, { userMessages = [], recentUserMessages = [], response = reply("") } = {}) =>
    applyMemoryUpdates(store, "room", { memory: snapshot(), updates: [update], userMessages, recentUserMessages, responseMessage: response });
  return { store, projectId, snapshot, user, reply, apply };
}

test("evidence from an earlier user message in the room is accepted without a remember request", t => {
  const { store, projectId, user, apply } = memoryHarness(t);
  const earlier = user("홍보물에는 내 얼굴 넣지 마", 1);
  const current = user("영상 계속 만들어줘", 2);
  assert.equal(apply({ op: "remember", type: "preference", key: "홍보물", text: "홍보물에 사용자 얼굴을 넣지 않는다.", evidence: "내 얼굴 넣지 마" },
    { userMessages: [current], recentUserMessages: [earlier, current] }), true);
  const [saved] = store.list(projectId);
  assert.equal(saved.trust, "conversation");
  assert.equal(saved.source.messageId, earlier.id);
});

test("forget still requires a request in the current turn", t => {
  const { store, projectId, user, apply } = memoryHarness(t);
  const first = user("배포 전에 Windows 스모크 테스트를 돌려", 1);
  apply({ op: "remember", type: "procedure", key: "배포", text: "배포 전에 Windows 스모크 테스트를 돌린다.", evidence: "Windows 스모크 테스트" }, { userMessages: [first] });
  const id = store.list(projectId)[0].id;
  const oldRequest = user("배포 기억 지워", 2);
  const current = user("다른 얘기", 3);
  assert.equal(apply({ op: "forget", id, evidence: "배포 기억 지워" }, { userMessages: [current], recentUserMessages: [oldRequest, current] }), false);
  assert.equal(apply({ op: "forget", id, evidence: "배포 기억 지워" }, { userMessages: [oldRequest] }), true);
  assert.deepEqual(store.list(projectId), []);
});

test("agent-only decisions are kept as inferred and never overwrite a confirmed decision", t => {
  const { store, projectId, user, reply, apply } = memoryHarness(t);
  const response = reply("흐름상 검색은 FTS5로 가기로 굳어졌습니다.", 10);
  assert.equal(apply({ op: "remember", type: "decision", key: "검색 엔진", text: "기억 검색은 FTS5를 쓴다.", evidence: "검색은 FTS5로 가기로" }, { response }), true);
  assert.equal(store.list(projectId)[0].trust, "inferred");

  const confirm = user("검색은 FTS5 맞아", 20);
  assert.equal(apply({ op: "remember", id: store.list(projectId)[0].id, type: "decision", key: "검색 엔진", text: "기억 검색은 FTS5를 쓴다.", evidence: "검색은 FTS5 맞아" }, { userMessages: [confirm] }), true);
  assert.equal(store.list(projectId)[0].trust, "conversation");

  const sneaky = reply("임베딩으로 바꾸는 게 낫겠습니다.", 30);
  assert.equal(apply({ op: "remember", id: store.list(projectId)[0].id, type: "decision", key: "검색 엔진", text: "기억 검색은 임베딩을 쓴다.", evidence: "임베딩으로 바꾸는 게" }, { response: sneaky }), false);
  assert.equal(store.list(projectId)[0].text, "기억 검색은 FTS5를 쓴다.");
});

test("duplicate memories are offered for consolidation and merged through the control line", t => {
  const { store, projectId, snapshot, user, reply, apply } = memoryHarness(t);
  const said = user("원격은 별도 앱 설치 없이 CodePet만 설치해도 되게 해줘. 집 PC 원격 조종도 필요해", 1);
  apply({ op: "remember", type: "decision", key: "외부 앱 의존 금지", text: "CodePet의 원격 기능은 Tailscale 같은 별도 앱 설치 없이 CodePet 자체만 설치해도 동작해야 한다.", evidence: "별도 앱 설치 없이" }, { userMessages: [said] });
  apply({ op: "remember", type: "decision", key: "모바일 원격", text: "안드로이드 앱으로 집 PC의 CodePet을 원격 조종한다. 별도 앱 설치 없이 CodePet만 설치해도 동작해야 한다.", evidence: "집 PC 원격 조종" }, { userMessages: [said] });
  const ids = store.list(projectId).map(entry => entry.id);
  assert.deepEqual(findMergeCandidates(snapshot().entries).map(group => [...group.ids].sort()), [[...ids].sort()]);
  assert.match(memoryContext(snapshot()), /통합 후보/);
  assert.doesNotMatch(memoryContext({ ...snapshot(), writable: false }), /통합 후보/);

  const response = reply("원격 기억 두 칸을 하나로 합쳤습니다.");
  const [parsed] = extractMemoryUpdates(`본문
${control({ op: "merge", ids, key: "모바일 원격", type: "decision", text: "안드로이드 앱으로 집 PC의 CodePet을 원격 조종하며, 별도 앱 없이 CodePet만 설치해도 동작해야 한다.", evidence: "하나로 합쳤습니다" })}`).updates;
  assert.equal(parsed.op, "merge");
  assert.equal(apply(parsed, { response }), true);
  const merged = store.list(projectId);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].trust, "conversation");
  assert.equal(merged[0].source.messageId, said.id);
});

test("a parallel agent can merge two project memories saved after the shared turn snapshot", t => {
  const { store, projectId, snapshot, user, reply, apply } = memoryHarness(t);
  const memory = snapshot();
  const userMessages = [user("APK 빌드 실패를 기억해 주세요", 1)];
  for (const key of ["Android APK", "APK 서명"]) {
    apply({ op: "remember", type: "error", key, text: key + " 미배포", evidence: "APK 빌드 실패" }, { userMessages });
  }
  const ids = store.list(projectId).map(item => item.id);
  const updates = [{ op: "merge", ids, type: "error", key: "APK", text: "APK 서명 키가 없어 미배포", evidence: "키가 없어요" }];
  const input = { memory, updates, userMessages, responseMessage: reply("키가 없어요") };
  assert.equal(applyMemoryUpdates(store, "room", input), true);
  assert.deepEqual(store.list(projectId).map(item => item.text), ["APK 서명 키가 없어 미배포"]);
  assert.deepEqual(memory.entries, []);
});

test("three concurrent replies share one snapshot and can consolidate both peers' response-sourced records", async t => {
  const { store, projectId, snapshot } = memoryHarness(t);
  let finish;
  const last = new Promise(resolve => { finish = resolve; });
  const reasons = [];
  let reads = 0;
  const room = new ChatRoom({
    sessionId: "room", agents,
    readMemory() { reads++; return snapshot(); },
    writeMemory(input) {
      const result = finishMemoryTurn(store, "room", input);
      reasons.push(result.reason);
      if (reasons.length === 2) {
        const ids = store.list(projectId).map(entry => entry.id);
        finish({ ok: true, text: "두 기록을 합칩니다.\n" + control({ op: "merge", ids, key: "APK 서명", type: "error",
          text: "APK 서명 키 확인이 남았어요.", evidence: "두 기록을 합칩니다" }) });
      }
      return result.review;
    },
    runAgent({ agent }) {
      if (agent.id === "codex") return { promise: last, cancel() {} };
      const key = agent.id === "claude" ? "APK 배포" : "Android APK";
      const text = key + " 서명 키 누락으로 미배포";
      const answer = text + "\n" + control({ op: "remember", type: "error", key, text, evidence: text });
      return { promise: Promise.resolve({ ok: true, text: answer }), cancel() {} };
    },
  });
  room.sendUserMessage("@모두 진행 상황 알려줘");
  await room.waitForIdle();
  assert.equal(reads, 1);
  assert.deepEqual(reasons, [null, null, null]);
  assert.deepEqual(store.list(projectId).map(entry => entry.text), ["APK 서명 키 확인이 남았어요."]);
});

test("late id lookup cannot access another room, an older turn, personal data, a pinned revision or a deletion", t => {
  const { store, projectId, snapshot, user, reply } = memoryHarness(t);
  const memory = snapshot();
  const message = user("APK 변경하고 이전 기억 지워", 2);
  function add(key, sessionId = "room", messageId = message.id, scope = projectId) {
    return store.remember(scope, { key, text: key + " 미배포", type: "error",
      source: { sessionId, messageId, author: "user", ts: message.ts } }).memory.id;
  }
  const current = add("A");
  const pinned = add("pinned");
  store.setPinned(projectId, pinned, true);
  const archived = add("archived");
  store.setArchived(projectId, archived, true);
  const foreign = [add("foreign", "room-b"), add("old", "room", "u1"), add("personal", "room", message.id, "user"),
    add("other", "room", message.id, "project-b"), pinned, archived];
  const attempt = update => applyMemoryUpdates(store, "room", { memory, updates: [{ ...update, evidence: "APK 변경하고 이전 기억 지워" }],
    userMessages: [message], responseMessage: reply("") });
  for (const id of foreign) {
    assert.equal(attempt({ op: "merge", ids: [current, id], text: "합침" }), false);
    assert.equal(attempt({ op: "remember", id, text: "완료", type: "fact" }), false);
  }
  assert.equal(attempt({ op: "forget", id: current }), false);
  assert.equal(attempt({ op: "remember", id: current, type: "fact", text: "APK 진행 중" }), true);
  assert.equal(attempt({ op: "remember", id: current, type: "fact", text: "덮어쓰기" }), false);
});

test("terse follow-ups prioritize recent open work in this room within the existing snapshot budget", t => {
  const { store, projectId, user, apply } = memoryHarness(t);
  const said = user("전에 하던 일", 5);
  const add = (key, text) => apply({ op: "remember", type: "error", key, text, evidence: said.text }, { userMessages: [said] });
  add("APK", "APK 서명 키가 없어 미배포");
  add("전송", "파일 전송 완료");
  const opts = { sessionId: "room", query: "@짚 푸시해줄래?", limit: 1, maxChars: 50 };
  const pick = options => store.snapshot(projectId, { ...opts, ...options }).memories.filter(x => x.selectedBy === "pending").map(x => x.key);
  assert.deepEqual(pick({}), ["apk"]);
  assert.deepEqual(pick({ sessionId: "elsewhere" }), []);
  assert.deepEqual(pick({ query: "오늘 날씨 알려줘" }), []);
  assert.deepEqual(pick({ maxChars: 2 }), []);
  assert.deepEqual(pick({ excludeKeys: ["APK"] }), []);
});

test("a missed finish check reaches the next normal turn once, without a retry, raw fallback or false completion", async t => {
  const { store, projectId } = memoryHarness(t);
  const pending = store.remember(projectId, { key: "APK 서명", type: "error", text: "APK 서명 키가 없어 미배포",
    source: { sessionId: "other-room", messageId: "x", ts: 1, author: "codex" } }).memory;
  const prompts = [];
  const reasons = [];
  const finished = "APK 배포 완료. 실기기 검증은 아직 못 했어요.";
  const room = new ChatRoom({
    sessionId: "room", agents: [agents[1]],
    readMemory(query, review) {
      const snapshot = store.snapshot(projectId, { query, sessionId: "room", reviewIds: review?.pendingIds });
      return { projectId, writable: true, entries: snapshot.memories, reviewBlocker: review?.blocker };
    },
    writeMemory(input) {
      const result = finishMemoryTurn(store, "room", input);
      reasons.push(result.reason);
      return result.review;
    },
    runAgent({ prompt }) {
      prompts.push(prompt);
      const texts = [finished, finished + "\n" + control({ op: "remember", id: pending.id, key: pending.key,
        type: "fact", text: finished, evidence: "APK 배포 완료" }), "네."];
      return { promise: Promise.resolve({ ok: true, text: texts[prompts.length - 1] }), cancel() {} };
    },
  });
  room.sendUserMessage("@codex 결과를 알려주세요.");
  await room.waitForIdle();
  assert.equal(prompts.length, 1);
  assert.ok(!prompts[0].includes(pending.id));
  assert.equal(store.list(projectId)[0].id, pending.id);
  assert.equal(reasons[0], "needs_review");
  room.sendUserMessage("@codex 다시 확인해 주세요.");
  await room.waitForIdle();
  assert.ok(prompts[1].includes(pending.id));
  assert.match(prompts[1], /직전 답변에서 막힌 작업/);
  assert.deepEqual(store.list(projectId).map(record => record.text), [finished]);
  assert.equal(store.list(projectId)[0].supersedes, pending.id);
  assert.equal(reasons[1], null);
  room.sendUserMessage("@codex 다른 이야기");
  await room.waitForIdle();
  assert.equal(prompts.length, 3);
  assert.doesNotMatch(prompts[2], /직전 답변에서 막힌 작업|미완료 기억을 함께 조회/);
});

test("finish checks distinguish stale, missing, malformed, rejected, duplicate and partially saved writes", t => {
  const { store, projectId, snapshot, user, reply } = memoryHarness(t);
  const original = store.remember(projectId, { key: "APK 배포", type: "error", text: "APK 미배포",
    source: { sessionId: "room", messageId: "r1", ts: 1, author: "codex" } }).memory;
  const memory = snapshot();
  const input = { memory, userMessages: [user("결과 알려줘", 2)], responseMessage: reply("APK 배포 완료", 4) };
  const update = { op: "remember", id: original.id, key: original.key, type: "fact", text: "APK 배포 완료", evidence: "배포 완료" };
  const run = (...updates) => finishMemoryTurn(store, "room", { ...input, updates });
  assert.equal(run({ ...update, id: "unknown" }).reason, "not_found");
  assert.equal(run({ ...update, evidence: "없는 근거" }).reason, "failed");
  let invalidMemory = false;
  const parsed = extractMemoryUpdates("APK 배포 완료\n[[CODEPET_MEMORY:{bad}]]", () => { invalidMemory = true; });
  assert.equal(finishMemoryTurn(store, "room", { ...input, updates: parsed.updates, invalidMemory }).reason, "failed");
  store.setPinned(projectId, original.id, true);
  const conflict = run(update);
  assert.equal(conflict.reason, "conflict");
  assert.equal(conflict.changed, false);
  assert.equal(store.list(projectId)[0].text, original.text);
  const other = { ...update, id: null, key: "별도 작업", text: "별도 작업 완료" };
  const partial = run(update, other);
  assert.equal(partial.changed, true);
  assert.equal(partial.reason, "conflict");
  assert.equal(run(other).changed, false);
  assert.equal(store.list(projectId).length, 2);
  assert.equal(store.list("user").length, 0);
});

test("missing evidence, failed persistence and non-project responses never generate inferred memory text", t => {
  const { store, projectId, snapshot, reply } = memoryHarness(t);
  const message = reply("APK를 배포하지 못했어요. Authorization: Bearer secret");
  const input = { memory: snapshot(), userMessages: [], responseMessage: message, updates: [] };
  const check = finishMemoryTurn(store, "room", input);
  assert.equal(check.review.blocker, true);
  assert.doesNotMatch(JSON.stringify(check), /secret|Bearer|Authorization/);
  assert.deepEqual(store.list(projectId), []);
  assert.equal(finishMemoryTurn(store, "room", { ...input, memory: { ...input.memory, projectId: null } }).reason, null);
  store.remember = () => { throw new Error("private disk error"); };
  const result = finishMemoryTurn(store, "room", { ...input, updates: [
    { op: "remember", type: "error", key: "APK", text: "APK 미배포", evidence: "배포하지 못했어요" },
  ] });
  assert.equal(result.reason, "failed");
  assert.equal(result.changed, false);
  assert.doesNotMatch(JSON.stringify(result), /private|secret/);
});

test("memory context names the current computer so machine-specific memories from another computer are rechecked", () => {
  const snapshot = { writable: true, entries: [{ id: "m1", key: "서명 키", type: "fact", text: "키는 D:\\keys에 있다",
    scope: "project", source: { sessionId: "s", messageId: "x", author: "user", ts: 1, device: "home-pc" } }] };
  const text = memoryContext(snapshot, { device: "work-vm" });
  assert.match(text, /현재 실행 중인 컴퓨터: work-vm\./);
  assert.match(text, /"device":"home-pc"/);
  assert.match(memoryContext({ writable: true, entries: [] }, { device: "work-vm" }), /현재 실행 중인 컴퓨터: work-vm/);
  assert.ok(memoryInstructions(true).some(line => line.includes("컴퓨터마다 다른 사실")));
});

test("local and API prompts include the current device even when the memory search is empty", () => {
  const { localChatMessages } = require("../src/chat/chat-prompt");
  const context = { agents, agent: agents[0], messages: [{ author: "user", authorType: "user", text: "hello" }] };
  const memorySnapshot = { writable: true, entries: [] };
  const messages = localChatMessages({ ...context, memorySnapshot }, []);
  assert.ok(messages[0].content.includes("현재 실행 중인 컴퓨터: " + os.hostname()));
  assert.deepEqual(messages.at(-1), { role: "user", content: "hello" });
  assert.doesNotMatch(localChatMessages(context, [])[0].content, /현재 실행 중인 컴퓨터/);
});
