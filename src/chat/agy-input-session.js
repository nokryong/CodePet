const { t: uiText } = require("../ui-i18n");
const { version } = require("../../package.json");
const { textTail } = require("./chat-agent-runner");
const { redactSensitiveText } = require("./chat-run-diagnostics");

function deliveryUnknown() {
  const error = new Error(uiText("AGY가 추가 메시지를 수신했는지 확인할 수 없습니다."));
  error.code = "STEER_DELIVERY_UNKNOWN";
  return error;
}

function createAgyInputSession(io, options = {}) {
  const requests = new Map();
  const tools = new Map();
  const approvals = new Map();
  let handledPermissionRequest = false;
  let sequence = 0;
  let sessionId = null;
  let started = false;
  let closed = false;
  let active = false;
  let ended = false;
  let text = "";
  let promptCount = 0;
  let lastResult = null;
  let ready;
  const requestTimeoutMs = options.requestTimeoutMs || 15000;

  function request(method, params, kind = "setup") {
    if (closed) return Promise.reject(new Error(uiText("AGY 입력 연결이 닫혔습니다.")));
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timer = kind === "setup" ? setTimeout(() => {
        requests.delete(id);
        reject(new Error(uiText`AGY ${method} 응답 시간이 초과됐습니다.`));
      }, requestTimeoutMs) : null;
      timer?.unref?.();
      requests.set(id, { resolve, reject, timer, kind });
      try { io.write({ jsonrpc: "2.0", id, method, params }); }
      catch (error) {
        clearTimeout(timer);
        requests.delete(id);
        error.code = "STEER_NOT_SENT";
        reject(error);
      }
    });
  }

  function close() {
    if (closed) return;
    closed = true;
    active = false;
    ended = true;
    for (const pending of requests.values()) {
      clearTimeout(pending.timer);
      pending.reject(pending.kind === "steer" ? deliveryUnknown() : new Error(uiText("AGY 입력 연결이 닫혔습니다.")));
    }
    requests.clear();
    cancelApprovals();
    tools.clear();
  }

  function fail(error) {
    if (closed) return;
    close();
    io.fail(error.message || String(error));
  }

  async function configure(result) {
    sessionId = result.sessionId || options.cliSessionId;
    if (!sessionId) throw new Error(uiText("AGY 세션 ID를 받지 못했습니다."));
    if (options.cliSessionId && sessionId !== options.cliSessionId) throw new Error(uiText("AGY가 요청한 대화와 다른 세션을 반환했습니다."));
    const modeId = options.permissionMode === "workspace-write" ? "accept-edits" : "plan";
    await request("session/set_mode", { sessionId, modeId });
    if (options.model && options.model !== "default") {
      await request("session/set_model", { sessionId, modelId: options.model });
    }
    if (options.effort && options.effort !== "default") {
      await request("session/set_config_option", { sessionId, configId: "thought_level", value: options.effort });
    }
    io.emit({ event: "init", conversation_id: sessionId });
  }

  function finishPrompt(result) {
    if (closed) return;
    promptCount--;
    if (result) lastResult = result;
    if (promptCount > 0) return;
    active = false;
    cancelApprovals();
    ended = true;
    if (lastResult?.stopReason === "cancelled") {
      io.emit({ event: "result", result: { status: "ERROR", error: uiText("AGY 실행이 취소됐습니다.") } });
    } else {
      io.emit({ event: "result", result: { status: "SUCCESS", response: text } });
    }
    io.end();
  }

  function start(prompt) {
    if (started || closed) return;
    started = true;
    ready = (async () => {
      await request("initialize", {
        protocolVersion: 1,
        clientInfo: { name: "codepet", version },
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      });
      const params = { cwd: options.cwd, mcpServers: [] };
      const result = options.cliSessionId
        ? await request("session/resume", { ...params, sessionId: options.cliSessionId })
        : await request("session/new", params);
      await configure(result);
      active = true;
      promptCount++;
      const done = request("session/prompt", { sessionId, prompt: [{ type: "text", text: String(prompt) }] }, "prompt");
      done.then(finishPrompt, fail);
    })();
    ready.catch(fail);
    return ready;
  }

  function emitTool(update) {
    const previous = tools.get(update.toolCallId) || {};
    update = { ...previous, ...update };
    if (["completed", "failed"].includes(update.status)) tools.delete(update.toolCallId);
    else tools.set(update.toolCallId, { title: update.title, kind: update.kind, rawInput: update.rawInput });
    io.emit({
      event: "step_update",
      step_update: {
        id: update.toolCallId,
        tool_name: update.title || update.kind || uiText("도구"),
        state: update.status === "failed" ? "ERROR" : update.status === "completed" ? "DONE" : "ACTIVE",
        tool_info: { name: update.title || update.kind || uiText("도구"), arguments: update.rawInput,
          output: update.rawOutput || update.content?.flatMap(item => item?.content?.type === "text" ? [item.content.text] : []).join("\n") },
      },
    });
    if (["completed", "failed", "cancelled"].includes(update.status)) tools.delete(update.toolCallId);
  }

  function respondToApproval(id, optionId) {
    const outcome = optionId == null ? { outcome: "cancelled" } : { outcome: "selected", optionId };
    io.write({ jsonrpc: "2.0", id, result: { outcome } });
  }

  function cancelApprovals() {
    for (const [id, controller] of approvals) {
      controller.abort();
      try { respondToApproval(id); } catch { /* The process may already have disconnected. */ }
    }
    approvals.clear();
  }

  async function handleApproval({ id, params }) {
    if (approvals.has(id)) return;
    handledPermissionRequest = true;
    const toolCall = { ...tools.get(params?.toolCall?.toolCallId), ...params?.toolCall };
    const readingFile = toolCall.kind === "read";
    const target = readingFile ? toolCall.rawInput?.Path : toolCall.rawInput?.CommandLine;
    const directory = toolCall.rawInput?.Cwd || options.cwd;
    const choices = Array.isArray(params?.options) ? params.options : [];
    const findOnce = kind => choices.find(choice => choice?.kind === kind &&
      typeof choice.optionId === "string" && choice.optionId &&
      choices.filter(other => other?.optionId === choice.optionId).length === 1)?.optionId;
    const allow = findOnce("allow_once");
    const reject = findOnce("reject_once");
    if (!active || params?.sessionId !== sessionId || options.permissionMode !== "workspace-write" ||
      typeof io.onCommandApproval !== "function" || (!readingFile && toolCall.kind && toolCall.kind !== "execute") ||
      typeof target !== "string" || !target.trim() || target.length > 12000 || !allow) {
      respondToApproval(id);
      io.emit({ event: "step_update", step_update: {
        state: "ERROR", tool_name: toolCall.title || uiText("도구"),
        error: { message: uiText("도구 실행에 권한 승인이 필요합니다.") },
      } });
      return;
    }

    const controller = new AbortController();
    approvals.set(id, controller);
    const detail = [target, typeof directory === "string" && directory && uiText`작업 폴더: ${directory}`]
      .filter(Boolean).join("\n\n");
    let approved = false;
    try {
      approved = await io.onCommandApproval({
        summary: readingFile ? uiText("파일 읽기 승인이 필요합니다.") : uiText("명령 실행 승인이 필요합니다."),
        detail: redactSensitiveText(detail), retryScope: readingFile ? "tool" : "command",
      }, controller.signal) === true;
    } catch { /* An unavailable approval prompt cannot authorize execution. */ }
    if (approvals.get(id) !== controller) return;
    approvals.delete(id);
    respondToApproval(id, approved ? allow : reject);
  }

  function receive(row) {
    if (closed || !row || row.jsonrpc !== "2.0") return;
    if (row.method === "session/request_permission" && row.id !== undefined) {
      handleApproval(row).catch(fail);
      return;
    }
    if (row.method && row.id !== undefined) {
      io.write({ jsonrpc: "2.0", id: row.id, error: { code: -32601, message: "Unsupported client method" } });
      return;
    }
    if (row.method === "session/update") {
      if (row.params?.sessionId !== sessionId) return;
      const update = row.params.update || {};
      if (!active) return;
      if (update.sessionUpdate === "agent_message_chunk" && update.content?.type === "text") {
        const delta = String(update.content.text || "");
        text = textTail(text, delta);
        io.emit({ event: "step_update", step_update: {
          step_type: "agent_response", state: "ACTIVE", text_delta: delta,
        } });
      }
      if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") emitTool(update);
      return;
    }
    const pending = requests.get(row.id);
    if (!pending) return;
    requests.delete(row.id);
    clearTimeout(pending.timer);
    if (row.error) {
      const error = new Error(row.error.message || uiText("AGY 요청이 거절됐습니다."));
      error.code = row.error.code;
      pending.reject(error);
    } else pending.resolve(row.result || {});
  }

  async function steer(value) {
    if (!started || closed || typeof value !== "string" || !value.trim()) return false;
    try { await ready; } catch { return false; }
    if (!active || closed) return false;
    promptCount++;
    let result;
    try {
      result = await request("session/prompt", { sessionId, prompt: [{ type: "text", text: value }] }, "steer");
    } catch (error) {
      finishPrompt(null);
      if ([-32600, -32601, -32602].includes(error.code) || error.code === "STEER_NOT_SENT") return false;
      throw error.code === "STEER_DELIVERY_UNKNOWN" ? error : deliveryUnknown();
    }
    finishPrompt(result);
    if (!result?.stopReason || result.stopReason === "cancelled") throw deliveryUnknown();
    return true;
  }

  return { start, receive, steer, close,
    get handledPermissionRequest() { return handledPermissionRequest; },
    get canSteer() { return started && !closed && !ended; } };
}

module.exports = { createAgyInputSession };
