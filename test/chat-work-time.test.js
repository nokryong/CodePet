const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { ChatRoom } = require("../src/chat/chat-room");
const { readChatRenderer } = require("./helpers/chat-renderer");

const agents = () => [{ id: "claude", providerId: "claude", name: "Claude", aliases: ["claude"], available: true, enabled: true }];

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

test("a running turn exposes its start time and the reply stores how long it worked", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const run = deferred();
  const events = [];
  const room = new ChatRoom({ agents: agents(), runAgent: () => ({ promise: run.promise, cancel() {} }) });
  room.on("run-event", (event) => events.push(event));
  room.sendUserMessage("@claude 작업해줘");
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(events.find((event) => event.kind === "run-start").startedAt, 1_000_000);
  assert.deepEqual(room.turnState().runs.map(({ agentId, startedAt }) => ({ agentId, startedAt })), [{ agentId: "claude", startedAt: 1_000_000 }]);

  t.mock.timers.setTime(1_000_000 + 192_000);
  run.resolve({ ok: true, text: "끝" });
  await room.waitForIdle();
  assert.equal(room.messages.at(-1).durationMs, 192_000);
  assert.deepEqual(room.turnState().runs, []);
});

test("failed replies keep the work time and stopped runs disappear from the turn state", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 5_000 });
  const runs = [deferred(), deferred()];
  let index = 0;
  const room = new ChatRoom({ agents: agents(), runAgent: () => ({ promise: runs[index++].promise, cancel() {} }) });
  room.sendUserMessage("@claude 하나");
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.setTime(9_000);
  runs[0].resolve({ ok: false, error: "실패" });
  await room.waitForIdle();
  assert.equal(room.messages.at(-1).error, true);
  assert.equal(room.messages.at(-1).durationMs, 4_000);

  room.sendUserMessage("@claude 둘");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(room.turnState().runs.length, 1);
  room.stopAll();
  assert.deepEqual(room.turnState().runs, []);
  runs[1].resolve({ ok: false, cancelled: true });
});

test("work time is formatted in seconds, minutes and hours", () => {
  const source = readChatRenderer();
  const body = source.match(/function formatWorkTime\(ms\) \{[\s\S]*?\r?\n\}/)[0];
  const format = vm.runInNewContext(`(${body})`, { uiText: require("../src/ui-i18n").t });
  assert.deepEqual([0, 9_400, 192_000, 3_600_000 + 5 * 60_000].map((ms) => format(ms)), ["0초", "9초", "3분 12초", "1시간 5분"]);
});
