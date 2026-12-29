const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough, Writable } = require("node:stream");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { runCodexLive, liveInvocation, execItem } = require("../src/chat/chat-codex-live");
const { createLineParser } = require("../src/chat/chat-events");

function server(onRequest) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.exitCode = null;
  child.pid = null;
  const requests = [];
  const send = message => child.stdout.write(`${JSON.stringify(message)}\n`);
  child.stdin = new Writable({ write(chunk, encoding, callback) {
    const message = JSON.parse(chunk.toString());
    requests.push(message);
    if (message.id != null) queueMicrotask(() => onRequest(message, send));
    callback();
  } });
  return { child, requests, send };
}
function startServer(extra = () => {}) {
  return server((message, send) => {
    const { id, method } = message;
    if (method === "initialize") send({ id, result: {} });
    if (["thread/start", "thread/resume"].includes(method) && !message.params?.ephemeral) {
      send({ id, result: { thread: { id: "01911111-1111-7111-8111-111111111111" } } });
    }
    if (method === "thread/unsubscribe") send({ id, result: { status: "unsubscribed" } });
    if (method === "turn/start") send({ id, result: { turn: { id: "turn-one" } } });
    extra(message, send);
  });
}
async function ready(run) {
  await new Promise(resolve => setImmediate(resolve));
  for (let index = 0; index < 30 && !run.canSteer; index += 1) await new Promise(resolve => setImmediate(resolve));
  assert.equal(run.canSteer, true);
}

test("live invocation preserves runtime overrides, model, sandbox and images", () => {
  const args = liveInvocation(["exec", "--json", "--skip-git-repo-check", "--color", "never", "-o", "ignored",
    "--model", "gpt-test", "-c", "model_reasoning_effort=medium", "-c", 'service_tier="fast"',
    "--sandbox", "workspace-write", "--cd", "/project", "--image", "/picture.png", "resume", "session", "-"], "/chat");
  assert.deepEqual(args.thread, { cwd: "/project", model: "gpt-test", sandbox: "workspace-write" });
  assert.equal(liveInvocation(["exec", "--sandbox", "read-only"], "/chat").thread.approvalPolicy, "never");
  assert.throws(() => liveInvocation(["exec", "--dangerously-bypass-approvals-and-sandbox"], "/chat"));
  assert.throws(() => liveInvocation(["exec", "--sandbox", "danger-full-access"], "/chat"));
  assert.equal(args.resumeId, "session");
  assert.deepEqual(args.input, [{ type: "localImage", path: "/picture.png" }]);
  assert.deepEqual(args.serverArgv, ["app-server", "--stdio", "-c", "model_reasoning_effort=medium", "-c", 'service_tier="fast"']);
  assert.throws(() => liveInvocation(["exec", "--unknown"], "/chat"), /지원하지 않는 인자/);
});

test("Codex uses native auto-review for new and resumed threads and still relays residual prompts", async () => {
  for (const resume of [false, true]) {
    const fake = startServer();
    const run = runCodexLive({ commandPath: "codex", autoApprove: true, cwd: "/project",
      argv: ["exec", "--sandbox", "workspace-write", ...(resume ? ["resume", "saved-thread", "-"] : [])],
      spawnProcess: () => fake.child, onCommandApproval: () => false });
    await ready(run);
    const request = fake.requests.find(message => message.method === (resume ? "thread/resume" : "thread/start"));
    assert.equal(request.params.sandbox, "workspace-write");
    assert.equal(request.params.approvalPolicy, "on-request");
    assert.equal(request.params.approvalsReviewer, "auto_review");
    fake.send(commandRequest(60));
    await flush();
    assert.deepEqual(fake.requests.find(m => m.id === 60).result, { decision: "decline" });
    run.cancel();
    await run.promise;
  }
});

test("Codex full access needs explicit consent and carries never on start and resume", async () => {
  for (const resume of [false, true]) {
    const fake = startServer();
    const run = runCodexLive({ commandPath: "codex", fullAccess: true, cwd: "/project",
      argv: ["exec", "--sandbox", "danger-full-access", ...(resume ? ["resume", "saved-thread", "-"] : [])],
      spawnProcess: () => fake.child });
    await ready(run);
    const request = fake.requests.find(m => m.method === (resume ? "thread/resume" : "thread/start"));
    assert.equal(request.params.sandbox, "danger-full-access");
    assert.equal(request.params.approvalPolicy, "never");
    assert.equal(request.params.approvalsReviewer, undefined);
    assert.ok(!fake.requests.some(m => m.params?.ephemeral));
    run.cancel();
    await run.promise;
  }
});

test("a server that restores wider sandbox access cannot start a turn", async () => {
  for (const [requested, restored] of [["workspace-write", "dangerFullAccess"], ["read-only", "workspaceWrite"]]) {
    const fake = server(({ id, method }, send) => {
      if (method === "initialize") send({ id, result: {} });
      if (method === "thread/resume") send({ id, result: { thread: { id: "saved" }, sandbox: { type: restored } } });
      if (method === "turn/start") send({ id, error: { message: "turn should not have started" } });
    });
    const run = runCodexLive({ commandPath: "codex", argv: ["exec", "--sandbox", requested, "resume", "saved", "-"],
      autoApprove: requested === "workspace-write", spawnProcess: () => fake.child });
    const result = await run.promise;
    assert.equal(result.ok, false);
    assert.equal(result.liveUnavailable, undefined);
    assert.ok(!fake.requests.some(message => message.method === "turn/start"));
  }
});

const commandRequest = (id, params = {}) => ({ id, method: "item/commandExecution/requestApproval", params: {
  threadId: "01911111-1111-7111-8111-111111111111", turnId: "turn-one", itemId: "command",
  command: "node scripts/capture.mjs", cwd: "/project", reason: "Capture a screenshot",
  availableDecisions: ["accept", "decline"], ...params,
} });
const flush = () => new Promise(resolve => setImmediate(resolve));

const approvalParams = { threadId: "01911111-1111-7111-8111-111111111111", turnId: "turn-one", itemId: "patch" };
const fileRequest = (id, extra = {}) => ({ id, method: "item/fileChange/requestApproval",
  params: { ...approvalParams, reason: "edit the report", ...extra } });
const permissionRequest = (id, permissions, extra = {}) => ({ id, method: "item/permissions/requestApproval",
  params: { ...approvalParams, cwd: "/project", reason: "read configuration", permissions, ...extra } });
const fileStarted = { method: "item/started", params: { ...approvalParams, item: { type: "fileChange", id: "patch",
  changes: [{ path: "/outside/file.txt", kind: { type: "update", move_path: "/outside/new.txt" }, diff: "private source" },
    { path: "/another/file.txt", kind: { type: "delete" }, diff: "private source" }] } } };

test("Codex shows matching file changes and grants only the requested permissions for this turn", async () => {
  const fake = startServer();
  const prompts = [];
  const run = runCodexLive({ commandPath: "codex", argv: ["exec", "--sandbox", "workspace-write"],
    spawnProcess: () => fake.child, onCommandApproval: (approval, signal) =>
      new Promise(resolve => prompts.push({ approval, resolve, signal })) });
  await ready(run);
  fake.send(fileStarted);
  fake.send(fileRequest(71));
  fake.send(fileRequest(71));
  const permissions = { fileSystem: { read: ["/config/file"], write: null }, network: { enabled: true } };
  fake.send(permissionRequest(72, permissions));
  await flush();
  assert.equal(prompts.length, 2);
  assert.equal(prompts[0].approval.retryScope, "tool");
  for (const text of ["/outside/file.txt", "/outside/new.txt", "/another/file.txt", "delete", "edit the report"]) {
    assert.ok(prompts[0].approval.detail.includes(text), text);
  }
  assert.doesNotMatch(prompts[0].approval.detail, /private source/);
  assert.equal(prompts[1].approval.retryScope, "permissions");
  assert.match(prompts[1].approval.detail, /\/config\/file/);
  assert.match(prompts[1].approval.detail, /network/);
  assert.match(prompts[1].approval.detail, /read configuration/);
  prompts[1].resolve(true);
  prompts[0].resolve(true);
  await flush();
  assert.deepEqual(fake.requests.find(message => message.id === 71).result, { decision: "accept" });
  assert.deepEqual(fake.requests.find(message => message.id === 72).result, { permissions, scope: "turn" });
  fake.send(permissionRequest(73, permissions));
  prompts[2].resolve(false);
  await flush();
  assert.deepEqual(fake.requests.find(message => message.id === 73).result, { permissions: {}, scope: "turn" });
  fake.send({ method: "turn/completed", params: { turn: { status: "completed" } } });
  assert.equal((await run.promise).ok, true);
});

test("Codex denies unscoped, stale and session-wide requests and dismisses resolved prompts", async () => {
  const fake = startServer();
  const prompts = [];
  const run = runCodexLive({ commandPath: "codex", argv: ["exec", "--sandbox", "workspace-write"],
    spawnProcess: () => fake.child, onCommandApproval: (_, signal) => new Promise(resolve => prompts.push({ signal, resolve })) });
  await ready(run);
  const permissions = { network: { enabled: true } };
  fake.send(fileStarted);
  fake.send(fileRequest(80, { grantRoot: "/project" }));
  fake.send(fileRequest(81, { itemId: "unknown" }));
  fake.send(fileRequest(82, { turnId: "stale" }));
  fake.send(permissionRequest(83, permissions, { threadId: "foreign" }));
  fake.send(permissionRequest(84, { unexpected: { write: ["*"] } }));
  fake.send(permissionRequest(85, {}));
  fake.send(permissionRequest(86, permissions, { turnId: "stale" }));
  await flush();
  assert.equal(prompts.length, 0);
  for (const id of [80, 81, 82]) assert.deepEqual(fake.requests.find(m => m.id === id).result, { decision: "decline" });
  for (const id of [83, 84, 85, 86]) assert.deepEqual(fake.requests.find(m => m.id === id).result, { permissions: {}, scope: "turn" });
  fake.send(permissionRequest(87, permissions));
  fake.send({ method: "serverRequest/resolved", params: { requestId: 87 } });
  fake.send(fileRequest(88));
  fake.send({ method: "item/completed", params: fileStarted.params });
  fake.send(fileRequest(89));
  await flush();
  assert.equal(prompts.length, 2);
  assert.equal(prompts[0].signal.aborted, true);
  assert.equal(prompts[1].signal.aborted, true);
  for (const prompt of prompts) prompt.resolve(true);
  await flush();
  assert.ok(!fake.requests.some(message => [87, 88].includes(message.id)));
  assert.deepEqual(fake.requests.find(message => message.id === 89).result, { decision: "decline" });
  run.cancel();
  await run.promise;
});

test("a changed patch dismisses the old decision and requires approval for the new targets", async () => {
  const fake = startServer();
  const prompts = [];
  const run = runCodexLive({ commandPath: "codex", argv: ["exec", "--sandbox", "workspace-write"],
    spawnProcess: () => fake.child, onCommandApproval: (approval, signal) =>
      new Promise(resolve => prompts.push({ approval, signal, resolve })) });
  await ready(run);
  fake.send(fileStarted);
  fake.send(fileRequest(90));
  fake.send({ method: "item/fileChange/patchUpdated", params: { ...approvalParams,
    changes: [{ path: "/outside/different.txt", kind: { type: "add" } }] } });
  fake.send(fileRequest(91));
  assert.equal(prompts[0].signal.aborted, true);
  assert.match(prompts[1].approval.detail, /different\.txt/);
  assert.doesNotMatch(prompts[1].approval.detail, /file\.txt/);
  for (const prompt of prompts) prompt.resolve(true);
  await flush();
  assert.deepEqual(fake.requests.filter(m => m.id === 90).map(m => m.result), [{ decision: "decline" }]);
  assert.deepEqual(fake.requests.find(m => m.id === 91).result, { decision: "accept" });
  run.cancel();
  await run.promise;
});

test("live token usage reports the last context sample and ignores a missing window", async () => {
  const fake = startServer();
  const events = [];
  const run = runCodexLive({ commandPath: "codex", argv: ["exec", "--sandbox", "read-only"],
    spawnProcess: () => fake.child, onEvent: event => events.push(event) });
  await ready(run);
  const report = limit => fake.send({ method: "thread/tokenUsage/updated", params: {
    threadId: "01911111-1111-7111-8111-111111111111", turnId: "turn-one",
    tokenUsage: { last: { totalTokens: 200 }, total: { totalTokens: 6000 }, modelContextWindow: limit },
  } });
  report(null);
  report(1000);
  fake.send({ method: "turn/completed", params: { turn: { status: "completed" } } });
  assert.equal((await run.promise).ok, true);
  assert.deepEqual(events.filter(event => event.kind === "context-usage"), [{ kind: "context-usage", used: 200, limit: 1000 }]);
});

test("manual decisions answer each native command without restarting the turn", async () => {
  const fake = startServer((message, send) => {
    if (message.method === "turn/start") send(commandRequest(40));
  });
  const presented = [];
  const run = runCodexLive({ commandPath: "codex", argv: ["exec", "--sandbox", "workspace-write"],
    spawnProcess: () => fake.child,
    onCommandApproval: (approval) => new Promise(resolve => presented.push({ approval, resolve })) });
  await flush();
  assert.equal(presented.length, 1);
  assert.equal(presented[0].approval.retryScope, "command");
  assert.match(presented[0].approval.detail, /node scripts\/capture\.mjs[\s\S]*\/project[\s\S]*Capture a screenshot/);
  assert.equal(fake.requests.some(message => message.id === 40), false);
  presented[0].resolve(true);
  await flush();
  assert.deepEqual(fake.requests.find(message => message.id === 40), { id: 40, result: { decision: "accept" } });
  fake.send(commandRequest(41));
  await flush();
  presented[1].resolve(false);
  await flush();
  assert.deepEqual(fake.requests.find(message => message.id === 41), { id: 41, result: { decision: "decline" } });
  assert.equal(fake.requests.filter(message => message.method === "turn/start").length, 1);
  assert.equal(Object.hasOwn(fake.requests.find(message => message.method === "thread/start").params, "approvalPolicy"), false);
  fake.send({ method: "turn/completed", params: { turn: { status: "failed", error: { message: "permission request was denied" } } } });
  assert.equal((await run.promise).approvalRequired, undefined);
});

for (const [approvalPolicy, approvalsReviewer] of [["on-request", "user"], ["on-request", "auto_review"], ["never", "user"]]) {
  test(`resuming uses the current ${approvalPolicy}/${approvalsReviewer} settings over saved approvals`, async () => {
    const fake = startServer((message, send) => {
      if (message.method === "thread/start" && message.params.ephemeral) send({ id: message.id,
        result: { thread: { id: "settings-thread" }, approvalPolicy, approvalsReviewer } });
    });
    const sessions = [];
    const run = runCodexLive({ commandPath: "codex",
      argv: ["exec", "--sandbox", "workspace-write", "--cd", "/project", "resume", "saved-thread", "-"],
      spawnProcess: () => fake.child, parseLine: createLineParser("codex", () => {}, id => sessions.push(id)) });
    await ready(run);
    assert.deepEqual(fake.requests.filter(message => message.method?.startsWith("thread/")).map(({ method, params }) => ({ method, params })), [
      { method: "thread/start", params: { cwd: "/project", sandbox: "workspace-write", ephemeral: true } },
      { method: "thread/unsubscribe", params: { threadId: "settings-thread" } },
      { method: "thread/resume", params: { cwd: "/project", sandbox: "workspace-write", threadId: "saved-thread", excludeTurns: true,
        approvalPolicy, approvalsReviewer } },
    ]);
    assert.deepEqual(sessions, ["01911111-1111-7111-8111-111111111111"]);
    run.cancel();
    await run.promise;
  });
}

test("resuming a read-only conversation keeps approvals disabled without a settings thread", async () => {
  const fake = startServer();
  const run = runCodexLive({ commandPath: "codex",
    argv: ["exec", "--sandbox", "read-only", "--cd", "/project", "resume", "saved-thread", "-"],
    spawnProcess: () => fake.child });
  await ready(run);
  assert.equal(fake.requests.some(message => message.method === "thread/start"), false);
  assert.deepEqual(fake.requests.find(message => message.method === "thread/resume").params, {
    cwd: "/project", sandbox: "read-only", threadId: "saved-thread", excludeTurns: true, approvalPolicy: "never",
  });
  run.cancel();
  await run.promise;
});

test("missing approval policy stops resume before the old configuration can be reused", async () => {
  const fake = startServer((message, send) => {
    if (message.method === "thread/start") send({ id: message.id, result: { thread: { id: "settings-thread" } } });
  });
  const run = runCodexLive({ commandPath: "codex",
    argv: ["exec", "--sandbox", "workspace-write", "resume", "saved-thread", "-"], spawnProcess: () => fake.child });
  const result = await run.promise;
  assert.equal(result.ok, false);
  assert.equal(result.liveUnavailable, undefined);
  assert.equal(fake.requests.some(message => ["thread/resume", "turn/start"].includes(message.method)), false);
});

test("foreign, unsupported and cancelled approval requests never acquire permission", async () => {
  const fake = startServer();
  let unresolved;
  let signal;
  const run = runCodexLive({ commandPath: "codex", argv: ["exec", "--sandbox", "workspace-write"],
    spawnProcess: () => fake.child,
    onCommandApproval: (_approval, nextSignal) => new Promise(resolve => { unresolved = resolve; signal = nextSignal; }) });
  await ready(run);
  fake.send(commandRequest(45, { turnId: "another-turn" }));
  fake.send(commandRequest(46, { networkApprovalContext: { host: "example.test" } }));
  fake.send(commandRequest(47, { command: undefined }));
  await flush();
  assert.equal(signal, undefined);
  for (const id of [45, 46, 47]) assert.deepEqual(fake.requests.find(message => message.id === id), { id, result: { decision: "decline" } });
  fake.send(commandRequest(48));
  await flush();
  fake.send({ method: "serverRequest/resolved", params: { requestId: 48 } });
  assert.equal(signal.aborted, true);
  unresolved(true);
  await flush();
  assert.equal(fake.requests.some(message => message.id === 48), false);
  fake.send(commandRequest(49));
  await flush();
  run.cancel();
  assert.equal(signal.aborted, true);
  unresolved(true);
  assert.equal((await run.promise).cancelled, true);
  assert.equal(fake.requests.some(message => message.id === 49), false);
});

test("steering requires provider acknowledgment and preserves native sessions and tool traces", async () => {
  let steerResponse;
  const fake = startServer((message, send) => {
    if (message.method === "turn/steer") steerResponse = () => send({ id: message.id, result: { turnId: "turn-one" } });
  });
  const sessions = [], traces = [];
  const run = runCodexLive({ commandPath: "codex", argv: ["exec", "-", "--sandbox", "read-only"], cwd: "/chat", prompt: "initial",
    spawnProcess: () => fake.child, parseLine: createLineParser("codex", trace => traces.push(trace), id => sessions.push(id)) });
  await ready(run);
  let accepted = false;
  const steering = run.steer("new instruction", { imagePaths: ["/new.png"] }).then(value => { accepted = value; return value; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(accepted, false);
  steerResponse();
  assert.equal(await steering, true);
  const request = fake.requests.find(message => message.method === "turn/steer");
  assert.equal(request.params.expectedTurnId, "turn-one");
  assert.deepEqual(request.params.input, [{ type: "text", text: "new instruction", text_elements: [] }, { type: "localImage", path: "/new.png" }]);
  fake.send({ method: "item/completed", params: { item: { type: "commandExecution", id: "tool", command: "echo test", aggregatedOutput: "test", exitCode: 0 } } });
  fake.send({ method: "item/completed", params: { item: { type: "agentMessage", text: "changed answer" } } });
  fake.send({ method: "turn/completed", params: { turn: { status: "completed" } } });
  const result = await run.promise;
  assert.equal(result.ok, true);
  assert.equal(result.text, "changed answer");
  assert.equal(sessions.length, 1);
  assert.equal(traces[0].command, "echo test");
  assert.equal(run.canSteer, false);
});

test("a provider-rejected steering message stays undelivered", async () => {
  const fake = startServer((message, send) => {
    if (message.method === "turn/steer") send({ id: message.id, error: { code: -32600, message: "turn does not match" } });
  });
  const run = runCodexLive({ commandPath: "codex", spawnProcess: () => fake.child });
  await ready(run);
  assert.equal(await run.steer("late"), false);
  run.cancel();
  assert.equal((await run.promise).cancelled, true);
});

test("initialization failures do not retry a possibly-started turn", async () => {
  const fake = server((message, send) => send({ id: message.id, error: { code: -1, message: "initialization failed" } }));
  const run = runCodexLive({ commandPath: "codex", spawnProcess: () => fake.child });
  assert.equal((await run.promise).ok, false);
  assert.equal(fake.requests.filter(message => message.method === "turn/start").length, 0);
});

test("messages sent during startup wait for the active turn", async () => {
  const fake = startServer((message, send) => {
    if (message.method === "turn/steer") send({ id: message.id, result: { turnId: message.params.expectedTurnId } });
  });
  const run = runCodexLive({ commandPath: "codex", spawnProcess: () => fake.child });
  assert.equal(run.canSteer, true);
  assert.equal(await run.steer("sent immediately"), true);
  assert.equal(fake.requests.at(-1).method, "turn/steer");
  run.cancel();
  await run.promise;
});

test("lost acknowledgment stays ambiguous instead of retrying", async () => {
  const fake = startServer();
  const run = runCodexLive({ commandPath: "codex", spawnProcess: () => fake.child, requestTimeoutMs: 15 });
  await ready(run);
  const keepAlive = setTimeout(() => {}, 100);
  try {
    await assert.rejects(run.steer("possibly delivered"), { code: "STEER_DELIVERY_UNKNOWN" });
    assert.equal(fake.requests.filter(message => message.method === "turn/steer").length, 1);
  } finally {
    clearTimeout(keepAlive);
    run.cancel();
    await run.promise;
  }
});

test("an acknowledgment for a different native turn cannot confirm delivery", async () => {
  const fake = startServer((message, send) => {
    if (message.method === "turn/steer") send({ id: message.id, result: { turnId: "other-turn" } });
  });
  const run = runCodexLive({ commandPath: "codex", spawnProcess: () => fake.child });
  await assert.rejects(run.steer("my correction"), { code: "STEER_DELIVERY_UNKNOWN" });
  run.cancel();
  await run.promise;
});

test("only a confirmed unsupported protocol before turn start permits exec fallback", async () => {
  const fake = server((message, send) => send({ id: message.id, error: { code: -32601, message: "Method not found" } }));
  const run = runCodexLive({ commandPath: "codex", spawnProcess: () => fake.child });
  assert.equal((await run.promise).liveUnavailable, true);
  assert.equal(await run.steer("not started"), false);
  assert.equal(fake.requests.some(message => message.method === "turn/start"), false);
});

test("native file changes preserve exec trace fields without introducing diff contents", () => {
  assert.deepEqual(execItem({ type: "fileChange", id: "patch", status: "completed", changes: [
    { path: "/project/file.js", kind: { type: "update", move_path: null }, diff: "private source" },
  ] }), { type: "file_change", id: "patch", status: "completed", changes: [{ path: "/project/file.js", kind: "update" }] });
});

test("successful completion closes stdin and allows rollout flushing before exit", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-live-close-"));
  const marker = path.join(directory, "flushed.txt");
  const script = `
    const fs = require('node:fs');
    const readline = require('node:readline');
    const send = value => console.log(JSON.stringify(value));
    const lines = readline.createInterface({ input: process.stdin });
    lines.on('line', line => {
      const m = JSON.parse(line);
      if (m.method === 'initialize') send({ id: m.id, result: {} });
      if (m.method === 'thread/start') send({ id: m.id, result: { thread: { id: 'thread' } } });
      if (m.method === 'turn/start') {
        send({ id: m.id, result: { turn: { id: 'turn' } } });
        send({ method: 'item/completed', params: { item: { type: 'agentMessage', phase: 'commentary', text: 'progress' } } });
        send({ method: 'item/completed', params: { item: { type: 'agentMessage', phase: 'final_answer', text: 'answer' } } });
        send({ method: 'turn/completed', params: { turn: { status: 'completed' } } });
      }
    });
    lines.on('close', () => { fs.writeFileSync(process.argv[1], 'flushed'); });
  `;
  try {
    const run = runCodexLive({ commandPath: "codex", parseLine: createLineParser("codex"),
      spawnProcess: (_command, _args, options) => spawn(process.execPath, ["-e", script, marker], options) });
    assert.equal((await run.promise).text, "answer");
    assert.equal(fs.readFileSync(marker, "utf8"), "flushed");
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test("exit drains the last Codex event without a newline even when another process holds the pipes", { timeout: 4000 }, async () => {
  const fake = startServer();
  const run = runCodexLive({ commandPath: "codex", spawnProcess: () => fake.child });
  await ready(run);
  fake.send({ method: "item/completed", params: { item: { type: "agentMessage", text: "끝" } } });
  fake.child.exitCode = 0;
  fake.child.emit("exit", 0);
  // Output may arrive after exit, before either stream closes.
  fake.child.stdout.write(JSON.stringify({ method: "turn/completed", params: { turn: { status: "completed" } } }));
  const result = await run.promise;
  assert.equal(result.ok, true);
  assert.equal(result.text, "끝");
  assert.equal(fake.child.stdout.destroyed, true);
  assert.equal(fake.child.stderr.destroyed, true);
  fake.child.emit("close", 0);
});

test("a normal close flushes a final Codex event without its newline", async () => {
  const fake = startServer();
  const run = runCodexLive({ commandPath: "codex", spawnProcess: () => fake.child });
  await ready(run);
  fake.send({ method: "item/completed", params: { item: { type: "agentMessage", text: "answer" } } });
  fake.child.stdout.write(JSON.stringify({ method: "turn/completed", params: { turn: { status: "completed" } } }));
  fake.child.emit("close", 0);
  assert.deepEqual(await run.promise, { ok: true, exitCode: 0, status: "completed", text: "answer" });
});

test("an unconfirmed server shutdown preserves the completed answer and releases both pipes", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const fake = startServer();
  fake.child.pid = Number.MAX_SAFE_INTEGER;
  const signals = [];
  fake.child.kill = signal => { signals.push(signal); return false; };
  const run = runCodexLive({ commandPath: "codex", spawnProcess: () => fake.child });
  await ready(run);
  fake.send({ method: "item/completed", params: { item: { type: "agentMessage", text: "saved" } } });
  fake.child.stdout.end(JSON.stringify({ method: "turn/completed", params: { turn: { status: "completed" } } }));
  await flush();
  assert.equal(fake.child.stdin.writableEnded, true);
  assert.deepEqual(signals, []);
  t.mock.timers.tick(1000);
  await flush();
  assert.deepEqual(signals, ["SIGKILL"]);
  t.mock.timers.tick(1000);
  const result = await run.promise;
  assert.equal(result.terminationFailed, true);
  assert.equal(result.ok, true);
  assert.equal(result.status, "completed");
  assert.equal(result.text, "saved");
  assert.equal(fake.child.stderr.destroyed, true);
});

test("stop interrupts graceful shutdown without waiting for inherited pipes or killing the group", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const fake = startServer();
  fake.child.pid = Number.MAX_SAFE_INTEGER;
  let stopped = 0;
  fake.child.kill = () => { fake.child.emit("exit", null, "SIGKILL"); return true; };
  const run = runCodexLive({ commandPath: "codex", spawnProcess: () => fake.child, onCancel: () => { stopped++; } });
  await ready(run);
  fake.send({ method: "turn/completed", params: { turn: { status: "completed" } } });
  run.cancel();
  run.cancel();
  const result = await run.promise;
  assert.equal(stopped, 1);
  assert.equal(result.cancelled, true);
  assert.equal(result.terminationFailed, undefined);
  assert.equal(fake.child.stdout.destroyed, true);
  assert.equal(fake.child.stderr.destroyed, true);
});

test("Codex commentary arrives once before the tool and is distinct from the final answer", async () => {
  const fake = startServer();
  const events = [];
  const run = runCodexLive({ commandPath: "codex", argv: ["exec", "--sandbox", "read-only"],
    spawnProcess: () => fake.child, onEvent: event => events.push(event),
    parseLine: createLineParser("codex", null, null, { workspace: "/project" }) });
  await ready(run);
  const message = (method, id, phase, text) => fake.send({
    method: `item/${method}`, params: { item: { type: "agentMessage", id, phase, text } },
  });
  const delta = (itemId, text) => fake.send({ method: "item/agentMessage/delta", params: { itemId, delta: text } });
  message("started", "notice", "commentary", "");
  delta("notice", "I’ll read the file.");
  message("completed", "notice", "commentary", "I’ll read the file.");
  assert.deepEqual(events, [{ kind: "commentary", text: "I’ll read the file." }]);
  fake.send({ method: "item/started", params: { item: { type: "commandExecution", id: "tool", command: "cat sample.txt" } } });
  message("started", "result", "final_answer", "");
  delta("result", "orchid");
  message("completed", "result", "final_answer", "orchid");
  fake.send({ method: "turn/completed", params: { turn: { status: "completed" } } });
  assert.equal((await run.promise).text, "orchid");
  assert.deepEqual(events.map(event => event.kind), ["commentary", "status", "step", "delta", "final"]);
});
