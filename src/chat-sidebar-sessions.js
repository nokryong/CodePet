// 채팅 창: 세션 행·대화 검색·이름 변경·세션 선택
// An approval request needs the user even mid-run, so it outranks running; a finished thread
// keeps its mark until it is opened. The active thread never shows "unseen" marks.
function sessionRowState(entry) {
  const attention = entry.id === activeSessionId && document.hasFocus() ? null : entry.attention;
  if (entry.attention === "approval") return { key: "approval", label: uiText("승인 대기"), title: uiText("작업 승인을 기다리고 있습니다.") };
  if (entry.status === "running") return { key: "running", label: uiText("작업 중"), title: uiText("실행 중") };
  if (attention === "failed") return { key: "failed", label: uiText("확인 필요"), title: uiText("작업 실패") };
  if (attention === "done") return { key: "done", label: uiText("새 답변"), title: uiText("작업 완료") };
  if (entry.status === "interrupted") return { key: "interrupted", label: "", title: uiText("이전 실행이 중단되었습니다") };
  return null;
}

function makeSessionItem(entry, group, project = null, archived = false) {
  const item = document.createElement("li");
  item.className = "session-item";
  const pinned = group === "pinned";
  if (entry.id === activeSessionId) item.classList.add("is-active");

  const main = document.createElement("div");
  main.setAttribute("role", "button");
  main.tabIndex = 0;
  main.className = "session-select";

  const titleLine = document.createElement("span");
  titleLine.className = "session-title-line";
  const state = sessionRowState(entry);
  if (state) {
    const dot = document.createElement("i");
    dot.className = `session-status is-${state.key}`;
    dot.title = state.title;
    titleLine.append(dot);
    item.classList.add(`has-${state.key}`);
  }
  const titleText = document.createElement("span");
  titleText.className = "session-name";
  titleText.textContent = entry.title;
  titleLine.append(titleText);

  const metaLine = document.createElement("span");
  metaLine.className = "session-meta";
  if (state?.label) {
    const badge = document.createElement("span");
    badge.className = `session-state-label is-${state.key}`;
    badge.textContent = state.label;
    metaLine.append(badge);
  }
  const time = document.createElement("span");
  time.textContent = formatRelativeTime(entry.updatedAt);
  metaLine.append(time);
  if (project || (entry.workspace && !entry.projectId)) {
    const workspace = document.createElement("span");
    workspace.className = "session-workspace";
    workspace.textContent = `📁 ${project?.name || baseName(entry.workspace)}`;
    workspace.title = project?.path || entry.workspace;
    metaLine.append(workspace);
  }
  main.append(titleLine, metaLine);
  main.addEventListener("click", (event) => {
    if (!event.target.closest(".session-rename-input")) selectSession(entry.id);
  });
  main.addEventListener("keydown", (event) => {
    if (event.target !== main || !["Enter", " "].includes(event.key)) return;
    event.preventDefault();
    selectSession(entry.id);
  });
  main.addEventListener("dblclick", () => startInlineRename(titleText, entry.id));

  const actions = document.createElement("span");
  actions.className = "session-actions";
  const pinBtn = document.createElement("button");
  pinBtn.type = "button";
  pinBtn.className = "session-action session-pin-action";
  pinBtn.title = pinned ? uiText("대화 고정 해제") : uiText("대화 고정");
  pinBtn.setAttribute("aria-label", uiText("대화 고정"));
  pinBtn.setAttribute("aria-pressed", String(pinned));
  pinBtn.append(document.getElementById("session-pin-icon").content.cloneNode(true));
  pinBtn.disabled = storeReadOnly || archived;
  pinBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    updateSidebar({ type: "pin", id: entry.id, pinned: !pinned });
  });
  const renameBtn = document.createElement("button");
  renameBtn.type = "button";
  renameBtn.className = "session-action session-rename-action";
  renameBtn.title = uiText("이름 바꾸기");
  renameBtn.setAttribute("aria-label", uiText("이름 바꾸기"));
  renameBtn.append(document.getElementById("session-rename-icon").content.cloneNode(true));
  renameBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    startInlineRename(titleText, entry.id);
  });
  const deleteBtn = document.createElement("button");
  deleteBtn.type = "button";
  deleteBtn.className = "session-action session-delete-action";
  deleteBtn.title = uiText("휴지통으로 이동 (30일 후 정리)");
  deleteBtn.setAttribute("aria-label", uiText("휴지통으로 이동"));
  deleteBtn.append(document.getElementById("session-delete-icon").content.cloneNode(true));
  deleteBtn.addEventListener("click", async (event) => {
    event.stopPropagation();
    const yes = await globalThis.codepetDialog.confirm(
      uiText`"${entry.title}" 스레드를 휴지통으로 옮길까요?\n첨부 사본도 함께 이동하며 30일 후 정리됩니다.`,
      { confirmLabel: uiText("휴지통으로 이동"), danger: true }
    );
    if (!yes) return;
    await queueSessionNavigation(async () => {
      const result = await call(window.chatApi.sessionsDelete(entry.id));
      if (await applyNavigationState(result)) {
        resetSessionSearchState(true);
        if (result.worktreeNotice) flashNotice(result.worktreeNotice, false);
      }
    });
  });
  const moreBtn = document.createElement("button");
  moreBtn.type = "button";
  moreBtn.className = "session-action session-more-action";
  moreBtn.textContent = "⋯";
  moreBtn.title = entry.archived ? uiText("보관 해제 / 폴더 이동") : uiText("폴더로 이동 / 보관");
  moreBtn.setAttribute("aria-label", moreBtn.title);
  moreBtn.disabled = !canOrganizeFolders();
  moreBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    openSessionMenu(moreBtn, entry);
  });
  // 보관된 스레드는 고정할 수 없습니다.
  if (archived) actions.append(moreBtn, deleteBtn);
  else actions.append(pinBtn, renameBtn, moreBtn, deleteBtn);

  if (!storeReadOnly && !archived) bindSidebarReorder(item, item, pinned ? "pinned" : "threads", group, entry.id);
  item.append(main, actions);
  return item;
}

function resetSessionSearchState(render = false) {
  if (sessionSearchTimer) clearTimeout(sessionSearchTimer);
  sessionSearchTimer = null;
  sessionSearchRequestId += 1;
  sessionSearchInput.value = "";
  sessionSearchQuery = "";
  sessionSearchResults = [];
  sessionSearchLoading = false;
  sessionSearchFailed = false;
  if (render) renderSessions();
}

async function runSessionSearch(query, requestId) {
  const result = await call(window.chatApi.sessionsSearch(query));
  if (requestId !== sessionSearchRequestId || query !== sessionSearchQuery) return;
  sessionSearchLoading = false;
  sessionSearchFailed = !result;
  sessionSearchResults = Array.isArray(result?.results) ? result.results : [];
  renderSessions();
}

sessionSearchInput.addEventListener("input", () => {
  if (sessionSearchTimer) clearTimeout(sessionSearchTimer);
  sessionSearchTimer = null;
  sessionSearchRequestId += 1;
  sessionSearchQuery = normalizeSessionSearchQuery(sessionSearchInput.value);
  sessionSearchResults = [];
  sessionSearchFailed = false;
  if (!sessionSearchQuery) {
    sessionSearchLoading = false;
    renderSessions();
    return;
  }

  sessionSearchLoading = true;
  renderSessions();
  const query = sessionSearchQuery;
  const requestId = sessionSearchRequestId;
  sessionSearchTimer = setTimeout(() => {
    sessionSearchTimer = null;
    runSessionSearch(query, requestId);
  }, SESSION_SEARCH_DEBOUNCE_MS);
});

function startInlineRename(titleTextEl, sessionId) {
  const current = titleTextEl.textContent;
  const input = document.createElement("input");
  input.type = "text";
  input.className = "session-rename-input";
  input.value = current;
  input.maxLength = 80;
  titleTextEl.replaceWith(input);
  input.focus();
  input.select();

  let done = false;
  const commit = async (save) => {
    if (done) return;
    done = true;
    const next = input.value.trim();
    input.replaceWith(titleTextEl);
    if (save && next && next !== current) {
      const result = await call(window.chatApi.sessionsRename(sessionId, next));
      if (result) {
        sessions = result.sessions || sessions;
        if (sessionMeta && sessionMeta.id === sessionId) {
          sessionMeta = { ...sessionMeta, title: next };
        }
        renderSessions();
        renderHeader();
      }
    }
  };
  input.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); commit(true); }
    if (event.key === "Escape") { event.preventDefault(); commit(false); }
  });
  input.addEventListener("dblclick", (event) => event.stopPropagation());
  input.addEventListener("blur", () => commit(true));
}

// The backend (especially older remote hosts) may finish a selection only after
// asynchronous reads. Serialize operations which select or read the active
// thread; a renderer-only request generation would not protect host state.
function queueSessionNavigation(action) {
  sessionSelectionRequest++;
  pendingSessionNavigations++;
  sessionSelectionPending = true;
  renderHeader();
  const task = sessionNavigationTail.then(action);
  sessionNavigationTail = task.catch(() => {});
  return task.finally(() => {
    pendingSessionNavigations--;
    sessionSelectionPending = pendingSessionNavigations > 0;
    renderHeader();
  });
}

async function applyNavigationState(full) {
  if (full && applyFullState(full) !== false) return true;
  // The host may have selected a thread before an asynchronous read failed.
  // Reconcile its actual selection without clearing a same-thread draft.
  const actual = await call(window.chatApi.state({ backgroundProviders: true }));
  if (actual) applyFullState(actual);
  return false;
}

async function selectSession(sessionId) {
  if (sessionId === activeSessionId && !sessionSelectionPending) {
    resetSessionSearchState(true);
    if (narrowLayout.matches) setSidebarCollapsed(true, false);
    return;
  }
  return queueSessionNavigation(async () => {
    const result = await call(window.chatApi.sessionsSelect(sessionId));
    if (await applyNavigationState(result?.activeSessionId === sessionId ? result : null)) {
      if (narrowLayout.matches) setSidebarCollapsed(true, false);
    }
  });
}
