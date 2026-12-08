const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ChatRoom } = require("../src/chat/chat-room");
const { ChatMemoryStore } = require("../src/chat/chat-memory-store");
const { applyMemoryUpdates, extractMemoryUpdates, memoryEventFilter } = require("../src/chat/chat-memory-protocol");

const agents = ["claude", "codex", "agy"].map(id => ({ id, name: id, available: true, enabled: true }));
const control = input => `[[CODEPET_MEMORY:${JSON.stringify(input)}]]`;

test("project memory flows to every participant in a new room and accepts a conversational correction", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-project-memory-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let store = new ChatMemoryStore({ root });
  const prompts = [];
  const invocations = [];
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
    op: "remember", type: "procedure", key: "배포 검증", text: original, evidence: original,
  })}`);
  const origin = first.sendUserMessage(`@claude ${original}`);
  await first.waitForIdle();
  const initialMemory = store.list("project-a")[0];
  assert.equal(initialMemory.key, "배포 검증");
  assert.deepEqual(initialMemory.source, { sessionId: "room-a", messageId: origin.id, author: "user", ts: origin.ts });
  assert.equal(first.messages.at(-1).text, "알겠어요.");

  store = new ChatMemoryStore({ root });
  prompts.length = 0;
  invocations.length = 0;
  const corrected = "배포 전에는 Linux 스모크 테스트를 돌려";
  const second = roomFor("room-b", "project-a", agent => agent.id === "codex" ? `Linux로 고칠게요.\n${control({
    op: "remember", id: initialMemory.id, type: "procedure", text: corrected, evidence: corrected,
  })}` : "확인했어요.");
  second.sendUserMessage(`아니, ${corrected}`);
  await second.waitForIdle();
  assert.deepEqual(prompts.map(run => run.id).sort(), ["agy", "claude", "codex"]);
  assert.ok(prompts.every(run => run.prompt.includes(original)));
  assert.deepEqual(invocations, Array(3).fill({ revision: 1, ids: [initialMemory.id] }));

  prompts.length = 0;
  const third = roomFor("room-c", "project-a", () => "확인했어요.");
  third.sendUserMessage("배포 전에 뭐 했지?");
  await third.waitForIdle();
  assert.equal(prompts.length, 3);
  assert.ok(prompts.every(run => run.prompt.includes(corrected) && !run.prompt.includes(original)));
  const saved = store.list("project-a")[0];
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
  assert.equal(apply(memory, remember("Switch to pnpm")), false);
  assert.equal(apply(memory, remember("Use npm"), [user("Use npm", 1)]), true);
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

test("a normal reply can automatically recover an earlier user decision with exact evidence", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-memory-review-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const projectId = "project-a";
  const store = new ChatMemoryStore({ root });
  const decision = "이 프로젝트 배포 전에는 Linux 스모크 테스트를 돌려.";
  const previous = { id: "u-old", author: "user", authorType: "user", ts: 1, text: decision };
  const update = { op: "remember", key: "배포 검증", type: "procedure", text: decision, evidence: decision };
  const reply = id => control({ ...update, sourceMessageId: id });
  const room = new ChatRoom({
    sessionId: "review-room",
    agents: [agents[0]],
    initialMessages: [previous, { id: "agent-old", authorType: "agent", author: "claude", text: "알겠습니다.", ts: 2 }],
    readMemory: () => ({ projectId, writable: true, entries: [] }),
    writeMemory: (input) => applyMemoryUpdates(store, "review-room", input),
    runAgent: ({ prompt }) => {
      assert.match(prompt, /사용자가 기억하라고 할 때까지 기다리지 마세요/);
      assert.match(prompt, /"sourceMessageId":"u-old"/);
      assert.doesNotMatch(prompt, /"sourceMessageId":"agent-old"/);
      return { promise: Promise.resolve({ ok: true, text: "진행할게요.\n" + reply("incorrect") + "\n" + reply("u-old") }), cancel() {} };
    },
  });

  room.sendUserMessage("그럼 진행해 줘.");
  await room.waitForIdle();
  const [memory] = store.list(projectId);
  assert.equal(memory.text, decision);
  assert.equal(memory.source.messageId, previous.id);
  assert.equal(room.messages.at(-1).text, "진행할게요.");
  assert.ok(store.forget(projectId, memory.id).ok);
  room.sendUserMessage("계속 진행해 줘.");
  await room.waitForIdle();
  assert.deepEqual(store.list(projectId), []);

  const unrelated = { id: "u-other", author: "user", ts: 2, text: "버전은 package.json에서 관리해." };
  const changed = applyMemoryUpdates(store, "review-room", {
    memory: { projectId, entries: [] },
    userMessages: [{ id: "u-latest", author: "user", ts: Date.now(), text: "이어서 진행해." }],
    reviewSources: [previous, unrelated],
    updates: [
      { ...update, sourceMessageId: previous.id },
      { op: "remember", key: "버전 관리", type: "procedure", text: unrelated.text, evidence: unrelated.text,
        sourceMessageId: unrelated.id },
    ],
    responseMessage: { id: "review", author: "claude", text: "진행할게요.", ts: Date.now() },
  });
  assert.equal(changed, true);
  assert.deepEqual(store.list(projectId).map(entry => entry.text), [unrelated.text]);
});

test("agent-only review cannot replace a user's fact or use a past deletion request", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-memory-review-trust-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new ChatMemoryStore({ root });
  const projectId = "project-a";
  const saved = store.remember(projectId, { key: "port", type: "fact", text: "포트는 3000",
    source: { author: "user", ts: 1 } }).memory;
  const changed = applyMemoryUpdates(store, "room", {
    memory: { projectId, entries: [saved] },
    userMessages: [{ id: "u-new", author: "user", ts: 11, text: "결과 알려줘." }],
    reviewSources: [{ id: "u-old", author: "user", ts: 10, text: "이 기억은 지워줘." }],
    updates: [
      { op: "remember", id: saved.id, type: "fact", text: "포트는 4000", evidence: "포트는 4000" },
      { op: "forget", id: saved.id, sourceMessageId: "u-old", evidence: "이 기억은 지워줘." },
    ],
    responseMessage: { id: "r", author: "claude", text: "포트는 4000", ts: 12 },
  });
  assert.equal(changed, false);
  assert.equal(store.get(projectId, saved.id).text, "포트는 3000");
});
