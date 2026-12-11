const { createHash } = require("node:crypto");
const { t: uiText } = require("../ui-i18n");
const { MAX_STEPS_PER_RUN, finishStep, makeStep, stepType } = require("./chat-run-steps");
const { redactSensitiveText } = require("./chat-run-diagnostics");
// 프로바이더 CLI의 구조화 출력(JSONL)을 공통 이벤트로 정규화합니다.
//   { kind: "delta", text }   — 실시간 본문 조각 (claude stream-json)
//   { kind: "status", label } — 도구 실행/사고 등 상태 표시
//   { kind: "step", step }    — 대상과 상태가 포함된 작업 단계
//   { kind: "commentary", text } — Codex가 작업 중 보낸 메시지
//   { kind: "final", text }   — 신뢰 가능한 최종 답변
//   { kind: "error", message }
// 알 수 없는 줄은 null(무시)로 처리해, CLI 버전이 바뀌어도 조용히 동작합니다.

function parseJsonLine(line) {
  const trimmed = String(line || "").trim();
  if (!trimmed || trimmed[0] !== "{") return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

function truncateLabel(text, limit = 80) {
  const compact = String(text || "").replace(/\s+/g, " ").trim();
  return compact.length > limit ? `${compact.slice(0, limit)}…` : compact;
}

function statusTarget(value) {
  return truncateLabel(redactSensitiveText(String(value || "")));
}

// claude -p --output-format stream-json --include-partial-messages --verbose
function parseClaudeLine(line, event = parseJsonLine(line)) {
  if (!event || typeof event !== "object") return null;

  if (event.type === "control_request" && event.request?.subtype === "can_use_tool") {
    const tool = truncateLabel(event.request.tool_name || uiText("도구"));
    return { kind: "approval-required", summary: uiText`${tool} 실행 승인이 필요합니다.`, detail: tool };
  }

  if (event.type === "stream_event" && event.event) {
    const inner = event.event;
    if (inner.type === "content_block_delta" && inner.delta?.type === "text_delta") {
      return { kind: "delta", text: String(inner.delta.text || "") };
    }
    if (inner.type === "content_block_start" && inner.content_block?.type === "tool_use") {
      return { kind: "status", label: uiText`도구: ${statusTarget(inner.content_block.name)}` };
    }
    return null;
  }

  if (event.type === "assistant" && Array.isArray(event.message?.content)) {
    for (const block of event.message.content) {
      if (block?.type === "tool_use" && block.name) {
        return { kind: "status", label: uiText`도구: ${statusTarget(block.name)}` };
      }
    }
    return null;
  }

  if (event.type === "result") {
    if (event.subtype === "success" && typeof event.result === "string") {
      return { kind: "final", text: event.result };
    }
    if (event.is_error || (event.subtype && event.subtype !== "success")) {
      return { kind: "error", message: truncateLabel(event.result || event.subtype || uiText("실행 오류"), 200) };
    }
    return null;
  }

  return null;
}

// codex exec --json (버전에 따라 이벤트 스키마가 달라 두 형태를 모두 처리합니다)
function parseCodexLine(line, event = parseJsonLine(line)) {
  if (!event || typeof event !== "object") return null;

  // 신형: {type:"item.completed", item:{type,text,...}}
  const item = event.item;
  if (typeof event.type === "string" && item && typeof item === "object") {
    if (event.type.startsWith("item.") && item.type === "agent_message" && item.text) {
      return event.type === "item.completed"
        ? { kind: item.phase === "commentary" ? "commentary" : "final", text: String(item.text) }
        : null;
    }
    if (item.type === "command_execution" && item.command) {
      return event.type === "item.started"
        ? { kind: "status", label: uiText`실행: ${statusTarget(item.command)}` }
        : null;
    }
    if (item.type === "reasoning") {
      return event.type === "item.started" ? { kind: "status", label: uiText("생각 중") } : null;
    }
    if (item.type === "error") {
      const message = String(item.message || "");
      // Codex가 매 턴 시작에 error 아이템으로 보내는 스킬 컨텍스트 예산 경고는
      // 실행 오류가 아니므로 진단 기록을 오염시키지 않게 무시합니다.
      if (/skill descriptions were shortened/i.test(message)) return null;
      return { kind: "error", message: truncateLabel(message || uiText("실행 오류"), 200) };
    }
    return null;
  }

  if (event.type === "error" && event.message) {
    return { kind: "error", message: truncateLabel(event.message, 200) };
  }

  if (event.type === "turn.failed" && event.error?.message) {
    return { kind: "error", message: truncateLabel(event.error.message, 200) };
  }

  // 구형: {id, msg:{type:...}}
  const msg = event.msg;
  if (msg && typeof msg === "object") {
    if (msg.type === "agent_message" && msg.message) {
      return { kind: "final", text: String(msg.message) };
    }
    if (msg.type === "agent_reasoning") return { kind: "status", label: uiText("생각 중") };
    if (msg.type === "exec_command_begin" && Array.isArray(msg.command)) {
      return { kind: "status", label: uiText`실행: ${statusTarget(msg.command.join(" "))}` };
    }
    if (msg.type === "error" && msg.message) {
      return { kind: "error", message: truncateLabel(msg.message, 200) };
    }
    return null;
  }

  return null;
}

function parseAgyLine(line, event = parseJsonLine(line)) {
  if (!event || typeof event !== "object") return null;
  if (event.event === "step_update") {
    const step = event.step_update || {};
    if (step.step_type === "agent_response" && typeof step.text_delta === "string") {
      return { kind: "delta", text: step.text_delta };
    }
    const tool = step.tool_name || step.tool_info?.name;
    const error = step.tool_info?.error?.message || step.error?.message || "";
    if (step.state === "ERROR" && /permission|approval|권한|승인/i.test(error)) {
      return {
        kind: "approval-required",
        summary: tool ? uiText`도구 권한: ${tool}` : uiText("도구 실행 권한"),
        detail: String(error),
      };
    }
    if (tool) return { kind: "status", label: uiText`도구: ${statusTarget(tool)}` };
  }
  if (event.event === "result") {
    const result = event.result || {};
    if (result.response) return { kind: "final", text: String(result.response) };
    if (result.status && result.status !== "SUCCESS") {
      return { kind: "error", message: truncateLabel(result.error || `AGY ${result.status}`, 200) };
    }
  }
  return null;
}

function nativeSessionId(providerId, event) {
  const id = providerId === "codex" && event?.type === "thread.started" ? event.thread_id
    : providerId === "claude" && event?.type === "system" && event.subtype === "init" ? event.session_id
    : providerId === "agy" && event?.event === "init" ? event.conversation_id : null;
  return typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id : null;
}

function claudeSteps(event) {
  const blocks = event.message?.content;
  if (!Array.isArray(blocks)) return [];
  return blocks.flatMap(block => {
    if (event.type === "assistant" && block?.type === "tool_use" && block.name) {
      const type = stepType(block.name);
      const input = type === "agent" ? { description: block.input?.description } : block.input;
      return [{ id: block.id, tool: block.name, type, input }];
    }
    if (event.type === "user" && block?.type === "tool_result") {
      return [{ id: block.tool_use_id, done: true, ok: block.is_error !== true }];
    }
    return [];
  });
}

function codexSteps(event) {
  const { item } = event;
  if (!item || !["item.started", "item.completed"].includes(event.type)) return [];
  const supported = ["command_execution", "file_change", "web_search", "mcp_tool_call", "reasoning", "todo_list"];
  if (!supported.includes(item.type)) return [];
  const exitCode = Number.isInteger(item.exit_code) ? item.exit_code : null;
  const step = {
    id: item.id,
    tool: item.type,
    done: event.type === "item.completed",
    ok: !["failed", "declined", "interrupted"].includes(item.status) && !item.error && (exitCode === null || exitCode === 0),
    detail: exitCode === null ? null : `exit code ${exitCode}`,
  };
  if (item.type === "file_change") {
    if (!Array.isArray(item.changes) || typeof item.id !== "string") return [];
    return item.changes.flatMap(change => {
      if (typeof change?.path !== "string" || !change.path) return [];
      const { path, kind } = change;
      const key = createHash("sha256").update(path).digest("hex").slice(0, 16);
      return [{ ...step, id: `${item.id}:${key}`, target: path, type: kind === "add" ? "write" : kind === "delete" ? "delete" : "edit" }];
    });
  }
  if (item.type === "mcp_tool_call" && typeof item.tool === "string") {
    return [{ ...step, tool: item.server ? `${item.server}/${item.tool}` : item.tool, type: "tool" }];
  }
  return [{ ...step, input: { command: item.command, query: item.query } }];
}

function agySteps(event) {
  const step = event.event === "step_update" && event.step_update;
  if (!step) return [];
  const { kind, title, locations, state, tool_info: info } = step;
  const legacy = step.step_type === "tool" && Number.isSafeInteger(step.step_index) && step.step_index >= 0;
  const id = step.id || (legacy ? `legacy-${step.step_index}` : null);
  if (!id) return [];
  const tool = title || info?.name || step.tool_name;
  const type = kind ? stepType(kind) : legacy && tool === "read_file" ? "read" : undefined;
  const location = Array.isArray(locations) ? locations.find(value => typeof value?.path === "string")?.path : undefined;
  const filePath = location || (legacy && typeof info?.parameters?.Path === "string" ? info.parameters.Path : "");
  const input = info?.arguments;
  const target = filePath && ["read", "edit", "write", "delete"].includes(type)
    ? filePath.replace(/^\/(?=[a-z]:[\\/])/i, "") : undefined;
  return [{
    id, tool, type, input, target,
    fallbackTarget: title,
    done: ["DONE", "ERROR", "CANCELLED"].includes(state),
    ok: state === "DONE",
  }];
}

function createLineParser(providerId, onTrace = null, onNativeSession = null, stepOptions = null) {
  const parser = { claude: parseClaudeLine, codex: parseCodexLine, agy: parseAgyLine }[providerId];
  if (!parser) return null;
  if (!stepOptions && typeof onTrace !== "function" && typeof onNativeSession !== "function") return parser;
  const { traceEvents } = require("./chat-trace-events");
  const pending = new Set();
  const activeSteps = new Map();
  const readSteps = { claude: claudeSteps, codex: codexSteps, agy: agySteps }[providerId];
  let pendingCodexMessage = null;
  function normalizeStep(update) {
    const { id, done, ok, fallbackTarget } = update;
    if (typeof id !== "string" || !id.trim()) return null;
    const previous = activeSteps.get(id);
    if (!previous && !update.tool) return null;
    const next = makeStep({ ...update, at: previous?.at }, stepOptions);
    if (!next) return null;
    if (previous) {
      next.tool ||= previous.tool;
      next.target ||= previous.target;
      if (!update.tool && !update.type) next.type = previous.type;
    }
    if (!next.target && fallbackTarget) next.target = makeStep({ ...update, target: fallbackTarget }, stepOptions).target;
    if (done) {
      activeSteps.delete(id);
      return finishStep(next, { ok });
    }
    activeSteps.set(id, next);
    if (activeSteps.size > MAX_STEPS_PER_RUN) activeSteps.delete(activeSteps.keys().next().value);
    return next;
  }
  const tracedParser = (line) => {
    const parsed = parseJsonLine(line);
    const sessionId = nativeSessionId(providerId, parsed);
    try {
      if (sessionId && typeof onNativeSession === "function") onNativeSession(sessionId);
    } catch { /* Native session linking must not interrupt output or trace recording. */ }
    try {
      for (const event of typeof onTrace === "function" ? traceEvents(providerId, parsed) : []) {
        const write = onTrace(event);
        if (write?.then) pending.add(write);
      }
    } catch { /* Trace recording must never interrupt an agent run. */ }
    let event = parser(line, parsed);
    if (!stepOptions || !parsed) return event;
    const steps = readSteps(parsed).map(normalizeStep).filter(Boolean);
    const preceding = [];
    if (providerId === "codex") {
      // Older servers omit the phase. A following tool or message establishes
      // that the previous message preceded the end of the turn.
      if (pendingCodexMessage && (
        steps.some(step => step.type !== "think") || event?.kind === "commentary" || event?.kind === "final"
      )) {
        preceding.push({ kind: "commentary", text: pendingCodexMessage.text });
        pendingCodexMessage = null;
      }
      if (event?.kind === "final" && parsed.item?.type === "agent_message" && parsed.item.phase == null) {
        pendingCodexMessage = event;
        event = null;
      }
    }
    if (!steps.length && !preceding.length) return event;
    return [...preceding, ...(event ? [event] : []), ...steps.map(step => ({ kind: "step", step }))];
  };
  tracedParser.finishOutput = () => {
    const event = pendingCodexMessage;
    pendingCodexMessage = null;
    return event;
  };
  tracedParser.flushTraces = () => {
    if (!pending.size) return null;
    const writes = [...pending];
    pending.clear();
    return Promise.all(writes);
  };
  return tracedParser;
}

module.exports = {
  createLineParser,
  parseClaudeLine,
  parseCodexLine,
  parseAgyLine,
  nativeSessionId,
};
