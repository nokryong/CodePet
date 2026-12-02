const test = require("node:test");
const assert = require("node:assert/strict");
const { createClaudeInputSession } = require("../src/chat/claude-input-session");

function fixture() {
  const sent = [];
  const received = [];
  const failures = [];
  let ends = 0;
  const io = {
    write: row => sent.push(row),
    emit: row => received.push(row),
    end: () => { ends++; },
    fail: message => failures.push(message),
  };
  const session = createClaudeInputSession(io);
  return { session, io, sent, received, failures, get ends() { return ends; } };
}

function result(ids, changes = {}) {
  return { type: "result", subtype: "success", is_error: false, user_message_uuids: ids, ...changes };
}

test("initial input uses a UUID and preserves output through its result", async () => {
  const f = fixture();
  assert.equal(await f.session.steer("before start"), false);
  f.session.start("first");
  assert.match(f.sent[0].uuid, /^[\da-f-]{36}$/);
  assert.equal(f.sent[0].message.content, "first");
  const output = { type: "assistant", message: { content: [{ type: "text", text: "reply" }] } };
  f.session.receive(output);
  f.session.receive(result([f.sent[0].uuid]));
  assert.equal(f.received[0], output);
  assert.equal(f.ends, 1);
  assert.equal(await f.session.steer("too late"), false);
});

test("now input waits for its matching acknowledgement and merged result ends once", async () => {
  const f = fixture();
  f.session.start("first");
  let accepted = false;
  const pending = f.session.steer("change direction").then(value => { accepted = value; return value; });
  const second = f.sent[1];
  assert.equal(second.priority, "now");
  assert.deepEqual(second.origin, { kind: "human" });
  assert.equal(second.client_composed, true);
  assert.equal(accepted, false);
  f.session.receive({ type: "user", uuid: "other", isReplay: true });
  assert.equal(accepted, false);
  f.session.receive({ ...second, isReplay: true });
  assert.equal(await pending, true);
  f.session.receive(result(f.sent.map(row => row.uuid)));
  assert.equal(f.ends, 1);
  f.session.receive(result(f.sent.map(row => row.uuid)));
  assert.equal(f.ends, 1);
});

test("an earlier result cannot close stdin while a followup remains", async () => {
  const f = fixture();
  f.session.start("first");
  const pending = f.session.steer("followup");
  f.session.receive(result([f.sent[0].uuid]));
  assert.equal(f.ends, 0);
  f.session.receive(result([f.sent[1].uuid]));
  assert.equal(await pending, true);
  assert.equal(f.ends, 1);
});

test("process close rejects an unacknowledged delivery without resending", async () => {
  const f = fixture();
  f.session.start("first");
  const pending = assert.rejects(f.session.steer("followup"), { code: "STEER_DELIVERY_UNKNOWN" });
  f.session.close();
  f.session.close();
  await pending;
  assert.equal(f.sent.length, 2);
  assert.equal(await f.session.steer("later"), false);
});

test("acknowledged delivery stays accepted when the process later closes", async () => {
  const f = fixture();
  f.session.start("first");
  const pending = f.session.steer("followup");
  f.session.receive({ ...f.sent[1], isReplay: true });
  f.session.close();
  assert.equal(await pending, true);
  assert.equal(f.sent.length, 2);
});

test("subagent tool results cannot acknowledge a user's followup", async () => {
  const f = fixture();
  f.session.start("first");
  const pending = assert.rejects(f.session.steer("followup"), { code: "STEER_DELIVERY_UNKNOWN" });
  f.session.receive({ ...f.sent[1], parent_tool_use_id: "subagent-tool" });
  f.session.close();
  await pending;
});

test("write failure has unknown delivery and preserves the original response", async () => {
  const f = fixture();
  f.session.start("first");
  f.io.write = () => { throw new Error("broken pipe"); };
  await assert.rejects(f.session.steer("followup"), { code: "STEER_DELIVERY_UNKNOWN" });
  assert.equal(f.failures.length, 0);
  assert.equal(f.ends, 0);
  assert.equal(await f.session.steer("retry"), false);
  f.session.receive(result([f.sent[0].uuid]));
  assert.equal(f.ends, 1);
});

test("long-running work keeps an unacknowledged followup pending", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture();
  f.session.start("first");
  let settled = false;
  const pending = f.session.steer("followup").then(value => { settled = true; return value; });
  t.mock.timers.tick(600000);
  await Promise.resolve();
  assert.equal(settled, false);
  assert.equal(f.failures.length, 0);
  assert.equal(f.ends, 0);
  f.session.receive({ ...f.sent[1], isReplay: true });
  assert.equal(await pending, true);
  f.session.receive(result(f.sent.map(row => row.uuid), { queued_turn_count: 0 }));
  assert.equal(f.ends, 1);
});

test("a queue-depth snapshot still accepts receipts for input already in the pipe", async () => {
  const f = fixture();
  f.session.start("first");
  const pending = f.session.steer("followup");
  f.session.receive(result([f.sent[0].uuid], { queued_turn_count: 0 }));
  assert.equal(f.ends, 1);
  f.session.receive(result([f.sent[1].uuid], { queued_turn_count: 0 }));
  assert.equal(await pending, true);
  assert.equal(f.failures.length, 0);
});

test("steering abort result lets the followup reach its final result", async () => {
  const f = fixture();
  f.session.start("first");
  const pending = f.session.steer("change");
  f.session.receive(result([f.sent[0].uuid], {
    is_error: true, subtype: "error_during_execution",
    terminal_reason: "aborted_streaming", queued_turn_count: 1,
  }));
  assert.equal(f.ends, 0);
  assert.equal(f.received.length, 0);
  f.session.receive({ ...f.sent[1], isReplay: true });
  assert.equal(await pending, true);
  f.session.receive(result([f.sent[1].uuid], { result: "changed", queued_turn_count: 0 }));
  assert.equal(f.ends, 1);
  assert.equal(f.received.at(-1).result, "changed");
});

test("legacy uncorrelated results close input and continue forwarding drained results", async () => {
  const f = fixture();
  f.session.start("first");
  const pending = f.session.steer("followup");
  f.session.receive({ ...f.sent[1], isReplay: true });
  assert.equal(await pending, true);
  f.session.receive({ type: "result", subtype: "success", is_error: false });
  assert.equal(f.ends, 1);
  assert.equal(f.session.canSteer, false);
  const final = { type: "result", subtype: "success", is_error: false, result: "second" };
  f.session.receive(final);
  assert.equal(f.received.at(-1), final);
  assert.equal(f.ends, 1);
});

test("permission requests are denied and all native rows remain observable", () => {
  const f = fixture();
  f.session.start("first");
  const request = { type: "control_request", request_id: "permission", request: { subtype: "can_use_tool", tool_name: "Bash" } };
  f.session.receive(request);
  assert.equal(f.sent[1].response.response.behavior, "deny");
  assert.equal(f.sent[1].response.request_id, "permission");
  assert.equal(f.received[0], request);
  f.session.close();
});

test("failed result rejects unconfirmed followups and never reports acceptance", async () => {
  const f = fixture();
  f.session.start("first");
  const pending = assert.rejects(f.session.steer("followup"), { code: "STEER_DELIVERY_UNKNOWN" });
  f.session.receive(result([], { subtype: "error_during_execution", is_error: true }));
  await pending;
  assert.equal(f.ends, 1);
  const count = f.received.length;
  f.session.receive(result([], { result: "must not overwrite failure" }));
  assert.equal(f.received.length, count);
});
