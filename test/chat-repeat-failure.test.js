const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createRepeatFailureDetector, repeatFailureNotice } = require("../src/chat/chat-repeat-failure");
const { traceEvents } = require("../src/chat/chat-trace-events");
const { createLineParser } = require("../src/chat/chat-events");
const { runAgentProcess } = require("../src/chat/chat-agent-runner");
const { runWithTraceAccess } = require("../src/chat/chat-trace-access");
const { ChatTraceStore } = require("../src/chat/chat-traces");
const { ChatRoom } = require("../src/chat/chat-room");

function feed(provider, rawEvents, detector = createRepeatFailureDetector()) {
  const found = [];
  for (const raw of rawEvents) {
    for (const event of traceEvents(provider, raw)) {
      const failure = detector.observe(event);
      if (failure) found.push(failure);
    }
  }
  return found;
}

const claudeFailure = (id, command = "npm test", text = "Exit code 1\nTest failed: expected 2") => [
  { type: "assistant", message: { content: [{ type: "tool_use", id, name: "Bash", input: { command, description: "Run tests" } }] } },
  { type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: true, content: text }] } },
];
const claudeSuccess = (id) => [
  { type: "assistant", message: { content: [{ type: "tool_use", id, name: "Read", input: { file_path: "a.js" } }] } },
  { type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] } },
];
const codexShell = (id, exitCode, output = "npm ERR! missing script: lint") => [
  { type: "item.started", item: { id, type: "command_execution", command: "npm run lint", status: "in_progress" } },
  { type: "item.completed", item: { id, type: "command_execution", command: "npm run lint", aggregated_output: output, exit_code: exitCode, status: exitCode ? "failed" : "completed" } },
];

test("Claude stream events report the third identical failed call once", () => {
  const events = [1, 2, 3, 4, 5].flatMap((n) => claudeFailure(`toolu_${n}`));
  assert.deepEqual(feed("claude", events), [{ count: 3 }]);
});

test("Codex exec events count failed exits and ignore the started item", () => {
  const found = feed("codex", [1, 2, 3].flatMap((n) => codexShell(`item_${n}`, 1)));
  assert.deepEqual(found, [{ count: 3 }]);
  assert.deepEqual(feed("codex", [1, 1, 2].flatMap((code, index) => codexShell(`item_${index}`, code))), []);
});

test("Codex MCP events count a repeated completion for the same item once", () => {
  const complete = id => ({ type: "item.completed", item: {
    id, type: "mcp_tool_call", server: "docs", tool: "lookup", arguments: { id: 7 }, error: { message: "Missing document" },
  } });
  assert.deepEqual(feed("codex", ["a", "a", "b"].map(complete)), []);
  assert.deepEqual(feed("codex", ["a", "a", "b", "c"].map(complete)), [{ count: 3 }]);
});

test("Codex failure status counts when an exit code or separate MCP error is absent", () => {
  const items = [
    { type: "command_execution", command: "npm test", exit_code: null, aggregated_output: "Could not start the process" },
    { type: "mcp_tool_call", server: "docs", tool: "lookup", arguments: null, error: null,
      result: { content: [{ type: "text", text: "Missing document" }] } },
  ];
  for (const item of items) {
    const events = [1, 2, 3].map(id => ({ type: "item.completed", item: { id, status: "failed", ...item } }));
    assert.deepEqual(feed("codex", events), [{ count: 3 }], item.type);
  }
});

test("legacy Codex exec_command events and AGY step updates are detected", () => {
  const legacy = [1, 2, 3].flatMap((n) => [
    { msg: { type: "exec_command_begin", call_id: `c${n}`, command: ["bash", "-lc", "cargo build"] } },
    { msg: { type: "exec_command_end", call_id: `c${n}`, stderr: "error[E0425]: cannot find value", exit_code: 101 } },
  ]);
  assert.equal(feed("codex", legacy).length, 1);
  const agy = [1, 2, 3].flatMap((n) => [
    { event: "step_update", step_update: { id: `s${n}`, state: "RUNNING", tool_name: "run_command", tool_info: { input: { command: "make" } } } },
    { event: "step_update", step_update: { id: `s${n}`, state: "ERROR", tool_name: "run_command", tool_info: { input: { command: "make" }, error: { message: "No rule to make target" } } } },
    { event: "step_update", step_update: { id: `s${n}`, state: "ERROR", tool_name: "run_command", tool_info: { input: { command: "make" }, error: { message: "No rule to make target" } } } },
  ]);
  const found = feed("agy", agy.slice(0, 6));
  assert.equal(found.length, 0, "a repeated update for the same step is not a new failure");
  assert.equal(feed("agy", agy).length, 1);
});

test("a successful tool result in between clears the streak", () => {
  const events = [...claudeFailure("a"), ...claudeFailure("b"), ...claudeSuccess("ok"), ...claudeFailure("c"), ...claudeFailure("d")];
  assert.equal(feed("claude", events).length, 0);
  assert.equal(feed("codex", [...codexShell("1", 1), ...codexShell("2", 1), ...codexShell("3", 0), ...codexShell("4", 1)]).length, 0);
});

test("a different input or error breaks the streak, while timings are ignored", () => {
  const first = claudeFailure("a");
  const last = [...claudeFailure("c"), ...claudeFailure("d")];
  assert.deepEqual(feed("claude", [...first, ...claudeFailure("b", "npm test -- --watch=false"), ...last]), []);
  assert.deepEqual(feed("claude", [...first, ...claudeFailure("b", "npm test", "Another error"), ...last]), []);
  assert.deepEqual(feed("claude", [...first, ...claudeFailure("b", "npm test", ""), ...last]), []);
  const timed = ["12ms", "340ms", "1.5s"].flatMap((time, n) => claudeFailure(`t${n}`, "npm test", `failed after ${time}`));
  assert.equal(feed("claude", timed).length, 1);
});

test("the notice names the agent and count without copying the tool input or error", () => {
  const text = repeatFailureNotice("클", { input: "private command", error: "private output", count: 3 });
  assert.equal(text, "클 실행에서 같은 호출이 같은 오류로 3번 연속 실패했어요. 실행은 계속되고 있어요.");
});

test("a real CLI run emits one repeat-failure event and keeps running to its answer", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "codepet-repeat-failure-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const events = [];
  const code = `process.stdin.resume();process.stdin.on('end',()=>{
    for(let n=0;n<4;n++){
      console.log(JSON.stringify({type:'item.started',item:{id:'i'+n,type:'command_execution',command:'npm run lint'}}));
      console.log(JSON.stringify({type:'item.completed',item:{id:'i'+n,type:'command_execution',command:'npm run lint',aggregated_output:'missing script: lint',exit_code:1}}));
    }
    console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'Gave up on lint and reported it.'}}));
  });`;
  const result = await runWithTraceAccess({
    traceStore: null, sessionId: "room", agentId: "codex", runId: "r1", prompt: "lint",
    emitEvent: (event) => events.push(event),
    startRun: ({ prompt, onTrace, onEvent }) => runAgentProcess({
      commandPath: process.execPath, argv: ["-e", code], cwd: root, prompt,
      parseLine: createLineParser("codex", onTrace), onEvent,
    }),
  }).promise;
  assert.equal(result.ok, true);
  assert.match(result.text, /Gave up on lint/);
  const notices = events.filter((event) => event.kind === "repeat-failure");
  assert.equal(notices.length, 1);
  assert.deepEqual(notices[0].failure, { count: 3 });
});

test("reused tool IDs after a trace lookup count in the same chat run", async () => {
  const notices = [];
  let processes = 0;
  const result = await runWithTraceAccess({
    traceStore: null, sessionId: "room", agentId: "codex", runId: "r1", prompt: "lint",
    emitEvent(event) { if (event.kind === "repeat-failure") notices.push(event.failure); },
    startRun({ onTrace }) {
      processes += 1;
      const parse = createLineParser("codex", onTrace);
      const ids = processes === 1 ? ["item_0", "item_1"] : ["item_0"];
      for (const id of ids) {
        for (const event of codexShell(id, 1)) parse(JSON.stringify(event));
      }
      const answer = processes === 1 ? '[[CODEPET_TRACE:{"agent":"claude"}]]' : "Finished";
      return { promise: Promise.resolve({ ok: true, text: answer }), cancel() {} };
    },
  }).promise;
  assert.equal(result.text, "Finished");
  assert.equal(processes, 2);
  assert.deepEqual(notices, [{ count: 3 }]);
});

test("the chat room posts the notice once as a system message and the run still answers", async () => {
  const agents = [{ id: "codex", name: "짚", aliases: ["codex"], available: true, enabled: true }];
  const room = new ChatRoom({ agents, runAgent: ({ emitEvent }) => {
    const failure = { tool: "shell", input: "npm run lint", error: "missing script: lint", count: 3 };
    emitEvent({ kind: "repeat-failure", failure });
    emitEvent({ kind: "repeat-failure", failure });
    return { promise: Promise.resolve({ ok: true, text: "lint 스크립트가 없어서 건너뛰었어요." }), cancel() {} };
  } });
  room.sendUserMessage("@codex 린트 돌려줘");
  await room.waitForIdle();
  const system = room.messages.filter((message) => message.authorType === "system");
  assert.equal(system.length, 1);
  assert.match(system[0].text, /짚 실행에서 같은 호출이 같은 오류로 3번 연속 실패/);
  assert.equal(room.messages.at(-1).author, "codex");
  assert.match(room.messages.at(-1).text, /건너뛰었어요/);
});

test("work traces keep a redacted, thread-scoped preview and verified handoff evidence after restart", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "codepet-work-review-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = new ChatTraceStore({ root });
  let traceId;
  const result = await runWithTraceAccess({
    traceStore: store, sessionId: "room", agentId: "codex", runId: "r1", prompt: "lint", workScope: "scope", taskMessageId: "task",
    emitEvent(event) { if (event.kind === "repeat-failure") traceId = event.traceId; },
    startRun({ onTrace }) {
      onTrace({ kind: "file-change", status: "completed", changes: [{ path: "src/app.js" }] });
      onTrace({ kind: "tool-result", id: "ok", tool: "shell", command: "npm test", exitCode: 0 });
      for (const id of ["one", "two", "three"]) {
        onTrace({ kind: "tool-result", id, tool: "shell", command: "npm run lint", exitCode: 1, output: "api_key=secret-fixture" });
      }
      return { promise: Promise.resolve({ ok: true, text: "done" }), cancel() {} };
    },
  }).promise;
  const reopened = new ChatTraceStore({ root });
  const detail = await reopened.workDetails("room", traceId);
  assert.equal(await reopened.workDetails("another-room", traceId), null);
  assert.equal(detail.status, "completed");
  assert.equal(detail.work.terminationConfirmed, true);
  assert.equal(detail.work.taskMessageId, "task");
  assert.equal(detail.work.scope, "scope");
  assert.deepEqual(result.workEvidence, { traceId, files: ["src/app.js"], checks: { test: "passed", lint: "failed" } });
  assert.equal(detail.work.attempts.length, 3);
  assert.match(detail.work.attempts[0].error, /REDACTED/);
  assert.doesNotMatch(JSON.stringify(detail.work), /secret-fixture/);
});

test("mention and manual recovery carry evidence, and context usage survives reopening the room", async () => {
  const agents = ["codex", "claude"].map(id => ({ id, name: id, aliases: [id], available: true, enabled: true }));
  const evidence = { traceId: "trace", files: ["src/app.js"], checks: { test: "passed" } };
  const calls = [];
  const room = new ChatRoom({ agents, runAgent({ agent, prompt, emitEvent }) {
    calls.push({ id: agent.id, prompt });
    if (agent.id === "codex") emitEvent({ kind: "context-usage", used: 100, limit: 400 });
    const result = agent.id === "codex" ? { ok: true, text: "@claude please review", workEvidence: evidence } : { ok: true, text: "done" };
    return { promise: Promise.resolve(result), cancel() {} };
  } });
  const task = room.sendUserMessage("@codex verify this branch");
  await room.waitForIdle();
  assert.equal(calls.length, 2);
  assert.match(calls[1].prompt, /src\/app\.js/);
  assert.match(calls[1].prompt, /"test":"passed"/);
  assert.equal(room.continueWork({ sourceId: "codex", targetId: "codex", task, evidence }), false);
  assert.equal(room.continueWork({ sourceId: "codex", targetId: "claude", task, evidence }), true);
  await room.waitForIdle();
  assert.match(calls[2].prompt, /verify this branch/);
  assert.match(calls[2].prompt, /"traceId":"trace"/);
  const reopened = new ChatRoom({ agents, initialMessages: room.messages });
  assert.deepEqual(reopened.contextUsage.get("codex"), { used: 100, limit: 400 });
});

test("stopping for handoff only cancels the matching active run", () => {
  const room = new ChatRoom();
  let stopped = 0;
  room.steerRuns.set("codex", { runId: "run-a", run: { cancel() { stopped += 1; } } });
  room.steerRuns.set("claude", { runId: "run-b", run: { canCancelForHandoff: false, cancel() { stopped += 1; } } });
  assert.equal(room.stopWorkRun("codex", "older-run"), false);
  assert.equal(room.stopWorkRun("claude", "run-b"), false);
  assert.equal(room.stopWorkRun("codex", "run-a"), true);
  assert.equal(stopped, 1);
});
