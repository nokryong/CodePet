const { t: uiText } = require("../../ui-i18n");
const { publicSkill, resolveMessageSkills } = require("../chat-skills");

function registerTurnsIpc({
  services, pendingFor, sessionSkills, getRoom, requireSession, requireWritableStore, requireStableWorkspace,
  wrap, register,
}) {
  register(
    "chat:send",
    wrap(async ({ sessionId, text, attachmentIds, replyTo, skillIds }, _event, context) => {
      requireSession(sessionId);
      requireStableWorkspace(sessionId);
      if (context) {
        requireWritableStore();
        if (services.store.readMeta(sessionId)?.readOnly) throw new Error(uiText("읽기 전용 스레드입니다."));
      }
      const room = getRoom(sessionId);
      const pending = pendingFor(sessionId, context);
      const attachments = [];
      for (const id of Array.isArray(attachmentIds) ? attachmentIds : []) {
        const record = pending.get(id);
        if (record) {
          attachments.push(record);
          pending.delete(id);
        }
      }
      const skills = /\$[\p{L}\p{N}_]/u.test(String(text || "")) || (Array.isArray(skillIds) && skillIds.length)
        ? resolveMessageSkills(text, sessionSkills(sessionId, { fresh: true }), skillIds).map(publicSkill)
        : [];
      const entry = room.sendUserMessage({ text, attachments, replyTo, skills });
      if (!entry) throw new Error(uiText("보낼 내용이 없습니다."));
      return {};
    })
  );

  register(
    "chat:skills:list",
    wrap(async ({ sessionId }) => {
      requireSession(sessionId);
      return { skills: sessionSkills(sessionId, { fresh: true }).map(publicSkill) };
    })
  );

  register(
    "chat:stop",
    wrap(async ({ sessionId }) => {
      requireSession(sessionId);
      getRoom(sessionId)?.stopAll();
      return {};
    })
  );

  register(
    "chat:turn:send-now",
    wrap(async ({ sessionId, messageId }) => {
      requireSession(sessionId);
      requireStableWorkspace(sessionId);
      requireWritableStore();
      if (services.store.readMeta(sessionId)?.readOnly) throw new Error(uiText("읽기 전용 스레드입니다."));
      if (typeof messageId !== "string" || !messageId || messageId.length > 160) throw new Error(uiText("대기 메시지를 찾지 못했습니다."));
      return getRoom(sessionId).sendQueuedNow(messageId);
    })
  );

  register(
    "chat:turn:interject",
    wrap(async ({ sessionId }) => {
      requireSession(sessionId);
      return getRoom(sessionId).interject();
    })
  );

  register(
    "chat:turn:cancel",
    wrap(async ({ sessionId, turnId }) => {
      requireSession(sessionId);
      if (!getRoom(sessionId).cancelTurn(String(turnId || ""))) {
        throw new Error(uiText("이미 시작되었거나 존재하지 않는 턴입니다."));
      }
      return {};
    })
  );

  register(
    "chat:discussion:start",
    wrap(async ({ sessionId, agentIds }) => {
      requireSession(sessionId);
      requireStableWorkspace(sessionId);
      const room = getRoom(sessionId);
      const cleanIds = Array.isArray(agentIds)
        ? agentIds.filter((id) => typeof id === "string")
        : undefined;
      // 토론은 오래 걸리므로 시작 확인만 동기로 반환하고, 진행은 이벤트로 전달됩니다.
      const started = room.startDiscussion({ agentIds: cleanIds });
      const result = await Promise.race([
        started,
        new Promise((resolve) => setImmediate(() => resolve({ ok: true, pending: true }))),
      ]);
      started.catch(() => {});
      if (result && result.ok === false) throw new Error(result.error);
      return {};
    })
  );

  register(
    "chat:approval:respond",
    wrap(async ({ sessionId, approvalId, decision }) => {
      requireSession(sessionId);
      if (!getRoom(sessionId)?.resolveApproval(approvalId, decision)) {
        throw new Error(uiText("이미 처리되었거나 존재하지 않는 권한 요청입니다."));
      }
      return {};
    })
  );
}

module.exports = { registerTurnsIpc };
