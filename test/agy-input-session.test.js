const test = require("node:test");
const assert = require("node:assert/strict");
const { createAgyInputSession } = require("../src/chat/agy-input-session");

function fixture(options = {}) {
  const writes = [];
  const events = [];
  const failures = [];
  let ended = 0;
  const session = createAgyInputSession({
    write: value => writes.push(value),
    emit: value => events.push(value),
    end: () => ended++,
    fail: message => failures.push(message),
    onCommandApproval: options.onCommandApproval,
  }, { cwd: "C:/fixture", permissionMode: "chat", ...options });
  const reply = (request, result = {}) => session.receive({ jsonrpc: "2.0", id: request.id, result });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  async function boot(modes) {
    const started = session.start("Original prompt");
    reply(writes.at(-1), { agentCapabilities: {} });
    await flush();
    const creation = writes.at(-1);
    assert.equal(creation.method, options.cliSessionId ? "session/resume" : "session/new");
    reply(creation, { sessionId: options.cliSessionId || "room", models: {}, configOptions: [], modes });
    await flush();
    if (options.fullAccess && options.permissionMode === "workspace-write") {
      assert.ok(!writes.some(row => row.method === "session/set_mode"));
    } else {
      assert.equal(writes.at(-1).method, "session/set_mode");
      reply(writes.at(-1));
      await flush();
    }
    if (options.model) {
      assert.equal(writes.at(-1).method, "session/set_model");
      reply(writes.at(-1));
      await flush();
    }
    if (options.effort) {
      assert.equal(writes.at(-1).method, "session/set_config_option");
      reply(writes.at(-1));
    }
    await started;
    return writes.find(row => row.method === "session/prompt" && row.params.prompt[0].text === "Original prompt");
  }
  const update = value => session.receive({ jsonrpc: "2.0", method: "session/update", params: {
    sessionId: options.cliSessionId || "room", update: value,
  } });
  return { session, writes, events, failures, boot, reply, flush, update, get ended() { return ended; } };
}

const permissionOptions = [
  { kind: "allow_always", optionId: "always", name: "Always allow" },
  { kind: "allow_once", optionId: "once", name: "Allow once" },
  { kind: "reject_once", optionId: "reject", name: "Reject" },
];

function requestPermission(f, id, extras = {}) {
  f.session.receive({ jsonrpc: "2.0", id, method: "session/request_permission", params: {
    sessionId: "room", toolCall: { toolCallId: "tool" }, options: permissionOptions, ...extras,
  } });
}

test("AGY leaves the selected full-access policy in place on start and resume", async t => {
  for (const cliSessionId of [undefined, "old-native"]) {
    const f = fixture({ cliSessionId, permissionMode: "workspace-write", fullAccess: true, model: "chosen" });
    t.after(() => f.session.close());
    assert.ok(await f.boot());
    assert.equal(f.writes[2].method, "session/set_model");
  }
});

test("AGY restores a native session, permission mode, model and effort before prompting", async t => {
  const f = fixture({ cliSessionId: "old-native", permissionMode: "workspace-read", model: "gemini-4-neon-high", effort: "high" });
  t.after(() => f.session.close());
  const first = await f.boot();
  assert.equal(f.writes[1].params.sessionId, "old-native");
  assert.equal(f.writes[2].params.modeId, "plan");
  assert.equal(f.writes[3].params.modelId, "gemini-4-neon-high");
  assert.equal(f.writes[4].params.value, "high");
  f.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Answer" } });
  f.reply(first, { stopReason: "end_turn" });
  await f.flush();
  assert.equal(f.events.at(-1).result.response, "Answer");
  assert.equal(f.ended, 1);
  assert.equal(f.session.canSteer, false);
});

test("steering while initialize is pending waits and preserves both live prompt requests", async t => {
  const f = fixture();
  t.after(() => f.session.close());
  const boot = f.boot();
  const steering = f.session.steer("Follow-up");
  const first = await boot;
  await f.flush();
  const second = f.writes.at(-1);
  assert.notEqual(first.id, second.id);
  assert.equal(second.params.prompt[0].text, "Follow-up");
  f.reply(first, { stopReason: "end_turn" });
  await f.flush();
  assert.equal(f.ended, 0);
  f.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Updated answer" } });
  f.reply(second, { stopReason: "end_turn" });
  assert.equal(await steering, true);
  await f.flush();
  assert.equal(f.ended, 1);
  assert.equal(f.events.at(-1).result.response, "Updated answer");
});

test("rejected follow-up leaves the original answer intact and closes after the original response", async t => {
  const f = fixture();
  t.after(() => f.session.close());
  const first = await f.boot();
  const steering = f.session.steer("Rejected");
  await f.flush();
  const second = f.writes.at(-1);
  f.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Original answer" } });
  f.reply(first, { stopReason: "end_turn" });
  f.session.receive({ jsonrpc: "2.0", id: second.id, error: { code: -32602, message: "Rejected" } });
  assert.equal(await steering, false);
  await f.flush();
  assert.equal(f.ended, 1);
  assert.equal(f.events.at(-1).result.response, "Original answer");
  assert.deepEqual(f.failures, []);
});

test("long-running steering waits for a confirmed response without a delivery deadline", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture();
  t.after(() => f.session.close());
  const first = await f.boot();
  const steering = f.session.steer("Original prompt");
  let delivered = false;
  steering.then(() => { delivered = true; });
  await f.flush();
  const second = f.writes.at(-1);
  f.update({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "Original prompt" } });
  f.reply(first, { stopReason: "end_turn" });
  t.mock.timers.tick(20 * 60 * 1000);
  await f.flush();
  assert.equal(delivered, false);
  assert.equal(f.ended, 0);
  f.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Late answer" } });
  f.reply(second, { stopReason: "end_turn" });
  assert.equal(await steering, true);
  await f.flush();
  assert.equal(f.ended, 1);
  assert.equal(f.events.at(-1).result.response, "Late answer");
});

test("ACP cancellation does not acknowledge a steering message", async () => {
  const f = fixture();
  const first = await f.boot();
  const delivery = f.session.steer("Correction");
  await f.flush();
  f.reply(f.writes.at(-1), { stopReason: "cancelled" });
  await assert.rejects(delivery, { code: "STEER_DELIVERY_UNKNOWN" });
  f.reply(first, { stopReason: "end_turn" });
  await f.flush();
  assert.equal(f.ended, 1);
});

test("permissions are declined and surfaced, tool metadata survives status updates", async t => {
  const f = fixture({ permissionMode: "workspace-write" });
  t.after(() => f.session.close());
  await f.boot();
  assert.equal(f.writes[2].params.modeId, "default");
  f.update({ sessionUpdate: "tool_call", toolCallId: "tool", title: "run_command", rawInput: { command: "pwd" }, status: "pending" });
  f.update({ sessionUpdate: "tool_call_update", toolCallId: "tool", status: "completed", content: [{ type: "content", content: { type: "text", text: "C:/fixture" } }] });
  assert.equal(f.events.at(-1).step_update.tool_name, "run_command");
  assert.equal(f.events.at(-1).step_update.tool_info.output, "C:/fixture");
  requestPermission(f, "permission", { toolCall: { toolCallId: "write", title: "write" }, options: [] });
  assert.deepEqual(f.writes.at(-1).result, { outcome: { outcome: "cancelled" } });
  assert.equal(f.events.at(-1).step_update.state, "ERROR");
});

test("AGY uses its advertised auto mode for new and resumed writes only", async t => {
  const modes = { availableModes: ["default", "plan", "accept-edits", "auto"].map(id => ({ id })) };
  for (const cliSessionId of [null, "stored"]) {
    for (const [permissionMode, autoApprove, expected] of [
      ["workspace-write", true, "auto"], ["workspace-write", false, "default"],
      ["workspace-read", true, "plan"], ["chat", true, "plan"],
    ]) {
      const f = fixture({ cliSessionId, permissionMode, autoApprove });
      t.after(() => f.session.close());
      await f.boot(modes);
      assert.equal(f.writes[2].params.modeId, expected);
    }
  }
});

test("AGY without auto keeps edit mode, never selects an unrestricted option", async t => {
  const f = fixture({ permissionMode: "workspace-write", autoApprove: true });
  t.after(() => f.session.close());
  await f.boot({ availableModes: [{ id: "accept-edits" }, { id: "turbo" }] });
  assert.equal(f.writes[2].params.modeId, "accept-edits");
});

test("AGY still requires a one-time decision when the CLI explicitly asks for review", async t => {
  const approvals = [];
  const f = fixture({ permissionMode: "workspace-write", autoApprove: true, onCommandApproval: (approval, signal) =>
    new Promise(resolve => approvals.push({ approval, signal, resolve })) });
  t.after(() => f.session.close());
  const prompt = await f.boot();
  assert.equal(f.writes[2].params.modeId, "accept-edits");
  f.update({ sessionUpdate: "tool_call", toolCallId: "tool", title: "Read report", kind: "execute",
    rawInput: { command: "Get-Content report.txt" }, status: "pending" });

  requestPermission(f, "approve");
  requestPermission(f, "approve");
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0].approval.retryScope, "tool");
  assert.match(approvals[0].approval.detail, /Get-Content report\.txt/);
  assert.equal(f.writes.some(row => row.id === "approve"), false);
  approvals[0].resolve(true);
  await f.flush();
  assert.deepEqual(f.writes.at(-1).result.outcome, { outcome: "selected", optionId: "once" });

  requestPermission(f, "deny");
  approvals[1].resolve(false);
  await f.flush();
  assert.deepEqual(f.writes.at(-1).result.outcome, { outcome: "selected", optionId: "reject" });
  f.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done" } });
  f.reply(prompt, { stopReason: "end_turn" });
  await f.flush();
  assert.equal(f.events.at(-1).result.response, "Done");
  assert.deepEqual(f.failures, []);
});

test("AGY cancels requests from restricted modes, unrelated sessions or without a one-time permission", async t => {
  const onCommandApproval = t.mock.fn(() => true);
  const write = fixture({ permissionMode: "workspace-write", onCommandApproval });
  const read = fixture({ permissionMode: "workspace-read", onCommandApproval });
  t.after(() => { write.session.close(); read.session.close(); });
  await write.boot();
  await read.boot();
  const toolCall = { toolCallId: "tool", title: "Read report" };
  requestPermission(write, "other-session", { sessionId: "other-room", toolCall });
  requestPermission(write, "always-only", { options: permissionOptions.slice(0, 1), toolCall });
  const ambiguous = permissionOptions.map(choice => ({ ...choice, optionId: "same" }));
  requestPermission(write, "ambiguous", { options: ambiguous, toolCall });
  requestPermission(read, "restricted", { toolCall });
  for (const id of ["other-session", "always-only", "ambiguous"]) {
    assert.deepEqual(write.writes.find(row => row.id === id).result.outcome, { outcome: "cancelled" });
  }
  assert.deepEqual(read.writes.find(row => row.id === "restricted").result.outcome, { outcome: "selected", optionId: "reject" });
  assert.equal(onCommandApproval.mock.callCount(), 0);
});

test("closing AGY dismisses a pending permission and ignores a late approval", async () => {
  let resolveApproval, approvalSignal;
  const f = fixture({ permissionMode: "workspace-write", onCommandApproval: (_approval, signal) => {
    approvalSignal = signal;
    return new Promise(resolve => { resolveApproval = resolve; });
  } });
  await f.boot();
  requestPermission(f, "approval", { toolCall: { toolCallId: "tool", title: "Read report" } });
  f.session.close();
  assert.equal(approvalSignal.aborted, true);
  resolveApproval(true);
  await f.flush();
  assert.equal(f.writes.some(row => row.id === "approval"), false);
});

test("close rejects an in-flight steering delivery as unknown and prevents further writes", async () => {
  const f = fixture();
  await f.boot();
  const steering = f.session.steer("Follow-up");
  const rejection = assert.rejects(steering, { code: "STEER_DELIVERY_UNKNOWN" });
  await f.flush();
  const count = f.writes.length;
  f.session.close();
  await rejection;
  assert.equal(await f.session.steer("Again"), false);
  assert.equal(f.writes.length, count);
  assert.equal(f.session.canSteer, false);
});

test("an internal RPC error cannot confirm that a steering message was rejected before execution", async t => {
  const f = fixture();
  t.after(() => f.session.close());
  await f.boot();
  const steering = f.session.steer("Follow-up");
  const rejection = assert.rejects(steering, { code: "STEER_DELIVERY_UNKNOWN" });
  await f.flush();
  const request = f.writes.at(-1);
  f.session.receive({ jsonrpc: "2.0", id: request.id, error: { code: -32603, message: "Internal error" } });
  await rejection;
});

test("a resume response for a different native session fails before the prompt is sent", async () => {
  const f = fixture({ cliSessionId: "old-native" });
  const started = f.session.start("Original prompt");
  f.reply(f.writes.at(-1));
  await f.flush();
  const resume = f.writes.at(-1);
  f.reply(resume, { sessionId: "different-native" });
  await assert.rejects(started, /다른 세션/);
  await f.flush();
  assert.equal(f.writes.some(row => row.method === "session/prompt"), false);
  assert.equal(f.failures.length, 1);
});
