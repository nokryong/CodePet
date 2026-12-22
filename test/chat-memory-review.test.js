const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ChatRoom } = require("../src/chat/chat-room");
const { ChatMemoryStore } = require("../src/chat/chat-memory-store");
const { createChatTurnMemory, isMemoryReviewRequest } = require("../src/chat/chat-turn-memory");
const { applyMemoryUpdates, memoryContext } = require("../src/chat/chat-memory-protocol");

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-review-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const memoryStore = new ChatMemoryStore({ root });
  const meta = { projectId: "project-a", workspace: root };
  const store = { readMeta: () => meta, readMessagesPage: () => ({ messages: [] }) };
  const services = { store, memoryStore, memoryUsage: { record() { assert.fail("review is not normal use"); } } };
  const turn = createChatTurnMemory({ services, options: {}, broadcast() {} });
  const add = (scope, key, text) => memoryStore.remember(scope, { type: "fact", key, text }).memory;
  const review = () => turn.readProjectMemory("room", "기억 정리하자", null, { directUser: true });
  return { memoryStore, meta, turn, add, review, root };
}

test("only explicit memory review requests select the entire set", () => {
  for (const text of ["@클 넌 기억정리한번 하자", "기억 정리", "@짚 전체 기억을 정리해 줘!",
    "기억을 한번 점검해 주세요", "Please review all my memories.", "共有メモリを整理して", "整理全部记忆", "整理所有記憶"]) {
    assert.equal(isMemoryReviewRequest(text), true, text);
  }
  for (const text of ["기억 정리 기능 구현해", "기억 정리하지 마", "기억 정리했어?", "‘기억 정리하자’고 말했어",
    "기억 정리한 거 알려줘", "do not review memories", "클 어때", "메모리 정리", "정리하자"]) {
    assert.equal(isMemoryReviewRequest(text), false, text);
  }
});

test("a real user turn reviews both scopes and persists corrections outside ordinary search", async t => {
  const { memoryStore, turn, add, root } = fixture(t);
  add("user", "same key", "personal entry");
  add("project-a", "same key", "project entry");
  add("project-b", "unrelated", "other workspace");
  const deleted = add("project-a", "deleted", "removed entry");
  memoryStore.forget("project-a", deleted.id);
  const old = add("project-a", "old", "superseded entry");
  memoryStore.correct("project-a", old.id, { text: "current entry" });
  const targets = Array.from({ length: 14 }, (_, i) => add("project-a", "key " + i, "pending task " + i));
  for (const item of targets) memoryStore.setArchived("project-a", item.id, true);
  const normal = turn.readProjectMemory("room", "기억 정리하자");
  assert.equal(normal.fullReview, false);
  assert.ok(normal.entries.every(m => !m.archived));
  let seen;
  const room = new ChatRoom({
    sessionId: "room", agents: [{ id: "codex", name: "codex", available: true, enabled: true }],
    readMemory: (...args) => turn.readProjectMemory("room", ...args),
    prepareMemory: snapshot => turn.prepareMemory("room", snapshot),
    writeMemory: input => turn.writeProjectMemory("room", input),
    recordMemoryUse: (snapshot, entries) => turn.recordProjectMemoryUse("room", snapshot, entries),
    runAgent: ({ prompt }) => {
      seen = prompt;
      const lines = targets.map((item, i) => "[[CODEPET_MEMORY:" + JSON.stringify({
        op: "remember", scope: "project", id: item.id, key: item.key, type: "fact",
        text: "verified task " + i, evidence: "checked all tasks",
      }) + "]]");
      return { promise: Promise.resolve({ ok: true, text: ["checked all tasks", ...lines].join("\n") }), cancel() {} };
    },
  });
  room.sendUserMessage("@codex 기억 정리하자");
  await room.waitForIdle();
  assert.match(seen, /전체 기억 17건/);
  assert.match(seen, /"archived":true/);
  assert.match(seen, /personal entry/);
  assert.match(seen, /project entry/);
  assert.match(seen, /current entry/);
  assert.doesNotMatch(seen, /other workspace|removed entry|superseded entry/);
  for (const item of targets) assert.ok(seen.includes(item.id));
  const persisted = new ChatMemoryStore({ root }).list("project-a");
  assert.equal(persisted.filter(m => m.text.startsWith("verified task ")).length, 14);
  assert.equal(room.messages.at(-1).text, "checked all tasks");
});

test("full review respects project boundaries, read-only rooms and concurrent corrections", async t => {
  const { memoryStore, meta, turn, add, review } = fixture(t);
  const item = add("project-a", "old", "original");
  const personal = add("user", "personal", "example");
  const memory = review();
  assert.equal(turn.prepareMemory("room", memory, { files: ["test.js"] }), null);
  const input = { memory, userMessages: [{ id: "q", author: "user", text: "기억 정리하자", ts: Date.now() + 1000 }],
    responseMessage: { id: "a", author: "codex", text: "checked", ts: Date.now() + 1001 },
    updates: [{ op: "remember", type: "fact", id: item.id, text: "stale", evidence: "기억 정리하자" }] };
  memoryStore.correct("project-a", item.id, { text: "newer" });
  assert.equal(applyMemoryUpdates(memoryStore, "room", input), false);
  assert.equal(memoryStore.list("project-a")[0].text, "newer");
  meta.readOnly = true;
  assert.equal(review().writable, false);
  meta.readOnly = false;
  meta.projectId = null;
  assert.deepEqual(review().entries.map(e => e.id), [personal.id]);
  assert.doesNotMatch(memoryContext(review()), /newer/);
  await turn.writeProjectMemory("room", input);
  assert.equal(memoryStore.list("project-a")[0].text, "newer");
});
