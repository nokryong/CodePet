const { t: uiText } = require("../ui-i18n");
const { spawn } = require("node:child_process");
const { StringDecoder } = require("node:string_decoder");
const { killTree, quoteForShell, quoteArgForShell, matchApprovalHint } = require("./chat-agent-runner");
const { buildRunDiagnostics, redactSensitiveText } = require("./chat-run-diagnostics");
const { createLineParser } = require("./chat-events");
const { watchProcessClose } = require("./chat-process-close");

// Keep accepting the validated exec invocation so account/runtime configuration
// has a single owner. Only the transport changes to the native app-server API.
function liveInvocation(argv, cwd) {
  const serverArgv = ["app-server", "--stdio"];
  const thread = { cwd };
  const input = [];
  let resumeId = null;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (["exec", "-", "--skip-git-repo-check", "--json"].includes(arg)) continue;
    if (["--color", "-o", "--output-last-message"].includes(arg)) { index += 1; continue; }
    if (arg === "resume") { resumeId = argv[++index]; continue; }
    if (["-c", "--config"].includes(arg)) {
      serverArgv.push(arg, argv[++index]);
      continue;
    }
    if (["--model", "-m"].includes(arg)) { thread.model = argv[++index]; continue; }
    if (["--cd", "-C"].includes(arg)) { thread.cwd = argv[++index]; continue; }
    if (["--sandbox", "-s"].includes(arg)) { thread.sandbox = argv[++index]; continue; }
    if (arg === "--image") { input.push({ type: "localImage", path: argv[++index] }); continue; }
    if (arg === "--dangerously-bypass-approvals-and-sandbox") {
      thread.sandbox = "danger-full-access";
      continue;
    }
    throw new Error(uiText`Codex 실시간 전달에서 지원하지 않는 인자입니다: ${arg}`);
  }
  // Workspace sessions use Codex's effective approval policy. Chat-only and
  // read-only sessions must not request execution outside their sandbox.
  if (thread.sandbox !== "workspace-write") thread.approvalPolicy = "never";
  return { serverArgv, thread, input, resumeId };
}

function execItem(item) {
  if (!item) return null;
  const common = { id: item.id, status: item.status };
  switch (item.type) {
    case "agentMessage": return { ...common, type: "agent_message", text: item.text, phase: item.phase };
    case "reasoning": return { ...common, type: "reasoning" };
    case "commandExecution": return { ...common, type: "command_execution", command: item.command,
      aggregated_output: item.aggregatedOutput, exit_code: item.exitCode };
    case "fileChange": return { ...common, type: "file_change", changes: (item.changes || []).map(change => ({
      path: change.path, kind: typeof change.kind === "object" ? change.kind.type : change.kind,
    })) };
    case "mcpToolCall": return { ...common, type: "mcp_tool_call", server: item.server, tool: item.tool,
      arguments: item.arguments, result: item.result, error: item.error };
    case "webSearch": return { ...common, type: "web_search", query: item.query || item.action?.query };
    default: return null;
  }
}

function runCodexLive(options) {
  const { commandPath, needsShell = false, argv = [], cwd, env, prompt = "",
    parseLine = createLineParser("codex", null, null, { workspace: cwd }),
    onEvent, platform = process.platform, timeoutMs, runId = "", onCancel,
    onCommandApproval, spawnProcess = spawn, requestTimeoutMs = 30000 } = options;
  let child;
  let settled = false;
  let cancelled = false;
  let threadId = null;
  let turnId = null;
  let sequence = 0;
  let stderr = "";
  let finalText = "";
  let deltaText = "";
  let activeMessage = null;
  let lastError = "";
  let timer;
  let finishing = false;
  let resolveResult;
  const pending = new Map();
  const commandApprovals = new Map();
  const promise = new Promise(resolve => { resolveResult = resolve; });
  const decoder = new StringDecoder("utf8");
  const stderrDecoder = new StringDecoder("utf8");
  let buffer = "";
  let lifecycle;
  let interruptShutdown;
  const stop = new Promise(resolve => { interruptShutdown = resolve; });
  let readyResolve;
  const ready = new Promise(resolve => { readyResolve = resolve; });
  let turnRequested = false;

  function emit(event) {
    if (!event || settled || cancelled) return;
    if (event.kind === "final") finalText = String(event.text || "");
    if (event.kind === "delta") deltaText = (deltaText + event.text).slice(-2 * 1024 * 1024);
    if (event.kind === "error") lastError = event.message;
    try { onEvent?.(event); } catch {}
  }
  function synthetic(event) {
    const parsed = parseLine(JSON.stringify(event));
    if (Array.isArray(parsed)) parsed.forEach(emit);
    else emit(parsed);
  }
  function rejectPending() {
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(new Error(uiText("Codex 연결이 종료되었습니다.")));
    }
    pending.clear();
  }
  function request(method, params) {
    if (settled || finishing || cancelled || !child?.stdin?.writable) return Promise.reject(new Error(uiText("Codex 연결이 종료되었습니다.")));
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const requestTimer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(uiText`Codex ${method} 응답 시간이 초과되었습니다.`));
      }, requestTimeoutMs);
      requestTimer.unref?.();
      pending.set(id, { resolve, reject, timer: requestTimer });
      child.stdin.write(`${JSON.stringify({ id, method, params })}\n`, error => {
        if (!error || !pending.has(id)) return;
        clearTimeout(requestTimer);
        pending.delete(id);
        reject(error);
      });
    });
  }
  async function shutdown(completed) {
    if (!child?.pid || lifecycle.exited) return;
    if (completed) {
      // Let app-server flush the rollout. Once the turn has completed, never
      // kill a process tree just because a background job inherited its pipes.
      child.stdin.end();
      if (await lifecycle.waitForExit(1000, stop)) return;
      child.kill("SIGKILL");
    } else if (platform === "win32") {
      if (!(await killTree(child, platform))) throw new Error(uiText("Codex 프로세스 트리 종료를 확인하지 못했습니다."));
    } else {
      const signalGroup = signal => {
        try { process.kill(-child.pid, signal); }
        catch (error) { if (error.code !== "ESRCH") throw error; }
      };
      signalGroup("SIGTERM");
      await new Promise(resolve => setTimeout(resolve, 100));
      signalGroup("SIGKILL");
    }
    if (!(await lifecycle.waitForExit())) throw new Error(uiText("Codex 프로세스 트리 종료를 확인하지 못했습니다."));
  }
  async function finish(result) {
    if (finishing) return;
    finishing = true;
    clearTimeout(timer);
    readyResolve(false);
    rejectPending();
    for (const approval of commandApprovals.values()) approval.abort();
    commandApprovals.clear();
    try {
      await shutdown(result.ok);
    } catch (error) {
      result.terminationFailed = true;
      if (!result.ok) result.error = redactSensitiveText(error.message);
    } finally {
      lifecycle?.release();
    }
    if (cancelled) {
      try { await onCancel?.(); } catch (error) {
        result.terminationFailed = true;
        result.error = redactSensitiveText(error.message);
      }
    }
    settled = true;
    resolveResult({ status: result.ok ? "completed" : result.text ? "partial" : "failed", ...result,
      ...(cancelled ? { ok: false, cancelled: true, status: "cancelled", error: result.error || uiText("중지됨") } : {}) });
  }
  function failure(error) {
    emit(parseLine.finishOutput?.());
    const message = redactSensitiveText(String(error?.message || error || lastError || uiText("Codex 실행 실패")));
    const hint = invocation?.thread.sandbox !== "workspace-write"
      && matchApprovalHint(`${message}\n${stderr.slice(-4000)}`);
    const liveUnavailable = !turnRequested && (error?.rpcCode === -32601
      || /(?:unrecognized|unknown|unexpected).{0,40}app-server|app-server.{0,40}(?:unrecognized|unknown|unexpected)/i.test(`${message}\n${stderr}`));
    finish({ ok: false, error: message, text: finalText || deltaText,
      ...(liveUnavailable ? { liveUnavailable: true } : {}),
      ...(hint ? { approvalRequired: true, approval: { kind: "approval-required", ...hint, detail: message } } : {}),
      diagnostics: buildRunDiagnostics({ provider: "codex", runId, lastError: message, stderr }) });
  }
  function notification(message) {
    const params = message.params || {};
    if (params.threadId && threadId && params.threadId !== threadId) return;
    if (message.method === "serverRequest/resolved") {
      const approval = commandApprovals.get(params.requestId);
      commandApprovals.delete(params.requestId);
      approval?.abort();
      return;
    }
    if (message.method === "turn/started") turnId = params.turn?.id || turnId;
    if (message.method === "thread/tokenUsage/updated") {
      const { last, modelContextWindow: limit } = params.tokenUsage || {};
      const used = last?.totalTokens;
      if (Number.isSafeInteger(used) && used >= 0 && Number.isSafeInteger(limit) && limit > 0) {
        emit({ kind: "context-usage", used, limit });
      }
    }
    if (message.method === "item/started" || message.method === "item/completed") {
      const item = execItem(params.item);
      if (item?.type === "agent_message") {
        if (message.method === "item/started") {
          activeMessage = { id: item.id, phase: item.phase };
          deltaText = "";
        } else if (activeMessage && activeMessage.id === item.id) {
          item.phase ??= activeMessage.phase;
          item.text ||= deltaText;
          activeMessage = null;
        }
        if (message.method === "item/completed" && (item.text || item.phase === "commentary")) deltaText = "";
      }
      if (item) synthetic({ type: message.method.replace("/", "."), item });
    }
    if (message.method === "item/agentMessage/delta") {
      const text = String(params.delta || "");
      if (activeMessage?.phase === "final_answer" && activeMessage.id === params.itemId) {
        emit({ kind: "delta", text });
      } else if (!activeMessage || (activeMessage.id === params.itemId && activeMessage.phase !== "commentary")) {
        deltaText = (deltaText + text).slice(-2 * 1024 * 1024);
      }
    }
    if (message.method === "error") {
      lastError = params.error?.message || params.message || uiText("Codex 실행 오류");
      synthetic({ type: "error", message: lastError });
    }
    if (message.method === "turn/completed") {
      turnId = null;
      const turn = params.turn;
      if (turn?.status === "completed") {
        emit(parseLine.finishOutput?.());
        finish({ ok: true, exitCode: 0, text: finalText || deltaText });
      } else failure(turn?.error?.message || (turn?.status === "interrupted" ? uiText("중지됨") : lastError || uiText("Codex 실행 실패")));
    }
  }
  function respondToCommandApproval(id, approved) {
    if (!settled && !finishing && !cancelled && child?.stdin?.writable) {
      child.stdin.write(`${JSON.stringify({ id, result: { decision: approved ? "accept" : "decline" } })}\n`);
    }
  }
  async function handleCommandApproval({ id, params }) {
    if (commandApprovals.has(id)) return;
    const { threadId: requestThread, turnId: requestTurn, command, cwd: commandCwd, reason,
      availableDecisions, networkApprovalContext, additionalPermissions } = params || {};
    const canApprove = invocation?.thread.sandbox === "workspace-write" && typeof onCommandApproval === "function"
      && typeof command === "string" && command.trim() && command.length <= 12000
      && !networkApprovalContext && !additionalPermissions
      && (availableDecisions == null || (Array.isArray(availableDecisions) && availableDecisions.includes("accept")));
    if (!canApprove || !threadId || requestThread !== threadId || !requestTurn) {
      respondToCommandApproval(id, false);
      return;
    }
    const controller = new AbortController();
    commandApprovals.set(id, controller);
    // A server request can arrive in the same data chunk as the turn/start result.
    if (!turnId) await ready;
    if (controller.signal.aborted) return;
    if (settled || finishing || cancelled || requestTurn !== turnId) {
      commandApprovals.delete(id);
      respondToCommandApproval(id, false);
      return;
    }

    let approved = false;
    try {
      const detail = [command, commandCwd && uiText`작업 폴더: ${commandCwd}`, reason].filter(Boolean).join("\n\n");
      approved = await onCommandApproval({ summary: uiText("명령 실행 승인이 필요합니다."),
        detail: redactSensitiveText(detail), retryScope: "command" }, controller.signal) === true;
    } catch {}
    if (commandApprovals.get(id) !== controller) return;
    commandApprovals.delete(id);
    respondToCommandApproval(id, approved && requestTurn === turnId);
  }
  let invocation;
  function receive(message) {
    if (message.id != null && !message.method) {
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error) {
        const error = new Error(message.error.message || uiText("Codex 요청 실패"));
        error.providerRejected = true;
        error.rpcCode = message.error.code;
        entry.reject(error);
      }
      else entry.resolve(message.result);
      return;
    }
    if (message.id != null && message.method) {
      if (message.method === "item/commandExecution/requestApproval") {
        void handleCommandApproval(message);
      } else {
        child.stdin.write(`${JSON.stringify({ id: message.id, error: { code: -32601, message: "This interactive request is unavailable in CodePet." } })}\n`);
      }
      return;
    }
    notification(message);
  }
  try {
    invocation = liveInvocation(argv, cwd);
    child = spawnProcess(needsShell ? quoteForShell(commandPath) : commandPath,
      needsShell ? invocation.serverArgv.map(quoteArgForShell) : invocation.serverArgv,
      { cwd, env, shell: Boolean(needsShell), windowsHide: true, detached: platform !== "win32", stdio: ["pipe", "pipe", "pipe"] });
    child.stdin.on("error", error => { if (!finishing) failure(error); });
    function readOutput(chunk, flush = false) {
      if (settled || finishing) return;
      buffer += flush ? decoder.end() + "\n" : decoder.write(chunk);
      let index;
      try {
        while (!finishing && (index = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, index).trim();
          buffer = buffer.slice(index + 1);
          if (Buffer.byteLength(line) > 8 * 1024 * 1024) throw new Error(uiText("Codex 실행 이벤트가 너무 큽니다."));
          if (line) receive(JSON.parse(line));
        }
        if (Buffer.byteLength(buffer) > 8 * 1024 * 1024) throw new Error(uiText("Codex 실행 이벤트가 너무 큽니다."));
        const traceWrites = parseLine?.flushTraces?.();
        if (traceWrites) {
          if (!lifecycle.exited) child.stdout.pause();
          traceWrites.catch(() => {}).finally(() => { if (!settled) child.stdout.resume(); });
        }
      } catch (error) { failure(error); }
    }
    child.stdout.on("data", readOutput);
    child.stdout.once("end", () => readOutput(null, true));
    child.stderr.on("data", chunk => { stderr = (stderr + stderrDecoder.write(chunk)).slice(-256 * 1024); });
    child.on("error", error => { if (!finishing) failure(error); });
    lifecycle = watchProcessClose(child, () => {
      if (finishing) return;
      stderr += stderrDecoder.end();
      readOutput(null, true);
      if (!finishing) failure(lastError || stderr.trim().split(/\r?\n/).slice(-3).join(" ") || uiText("Codex 연결이 종료되었습니다."));
    });
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timer = setTimeout(() => failure(uiText`시간 초과 (${Math.round(timeoutMs / 1000)}초)`), timeoutMs);
      timer.unref?.();
    }
    (async () => {
      await request("initialize", { clientInfo: { name: "code-pet", version: require("../../package.json").version }, capabilities: { experimentalApi: true } });
      child.stdin.write(`${JSON.stringify({ method: "initialized", params: {} })}\n`);
      const approvalOverrides = {};
      if (invocation.resumeId && invocation.thread.sandbox === "workspace-write") {
        // A fresh thread resolves defaults and managed settings. Reading raw config
        // misses unset values and would let resume restore the old thread's choices.
        const current = await request("thread/start", { ...invocation.thread, ephemeral: true });
        const currentThreadId = current.thread?.id;
        if (!currentThreadId || current.approvalPolicy == null) {
          throw new Error(uiText("현재 Codex 승인 설정을 확인할 수 없습니다."));
        }
        await request("thread/unsubscribe", { threadId: currentThreadId }).catch(error => {
          if (error.rpcCode !== -32601) throw error;
        });
        approvalOverrides.approvalPolicy = current.approvalPolicy;
        approvalOverrides.approvalsReviewer = current.approvalsReviewer ?? "user";
      }
      const response = await request(invocation.resumeId ? "thread/resume" : "thread/start", {
        ...invocation.thread, ...approvalOverrides,
        ...(invocation.resumeId ? { threadId: invocation.resumeId, excludeTurns: true } : {}),
      });
      threadId = response.thread?.id;
      if (!threadId) throw new Error(uiText("Codex 대화 식별자가 없습니다."));
      synthetic({ type: "thread.started", thread_id: threadId });
      turnRequested = true;
      const responseTurn = await request("turn/start", { threadId, input: [{ type: "text", text: String(prompt), text_elements: [] }, ...invocation.input] });
      turnId = responseTurn.turn?.id || turnId;
      readyResolve(Boolean(turnId && !finishing && !cancelled));
    })().catch(error => { if (!finishing) failure(error); });
  } catch (error) { failure(error); }

  return {
    promise,
    cancel() {
      if (settled || cancelled) return;
      cancelled = true;
      interruptShutdown();
      if (!finishing) finish({ ok: false, error: uiText("중지됨"), text: finalText || deltaText });
    },
    get canSteer() { return !settled && !finishing && !cancelled; },
    async steer(text, { imagePaths = [] } = {}) {
      if (settled || finishing || cancelled || !String(text || "").trim()) return false;
      if (!(await ready) || !threadId || !turnId || settled || finishing || cancelled) return false;
      const expectedTurnId = turnId;
      try {
        const receipt = await request("turn/steer", { threadId, expectedTurnId, input: [{ type: "text", text: String(text), text_elements: [] },
          ...imagePaths.map(path => ({ type: "localImage", path }))] });
        if (receipt?.turnId === expectedTurnId) return true;
      } catch (error) {
        if (error.providerRejected) return false;
      }
      const uncertain = new Error(uiText("Codex에 메시지가 전달되었는지 확인하지 못했습니다. 중복 전송을 막기 위해 자동 재전송하지 않았습니다."));
      uncertain.code = "STEER_DELIVERY_UNKNOWN";
      throw uncertain;
    },
  };
}

module.exports = { runCodexLive, liveInvocation, execItem };
