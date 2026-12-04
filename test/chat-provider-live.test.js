const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const { buildAgentInvocation } = require("../src/chat/chat-argv");
const { runAgentProcess } = require("../src/chat/chat-agent-runner");
const { createLineParser } = require("../src/chat/chat-events");

const sessionId = "f55e746c-7dac-4881-906d-e74656c046c2";
const fixtureStart = `
  const read = require("node:readline").createInterface({ input: process.stdin });
  const send = row => process.stdout.write(JSON.stringify(row) + "\\n");
`;

function start(id, script, options = {}) {
  const sessions = [], trace = [];
  const invocation = buildAgentInvocation({
    provider: {
      id, name: id, status: "cli", version: id === "claude" ? "2.1.323" : "1.5.21",
      permissions: { chat: { supported: true }, "workspace-write": { supported: true } },
      catalogStatus: "ready", modelOptions: [{ id: "test" }],
    },
    chatCwd: os.tmpdir(), cliSessionId: sessionId,
    ...(options.onCommandApproval && { permissionMode: "workspace-write", workspace: os.tmpdir() }),
  });
  assert.equal(invocation.ok, true);
  const run = runAgentProcess({
    ...invocation,
    ...options,
    provider: id, commandPath: process.execPath, argv: ["-e", fixtureStart + script],
    prompt: "first", timeoutMs: 12000, parseLine: createLineParser(id, e => trace.push(e), session => sessions.push(session)),
  });
  return { run, sessions, trace };
}

test("Claude accepts a followup in the same child, keeping its tool traces and corrected reply", async () => {
  const { run, sessions, trace } = start("claude", `
    let first;
    read.on("line", line => {
      const row = JSON.parse(line);
      if (!first) {
        first = row.uuid;
        send({ type: "system", subtype: "init", session_id: "${sessionId}" });
        send({ type: "assistant", message: { content: [{ type: "tool_use", id: "tool", name: "Read", input: {} }] } });
      } else {
        if (row.priority !== "now" || !row.uuid || first === row.uuid) process.exit(2);
        send({ ...row, isReplay: true });
        send({ type: "result", subtype: "success", user_message_uuids: [first, row.uuid], result: row.message.content });
      }
    });
  `);
  assert.equal(run.canSteer, true);
  assert.equal(await run.steer("corrected"), true);
  const result = await run.promise;
  assert.equal(result.ok, true);
  assert.equal(result.text, "corrected");
  assert.deepEqual(sessions, [sessionId]);
  assert.equal(trace[0].tool, "Read");
  assert.equal(run.canSteer, false);
  assert.equal(await run.steer("too late"), false);
});

test("AGY command approval round-trips through the normal process runner without offering a turn retry", async () => {
  let prompts = 0;
  const { run } = start("agy", `
    let prompt;
    read.on("line", line => {
      const { id, method, params, result } = JSON.parse(line);
      const reply = result => send({ jsonrpc: "2.0", id, result });
      if (method === "initialize") return reply({ protocolVersion: 1 });
      if (method === "session/resume") return reply({ sessionId: params.sessionId });
      if (method === "session/set_mode" && params.modeId === "accept-edits") return reply({});
      if (method === "session/prompt") {
        prompt = id;
        send({ jsonrpc: "2.0", id: "approval", method: "session/request_permission", params: {
          sessionId: params.sessionId, toolCall: { kind: "execute", rawInput: { CommandLine: "npm run build" } },
          options: [{ kind: "allow_once", optionId: "yes" }, { kind: "reject_once", optionId: "no" }],
        } });
        return;
      }
      if (id !== "approval" || result?.outcome?.optionId !== "no") process.exit(4);
      process.stderr.write("ERROR tools: user denied permission to run command\\n");
      send({ jsonrpc: "2.0", id: prompt, result: { stopReason: "cancelled" } });
    });
  `, { onCommandApproval: async request => {
    prompts++;
    assert.match(request.detail, /npm run build/);
    return false;
  } });
  const result = await run.promise;
  assert.equal(prompts, 1);
  assert.equal(result.ok, false);
  assert.equal(result.approvalRequired, undefined);
});

test("AGY accepts a followup sent during ACP startup, with both prompts in the resumed plan session", async () => {
  const { run, sessions } = start("agy", `
    let first, plan = false;
    read.on("line", line => {
      const { id, method, params } = JSON.parse(line);
      const reply = result => send({ jsonrpc: "2.0", id, result });
      if (method === "initialize") return reply({ protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } } });
      if (method === "session/resume" && params.sessionId === "${sessionId}") return reply({ sessionId: params.sessionId });
      if (method === "session/set_mode" && params.modeId === "plan") { plan = true; return reply({}); }
      if (method !== "session/prompt" || !plan || params.sessionId !== "${sessionId}") process.exit(3);
      if (!first) { first = id; return; }
      send({ jsonrpc: "2.0", id: first, result: { stopReason: "end_turn" } });
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: params.sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: params.prompt[0].text } } } });
      reply({ stopReason: "end_turn" });
    });
  `);
  assert.equal(await run.steer("corrected during setup"), true);
  const result = await run.promise;
  assert.equal(result.ok, true, result.error);
  assert.equal(result.text, "corrected during setup");
  assert.deepEqual(sessions, [sessionId]);
  assert.equal(await run.steer("too late"), false);
});
