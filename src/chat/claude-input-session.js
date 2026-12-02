const { t: uiText } = require("../ui-i18n");
const { randomUUID } = require("node:crypto");

function createClaudeInputSession(io) {
  const outstanding = new Map();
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
    for (const entry of outstanding.values()) {
      entry.reject?.(unknownDelivery());
    }
    outstanding.clear();
  }

  function end() {
    if (ended || closed) return;
    ended = true;
    io.end();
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
      io.write({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: row.request_id,
          response: { behavior: "deny", message: uiText("CodePet의 현재 권한으로 승인되지 않은 도구 요청입니다.") },
        },
      });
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
    close,
  };
}

module.exports = { createClaudeInputSession };
