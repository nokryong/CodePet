const test = require("node:test");
const assert = require("node:assert/strict");
const { createAgyInputSession } = require("../src/chat/agy-input-session");

function fixture({ onCommandApproval, ...options } = {}) {
  const writes = [];
  const events = [];
  const failures = [];
  let ended = 0;
  const session = createAgyInputSession({
    onCommandApproval,
    write: value => writes.push(value),
    emit: value => events.push(value),
    end: () => ended++,
    fail: message => failures.push(message),
  }, { cwd: "C:/fixture", permissionMode: "chat", ...options });
  const reply = (request, result = {}) => session.receive({ jsonrpc: "2.0", id: request.id, result });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  async function boot() {
    const started = session.start("Original prompt");
    reply(writes.at(-1), { agentCapabilities: {} });
    await flush();
    const creation = writes.at(-1);
    assert.equal(creation.method, options.cliSessionId ? "session/resume" : "session/new");
    reply(creation, { sessionId: options.cliSessionId || "room", models: {}, configOptions: [] });
    await flush();
    assert.equal(writes.at(-1).method, "session/set_mode");
    reply(writes.at(-1));
    await flush();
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
  { optionId: "once", kind: "allow_once" }, { optionId: "always", kind: "allow_always" },
  { optionId: "no", kind: "reject_once" },
];

function askForCommand(f, params = {}) {
  f.session.receive({ jsonrpc: "2.0", id: 42, method: "session/request_permission", params: {
    sessionId: "room", options: permissionOptions,
    toolCall: { toolCallId: "command", kind: "execute", rawInput: { CommandLine: "npm run build", Cwd: "C:/work" } },
    ...params,
  } });
}

test("AGY returns the user's one-time command decision to the active session", async t => {
  for (const approved of [true, false]) {
    let decide;
    let prompts = 0;
    const f = fixture({ permissionMode: "workspace-write", onCommandApproval: (request, signal) => {
      prompts++;
      assert.equal(request.retryScope, "command");
      assert.match(request.detail, /npm run build.*C:\/work/s);
      assert.equal(signal.aborted, false);
      return new Promise(resolve => { decide = resolve; });
    } });
    t.after(() => f.session.close());
    await f.boot();
    askForCommand(f);
    askForCommand(f);
    assert.equal(prompts, 1);
    assert.equal(f.writes.some(row => row.id === 42), false);
    decide(approved);
    await f.flush();
    assert.deepEqual(f.writes.at(-1), { jsonrpc: "2.0", id: 42,
      result: { outcome: { outcome: "selected", optionId: approved ? "once" : "no" } } });
  }
});

test("AGY cancels approvals for unrelated sessions, read-only rooms, and persistent-only choices", async t => {
  for (const [permissionMode, params] of [
    ["workspace-read", {}],
    ["workspace-write", { sessionId: "other" }],
    ["workspace-write", { options: [permissionOptions[1]] }],
    ["workspace-write", { toolCall: { toolCallId: "write", kind: "edit", rawInput: { Path: "C:/work/readme.md" } } }],
  ]) {
    let prompts = 0;
    const f = fixture({ permissionMode, onCommandApproval: () => { prompts++; } });
    t.after(() => f.session.close());
    await f.boot();
    askForCommand(f, params);
    assert.equal(prompts, 0);
    assert.deepEqual(f.writes.at(-1).result, { outcome: { outcome: "cancelled" } });
  }
});

test("AGY shows the exact file path and returns one-time consent for a read", async t => {
  let approval;
  const f = fixture({ permissionMode: "workspace-write", onCommandApproval: async request => {
    approval = request;
    return true;
  } });
  t.after(() => f.session.close());
  await f.boot();
  askForCommand(f, { toolCall: { toolCallId: "read", kind: "read", rawInput: { Path: "C:/docs/manual.md" } } });
  await f.flush();
  assert.equal(approval.retryScope, "tool");
  assert.match(approval.detail, /^C:\/docs\/manual\.md\n/);
  assert.deepEqual(f.writes.at(-1).result, { outcome: { outcome: "selected", optionId: "once" } });
});

test("an ended ACP turn withdraws a pending approval and ignores a late click", async () => {
  let decision;
  let signal;
  const f = fixture({ permissionMode: "workspace-write", onCommandApproval: (_, value) => {
    signal = value;
    return new Promise(resolve => { decision = resolve; });
  } });
  const prompt = await f.boot();
  askForCommand(f);
  f.reply(prompt, { stopReason: "cancelled" });
  await f.flush();
  assert.equal(signal.aborted, true);
  decision(true);
  await f.flush();
  assert.deepEqual(f.writes.filter(row => row.id === 42).map(row => row.result), [
    { outcome: { outcome: "cancelled" } },
  ]);
  f.session.close();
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
  assert.equal(f.writes[2].params.modeId, "accept-edits");
  f.update({ sessionUpdate: "tool_call", toolCallId: "tool", title: "run_command", rawInput: { command: "pwd" }, status: "pending" });
  f.update({ sessionUpdate: "tool_call_update", toolCallId: "tool", status: "completed", content: [{ type: "content", content: { type: "text", text: "C:/fixture" } }] });
  assert.equal(f.events.at(-1).step_update.tool_name, "run_command");
  assert.equal(f.events.at(-1).step_update.tool_info.output, "C:/fixture");
  f.session.receive({ jsonrpc: "2.0", id: "permission", method: "session/request_permission", params: { toolCall: { title: "write" } } });
  assert.deepEqual(f.writes.at(-1).result, { outcome: { outcome: "cancelled" } });
  assert.equal(f.events.at(-1).step_update.state, "ERROR");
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
