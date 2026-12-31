// 채팅 창 진입점: 타이틀바·상태 적용·이벤트 구독·초기화
applySidebarLayout();

// --- 타이틀바 ---
const isRemoteMirror = Boolean(window.chatApi?.pcTarget?.remote);
let remoteMirrorUi = null;
document.getElementById("btn-settings").addEventListener("click", () => window.chatApi.openSettings?.());
document.getElementById("btn-sidebar-accounts")?.addEventListener("click", () => window.chatApi.openAccountSettings?.());
document.getElementById("btn-minimize").addEventListener("click", () => { if (!isRemoteMirror) window.chatApi.minimize?.(); });
document.getElementById("btn-maximize").addEventListener("click", () => { if (!isRemoteMirror) window.chatApi.maximize?.(); });
document.getElementById("btn-close").addEventListener("click", () => { if (!isRemoteMirror) window.chatApi.close?.(); });
window.chatApi.onMaximizedState?.((isMaximized) => {
  document.querySelector(".icon-maximize").style.display = isMaximized ? "none" : "";
  document.querySelector(".icon-restore").style.display = isMaximized ? "" : "none";
});

// --- 상태 적용 ---
function applyFullState(full) {
  const nextSessionId = Object.hasOwn(full, "activeSessionId") ? full.activeSessionId : activeSessionId;
  // Never mix a session's messages/attachments with another session's draft.
  if (full.session?.meta?.id && full.session.meta.id !== nextSessionId) return false;
  if (nextSessionId && nextSessionId !== activeSessionId && full.session?.meta?.id !== nextSessionId) return false;
  if (Object.hasOwn(full, "providersLoading")) providersLoading = full.providersLoading;
  if (full.appearance) applyAppearance(full.appearance);
  applyUsageWarningThreshold(full.usageWarningThreshold);
  if (full.usageMini && !receivedUsageUpdate) renderUsageMini(full.usageMini);
  const previousSessionId = activeSessionId;
  if (full.providers) providers = full.providers;
  if (full.diagnostics) diagnostics = full.diagnostics;
  if (full.sessions) sessions = full.sessions;
  if (full.projects) projects = mergePendingFolderCollapses(full.projects);
  if (full.sidebarLayout) sidebarLayout = full.sidebarLayout;
  if (Object.hasOwn(full, "readOnly")) {
    storeReadOnly = full.readOnly;
    newSessionButton.disabled = storeReadOnly;
    newProjectButton.disabled = storeReadOnly;
  }
  const changedSession = previousSessionId !== nextSessionId;
  if (changedSession) {
    saveComposerDraft(previousSessionId);
    saveSessionSidePanel(previousSessionId);
    // The host normally disposes old tools on selection. Local close is scoped
    // to this outgoing session, so a late null activation cannot close a new
    // tool. Older remote hosts do not guarantee scoped null activation.
    setSidePanelOpen(false, { deactivate: !isRemoteMirror });
  }
  activeSessionId = nextSessionId;
  if (full.sessions) {
    pruneComposerDrafts(sessions);
    pruneSessionSidePanels(sessions);
  }
  if (previousSessionId !== activeSessionId) workReview.close();
  if (previousSessionId !== activeSessionId) window.chatCompetition?.close();
  if (previousSessionId !== activeSessionId) {
    roomState.reset();
    restoreComposerDraft(activeSessionId);
  }
  if (previousSessionId !== activeSessionId) chatImages.close();
  if (previousSessionId !== activeSessionId) clearPendingReply();
  if (previousSessionId !== activeSessionId) resetSessionSearchState();

  if (full.session) {
    if (full.session.providers) providers = full.session.providers;
    sessionMeta = full.session.meta;
    agents = full.session.agents || [];
    contextUsage = full.session.contextUsage || {};
    turnState = normalizeTurnState(full.session.turnState);
    typingAgents.clear();
    for (const agentId of full.session.typing || []) typingAgents.add(agentId);
    pendingAttachments = full.session.pendingAttachments || [];
    renderAllMessages(full.session.messages, full.session.history);
    scrollToBottom(true);
    historyScrollTop = chatScroll.scrollTop;
  } else if (Object.hasOwn(full, "activeSessionId") && !full.activeSessionId) {
    sessionMeta = null;
    pendingAttachments = [];
    agents = [];
    turnState = normalizeTurnState(null);
    renderEmptyThread();
  }

  if (Object.hasOwn(full, "error")) {
    const message = full.error
      ? uiText`채팅 저장소를 열 수 없습니다. ${full.error}`
      : full.readOnly ? uiText("이 .code-pet 저장소는 더 새로운 버전이 만든 것이라 읽기 전용으로 열렸습니다.") : "";
    storeStatus.hidden = !message;
    storeStatusMessage.textContent = message;
    retryStoreButton.hidden = !full.error;
  }

  renderSessions();
  renderHeader();
  renderAgents();
  renderTyping();
  renderTurnQueue();
  renderPendingAttachments();
  remoteMirrorUi?.reapply();
  if (changedSession) restoreSessionSidePanel(activeSessionId);
  return true;
}

// --- 이벤트 구독 ---
document.addEventListener("workspace-page-open", () => {
  closePopover();
  if (sidePanel && !sidePanel.hidden) setSidePanelOpen(false);
  if (!doctorBackdrop.hidden) {
    doctorBackdrop.hidden = true;
    doctorTrigger = null;
  }
  if (headerMenu) headerMenu.open = false;
});
let receivedUsageUpdate = false;
window.chatApi.onWorkspaceTerminal?.((event) => {
  if (event.sessionId === activeSessionId) terminalView?.update(event);
});
window.chatApi.onWorkspaceBrowser?.((event) => {
  if (event.sessionId === activeSessionId) browserView?.update(event);
});
window.chatApi.onUsageMini((rows) => {
  receivedUsageUpdate = true;
  renderUsageMini(rows, { live: true });
});
window.chatApi.onMessage(({ sessionId, message }) => {
  if (sessionId !== activeSessionId) return;
  appendMessage(message);
});
window.chatApi.onTyping(({ sessionId, agentId, busy }) => {
  if (sessionId !== activeSessionId) return;
  if (busy) typingAgents.add(agentId);
  else typingAgents.delete(agentId);
  renderTyping();
});
window.chatApi.onTurnState(({ sessionId, ...nextTurnState }) => {
  if (sessionId !== activeSessionId) return;
  const wasRunning = Boolean(turnState.current);
  turnState = normalizeTurnState(nextTurnState);
  renderTurnQueue();
  syncAgentRoom();
  if (!turnState.current) {
    cancelLiveUpdate();
    for (const live of liveRuns.values()) live.item.remove();
    liveRuns.clear();
    if (wasRunning && !turnState.queue.length && !turnState.deferred.length) void refreshWorkspaceChanges();
  }
});
window.chatApi.onReset(({ sessionId }) => {
  if (sessionId !== activeSessionId) return;
  roomState.reset();
  renderAllMessages([]);
  clearPendingReply();
  typingAgents.clear();
  turnState = normalizeTurnState(null);
  renderTyping();
  renderTurnQueue();
});
window.chatApi.onRunEvent(handleRunEvent);
const MEMORY_WARNING_TEXT = new Map([
  ["conflict", () => uiText("다른 변경이 먼저 저장돼 기억을 덮어쓰지 않았어요. 기억 탭에서 확인해 주세요.")],
  ["not_found", () => uiText("갱신할 기억을 찾지 못했어요. 기억 탭에서 확인해 주세요.")],
  ["failed", () => uiText("일부 기억을 저장하지 못했어요. 기억 탭에서 확인해 주세요.")],
  ["needs_review", () => uiText("기억에 빠진 결과가 있는지 다음 요청 때 점검할게요. 기억 탭에서도 확인할 수 있어요.")],
]);
function handleMemoryWarning(event) {
  if (!event || !activeSessionId || event.sessionId !== activeSessionId) return;
  const buildText = MEMORY_WARNING_TEXT.get(event.reason);
  if (!buildText) return;
  flashNotice(buildText(), event.reason !== "needs_review");
}
window.chatApi.onMemoryWarning?.(handleMemoryWarning);
window.chatApi.onOpenSession?.(({ sessionId }) => {
  window.workspacePages?.close();
  selectSession(sessionId);
});
window.chatApi.onSessionsChanged((payload) => {
  applyProjectState(payload);
  const entry = activeSessionEntry();
  if (entry && sessionMeta && entry.title !== sessionMeta.title) {
    sessionMeta = { ...sessionMeta, title: entry.title };
    renderHeader();
  }
});
window.chatApi.onAgents(({ sessionId, agents: nextAgents, agentSettings, permissionMode }) => {
  if (sessionId !== activeSessionId) return;
  if (sessionMeta && agentSettings) {
    const configs = {};
    for (const [id, settings] of Object.entries(agentSettings)) configs[id] = { ...sessionMeta.agents?.[id], ...settings };
    sessionMeta = { ...sessionMeta, agents: configs, permissionMode };
  }
  agents = nextAgents || [];
  refreshMessageLabels();
  renderAgents();
  renderTyping();
  renderHeader();
  renderTurnQueue();
  if (mentionState) updateMentionPopup();
});
window.chatApi.onProvidersChanged(({ sessionId, providers: nextProviders, diagnostics: nextDiagnostics }) => {
  if (sessionId !== activeSessionId) return;
  providersLoading = false;
  providers = nextProviders || providers;
  diagnostics = nextDiagnostics || diagnostics;
  renderHeader();
  renderAgents();
  if (!doctorBackdrop.hidden) { renderDoctor(); void loadDoctorEnvironment(); }
  else if (!isRemoteMirror && localStorage.getItem(DOCTOR_SEEN_KEY) !== "true") openDoctor({ firstRun: true });
});
function showNextApproval() {
  if (activeApproval || approvalQueue.length === 0) return;
  window.chatCompetition?.close();
  activeApproval = approvalQueue.shift();
  const agent = agentById(activeApproval.agentId);
  approvalSummary.textContent = `${agent?.name || activeApproval.agentId}: ${activeApproval.summary}`;
  approvalDetail.textContent = activeApproval.detail || uiText("세부 정보가 없습니다.");
  const scope = activeApproval.retryScope;
  // An older remote host can still send a turn-wide approval request.
  document.getElementById("approval-warning").hidden = ["command", "tool", "permissions", "retry"].includes(scope);
  approvalApprove.textContent = scope === "command" ? uiText("이 명령만 승인")
    : scope === "permissions" ? uiText("이번 턴에만 허용")
    : scope === "retry" ? uiText("같은 권한으로 재시도")
    : scope === "tool" ? uiText("이 작업만 승인") : uiText("이 턴 승인 후 다시 실행");
  approvalBackdrop.hidden = false;
}
async function answerApproval(decision) {
  if (!activeApproval) return;
  const current = activeApproval;
  activeApproval = null;
  approvalBackdrop.hidden = true;
  await call(window.chatApi.approvalRespond(current.sessionId, current.approvalId, decision));
  showNextApproval();
}
approvalApprove.addEventListener("click", () => answerApproval("approve"));
approvalDeny.addEventListener("click", () => answerApproval("deny"));
window.chatApi.onApprovalRequest((payload) => {
  approvalQueue.push(payload);
  showNextApproval();
});
window.chatApi.onApprovalResolved(({ sessionId, approvalId }) => {
  const matches = (entry) => entry?.sessionId === sessionId && entry.approvalId === approvalId;
  const queued = approvalQueue.findIndex(matches);
  if (queued >= 0) approvalQueue.splice(queued, 1);
  if (matches(activeApproval)) {
    activeApproval = null;
    approvalBackdrop.hidden = true;
    showNextApproval();
  }
});
window.chatApi.onAppearance?.(applyAppearance);
window.chatApi.onLocalLinkError?.((error) => flashNotice(error));
window.chatApi.onRemoteResync?.(async () => {
  if (sessionSelectionPending) return;
  await queueSessionNavigation(async () => {
    const full = await call(window.chatApi.state({ backgroundProviders: true }));
    if (full) applyFullState(full);
  });
});

// --- 초기화 ---
remoteMirrorUi = window.chatRemoteMirror?.applyRemoteMirrorUi?.({
  getPcTarget: () => window.chatApi?.pcTarget,
  onBlocked: (message) => flashNotice(message),
}) || null;
if (isRemoteMirror) window.addEventListener("codepet-remote-capabilities", () => remoteMirrorUi?.reapply());

const remotePcSwitcher = !isRemoteMirror
  ? (window.chatRemotePcs?.mountRemotePcSwitcher?.({
    switcherEl: document.getElementById("sidebar-pc-switcher"),
    listEl: document.getElementById("pc-switch-list"),
    badgeEl: document.getElementById("pc-remote-badge"),
    badgeTextEl: document.getElementById("pc-remote-badge-text"),
    workspaceEl: document.getElementById("chat-workspace"),
    stageEl: document.getElementById("remote-pc-stage"),
    stageLabelEl: document.getElementById("remote-pc-stage-label"),
    api: window.chatApi?.remotePcs,
    onError: (message) => flashNotice(message),
  }) || null)
  : null;

(async () => {
  await queueSessionNavigation(async () => {
    const full = await call(window.chatApi.state({ backgroundProviders: true }));
    if (full) {
      applyFullState(full);
      if (!isRemoteMirror && !providersLoading && localStorage.getItem(DOCTOR_SEEN_KEY) !== "true") openDoctor({ firstRun: true });
    }
  });
  composerInput.focus();
})();
