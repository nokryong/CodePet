const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const { parseClaudeLine, parseCodexLine, parseAgyLine, createLineParser } = require("../src/chat/chat-events");
const { createAgyInputSession } = require("../src/chat/agy-input-session");

test("native CLI session IDs are recorded without turning them into chat output", () => {
  const id = "11111111-2222-4333-8444-555555555555";
  for (const [provider, event] of [
    ["codex", { type: "thread.started", thread_id: id }],
    ["claude", { type: "system", subtype: "init", session_id: id }],
    ["agy", { event: "init", conversation_id: id }],
  ]) {
    const sessions = [];
    const parser = createLineParser(provider, null, value => sessions.push(value));
    assert.equal(parser(JSON.stringify(event)), null);
    assert.deepEqual(sessions, [id]);
    parser(JSON.stringify({ ...event, thread_id: "../../invalid", session_id: "../../invalid", conversation_id: "../../invalid" }));
    assert.deepEqual(sessions, [id]);
  }
});

test("claude: 텍스트 델타 스트림 이벤트", () => {
  const line = JSON.stringify({
    type: "stream_event",
    event: { type: "content_block_delta", delta: { type: "text_delta", text: "안녕" } },
  });
  assert.deepEqual(parseClaudeLine(line), { kind: "delta", text: "안녕" });
});

test("claude: 도구 사용은 status로 정규화", () => {
  const line = JSON.stringify({
    type: "assistant",
    message: { content: [{ type: "tool_use", name: "Read", input: {} }] },
  });
  assert.deepEqual(parseClaudeLine(line), { kind: "status", label: "도구: Read" });
});

test("claude: result 성공은 final, 실패는 error", () => {
  const success = JSON.stringify({ type: "result", subtype: "success", result: "최종 답변" });
  assert.deepEqual(parseClaudeLine(success), { kind: "final", text: "최종 답변" });

  const failure = JSON.stringify({ type: "result", subtype: "error_max_turns", is_error: true, result: "한도" });
  assert.equal(parseClaudeLine(failure).kind, "error");
});

test("claude: 알 수 없는 이벤트/비JSON은 무시", () => {
  assert.equal(parseClaudeLine(JSON.stringify({ type: "system", subtype: "init" })), null);
  assert.equal(parseClaudeLine("plain text line"), null);
  assert.equal(parseClaudeLine('{"broken json'), null);
});

test("codex: 신형 item.completed agent_message는 final", () => {
  const line = JSON.stringify({
    type: "item.completed",
    item: { type: "agent_message", text: "코덱스 답변" },
  });
  assert.deepEqual(parseCodexLine(line), { kind: "final", text: "코덱스 답변" });
});

test("Codex CLI labels explicit commentary and only promotes older messages after later work", () => {
  const parse = createLineParser("codex", null, null, {});
  const message = (text, phase) => JSON.stringify({ type: "item.completed", item: { type: "agent_message", text, phase } });
  assert.deepEqual(parse(message("Starting now", "commentary")), { kind: "commentary", text: "Starting now" });
  assert.equal(parse(message("Reading the file")), null);
  const next = parse(JSON.stringify({ type: "item.started", item: {
    type: "command_execution", id: "command", command: "cat sample.txt",
  } }));
  assert.deepEqual(next.map(event => event.kind), ["commentary", "status", "step"]);
  assert.equal(next[0].text, "Reading the file");
  assert.equal(parse(message("orchid")), null);
  assert.deepEqual(parse.finishOutput(), { kind: "final", text: "orchid" });
  assert.equal(parse.finishOutput(), null);
});

test("codex: 명령 실행 시작은 status", () => {
  const line = JSON.stringify({
    type: "item.started",
    item: { type: "command_execution", command: "ls -al" },
  });
  assert.deepEqual(parseCodexLine(line), { kind: "status", label: "실행: ls -al" });
});

test("codex: 스킬 컨텍스트 예산 경고는 오류로 취급하지 않는다", () => {
  const line = JSON.stringify({
    type: "item.completed",
    item: {
      id: "item_0",
      type: "error",
      message:
        "Skill descriptions were shortened to fit the 2% skills context budget. Codex can still see every skill, but some descriptions are shorter.",
    },
  });
  assert.equal(parseCodexLine(line), null);
});

test("codex: turn.failed의 중첩 오류 원인을 표시한다", () => {
  const line = JSON.stringify({
    type: "turn.failed",
    error: { message: "127.0.0.1 프록시 연결 거부" },
  });
  assert.deepEqual(parseCodexLine(line), {
    kind: "error",
    message: "127.0.0.1 프록시 연결 거부",
  });
});

test("codex: 구형 msg 스키마도 처리한다", () => {
  const finalLine = JSON.stringify({ id: "1", msg: { type: "agent_message", message: "구형 답변" } });
  assert.deepEqual(parseCodexLine(finalLine), { kind: "final", text: "구형 답변" });

  const execLine = JSON.stringify({ id: "2", msg: { type: "exec_command_begin", command: ["git", "status"] } });
  assert.deepEqual(parseCodexLine(execLine), { kind: "status", label: "실행: git status" });

  const errorLine = JSON.stringify({ id: "3", msg: { type: "error", message: "문제 발생" } });
  assert.equal(parseCodexLine(errorLine).kind, "error");
});

test("agy stream-json의 최종 응답과 권한 거부를 정규화한다", () => {
  assert.equal(typeof createLineParser("claude"), "function");
  assert.equal(typeof createLineParser("codex"), "function");
  assert.equal(typeof createLineParser("agy"), "function");
  assert.deepEqual(parseAgyLine(JSON.stringify({ event: "result", result: { status: "SUCCESS", response: "안녕" } })), { kind: "final", text: "안녕" });
  const denied = parseAgyLine(JSON.stringify({ event: "step_update", step_update: { state: "ERROR", tool_name: "run_command", tool_info: { error: { message: "permission denied" } } } }));
  assert.equal(denied.kind, "approval-required");
});

test("failed native session linking does not stop CLI output", () => {
  const parser = createLineParser("codex", null, () => { throw new Error("disk unavailable"); });
  assert.doesNotThrow(() => parser(JSON.stringify({ type: "thread.started", thread_id: "11111111-2222-4333-8444-555555555555" })));
  assert.deepEqual(parser(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "done" } })), { kind: "final", text: "done" });
});

// Captured Windows CLI read events with private paths and IDs replaced.
function workSteps(parser, frame) {
  return [parser(JSON.stringify(frame))].flat().filter(event => event?.kind === "step").map(event => event.step);
}

test("Claude stream-json sends steps for every tool block and updates the same IDs", () => {
  const workspace = path.resolve("test-workspace");
  const parser = createLineParser("claude", null, null, { workspace });
  const read = { type: "tool_use", id: "toolu_sample", name: "Read", input: { file_path: path.join(workspace, "sample.txt") } };
  const status = { kind: "status", label: "도구: Read" };
  assert.deepEqual(parser(JSON.stringify({ type: "stream_event", event: { type: "content_block_start", content_block: read } })), status);
  const started = parser(JSON.stringify({ type: "assistant", message: { content: [
    read, { type: "tool_use", id: "toolu_other", name: "Bash", input: { command: "echo GH_TOKEN=private-value" } },
  ] } }));
  assert.deepEqual(started[0], status);
  assert.deepEqual(started.slice(1).map(({ step }) => [step.type, step.target, step.status]), [
    ["read", "sample.txt", "running"], ["command", "echo GH_TOKEN=[REDACTED]", "running"],
  ]);
  const finished = workSteps(parser, { type: "user", message: { content: [
    { type: "tool_result", tool_use_id: "toolu_sample", content: "orchid" },
    { type: "tool_result", tool_use_id: "toolu_other", is_error: true, content: "private output" },
  ] } });
  assert.deepEqual(finished, started.slice(1).map(({ step }, index) => ({ ...step, status: index ? "failed" : "done" })));
});

test("Codex exec item events report commands, file paths and verified outcomes", () => {
  const workspace = path.resolve("test-workspace");
  const parser = createLineParser("codex", null, null, { workspace });
  const command = { id: "item_3", type: "command_execution", command: "pwsh.exe -Command 'Get-Content -LiteralPath sample.txt'" };
  const [start] = workSteps(parser, { type: "item.started", item: { ...command, status: "in_progress", exit_code: null } });
  const [done] = workSteps(parser, { type: "item.completed", item: { ...command, status: "completed", exit_code: 0, aggregated_output: "orchid" } });
  assert.equal(start.target, command.command);
  assert.deepEqual(done, { ...start, status: "done", detail: "exit code 0" });
  const [failed] = workSteps(parser, { type: "item.completed", item: { ...command, id: "item_4", exit_code: 2 } });
  assert.equal(failed.status, "failed");
  assert.equal(failed.detail, "exit code 2");

  const patch = { id: "item_5", type: "file_change", changes: [
    { path: path.join(workspace, "edited.txt"), kind: "update" },
    { path: path.join(workspace, "written.txt"), kind: "add" },
    { path: path.join(workspace, "deleted.txt"), kind: "delete" },
  ] };
  const files = workSteps(parser, { type: "item.started", item: patch });
  assert.deepEqual(files.map(step => [step.type, step.target]), [
    ["edit", "edited.txt"], ["write", "written.txt"], ["delete", "deleted.txt"],
  ]);
  const changes = workSteps(parser, { type: "item.completed", item: { ...patch, changes: [...patch.changes].reverse() } });
  assert.deepEqual(changes, files.toReversed().map(step => ({ ...step, status: "done" })));
  const [web] = workSteps(parser, { type: "item.completed", item: { id: "item_6", type: "web_search", query: "orchids" } });
  assert.equal(web.target, "orchids");
  const [mcp] = workSteps(parser, { type: "item.completed", item: { id: "item_7", type: "mcp_tool_call", server: "docs", tool: "read", status: "failed" } });
  assert.equal(mcp.tool, "docs/read");
  assert.equal(mcp.status, "failed");
});

test("AGY ACP emits the observed path and kind through its input adapter", async () => {
  const workspace = path.resolve("test-workspace");
  const filename = path.join(workspace, "sample.txt");
  const parser = createLineParser("agy", null, null, { workspace });
  const requests = [];
  const observed = [];
  const session = createAgyInputSession({
    write: request => requests.push(request),
    emit: event => observed.push(...workSteps(parser, event)),
  }, { cwd: workspace });
  const started = session.start("read sample.txt");
  for (const [method, result] of [["initialize", {}], ["session/new", { sessionId: "room" }], ["session/set_mode", {}]]) {
    await Promise.resolve();
    const request = requests.shift();
    assert.equal(request.method, method);
    session.receive({ jsonrpc: "2.0", id: request.id, result });
  }
  await started;
  const update = payload => session.receive({
    jsonrpc: "2.0", method: "session/update", params: { sessionId: "room", update: payload },
  });
  update({
    sessionUpdate: "tool_call", toolCallId: "sample-tool", title: "File sample.txt", kind: "read",
    locations: [{ path: filename }], status: "in_progress", rawInput: { Path: filename },
  });
  const completedPath = process.platform === "win32" ? `/${filename.replaceAll("\\", "/")}` : filename;
  update({
    sessionUpdate: "tool_call_update", toolCallId: "sample-tool", title: `File ${completedPath}`, kind: "read",
    locations: [{ path: completedPath }], status: "completed", rawInput: { Path: filename },
  });
  assert.deepEqual(observed.map(step => [step.id, step.type, step.target, step.status]), [
    ["sample-tool", "read", "sample.txt", "running"],
    ["sample-tool", "read", "sample.txt", "done"],
  ]);
  assert.equal(observed[0].at, observed[1].at);
  session.close();
});

test("AGY stream-json uses its step index and the read tool's Path parameter", () => {
  const workspace = path.resolve("test-workspace");
  const parser = createLineParser("agy", null, null, { workspace });
  const tool = {
    step_index: 2, step_type: "tool", tool_name: "read_file",
    tool_info: { name: "read_file", parameters: { Path: path.join(workspace, "sample.txt") } },
  };
  const stepFrame = state => ({ event: "step_update", step_update: { ...tool, state } });
  const [running] = workSteps(parser, stepFrame("ACTIVE"));
  const [done] = workSteps(parser, stepFrame("DONE"));
  assert.deepEqual([running.id, running.type, running.target, running.status], ["legacy-2", "read", "sample.txt", "running"]);
  assert.deepEqual(done, { ...running, status: "done" });
});
