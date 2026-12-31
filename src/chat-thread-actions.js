// 채팅 창: 대화 생성·프로젝트·분기·내보내기·제공자 새로고침
let creatingThread = false;
async function createThread(projectId, button, inheritProject = false, folderId = null) {
  if (creatingThread || storeReadOnly) return;
  creatingThread = true;
  button.disabled = true;
  try {
    await queueSessionNavigation(async () => {
      const result = await call(window.chatApi.sessionsCreate(projectId, inheritProject, folderId));
      if (await applyNavigationState(result)) {
        if (narrowLayout.matches) setSidebarCollapsed(true, false);
        if (result.worktreeNotice) flashNotice(result.worktreeNotice, true);
      }
    });
  } finally {
    creatingThread = false;
    button.disabled = storeReadOnly;
  }
}

newSessionButton.addEventListener("click", () => createThread(null, newSessionButton));
async function chooseNewProject() {
  if (newProjectButton.disabled) return null;
  newProjectButton.disabled = true;
  try {
    const result = await call(window.chatApi.projectsCreate());
    if (result && !result.canceled) {
      resetSessionSearchState();
      applyProjectState(result);
      return result.project;
    }
    return null;
  } finally {
    newProjectButton.disabled = storeReadOnly;
  }
}
newProjectButton.addEventListener("click", chooseNewProject);
emptyThreadProject?.addEventListener("change", async () => {
  const sessionId = activeSessionId;
  const value = emptyThreadProject.value;
  changingProject = true;
  emptyThreadProject.disabled = true;
  try {
    const projectId = value === "add-project" ? (await chooseNewProject())?.id : value || null;
    if (projectId === undefined || activeSessionId !== sessionId) return;
    const result = await call(window.chatApi.sessionSetProject(sessionId, projectId));
    if (result?.meta && activeSessionId === sessionId) {
      if (sessionMeta?.workspace !== result.meta.workspace || sessionMeta?.projectId !== result.meta.projectId) setSidePanelOpen(false);
      sessionMeta = result.meta;
      applyProjectState(result);
      renderHeader();
      if (result.worktreeNotice) flashNotice(result.worktreeNotice, true);
    }
  } finally {
    changingProject = false;
    renderEmptyThread();
  }
});

emptyThreadWorkspace?.addEventListener("change", async () => {
  const sessionId = activeSessionId;
  if (!sessionId || changingWorkspace) return;
  const mode = emptyThreadWorkspace.value;
  changingWorkspace = true;
  renderEmptyThread();
  try {
    const result = await call(window.chatApi.setThreadWorkspace(sessionId, mode));
    if (result?.meta && activeSessionId === sessionId) {
      if (sessionMeta.workspace !== result.meta.workspace) setSidePanelOpen(false);
      sessionMeta = result.meta;
      applyProjectState(result);
      renderHeader();
    }
  } finally {
    changingWorkspace = false;
    renderEmptyThread();
  }
});

let forkingThread = false;
async function forkThread(sessionId, untilMessageId = null, button = null) {
  if (!sessionId || forkingThread || storeReadOnly || sessionMeta?.readOnly) return;
  forkingThread = true;
  if (button) button.disabled = true;
  try {
    await queueSessionNavigation(async () => {
      const result = await call(window.chatApi.sessionsFork(sessionId, untilMessageId));
      if (await applyNavigationState(result)) {
        resetSessionSearchState(true);
        flashNotice(uiText("스레드를 분기했습니다."), false);
      }
    });
  } finally {
    forkingThread = false;
    if (button) button.disabled = !activeSessionId || storeReadOnly || Boolean(sessionMeta?.readOnly);
  }
}

forkSessionButton?.addEventListener("click", () => forkThread(activeSessionId, null, forkSessionButton));

exportSessionButton.addEventListener("click", async () => {
  if (!activeSessionId) return;
  const sessionId = activeSessionId;
  exportSessionButton.disabled = true;
  const result = await call(window.chatApi.sessionExport(sessionId));
  if (result && !result.canceled) {
    flashNotice(uiText`${result.fileName || uiText("스레드")} 파일로 내보냈습니다.`, false);
  }
  exportSessionButton.disabled = !activeSessionId;
  remoteMirrorUi?.reapply();
});

let providerRefresh = null;
let lastProviderRefresh = Date.now();
function refreshProviders() {
  if (providerRefresh) return providerRefresh;
  lastProviderRefresh = Date.now();
  const sessionId = activeSessionId;
  const failure = uiText("CLI를 다시 탐지하지 못했습니다.");
  providerRefresh = (async () => {
    try {
      const result = await window.chatApi.providersRefresh();
      if (result?.ok === false || !Array.isArray(result?.providers)) {
        return { ok: false, message: result?.error || failure };
      }
      if (sessionId === activeSessionId) {
        providers = result.providers;
        diagnostics = result.diagnostics || diagnostics;
        renderHeader();
        if (!doctorBackdrop.hidden) { renderDoctor(); await loadDoctorEnvironment(); }
      }
      return { ok: true, message: uiText("CLI 탐지를 새로 고쳤습니다.") };
    } catch (error) {
      return { ok: false, message: error?.message || failure };
    }
  })().finally(() => { providerRefresh = null; });
  return providerRefresh;
}
document.addEventListener("codepet:refresh-providers", async (event) => {
  event.preventDefault();
  const { ok, message } = await refreshProviders();
  if (typeof event.detail?.done === "function") event.detail.done(ok, message);
});
retryStoreButton.addEventListener("click", async () => {
  retryStoreButton.disabled = true;
  try {
    await queueSessionNavigation(async () => {
      const full = await call(window.chatApi.state({ backgroundProviders: true }));
      if (full) applyFullState(full);
    });
  } finally {
    retryStoreButton.disabled = false;
  }
});
// Recheck after returning from installation/login without polling or resetting history.
window.addEventListener("focus", () => {
  if (providers.some((provider) => !provider.available || provider.authStatus === "unauthenticated")
    && !turnState.current && Date.now() - lastProviderRefresh >= 60_000) {
    void refreshProviders();
  }
});

document.addEventListener("codepet:open-doctor", (event) => {
  event.preventDefault();
  openDoctor();
});
doctorClose.addEventListener("click", closeDoctor);
doctorDone.addEventListener("click", closeDoctor);
doctorBackdrop.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeDoctor();
});
doctorBackdrop.addEventListener("click", (event) => {
  if (event.target === doctorBackdrop) closeDoctor();
});
doctorRefresh.addEventListener("click", async () => {
  doctorRefresh.disabled = true;
  doctorRefresh.textContent = uiText("진단 중…");
  try {
    const { ok, message } = await refreshProviders();
    if (!ok) doctorSummary.textContent = message;
  } finally {
    doctorRefresh.disabled = false;
    doctorRefresh.textContent = uiText("다시 진단");
  }
});

sessionTitleEl.addEventListener("dblclick", () => {
  const entry = activeSessionEntry();
  if (!entry) return;
  const span = document.createElement("span");
  span.textContent = sessionTitleEl.textContent;
  sessionTitleEl.textContent = "";
  sessionTitleEl.append(span);
  startInlineRename(span, entry.id);
});
