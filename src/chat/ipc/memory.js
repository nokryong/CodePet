const { t: uiText } = require("../../ui-i18n");

function registerMemoryIpc({
  services, broadcast, activeMemoryProject, publicProjectMemory, requireWritableStore, wrap, register,
}) {
  const memoryEntryPayload = (projectId, memory) => {
    const withTitle = (entry) => {
      const pub = publicProjectMemory(projectId, entry);
      const sid = pub.source?.sessionId;
      if (!sid || pub.source?.title) return pub;
      const title = services.store.readMeta(sid)?.title || null;
      return title ? { ...pub, source: { ...pub.source, title } } : pub;
    };
    return {
      ...withTitle(memory),
      // 잠든 기억도 저장소에서는 active지만, 기억 탭에서는 잠든 칸에 따로 보여 줍니다.
      ...(memory.archived ? { status: "archived" } : {}),
      history: services.memoryStore.history(projectId, memory.id).slice(0, -1).map(withTitle),
    };
  };
  register("chat:memory:list", wrap(({ sessionId, projectId: expectedProjectId, query, scope }, event, context) => {
    const meta = activeMemoryProject(sessionId, expectedProjectId, event, scope, context);
    const projectId = scope === "user" ? "user" : meta.projectId;
    const text = typeof query === "string" ? query.trim().slice(0, 300) : "";
    const results = text ? services.memoryStore.search(projectId, text, { limit: 100, includeArchived: true }).results
      : services.memoryStore.list(projectId, { withWeight: true });
    const memories = results.map(memory => memoryEntryPayload(projectId, memory));
    return { projectId: meta.projectId ?? null, scopeKey: services.memoryStore.scopeKey(projectId), scope: scope === "user" ? "user" : "project",
      memories, readOnly: Boolean(meta.readOnly || !services.memoryStore.canWrite(projectId)) };
  }));
  register("chat:memory:restore", wrap(({ sessionId, projectId: expectedProjectId, id, rev, scope }, event, context) => {
    const meta = activeMemoryProject(sessionId, expectedProjectId, event, scope, context);
    requireWritableStore();
    if (meta.readOnly) throw new Error(uiText("읽기 전용 저장소입니다."));
    const projectId = scope === "user" ? "user" : meta.projectId;
    const result = services.memoryStore.setArchived(projectId, id, false, { baseRev: rev });
    if (!result.ok) throw new Error(uiText("기억이 바뀌었거나 이미 삭제됐어요. 목록을 새로고침해 주세요."));
    if (!result.unchanged) {
      broadcast("chat:memory:changed", {});
      services.memorySync?.schedule();
    }
    return { memory: memoryEntryPayload(projectId, result.memory) };
  }));
  register("chat:memory:correct", wrap(({ sessionId, projectId: expectedProjectId, id, rev, scope, text, type }, event, context) => {
    const meta = activeMemoryProject(sessionId, expectedProjectId, event, scope, context);
    const projectId = scope === "user" ? "user" : meta.projectId;
    requireWritableStore();
    if (meta.readOnly) throw new Error(uiText("읽기 전용 저장소입니다."));
    const memory = services.memoryStore.get(projectId, id);
    if (memory?.status !== "active") throw new Error(uiText("기억이 바뀌었거나 이미 삭제됐어요. 목록을 새로고침해 주세요."));
    const nextText = typeof text === "string" ? text.trim() : "";
    if (!nextText) throw new Error(uiText("기억 내용을 입력해 주세요."));
    // Keep the link to the original message, but stamp the computer making this edit.
    const source = {
      sessionId: memory.source ? memory.source.sessionId : sessionId,
      messageId: memory.source?.messageId ?? null,
      author: "user",
      ts: Math.max(Date.now(), Number(memory.source?.ts) || 0),
    };
    const result = services.memoryStore.correct(projectId, id, {
      text: nextText,
      ...(typeof type === "string" && type.trim() ? { type: type.trim() } : {}),
      baseRev: rev ?? memory.rev,
      trust: "conversation",
      source,
    });
    if (!result?.ok) {
      if (result?.code === "empty_text") throw new Error(uiText("기억 내용을 입력해 주세요."));
      if (result?.code === "invalid_type") throw new Error(uiText("지원하지 않는 기억 유형이에요."));
      if (result?.code === "forgotten") throw new Error(uiText("이미 삭제한 기억과 같은 내용이에요."));
      throw new Error(uiText("기억이 바뀌었거나 이미 삭제됐어요. 목록을 새로고침해 주세요."));
    }
    if (!result.unchanged) {
      broadcast("chat:memory:changed", { ...(scope === "user" ? {} : { projectId }) });
      services.memorySync?.schedule();
    }
    return { memory: memoryEntryPayload(projectId, result.memory), unchanged: Boolean(result.unchanged) };
  }));
  register("chat:memory:pin", wrap(({ sessionId, projectId: expectedProjectId, id, rev, scope, pinned }, event, context) => {
    const meta = activeMemoryProject(sessionId, expectedProjectId, event, scope, context);
    const projectId = scope === "user" ? "user" : meta.projectId;
    requireWritableStore();
    if (meta.readOnly) throw new Error(uiText("읽기 전용 저장소입니다."));
    if (typeof pinned !== "boolean") throw new Error(uiText("고정 상태 값이 올바르지 않아요."));
    const memory = services.memoryStore.get(projectId, id);
    if (memory?.status !== "active") throw new Error(uiText("기억이 바뀌었거나 이미 삭제됐어요. 목록을 새로고침해 주세요."));
    const result = services.memoryStore.setPinned(projectId, id, pinned, { baseRev: rev ?? memory.rev });
    if (!result?.ok) throw new Error(uiText("기억이 바뀌었거나 이미 삭제됐어요. 목록을 새로고침해 주세요."));
    if (!result.unchanged) {
      broadcast("chat:memory:changed", { ...(scope === "user" ? {} : { projectId }) });
      services.memorySync?.schedule();
    }
    return { memory: memoryEntryPayload(projectId, result.memory), unchanged: Boolean(result.unchanged) };
  }));
  register("chat:memory:forget", wrap(({ sessionId, projectId: expectedProjectId, id, rev, scope }, event, context) => {
    const meta = activeMemoryProject(sessionId, expectedProjectId, event, scope, context);
    const projectId = scope === "user" ? "user" : meta.projectId;
    requireWritableStore();
    if (meta.readOnly) throw new Error(uiText("읽기 전용 저장소입니다."));
    const memory = services.memoryStore.get(projectId, id);
    const result = memory?.status === "active" && services.memoryStore.forget(projectId, id, { baseRev: rev ?? memory.rev });
    if (!result?.ok) throw new Error(uiText("기억이 바뀌었거나 이미 삭제됐어요. 목록을 새로고침해 주세요."));
    broadcast("chat:memory:changed", { ...(scope === "user" ? {} : { projectId }) });
    services.memorySync?.schedule();
    return { id, deleted: result.deleted };
  }));
}

module.exports = { registerMemoryIpc };
