const { t: uiText } = require("../ui-i18n");
const { randomUUID } = require("node:crypto");
const { previewToolInput, redactSensitiveText } = require("./chat-run-diagnostics");

function createClaudeInputSession(io, { permissionMode } = {}) {
  const outstanding = new Map();
  const approvals = new Map();
  let handledPermissionRequest = false;
  let started = false;
  let closed = false;
  let ended = false;
  let writable = true;
  let receivedResult = false;

  function finishUncertainInputs() {
    if (receivedResult && [...outstanding.values()].every(entry => entry.uncertain)) end();
  }

  function unknownDelivery() {
    const error = new Error(uiText("Claude가 추가 메시지를 받았는지 확인하지 못했습니다."));
    error.code = "STEER_DELIVERY_UNKNOWN";
    return error;
  }

  function close() {
    if (closed) return;
    closed = true;
    dismissApprovals();
    for (const entry of outstanding.values()) {
      entry.reject?.(unknownDelivery());
    }
    outstanding.clear();
  }

  function end() {
    if (ended || closed) return;
    ended = true;
    dismissApprovals();
    io.end();
  }

  function dismissApprovals() {
    for (const controller of approvals.values()) controller.abort();
    approvals.clear();
  }

  async function requestPermission({ request_id: id, request }) {
    if (closed || ended || approvals.has(id) || typeof id !== "string" || !id) return;
    handledPermissionRequest = true;
    const { tool_name: name, input, tool_use_id: toolUseID, blocked_path: blockedPath, decision_reason: reason } = request;
    let approved = false;
    if (started && permissionMode === "workspace-write" && typeof io.onCommandApproval === "function"
        && typeof name === "string" && name.trim() && input && typeof input === "object" && !Array.isArray(input)) {
      const controller = new AbortController();
      approvals.set(id, controller);
      try {
        const detail = [name, previewToolInput(input), blockedPath, reason]
          .filter(value => typeof value === "string" && value.trim()).join("\n\n");
        approved = await io.onCommandApproval({ summary: uiText("도구 실행에 권한 승인이 필요합니다."),
          detail: redactSensitiveText(detail), retryScope: "tool" }, controller.signal) === true;
      } catch {}
      if (approvals.get(id) !== controller) return;
      approvals.delete(id);
    }
    // Echo the original input only. Permission suggestions can change rules
    // or the permission mode for subsequent calls and must never be applied.
    const response = approved
      ? { behavior: "allow", updatedInput: input, ...(typeof toolUseID === "string" ? { toolUseID } : {}) }
      : { behavior: "deny", message: uiText("CodePet의 현재 권한으로 승인되지 않은 도구 요청입니다.") };
    io.write({ type: "control_response", response: { subtype: "success", request_id: id, response } });
  }

  function writeMessage(text, followup) {
    const uuid = randomUUID();
    let resolve;
    let reject;
    const accepted = followup ? new Promise((yes, no) => { resolve = yes; reject = no; }) : null;
    const entry = { resolve, reject, uncertain: false };
    outstanding.set(uuid, entry);
    try {
      io.write({
        type: "user",
        uuid,
        message: { role: "user", content: text },
        parent_tool_use_id: null,
        client_composed: true,
        origin: { kind: "human" },
        priority: followup ? "now" : "next",
      });
    } catch (error) {
      if (!followup) {
        outstanding.delete(uuid);
        throw error;
      }
      entry.reject(unknownDelivery());
      entry.reject = null;
      entry.resolve = null;
      entry.uncertain = true;
      writable = false;
      finishUncertainInputs();
    }
    return accepted;
  }

  function accept(entry) {
    entry.resolve?.(true);
    entry.resolve = null;
    entry.reject = null;
  }

  function receive(row) {
    if (closed) return;
    if (row?.type === "user" && row.parent_tool_use_id == null) {
      const entry = outstanding.get(row.uuid);
      if (entry) accept(entry);
    }
    if (row?.type === "control_request" && row.request?.subtype === "can_use_tool") {
      requestPermission(row).catch(error => { if (!closed) io.fail(error.message); });
    }
    if (row?.type === "control_cancel_request") {
      approvals.get(row.request_id)?.abort();
      approvals.delete(row.request_id);
    }
    if (row?.type === "result" && row.terminal_reason === "aborted_streaming" && row.queued_turn_count > 0) {
      const answered = new Set(row.user_message_uuids || []);
      if (row.user_message_uuid) answered.add(row.user_message_uuid);
      if ([...outstanding.keys()].some(uuid => !answered.has(uuid))) {
        for (const uuid of answered) {
          const entry = outstanding.get(uuid);
          entry?.reject?.(unknownDelivery());
          outstanding.delete(uuid);
        }
        return;
      }
    }
    io.emit(row);
    if (row?.type !== "result") return;
    receivedResult = true;
    const answered = new Set(Array.isArray(row.user_message_uuids) ? row.user_message_uuids : []);
    if (typeof row.user_message_uuid === "string") answered.add(row.user_message_uuid);
    for (const uuid of answered) {
      const entry = outstanding.get(uuid);
      if (!entry) continue;
      if (row.subtype === "success" && !row.is_error) accept(entry);
      else {
        entry.reject?.(unknownDelivery());
      }
      outstanding.delete(uuid);
    }
    if (row.is_error || row.subtype !== "success") {
      end();
      close();
    } else if (!outstanding.size || !answered.size || row.queued_turn_count === 0) {
      // EOF drains messages already in the pipe. A queue-depth snapshot can
      // precede their intake, so keep accepting correlated receipts until exit.
      end();
    } else {
      finishUncertainInputs();
    }
  }

  return {
    start(prompt) {
      if (started || closed || ended) throw new Error(uiText("Claude 입력 세션을 다시 시작할 수 없습니다."));
      started = true;
      writeMessage(prompt, false);
    },
    receive,
    steer(text) {
      if (!started || closed || ended || !writable || typeof text !== "string" || !text.trim()) return Promise.resolve(false);
      return writeMessage(text, true);
    },
    get canSteer() { return started && !closed && !ended && writable; },
    get handledPermissionRequest() { return handledPermissionRequest; },
    close,
  };
}

module.exports = { createClaudeInputSession };
