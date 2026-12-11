const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { finishStep, makeStep, stepType } = require("../src/chat/chat-run-steps");

test("tool names from the three CLIs map to shared step types", () => {
  assert.equal(stepType("Read"), "read");
  assert.equal(stepType("MultiEdit"), "edit");
  assert.equal(stepType("Bash"), "command");
  assert.equal(stepType("command_execution"), "command");
  assert.equal(stepType("file_change"), "edit");
  assert.equal(stepType("execute"), "command");
  assert.equal(stepType("Grep"), "search");
  assert.equal(stepType("mcp__github__create_issue"), "tool");
  assert.equal(stepType("SomethingNew"), "tool");
});

test("steps show a short, redacted target relative to the workspace", () => {
  const workspace = path.resolve("/work/project");
  const read = makeStep({ id: "t1", tool: "Read", input: { file_path: path.join(workspace, "src", "chat.js") } }, { workspace });
  assert.deepEqual({ type: read.type, target: read.target, status: read.status }, { type: "read", target: "src/chat.js", status: "running" });
  const outside = makeStep({ id: "t2", tool: "Read", input: { file_path: path.resolve("/etc/hosts") } }, { workspace });
  assert.equal(outside.target, path.resolve("/etc/hosts"));
  const command = makeStep({ id: "t3", tool: "Bash", input: { command: "curl -H 'Authorization: Bearer sk-abcdefghijklmnopqrstuvwxyz123456' x" } });
  assert.doesNotMatch(command.target, /sk-abcdefghijklmnopqrstuvwxyz123456/);
  const long = makeStep({ id: "t4", tool: "Bash", input: { command: "x".repeat(500) } });
  assert.ok(long.target.length <= 160);
  assert.equal(makeStep({ tool: "Read" }), null);
});

test("finishing a step keeps its target and records the outcome", () => {
  const step = makeStep({ id: "t1", tool: "Bash", input: { command: "npm test" }, at: 5 });
  assert.deepEqual(finishStep(step, { ok: false, detail: "종료 코드 1" }), { ...step, status: "failed", detail: "종료 코드 1" });
  assert.equal(finishStep(step).status, "done");
});

test("unfinished steps are closed when a run is saved", () => {
  const { settleSteps } = require("../src/chat/chat-run-steps");
  const steps = [makeStep({ id: "a", tool: "Read", input: { file_path: "a.js" } }), finishStep(makeStep({ id: "b", tool: "Bash", input: { command: "x" } }), { ok: false })];
  assert.deepEqual(settleSteps(steps, true).map(step => step.status), ["done", "failed"]);
  assert.deepEqual(settleSteps(steps, false).map(step => step.status), ["failed", "failed"]);
});
