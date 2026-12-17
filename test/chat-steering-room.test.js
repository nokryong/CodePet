const test = require("node:test");
const assert = require("node:assert/strict");
const { ChatRoom } = require("../src/chat/chat-room");

const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};

function harness(options = {}) {
  const calls = [];
  const room = new ChatRoom({
    agents: ["codex", "claude"].map(id => ({ id, name: id, aliases: [id], available: true })),
    ...options,
    runAgent: ({ agent, promptContext, emitEvent }) => {
      const completion = deferred();
      const call = { agent, promptContext, completion, emitEvent, received: [] };
      calls.push(call);
      return {
        ...(options.canSteer === false ? { canSteer: false } : {}),
        promise: completion.promise,
        cancel: () => completion.resolve({ cancelled: true }),
        steer: async message => {
          call.received.push(message);
          return options.accept ? options.accept(call, message) : true;
        },
      };
    },
  });
  return { room, calls };
}

test("a peer can steer a busy recipient once without assuming the user's identity or starting another run", async () => {
  const { room, calls } = harness({ busyMessageMode: () => "steer" });
  room.sendUserMessage("@codex @claude work");
  const [target, peer] = ["codex", "claude"].map(id => calls.find(call => call.agent.id === id));
  peer.emitEvent({ kind: "commentary", text: "@codex review now" });
  peer.completion.resolve({ ok: true, text: "@codex already requested" });
  await tick();
  assert.equal(target.received.length, 1);
  const [message] = target.received;
  assert.equal(message.author, "claude");
  const prompt = require("../src/chat/chat-prompt").steeringPrompt(message, room.agents);
  assert.match(prompt, /\[@claude\] @codex review now/);
  assert.doesNotMatch(prompt, /\[User\]/);
  assert.equal(target.promptContext.steeredMessageIds.size, 0);
  assert.deepEqual(room.turnState().runs[0].steeredPeerMessageIds, [message.id]);
  assert.equal(room.turnState().queue.length, 0);
  target.completion.resolve({ ok: true, text: "done" });
  await room.waitForIdle();
  assert.equal(calls.length, 2);
  assert.deepEqual(room.messages.at(-1).steeredPeerMessageIds, [message.id]);
});

test("simultaneous peer reports keep distinct receipts, including a final report during preparation", async () => {
  const ready = deferred(), receipt = deferred();
  const { room, calls } = harness({
    agents: ["codex", "claude", "agy"].map(id => ({ id, name: id, aliases: [id], available: true })),
    busyMessageMode: () => "steer",
    prepareAgent: ({ agent }) => agent.id === "codex" ? ready.promise : Promise.resolve(),
    accept: () => receipt.promise,
  });
  room.sendUserMessage("@codex @claude @agy start");
  await tick();
  for (const peer of calls) peer.completion.resolve({ ok: true, text: "@codex " + peer.agent.id, workEvidence: { files: [peer.agent.id] } });
  await tick();
  ready.resolve();
  await tick();
  const target = calls.at(-1);
  assert.deepEqual(target.received.map(m => m.author).sort(), ["agy", "claude"]);
  assert.ok(target.received.every(m => m.handoffEvidence.files[0] === m.author));
  assert.deepEqual(room.turnState().queuedUserMessages, []);
  target.completion.resolve({ ok: true, text: "done" });
  await tick();
  receipt.resolve(true);
  await room.waitForIdle();
  assert.equal(calls.length, 3);
  assert.deepEqual(room.messages.at(-1).steeredPeerMessageIds.sort(), target.received.map(m => m.id).sort());
});

for (const mode of ["queue", "unsupported", "rejected", "uncertain"]) {
  test("busy peer delivery: " + mode, async () => {
    const { room, calls } = harness({
      busyMessageMode: () => mode === "queue" ? "queue" : "steer",
      canSteer: mode !== "unsupported",
      accept() {
        if (mode === "uncertain") throw Object.assign(Error("unknown"), { code: "STEER_DELIVERY_UNKNOWN" });
        return false;
      },
    });
    room.sendUserMessage("@codex start");
    room.sendUserMessage("@claude review");
    calls[1].completion.resolve({ ok: true, text: "@codex report" });
    await tick();
    assert.equal(calls[0].received.length, ["queue", "unsupported"].includes(mode) ? 0 : 1);
    assert.equal(room.turnState().queue.length, mode === "uncertain" ? 0 : 1);
    assert.equal(room.turnState().queuedUserMessages.length, 0);
    calls[0].completion.resolve({ ok: true, text: "finish" });
    await tick();
    if (mode === "uncertain") {
      assert.ok(room.messages.some(m => m.authorType === "system" && m.text.includes("전달 확인")));
      assert.equal(calls.length, 2);
    } else {
      assert.equal(calls.length, 3);
      assert.equal(calls[2].agent.id, "codex");
      calls[2].completion.resolve({ ok: true, text: "received" });
    }
    await room.waitForIdle();
  });
}

test("information never starts a turn or suppresses real work, explicit follow-ups are delivered once", async () => {
  const { room, calls } = harness({ busyMessageMode: () => "steer" });
  room.sendUserMessage("@claude start");
  const [sender] = calls;
  const say = text => sender.emitEvent({ kind: "commentary", text });
  say("[공유] @codex FYI");
  assert.equal(calls.length, 1);
  sender.emitEvent({ kind: "work-files", files: ["src/other.js"] });
  say("@codex review");
  await tick();
  const target = calls[1];
  assert.match(target.promptContext.delegationNote, /src\/other.js/);
  say("[공유] @codex ready");
  say("[추가] @codex check again");
  say("[추가] @codex check again");
  sender.completion.resolve({ ok: true, text: "@codex summary" });
  await tick();
  assert.deepEqual(target.received.map(m => m.text), ["[공유] @codex ready", "[추가] @codex check again"]);
  target.completion.resolve({ ok: true, text: "[공유] @claude done" });
  await room.waitForIdle();
  assert.equal(calls.length, 2);
  assert.equal(room.messages.at(-1).steeredPeerMessageIds.length, 2);
});

for (const mode of ["queue", "steer"]) {
  test("a declined informational message never wakes the recipient in " + mode, async () => {
    const { room, calls } = harness({ busyMessageMode: () => mode, accept: () => false });
    room.sendUserMessage("@codex @claude work");
    calls[0].completion.resolve({ ok: true, text: "[공유] @claude progress" });
    await tick();
    assert.equal(room.turnState().queue.length, 0);
    assert.equal(calls[1].received.length, mode === "queue" ? 0 : 1);
    calls[1].completion.resolve({ ok: true, text: "done" });
    await room.waitForIdle();
    assert.equal(calls.length, 2);
  });
}

test("manual steering consumes only the selected queued recipient once", async () => {
  const { room, calls } = harness();
  room.sendUserMessage("@codex first");
  const message = room.sendUserMessage("@codex correction");
  const other = room.sendUserMessage("@codex later");
  assert.equal(room.turnState().queuedUserMessages.some(entry => entry.messageId === message.id), true);
  const result = await room.sendQueuedNow(message.id);
  assert.deepEqual(result, { ok: true, delivered: ["codex"], queued: [], uncertain: [] });
  assert.deepEqual(calls[0].received.map(entry => entry.id), [message.id]);
  assert.equal(calls[0].promptContext.steeredMessageIds.has(message.id), true);
  assert.deepEqual(room.turnState().queuedUserMessages.map(entry => entry.messageId), [other.id]);
  await room.sendQueuedNow(message.id);
  assert.equal(calls[0].received.length, 1);
  room.stopAll();
  await room.waitForIdle();
});

test("default steering is selective and unsupported delivery stays queued", async () => {
  const { room, calls } = harness({ busyMessageMode: id => id === "codex" ? "steer" : "queue", accept: () => false });
  room.sendUserMessage("@codex @claude first");
  room.sendUserMessage("@codex @claude next");
  await tick();
  assert.equal(calls.find(call => call.agent.id === "codex").received.length, 1);
  assert.equal(calls.find(call => call.agent.id === "claude").received.length, 0);
  assert.equal(room.turnState().queue.length, 2);
  room.stopAll();
});

test("finishing active work cannot launch a queued turn before its steering receipt", async () => {
  const receipt = deferred();
  const { room, calls } = harness({ accept: () => receipt.promise });
  room.sendUserMessage("@codex first");
  const message = room.sendUserMessage("@codex next");
  const sending = room.sendQueuedNow(message.id);
  const duplicate = room.sendQueuedNow(message.id);
  calls[0].completion.resolve({ ok: true, text: "done" });
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].received.length, 1);
  receipt.resolve(true);
  await Promise.all([sending, duplicate]);
  await room.waitForIdle();
  assert.equal(calls.length, 1);
});

test("a rejected receipt releases queued work after active completion", async () => {
  const receipt = deferred();
  const { room, calls } = harness({ accept: () => receipt.promise });
  room.sendUserMessage("@codex first");
  const message = room.sendUserMessage("@codex next");
  const sending = room.sendQueuedNow(message.id);
  calls[0].completion.resolve({ ok: true, text: "done" });
  await tick();
  receipt.resolve(false);
  const result = await sending;
  assert.equal(result.ok, false);
  assert.equal(calls.length, 2);
  calls[1].completion.resolve({ ok: true, text: "next done" });
  await room.waitForIdle();
});

test("an earlier queued turn waits until the same recipient's out-of-order receipt settles", async () => {
  const receipt = deferred();
  const { room, calls } = harness({ accept: () => receipt.promise });
  room.sendUserMessage("@codex ongoing");
  const first = room.sendUserMessage("@codex after completion");
  const correction = room.sendUserMessage("@codex send now");
  const sending = room.sendQueuedNow(correction.id);
  const inFlight = room.turnState().queue.find(turn => turn.messageId === correction.id);
  assert.equal(room.cancelTurn(inFlight.turnId), false);
  calls[0].completion.resolve({ ok: true, text: "done" });
  await tick();
  assert.equal(calls.length, 1);
  receipt.resolve(true);
  await sending;
  assert.equal(calls[1].promptContext.userMessageId, first.id);
  calls[1].completion.resolve({ ok: true, text: "next done" });
  await room.waitForIdle();
  assert.equal(calls.length, 2);
});

test("stopping during a receipt cannot revive a dropped turn", async () => {
  const receipt = deferred();
  const { room, calls } = harness({ accept: () => receipt.promise });
  room.sendUserMessage("@codex first");
  const message = room.sendUserMessage("@codex next");
  const sending = room.sendQueuedNow(message.id);
  room.stopAll();
  receipt.resolve(true);
  await sending;
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(room.turnState().queuedUserMessages.length, 0);
  assert.equal(calls[0].promptContext.steeredMessageIds.size, 0);
});

test("out-of-order steering preserves queued user FIFO and withholds future input", async () => {
  const { room, calls } = harness();
  room.sendUserMessage("@codex A");
  const b = room.sendUserMessage("@codex B");
  const c = room.sendUserMessage("@codex C");
  const d = room.sendUserMessage("@codex D");
  await room.sendQueuedNow(c.id);
  calls[0].completion.resolve({ ok: true, text: "A and C handled" });
  await tick();
  const next = calls[1].promptContext;
  assert.equal(next.userMessageId, b.id);
  assert.equal(next.messages.some(message => message.id === b.id), true);
  assert.equal(next.messages.some(message => message.id === c.id), false);
  assert.equal(next.messages.some(message => message.id === d.id), false);
  assert.equal(next.messages.some(message => message.text === "A and C handled"), true);
  assert.equal(next.withheldMessageIds.has(c.id), true);
  calls[1].completion.resolve({ ok: true, text: "B handled" });
  await tick();
  assert.equal(calls[2].promptContext.userMessageId, d.id);
  assert.equal(calls[2].promptContext.messages.some(message => message.id === c.id), true);
  calls[2].completion.resolve({ ok: true, text: "D handled" });
  await room.waitForIdle();
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[0].received.map(message => message.id), [c.id]);
  assert.equal(room.steeredMessages.size, 0);
});

test("a queued request survives falling outside the recent history window", async () => {
  const { room, calls } = harness({ maxPromptMessages: 40 });
  room.loadPromptMessages = () => room.messages.slice(-40);
  room.sendUserMessage("@codex first");
  const original = room.sendUserMessage("@codex original queued request");
  for (let index = 0; index < 60; index += 1) {
    room.appendMessage({ authorType: "agent", author: "claude", text: `peer report ${index}` });
  }
  calls[0].completion.resolve({ ok: true, text: "done" });
  await tick();
  const context = calls[1].promptContext;
  assert.equal(context.userMessageId, original.id);
  assert.equal(context.messages.at(-1).id, original.id);
  assert.equal(context.messages.length, 40);
  assert.equal(context.historyWindow.some(message => message.id === original.id), true);
  const { buildAgentPrompt, localChatMessages } = require("../src/chat/chat-prompt");
  assert.match(buildAgentPrompt(context), /original queued request/);
  assert.match(localChatMessages(context, []).at(-1).content, /original queued request/);
  calls[1].completion.resolve({ ok: true, text: "original handled" });
  await room.waitForIdle();
});

test("actual disabled steering overrides predicted provider capability", async () => {
  const { room, calls } = harness({ canSteerAgent: () => true, canSteer: false });
  room.sendUserMessage("@codex first");
  const message = room.sendUserMessage("@codex next");
  assert.deepEqual(room.turnState().queuedUserMessages[0].steerableAgentIds, []);
  const result = await room.sendQueuedNow(message.id);
  assert.equal(result.ok, false);
  assert.deepEqual(result.queued, ["codex"]);
  assert.equal(calls[0].received.length, 0);
  room.stopAll();
});

test("a manual send during preparation is applied when the real handle becomes available", async () => {
  const preparation = deferred();
  const { room, calls } = harness({ canSteerAgent: () => true, prepareAgent: () => preparation.promise });
  room.sendUserMessage("@codex first");
  const message = room.sendUserMessage("@codex next");
  const beforeReady = await room.sendQueuedNow(message.id);
  assert.deepEqual(beforeReady.queued, ["codex"]);
  assert.deepEqual(beforeReady.requested, ["codex"]);
  assert.equal(room.turnState().queuedUserMessages[0].sendingNow, true);
  assert.equal(calls.length, 0);
  preparation.resolve();
  await tick();
  assert.deepEqual(calls[0].received.map(entry => entry.id), [message.id]);
  assert.equal(room.turnState().queuedUserMessages.length, 0);
  calls[0].completion.resolve({ ok: true, text: "done" });
  await room.waitForIdle();
});

test("a deferred manual request clears its sending indicator after a definite rejection", async () => {
  const preparation = deferred();
  const { room, calls } = harness({ canSteerAgent: () => true, prepareAgent: () => preparation.promise, accept: () => false });
  room.sendUserMessage("@codex first");
  const message = room.sendUserMessage("@codex next");
  const beforeReady = await room.sendQueuedNow(message.id);
  assert.deepEqual(beforeReady.requested, ["codex"]);
  preparation.resolve();
  await tick();
  assert.equal(calls[0].received.length, 1);
  assert.equal(room.turnState().queuedUserMessages[0].sendingNow, false);
  room.stopAll();
});

test("an uncertain receipt is visible once and cannot automatically execute twice", async () => {
  const receipt = deferred();
  const { room, calls } = harness({ accept: () => receipt.promise });
  room.sendUserMessage("@codex first");
  const message = room.sendUserMessage("@codex correction");
  const first = room.sendQueuedNow(message.id);
  const duplicate = room.sendQueuedNow(message.id);
  const error = new Error("connection lost after send");
  error.code = "STEER_DELIVERY_UNKNOWN";
  receipt.resolve(Promise.reject(error));
  const results = await Promise.all([first, duplicate]);
  for (const result of results) assert.deepEqual(result.uncertain, ["codex"]);
  assert.equal(room.messages.filter(entry => entry.authorType === "system" && entry.text.includes("전달 확인이 끊겼어요")).length, 1);
  assert.equal(room.messages.some(entry => entry.id === message.id), true);
  calls[0].completion.resolve({ ok: true, text: "done" });
  await room.waitForIdle();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].received.length, 1);
});
