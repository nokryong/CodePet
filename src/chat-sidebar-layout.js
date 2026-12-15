(function attachChatSidebarLayout(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.chatSidebarLayout = api;
})(globalThis, () => {
  const uiText = typeof module === "object" && module.exports ? require("./ui-i18n").t : globalThis.uiText;
  const STANDALONE = "standalone";

  function orderedIds(value) {
    return Array.isArray(value) ? [...new Set(value.filter((id) => typeof id === "string" && id))] : [];
  }

  function normalizeLayout(value) {
    const threads = value?.threads;
    return {
      pinned: orderedIds(value?.pinned),
      projects: orderedIds(value?.projects),
      threads: threads && typeof threads === "object" && !Array.isArray(threads)
        ? Object.fromEntries(Object.entries(threads).map(([group, ids]) => [group, orderedIds(ids)]))
        : {},
    };
  }

  function orderEntries(entries, ids = []) {
    const remaining = new Map(entries.map((entry) => [entry.id, entry]));
    const ordered = [];
    for (const id of ids) {
      if (remaining.has(id)) ordered.push(remaining.get(id));
      remaining.delete(id);
    }
    return [...ordered, ...remaining.values()];
  }

  function threadGroup(session, projectIds) {
    if (!projectIds.has(session.projectId)) return STANDALONE;
    // 폴더 안의 스레드는 같은 프로젝트의 루트 스레드와 별도로 정렬합니다.
    return session.folderId ? `${session.projectId}:${session.folderId}` : session.projectId;
  }

  function reorder(ids, { id, targetId, before }) {
    if (id === targetId || typeof before !== "boolean" || !ids.includes(id) || !ids.includes(targetId)) {
      throw new Error(uiText("같은 목록 안에서 순서를 바꿀 항목을 선택해 주세요."));
    }
    const next = ids.filter((entry) => entry !== id);
    next.splice(next.indexOf(targetId) + (before ? 0 : 1), 0, id);
    return next;
  }

  function updateLayout(saved, action, sessions, projects) {
    const layout = normalizeLayout(saved);
    const sessionById = new Map(sessions.map((session) => [session.id, session]));
    if (action.type === "pin") {
      if (!sessionById.has(action.id) || typeof action.pinned !== "boolean") throw new Error(uiText("고정할 대화를 찾지 못했습니다."));
      if (action.pinned && !layout.pinned.includes(action.id)) layout.pinned.push(action.id);
      else if (!action.pinned) layout.pinned = layout.pinned.filter((id) => id !== action.id);
      return layout;
    }
    if (action.type === "projects") {
      layout.projects = reorder(orderEntries(projects, layout.projects).map(({ id }) => id), action);
      return layout;
    }
    if (action.type === "pinned") {
      layout.pinned = reorder(layout.pinned.filter((id) => sessionById.has(id)), action);
      return layout;
    }
    if (action.type === "threads") {
      const source = sessionById.get(action.id);
      if (!source || layout.pinned.includes(action.id) || layout.pinned.includes(action.targetId)) {
        throw new Error(uiText("같은 목록 안에서 순서를 바꿀 항목을 선택해 주세요."));
      }
      const projectIds = new Set(projects.map(({ id }) => id));
      const group = threadGroup(source, projectIds);
      const siblings = sessions.filter((session) => threadGroup(session, projectIds) === group);
      const ids = orderEntries(siblings, layout.threads[group]).map(({ id }) => id);
      layout.threads[group] = reorder(ids, action);
      return layout;
    }
    throw new Error(uiText("지원하지 않는 사이드바 동작입니다."));
  }

  return { STANDALONE, normalizeLayout, orderEntries, threadGroup, updateLayout };
});
