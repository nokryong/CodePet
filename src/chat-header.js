// 채팅 창: 헤더·빠른 모드·사용량 미니 막대·빈 대화 화면
// --- 헤더 ---
function activeSessionEntry() {
  return sessions.find((entry) => entry.id === activeSessionId) || null;
}

let updatingFastMode = false;
function renderFastMode() {
  if (!fastModeButton) return;
  const capable = agents.filter((agent) => agent.enabled && agent.available && agent.fastModeSupported);
  const on = capable.some((agent) => agent.fastMode);
  const unsupported = window.chatApi.pcTarget?.unsupported?.includes("setFastMode");
  fastModeButton.disabled = unsupported || updatingFastMode || storeReadOnly || Boolean(sessionMeta?.readOnly) || !capable.length;
  fastModeButton.setAttribute("aria-pressed", String(on));
  fastModeButton.title = unsupported ? uiText("대상 PC의 CodePet을 업데이트해 주세요.") : capable.length
    ? uiText`고속 모드 ${on ? uiText("켜짐") : uiText("켜기")} · 사용량·요금이 더 높을 수 있습니다.`
    : uiText("참여 중인 Codex 또는 Claude에 고속 모드를 지원하는 모델을 선택하세요.");
}

fastModeButton?.addEventListener("click", async () => {
  if (fastModeButton.disabled || !activeSessionId) return;
  const sessionId = activeSessionId;
  const enabled = fastModeButton.getAttribute("aria-pressed") !== "true";
  updatingFastMode = true;
  renderFastMode();
  try {
    const result = await call(window.chatApi.setFastMode(sessionId, enabled));
    if (result?.agents && sessionId === activeSessionId) agents = result.agents;
  } finally {
    updatingFastMode = false;
    renderFastMode();
  }
});

function renderHeader() {
  renderFastMode();
  const participantCount = agents.filter(agent => agent.available && agent.enabled).length;
  sendButton.disabled = sessionSelectionPending || !activeSessionId || participantCount === 0;
  composerInput.placeholder = participantCount > 1 ? uiText("메시지 보내기  ·  @로 에이전트 지정")
    : participantCount || providersLoading ? uiText("메시지 보내기") : uiText("참여할 에이전트를 추가하거나 켜 주세요.");
  const entry = activeSessionEntry();
  sessionTitleEl.textContent = sessionMeta?.title || entry?.title || uiText("스레드");

  const workspace = sessionMeta?.workspace || null;
  const worktree = sessionMeta?.worktree;
  workspaceLabel.textContent = worktree ? "Worktree" : workspace ? baseName(workspace) : uiText("워크스페이스 없음");
  const projectWorkspace = Boolean(sessionMeta?.projectId && !worktree);
  workspaceButton.setAttribute("aria-disabled", String(Boolean(worktree || (projectWorkspace && storeReadOnly))));
  if (worktree) workspaceButton.title = `${workspace}\n${worktree.branch}`;
  else if (projectWorkspace) workspaceButton.title = uiText`${workspace}\n프로젝트 폴더 · 클릭해 변경`;
  else workspaceButton.title = workspace
    ? uiText`${workspace}\n클릭해 변경 · 우클릭으로 해제`
    : uiText("스레드에서 사용할 폴더를 선택합니다");

  const mode = sessionMeta?.permissionMode || "chat";
  permissionSelect.value = mode;
  const permissionPill = permissionSelect.parentElement;
  permissionPill.dataset.mode = mode;
  permissionPill.title = `${uiText("권한 모드")} · ${permissionSelect.selectedOptions[0]?.textContent || mode}`;
  for (const option of permissionSelect.options) {
    if (option.value !== "chat") {
      option.disabled = !workspace;
      option.title = workspace ? "" : uiText("먼저 워크스페이스를 선택하세요");
    }
  }

  const hints = [];
  for (const provider of providers) {
    if (provider.status !== "cli" || !agentById(provider.id)) continue;
    const info = provider.permissions?.[mode];
    if (info) {
      hints.push(`${agentById(provider.id)?.name || provider.name}: ${ENFORCEMENT_LABEL[info.enforcement] || info.enforcement}`);
    }
  }
  enforcementHint.textContent = hints.length > 0 ? uiText`적용 방식 — ${hints.join(" · ")}` : "";

  const discussable = participantCount >= 2;
  discussionButton.disabled = !discussable;
  discussionButton.title = discussable
    ? uiText("활성 에이전트들이 합의나 결론에 도달할 때까지 토론합니다")
    : uiText("토론에는 사용 가능한 에이전트가 두 명 이상 필요합니다");
  const canEditSession = Boolean(activeSessionId && !storeReadOnly && !sessionMeta?.readOnly);
  if (competitionButton) {
    competitionButton.hidden = Boolean(window.chatApi.pcTarget?.unsupported?.includes("competition") || !window.chatApi.competition || !sessionMeta?.workspace);
    competitionButton.disabled = !activeSessionId;
  }
  if (forkSessionButton) forkSessionButton.disabled = !canEditSession;
  if (addAgentButton) addAgentButton.disabled = !canEditSession;
  if (emptyDiscussionButton) emptyDiscussionButton.disabled = !canEditSession || !discussable;
  if (emptyReviewButton) emptyReviewButton.disabled = !canEditSession || !agents.some((agent) => agent.available && agent.enabled);
  exportSessionButton.disabled = !activeSessionId;
  remoteMirrorUi?.reapply();
}

const USAGE_MINI_COLORS = { codex: "#10a37f", agy: "#3b82f6", claude: "#d97757" };
const USAGE_MINI_PERIOD_KEY = "codepet.chat.usagePeriod.v1";
const usageMiniPeriodButton = document.getElementById?.("usage-mini-period");
let usageMiniRows = [];
let usageWarningThreshold = 10;
let receivedUsageWarningUpdate = false;
function applyUsageWarningThreshold(value, fromEvent = false) {
  // A live settings update must not be overwritten by an older initial-state response.
  if (!fromEvent && receivedUsageWarningUpdate) return;
  if (fromEvent) receivedUsageWarningUpdate = true;
  const threshold = Math.round(Number(value));
  usageWarningThreshold = Number.isFinite(threshold) ? Math.max(1, Math.min(50, threshold)) : 10;
  renderUsageMini(usageMiniRows);
}
let usageMiniPeriod = (() => {
  try { return globalThis.localStorage?.getItem(USAGE_MINI_PERIOD_KEY) === "five-hour" ? "five-hour" : "weekly"; }
  catch { return "weekly"; }
})();
function toggleUsageMiniPeriod() {
  usageMiniPeriod = usageMiniPeriod === "weekly" ? "five-hour" : "weekly";
  try { globalThis.localStorage?.setItem(USAGE_MINI_PERIOD_KEY, usageMiniPeriod); } catch {}
  renderUsageMini(usageMiniRows);
}
usageMiniPeriodButton?.addEventListener("click", toggleUsageMiniPeriod);
usageMiniBars?.addEventListener?.("click", toggleUsageMiniPeriod);
usageMiniBars?.addEventListener?.("keydown", (event) => {
  if (event.target !== usageMiniBars || !["Enter", " "].includes(event.key)) return;
  event.preventDefault();
  toggleUsageMiniPeriod();
});
function formatMiniReset(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) return text;
  const formatted = date.toLocaleString(globalThis.codepetI18n?.locale, {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  return uiText`${formatted} 초기화`;
}
function renderUsageMini(rows, { live = false } = {}) {
  usageMiniRows = Array.isArray(rows) ? rows : [];
  roomState.usage(usageMiniRows);
  if (!usageMiniBars) return;
  const deliveredThreshold = usageMiniRows.find(row => Number.isFinite(row.warningThreshold))?.warningThreshold;
  if (deliveredThreshold !== undefined && (live || !receivedUsageWarningUpdate)) {
    usageWarningThreshold = Math.max(1, Math.min(50, Math.round(deliveredThreshold)));
    if (live) receivedUsageWarningUpdate = true;
  }
  const periodName = uiText(usageMiniPeriod === "weekly" ? "주간" : "5시간");
  if (usageMiniPeriodButton) {
    usageMiniPeriodButton.textContent = periodName;
    const nextPeriod = uiText(usageMiniPeriod === "weekly" ? "5시간" : "주간");
    usageMiniPeriodButton.title = uiText`클릭하여 ${nextPeriod}으로 전환`;
    usageMiniPeriodButton.setAttribute("aria-label", `${uiText("표시 기간 전환")}: ${periodName}. ${usageMiniPeriodButton.title}`);
  }
  const fragment = document.createDocumentFragment();
  for (const source of usageMiniRows) {
    const { id, label, stale, windows, updatedAt } = source;
    const selected = source.remaining === null ? null : globalThis.codepetQuotaDisplay.selectedWindow(source, usageMiniPeriod);
    const remaining = selected ? Math.round(Math.max(0, Math.min(100, selected.remaining))) : null;
    const windowLabel = selected ? globalThis.codepetQuotaDisplay.displayLabel(selected.label, uiText) : "";
    const row = document.createElement("div");
    row.className = "usage-mini-row";
    const critical = globalThis.codepetQuotaDisplay.criticalWindows(source, usageWarningThreshold);
    if (critical.length) row.className += " is-critical";
    row.dataset.provider = id;
    const dot = document.createElement("span");
    dot.className = "usage-mini-dot";
    dot.style.setProperty("--provider-color", USAGE_MINI_COLORS[id] || "currentColor");
    dot.setAttribute("aria-hidden", "true");
    const name = document.createElement("span");
    name.className = "usage-mini-name";
    name.textContent = label;
    const track = document.createElement("span");
    track.className = "usage-mini-track";
    track.setAttribute("aria-hidden", "true");
    const fill = document.createElement("i");
    fill.style.width = `${remaining ?? 0}%`;
    track.append(fill);
    const period = document.createElement("span");
    period.className = "usage-mini-window";
    period.textContent = remaining === null ? "" : (windowLabel || "");
    const value = document.createElement("span");
    value.className = "usage-mini-val";
    value.textContent = remaining === null ? "—" : `${remaining}%`;
    const tooltipLabel = label;
    const updatedText = Number.isFinite(updatedAt)
      ? ` · ${uiText`${new Date(updatedAt).toLocaleTimeString(globalThis.codepetI18n?.locale, { hour: "2-digit", minute: "2-digit" })} 기준${""}`}`
      : "";
    const staleSuffix = `${updatedText}${stale ? uiText(" · 이전 조회값") : ""}`;
    const detailText = Array.isArray(windows) && windows.length
      ? windows.map((item) => {
        const reset = formatMiniReset(item.resetText);
        const displayLabel = globalThis.codepetQuotaDisplay.displayLabel(item.label, uiText);
        return reset ? `${displayLabel} ${item.remaining}% (${reset})` : `${displayLabel} ${item.remaining}%`;
      }).join(" · ")
      : "";
    if (remaining === null) {
      row.title = uiText`${tooltipLabel} · ${periodName} 한도 정보 없음` + staleSuffix;
    } else if (windowLabel && detailText) {
      row.title = uiText`${tooltipLabel} · ${windowLabel} · ${remaining}% 남음${staleSuffix}` + ` (${detailText})`;
    } else if (windowLabel) {
      row.title = uiText`${tooltipLabel} · ${windowLabel} · ${remaining}% 남음${staleSuffix}`;
    } else {
      row.title = uiText`${tooltipLabel} ${remaining}% 남음${staleSuffix}`;
    }
    if (selected && globalThis.codepetQuotaDisplay.periodKey(selected.label) !== usageMiniPeriod) {
      row.title += ` · ${uiText("선택한 기간의 정보가 없어 제공된 기간을 표시합니다.")}`;
    }
    if (critical.length) {
      const reason = critical.map(item => `${globalThis.codepetQuotaDisplay.displayLabel(item.label, uiText) || uiText("기간 미확인")} ${Math.round(Math.max(0, item.remaining))}%`).join(" · ");
      row.title += ` · ${uiText`한도 부족: ${reason}`}`;
    }
    row.append(dot, name, track, period, value);
    fragment.append(row);
  }
  usageMiniBars.replaceChildren(fragment);
  const mini = usageMiniBars.closest?.("#sidebar-usage-mini");
  if (mini) mini.hidden = !usageMiniRows.length;
  usageMiniBars.setAttribute("aria-description", [...usageMiniBars.children].map(row => row.title).join("; "));
}

let projectPickerKey = "";
let changingProject = false;
let changingWorkspace = false;
let worktreeAvailabilityKey = "";
let worktreeAvailability = null;

function renderWorkspaceChoice() {
  if (!emptyThreadWorkspace) return;
  const sessionId = activeSessionId;
  const projectId = sessionMeta.projectId;
  const key = `${sessionId}/${projectId || ""}`;
  if (key !== worktreeAvailabilityKey) {
    worktreeAvailabilityKey = key;
    worktreeAvailability = null;
    if (projectId) {
      void window.chatApi.worktreeAvailability(sessionId).then((result) => {
        if (worktreeAvailabilityKey !== key) return;
        worktreeAvailability = result.ok ? result : null;
        renderEmptyThread();
      }).catch(() => {});
    }
  }
  emptyThreadWorkspace.hidden = !sessionMeta.worktree && !worktreeAvailability?.isRepo;
  emptyThreadWorkspace.value = sessionMeta.worktree ? "worktree" : "local";
  emptyThreadWorkspace.options[1].disabled = !sessionMeta.worktree && !worktreeAvailability?.canCreate;
  emptyThreadWorkspace.title = emptyThreadWorkspace.options[1].disabled ? uiText("첫 커밋이 있는 Git 프로젝트에서 Worktree를 만들 수 있어요.") : "";
  emptyThreadWorkspace.disabled = changingWorkspace || changingProject || storeReadOnly || Boolean(sessionMeta.readOnly);
}

function renderEmptyThread() {
  if (!emptyThreadHome || !emptyThreadProject) return;
  const empty = Boolean(activeSessionId && sessionMeta && !messageList.childElementCount && !historyHasMore && !turnState.current);
  composerBox.closest(".chat-main").classList.toggle("is-empty-thread", empty);
  emptyThreadIntro.hidden = !empty;
  composerHint.hidden = !empty;
  emptyThreadHome.hidden = !empty;
  if (!empty) {
    worktreeAvailabilityKey = "";
    return;
  }
  const key = JSON.stringify(projects.map(({ id, name }) => [id, name]));
  if (key !== projectPickerKey) {
    const choices = projects.map((project) => new Option(project.name, project.id));
    emptyThreadProject.replaceChildren(new Option(uiText("프로젝트 없음"), ""), ...choices, new Option(uiText("+ 프로젝트 추가"), "add-project"));
    projectPickerKey = key;
  }
  emptyThreadProject.value = sessionMeta.projectId || "";
  emptyThreadProject.disabled = changingProject || changingWorkspace || Boolean(sessionMeta.worktree) || storeReadOnly || Boolean(sessionMeta.readOnly);
  renderWorkspaceChoice();
}

document.addEventListener("click", (event) => {
  if (!headerMenu?.open) return;
  const menuItem = event.target.closest?.(".header-menu-item");
  if (!headerMenu.contains(event.target) || menuItem) {
    headerMenu.open = false;
    if (menuItem) headerMenuTrigger?.focus();
  }
});

window.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !headerMenu?.open) return;
  headerMenu.open = false;
  headerMenuTrigger?.focus();
});
