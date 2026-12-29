const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ChatRoom } = require("../src/chat/chat-room");
const { ChatStore } = require("../src/chat/chat-store");
const { readInvocations } = require("../src/chat/chat-invocations");

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-invocations-"));
  const store = new ChatStore({ root }).init();
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  return store;
}

const agents = () => ["codex", "claude"].map((id) => ({ id, providerId: id, name: id, aliases: [id], enabled: true, available: true }));

function makeRoom(store, sessionId, options = {}) {
  const room = new ChatRoom({ sessionId, agents: agents(), ...options });
  room.on("message", (message) => store.appendEvent(sessionId, { kind: "message", message }));
  room.on("invocation", (event) => store.appendEvent(sessionId, { kind: "invocation", ...event }));
  return room;
}

test("direct and peer calls preserve the exact requester after renaming and restart", async (t) => {
  const store = fixture(t);
  const session = store.createSession({ title: "review" });
  const room = makeRoom(store, session.id, {
    invocationAccount: (agent) => ({ key: `${agent.id}:saved-identity`, label: `Account ${agent.id}` }),
    runAgent: ({ agent }) => ({ promise: Promise.resolve({ ok: true, text: agent.id === "codex" ? "@claude 검토해" : "완료" }), cancel() {} }),
  });
  const request = room.sendUserMessage("@codex 해줘");
  await room.waitForIdle();
  const answers = room.messages.filter((message) => message.authorType === "agent");
  assert.equal(answers[0].invocation.kind, "user");
  assert.equal(answers[0].invocation.messageId, request.id);
  assert.equal(answers[1].invocation.kind, "peer");
  assert.equal(answers[1].invocation.messageId, answers[0].id);
  assert.equal(answers[1].invocation.name, "codex");
  const restarted = makeRoom(store, session.id, { runAgent: () => ({ promise: Promise.resolve({ ok: true, text: "again" }), cancel() {} }) });
  restarted.sendUserMessage("@codex 다시");
  await restarted.waitForIdle();
  const result = await readInvocations(store);
  assert.equal(result.total, 3);
  assert.equal(new Set(result.rows.map((row) => row.id)).size, 3, "run IDs may restart but invocation IDs must stay unique");
  assert.ok(result.rows.every((row) => row.status === "completed"));
  assert.equal(result.rows.find((row) => row.source.kind === "peer").source.messageId, answers[0].id);
  assert.ok(result.accounts.some((account) => account.label === "Account claude" && account.counts.peer === 1));
  assert.ok(result.accounts.every((account) => /^[a-f0-9]{64}$/.test(account.id)));
});

test("quota handoff counts only started runs and attributes the receiver to delegation", async (t) => {
  const store = fixture(t);
  const session = store.createSession({});
  const room = makeRoom(store, session.id, {
    delegation: () => ({ enabled: true, threshold: 10 }),
    quotaRemaining: (agent) => agent.id === "codex" ? 5 : 80,
    runAgent: () => ({ promise: Promise.resolve({ ok: true, text: "done" }), cancel() {} }),
  });
  const request = room.sendUserMessage("@codex 작업해");
  await room.waitForIdle();
  const result = await readInvocations(store);
  assert.equal(result.total, 1);
  assert.equal(result.rows[0].agentId, "claude");
  assert.equal(result.rows[0].source.kind, "delegation");
  assert.equal(result.rows[0].source.author, "codex");
  assert.equal(result.rows[0].source.messageId, request.id);
});

test("cancelling queued work records only the actual execution", async (t) => {
  const store = fixture(t);
  const session = store.createSession({});
  let resolve;
  const room = makeRoom(store, session.id, {
    runAgent: () => ({ promise: new Promise((done) => { resolve = done; }), cancel: () => resolve({ cancelled: true }) }),
  });
  room.sendUserMessage("@codex first");
  room.sendUserMessage("@codex queued");
  room.stopAll();
  await room.waitForIdle();
  const result = await readInvocations(store);
  assert.equal(result.total, 1);
  assert.equal(result.rows[0].status, "cancelled");
});

test("approval retries are separate executions with the original requester", async (t) => {
  const store = fixture(t);
  const session = store.createSession({});
  const calls = [];
  const room = makeRoom(store, session.id, {
    runAgent: ({ autoApprove }) => {
      calls.push(autoApprove);
      const result = calls.length === 2 ? { ok: true, text: "approved" }
        : { ok: false, approvalRequired: true, approval: { summary: "permission" } };
      return { promise: Promise.resolve(result), cancel() {} };
    },
  });
  room.once("approval-request", ({ approvalId }) => room.resolveApproval(approvalId, "approve"));
  const request = room.sendUserMessage("@codex run");
  await room.waitForIdle();
  const result = await readInvocations(store);
  assert.deepEqual(calls, [false, false]);
  assert.equal(result.total, 2);
  assert.deepEqual(result.rows.map(row => row.status).sort(), ["completed", "failed"]);
  assert.ok(result.rows.every(row => row.source.kind === "user" && row.source.messageId === request.id));
  assert.equal(result.accounts[0].counts.user, 2);
  const answer = room.messages.find(message => message.text === "approved");
  assert.equal(result.rows.find(row => row.responseMessageId === answer.id).id, answer.invocation.id);
});

test("active execution and failure stay linked to the original request", async (t) => {
  const store = fixture(t);
  const session = store.createSession({});
  const activeIds = new Set();
  let finish;
  const room = makeRoom(store, session.id, {
    runAgent: () => ({ promise: new Promise(resolve => { finish = resolve; }), cancel() {} }),
  });
  room.on("invocation", event => {
    if (event.action === "start") activeIds.add(event.invocation.id);
    else activeIds.delete(event.id);
  });
  const request = room.sendUserMessage("@codex run");
  const running = await readInvocations(store, { activeIds });
  assert.equal(running.rows[0].status, "running");
  assert.equal(running.rows[0].source.messageId, request.id);
  finish({ ok: false, error: "test failure" });
  await room.waitForIdle();
  const failed = await readInvocations(store, { activeIds });
  assert.equal(failed.rows[0].status, "failed");
  assert.equal(activeIds.size, 0);
  assert.equal(failed.rows[0].responseMessageId, room.messages.at(-1).id);
});

test("account filters, equal timestamp paging, old answers and interrupted runs are unambiguous", async (t) => {
  const store = fixture(t);
  for (const accountId of ["account-a", "account-b"]) {
    const session = store.createSession({});
    for (let i = 0; i < 5; i += 1) {
      const invocation = { id: `${accountId}-${i}`, ts: 12345, name: "Codex", accountId, source: { kind: i % 2 ? "peer" : "user" } };
      store.appendEvent(session.id, { kind: "invocation", action: "start", invocation });
    }
    store.appendEvent(session.id, { kind: "message", message: { id: "old", authorType: "agent", author: "codex", text: "@claude" } });
  }
  const first = await readInvocations(store, { accountId: "account-a", limit: 2 });
  assert.equal(first.total, 5);
  assert.equal(first.hasMore, true);
  assert.equal(first.legacyAnswers, 2);
  assert.equal(first.accounts.length, 2);
  assert.ok(first.rows.every((row) => row.status === "interrupted"));
  const second = await readInvocations(store, { accountId: "account-a", before: first.before, limit: 2 });
  assert.equal(new Set([...first.rows, ...second.rows].map((row) => row.id)).size, 4);
  const last = await readInvocations(store, { accountId: "account-a", before: second.before, limit: 2 });
  assert.equal(last.rows.length, 1);
  assert.equal(last.hasMore, false);
  const peer = await readInvocations(store, { kind: "peer", activeIds: new Set(["account-a-3"]) });
  assert.equal(peer.total, 4);
  assert.equal(peer.rows.find((row) => row.id === "account-a-3").status, "running");
});
