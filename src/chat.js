/* global chatMarkdown, chatClipboard, CodePetSpriteLayout, parseDiffLines */
const chatScroll = document.getElementById("chat-scroll");
const messageList = document.getElementById("message-list");
const typingRow = document.getElementById("typing-row");
const agentChips = document.getElementById("agent-chips");
const agentChipList = agentChips.querySelector(".agent-chip-list");
const agentSettingsIcon = document.getElementById("agent-settings-icon");
const composerInput = document.getElementById("composer-input");
const composerBox = document.getElementById("composer-box");
const sendButton = document.getElementById("btn-send");
const fastModeButton = document.getElementById("btn-fast-mode");
const attachButton = document.getElementById("btn-attach");
const mentionPopup = document.getElementById("mention-popup");
const attachmentRow = document.getElementById("attachment-row");
const replyPreview = document.getElementById("reply-preview");
const replyPreviewAuthor = document.getElementById("reply-preview-author");
const replyPreviewExcerpt = document.getElementById("reply-preview-excerpt");
const clearReplyButton = document.getElementById("btn-clear-reply");
const turnQueueBar = document.getElementById("turn-queue-bar");
const turnCurrent = document.getElementById("turn-current");
const turnNextLabel = document.getElementById("turn-next-label");
const turnQueueList = document.getElementById("turn-queue-list");
const interjectButton = document.getElementById("btn-interject");
const clearTurnsButton = document.getElementById("btn-clear-turns");
const sessionListEl = document.getElementById("session-list");
const sessionSearchInput = document.getElementById("session-search-input");
const newSessionButton = document.getElementById("btn-new-session");
const usageMiniBars = document.querySelector("#sidebar-usage-mini .sidebar-usage-bars");
const emptyThreadIntro = document.getElementById("empty-thread-intro");
const emptyThreadParticipants = document.getElementById("empty-thread-participants");
const emptyDiscussionButton = document.getElementById("btn-empty-discussion");
const emptyReviewButton = document.getElementById("btn-empty-review");
const composerHint = document.getElementById("composer-hint");
const emptyThreadHome = document.getElementById("empty-thread-home");
const emptyThreadProject = document.getElementById("empty-thread-project");
const emptyThreadWorkspace = document.getElementById("empty-thread-workspace");
const newProjectButton = document.getElementById("btn-new-project") || document.createElement("button");
if (!newProjectButton.id) {
  newProjectButton.id = "btn-new-project";
  newProjectButton.type = "button";
  newProjectButton.className = "button";
  newProjectButton.textContent = uiText("프로젝트 추가");
  document.querySelector(".sidebar-head")?.append(newProjectButton);
}
const sessionTitleEl = document.getElementById("session-title");
const workspaceButton = document.getElementById("btn-workspace");
const workspaceLabel = document.getElementById("workspace-label");
const permissionSelect = document.getElementById("permission-select");
const enforcementHint = document.getElementById("enforcement-hint");
const discussionButton = document.getElementById("btn-discussion");
const competitionButton = document.getElementById("btn-competition");
const forkSessionButton = document.getElementById("btn-fork-session");
const exportSessionButton = document.getElementById("btn-export-session");
const addAgentButton = document.getElementById("btn-add-agent");
const headerMenu = document.getElementById("header-menu");
const headerMenuTrigger = headerMenu?.querySelector("summary");
const sidePanelButton = document.getElementById("btn-side-panel");
const sidePanel = document.getElementById("side-panel");
const sidePanelBody = document.getElementById("side-tab-changes") || document.getElementById("side-panel-body");
const sideTabs = [...document.querySelectorAll(".side-panel-tabs [data-tab]")];
const storeWarning = document.getElementById("store-warning");
const storeStatus = document.getElementById("store-status");
const storeStatusMessage = document.getElementById("store-status-message");
const retryStoreButton = document.getElementById("btn-retry-store");
const popover = document.getElementById("popover");
const popoverBackdrop = document.getElementById("popover-backdrop");
const appEl = document.querySelector(".app");
const sidebarEl = document.getElementById("sidebar");
const sidebarResizer = document.getElementById("sidebar-resizer");
const sidebarToggle = document.getElementById("sidebar-toggle");
const jumpLatestButton = document.getElementById("btn-jump-latest");
const composerEl = document.querySelector(".composer");
const chatMainEl = document.querySelector(".chat-main");
const approvalBackdrop = document.getElementById("approval-backdrop");
const approvalSummary = document.getElementById("approval-summary");
const approvalDetail = document.getElementById("approval-detail");
const approvalApprove = document.getElementById("approval-approve");
const approvalDeny = document.getElementById("approval-deny");
const doctorBackdrop = document.getElementById("doctor-backdrop");
const doctorList = document.getElementById("doctor-list");
const doctorSummary = document.getElementById("doctor-summary");
const doctorRefresh = document.getElementById("doctor-refresh");
const doctorClose = document.getElementById("doctor-close");
const doctorDone = document.getElementById("doctor-done");

let providers = [];
let diagnostics = [];
let sessions = [];
let projects = [];
const sidebarOrdering = globalThis.chatSidebarLayout;
let sidebarLayout = sidebarOrdering.normalizeLayout();
let sidebarDrag = null;
let sidebarRenderPending = false;
let storeReadOnly = false;
let activeSessionId = null;
let sessionMeta = null;
let providersLoading = false;
let agents = [];
let contextUsage = {};
const workReview = window.ChatWorkReview.createWorkReview({
  api: window.chatApi, text: uiText, getSession: () => activeSessionId, getAgents: () => agents,
});
let chatPetSprites = {};
const petAvatarImages = new Map();
let pendingAttachments = [];
const approvalQueue = [];
let activeApproval = null;
const typingAgents = new Set();
const liveRuns = new Map(); // runId → { item, textEl, statusEl, text }
const historyLoadButton = document.getElementById("history-load");
const displayedMessageIds = new Set();
const messageLabelData = new WeakMap();
const completedPeerCalls = new Map();
let historyBefore = null;
let historyHasMore = false;
let historyLoading = false;
let historyEpoch = 0;
let historyScrollTop = 0;
let liveFrame = null;
let liveTimer = null;
let mentionState = null;
let noticeTimer = null;
let turnState = { current: null, queue: [], deferred: [] };
const sendingQueuedMessages = new Set();
let pendingReplyTo = null;
let sessionSearchQuery = "";
let sessionSearchResults = [];
let sessionSearchLoading = false;
let sessionSearchFailed = false;
let sessionSearchTimer = null;
let sessionSearchRequestId = 0;

const SIDEBAR_WIDTH_KEY = "codepet.chat.sidebarWidth";
const SIDEBAR_COLLAPSED_KEY = "codepet.chat.sidebarCollapsed";
const narrowLayout = window.matchMedia("(max-width: 640px)");
const DOCTOR_SEEN_KEY = "codepet.chat.doctorSeen.v1";
const SIDEBAR_MIN_WIDTH = 180;
const SIDEBAR_MAX_WIDTH = 420;
const SESSION_SEARCH_DEBOUNCE_MS = 250;

function clampSidebarWidth(value) {
  const viewportMax = Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, window.innerWidth * 0.46));
  return Math.round(Math.min(viewportMax, Math.max(SIDEBAR_MIN_WIDTH, Number(value) || 220)));
}

function applySidebarWidth(value, persist = true) {
  const width = clampSidebarWidth(value);
  appEl.style.setProperty("--sidebar-width", `${width}px`);
  sidebarResizer.setAttribute("aria-valuemin", String(SIDEBAR_MIN_WIDTH));
  sidebarResizer.setAttribute("aria-valuemax", String(clampSidebarWidth(SIDEBAR_MAX_WIDTH)));
  sidebarResizer.setAttribute("aria-valuenow", String(width));
  if (persist) localStorage.setItem(SIDEBAR_WIDTH_KEY, String(width));
}

function setSidebarCollapsed(collapsed, persist = true) {
  if (collapsed && sidebarEl.contains(document.activeElement)) sidebarToggle.focus();
  appEl.classList.toggle("is-sidebar-collapsed", collapsed);
  sidebarEl.inert = collapsed;
  sidebarResizer.tabIndex = narrowLayout.matches || collapsed ? -1 : 0;
  sidebarToggle.setAttribute("aria-expanded", String(!collapsed));
  renderSidebarAttention();
  if (persist && !narrowLayout.matches) localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(collapsed));
}

applySidebarWidth(localStorage.getItem(SIDEBAR_WIDTH_KEY), false);
window.addEventListener("resize", () => applySidebarWidth(localStorage.getItem(SIDEBAR_WIDTH_KEY), false));

// Work panel resizer: drag freely from a narrow strip all the way to full window width.
const sidePanelResizer = document.getElementById("side-panel-resizer");
const sidePanelExpandButton = document.getElementById("btn-side-panel-expand");
const SIDE_PANEL_WIDTH_KEY = "codepet.chat.sidePanelWidth";
const SIDE_PANEL_WIDE_RESERVE_PX = 240;
let sidePanelFullWidth = false;
let sidePanelRestoreWidth = null;

function clampSidePanelWidth(value) {
  const appWidth = Math.floor(appEl.getBoundingClientRect().width || window.innerWidth);
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return Math.min(appWidth, 340);
  return Math.round(Math.min(appWidth, Math.max(0, numeric)));
}

function updateSidePanelExpandButton() {
  if (!sidePanelExpandButton) return;
  sidePanelExpandButton.setAttribute("aria-pressed", String(sidePanelFullWidth));
  sidePanelExpandButton.setAttribute(
    "aria-label",
    sidePanelFullWidth ? uiText("작업 패널 원래 크기로 복원") : uiText("작업 패널 전체 너비로 펼치기")
  );
  sidePanelExpandButton.title = sidePanelFullWidth ? uiText("원래 크기로 복원") : uiText("전체 너비로 펼치기");
}

function setSidePanelFullWidth(full, persist = true) {
  const next = Boolean(full);
  if (next && !sidePanelFullWidth) {
    const current = parseFloat(appEl.style.getPropertyValue("--side-panel-width"));
    sidePanelRestoreWidth = Number.isFinite(current) ? current : sidePanel.getBoundingClientRect().width;
  }
  sidePanelFullWidth = next;
  appEl.classList.toggle("is-side-panel-full", next);
  sidePanel?.classList.toggle("is-full-width", next);
  if (next) {
    appEl.classList.remove("is-side-panel-wide");
    sidePanelResizer?.setAttribute("aria-valuenow", String(Math.round(appEl.getBoundingClientRect().width || 0)));
    if (persist) localStorage.setItem(SIDE_PANEL_WIDTH_KEY, "full");
  } else {
    const restored = sidePanelRestoreWidth;
    sidePanelRestoreWidth = null;
    applySidePanelWidth(restored ?? null, persist);
  }
  updateSidePanelExpandButton();
}

function applySidePanelWidth(value, persist = true) {
  if (value === "full") {
    setSidePanelFullWidth(true, persist);
    return;
  }
  sidePanelFullWidth = false;
  appEl.classList.remove("is-side-panel-full");
  sidePanel?.classList.remove("is-full-width");
  updateSidePanelExpandButton();
  if (value == null || value === "") {
    appEl.style.removeProperty("--side-panel-width");
    appEl.classList.remove("is-side-panel-wide");
    if (persist) localStorage.removeItem(SIDE_PANEL_WIDTH_KEY);
    return;
  }
  const appWidth = Math.floor(appEl.getBoundingClientRect().width || window.innerWidth);
  const width = clampSidePanelWidth(value);
  if (width >= appWidth) {
    sidePanelFullWidth = true;
    appEl.classList.add("is-side-panel-full");
    sidePanel?.classList.add("is-full-width");
    appEl.classList.remove("is-side-panel-wide");
    sidePanelResizer?.setAttribute("aria-valuenow", String(appWidth));
    if (persist) localStorage.setItem(SIDE_PANEL_WIDTH_KEY, "full");
    updateSidePanelExpandButton();
    return;
  }
  appEl.style.setProperty("--side-panel-width", `${width}px`);
  const needsWideSpace = width > appWidth - SIDE_PANEL_WIDE_RESERVE_PX;
  appEl.classList.toggle("is-side-panel-wide", needsWideSpace);
  sidePanelResizer?.setAttribute("aria-valuenow", String(width));
  if (persist) localStorage.setItem(SIDE_PANEL_WIDTH_KEY, String(width));
}

if (sidePanelResizer) {
  const saved = localStorage.getItem(SIDE_PANEL_WIDTH_KEY);
  const updateRange = () => {
    sidePanelResizer.setAttribute("aria-valuemin", "0");
    sidePanelResizer.setAttribute("aria-valuemax", String(Math.round(appEl.getBoundingClientRect().width)));
  };
  updateRange();
  if (saved === "full") {
    sidePanelFullWidth = true;
    updateSidePanelExpandButton();
  } else if (saved !== null && Number.isFinite(Number(saved))) {
    appEl.style.setProperty("--side-panel-width", `${Math.max(0, Number(saved))}px`);
  }
  const currentWidth = () => (
    sidePanelFullWidth
      ? Math.round(appEl.getBoundingClientRect().width || window.innerWidth || 900)
      : sidePanel.getBoundingClientRect().width
  );
  let dragWidth = null;
  let dragPointer = null;
  sidePanelResizer.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || dragPointer !== null) return;
    event.preventDefault();
    dragWidth = sidePanelFullWidth ? "full" : currentWidth();
    dragPointer = event.pointerId;
    sidePanelResizer.setPointerCapture(event.pointerId);
    appEl.classList.add("is-panel-resizing");
  });
  const finish = (event) => {
    if (dragPointer !== event.pointerId) return;
    if (sidePanelResizer.hasPointerCapture(event.pointerId)) sidePanelResizer.releasePointerCapture(event.pointerId);
    appEl.classList.remove("is-panel-resizing");
    if (!sidePanel.hidden) applySidePanelWidth(sidePanelFullWidth ? "full" : dragWidth);
    dragWidth = null;
    dragPointer = null;
  };
  window.addEventListener("pointermove", (event) => {
    if (dragPointer !== event.pointerId) return;
    if (event.buttons === 0 || sidePanel.hidden) { finish(event); return; }
    dragWidth = appEl.getBoundingClientRect().right - event.clientX;
    applySidePanelWidth(dragWidth, false);
  });
  window.addEventListener("pointerup", finish);
  window.addEventListener("pointercancel", finish);
  sidePanelResizer.addEventListener("dblclick", () => applySidePanelWidth(null));
  sidePanelResizer.addEventListener("keydown", (event) => {
    const step = event.shiftKey ? 64 : 16;
    if (event.key === "ArrowLeft") applySidePanelWidth(currentWidth() + step);
    else if (event.key === "ArrowRight") applySidePanelWidth(currentWidth() - step);
    else if (event.key === "Home") applySidePanelWidth(null);
    else if (event.key === "End") setSidePanelFullWidth(true);
    else return;
    event.preventDefault();
  });
  sidePanelExpandButton?.addEventListener("click", () => setSidePanelFullWidth(!sidePanelFullWidth));
  document.getElementById("btn-side-panel-close")?.addEventListener("click", () => {
    setSidePanelOpen(false);
    sidePanelButton?.focus();
  });
  // Keep a saved width valid when the window shrinks.
  window.addEventListener("resize", () => {
    updateRange();
    if (sidePanel && !sidePanel.hidden && !sidePanelFullWidth && appEl.style.getPropertyValue("--side-panel-width")) {
      applySidePanelWidth(currentWidth(), false);
    }
  });
}

function applySidebarLayout() {
  appEl.classList.toggle("is-narrow", narrowLayout.matches);
  setSidebarCollapsed(narrowLayout.matches || localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "true", false);
}
applySidebarLayout();
narrowLayout.addEventListener("change", applySidebarLayout);

sidebarToggle.addEventListener("click", () => {
  const opening = appEl.classList.contains("is-sidebar-collapsed");
  setSidebarCollapsed(!opening);
  if (opening && narrowLayout.matches) newSessionButton.focus();
});

sidebarEl.addEventListener("keydown", (event) => {
  if (narrowLayout.matches && event.key === "Escape" && !event.defaultPrevented) {
    setSidebarCollapsed(true, false);
  }
});

sidebarResizer.addEventListener("pointerdown", (event) => {
  if (narrowLayout.matches || appEl.classList.contains("is-sidebar-collapsed")) return;
  event.preventDefault();
  sidebarResizer.setPointerCapture(event.pointerId);
  appEl.classList.add("is-resizing");
});

sidebarResizer.addEventListener("pointermove", (event) => {
  if (!sidebarResizer.hasPointerCapture(event.pointerId)) return;
  applySidebarWidth(event.clientX - appEl.getBoundingClientRect().left, false);
});

function finishSidebarResize(event) {
  if (!sidebarResizer.hasPointerCapture(event.pointerId)) return;
  sidebarResizer.releasePointerCapture(event.pointerId);
  appEl.classList.remove("is-resizing");
  const width = parseFloat(getComputedStyle(appEl).getPropertyValue("--sidebar-width"));
  applySidebarWidth(width, true);
}
sidebarResizer.addEventListener("pointerup", finishSidebarResize);
sidebarResizer.addEventListener("pointercancel", finishSidebarResize);
sidebarResizer.addEventListener("keydown", (event) => {
  if (narrowLayout.matches) return;
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    sidebarToggle.focus();
    setSidebarCollapsed(true);
    return;
  }
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  event.preventDefault();
  if (appEl.classList.contains("is-sidebar-collapsed")) setSidebarCollapsed(false);
  const current = parseFloat(getComputedStyle(appEl).getPropertyValue("--sidebar-width"));
  applySidebarWidth(current + (event.key === "ArrowRight" ? 12 : -12));
});

window.addEventListener("resize", () => {
  const current = parseFloat(getComputedStyle(appEl).getPropertyValue("--sidebar-width"));
  applySidebarWidth(current, false);
});

const ENFORCEMENT_LABEL = {
  "chat-only": uiText("대화 전용"),
  "container-copy-approval": uiText("Docker 격리 복제본 · 승인 필요"),
  sandbox: uiText("샌드박스"),
  container: uiText("Docker 격리"),
  "tool-policy": uiText("도구 정책"),
  "prompt-only": uiText("프롬프트 안내만"),
  unavailable: uiText("미지원"),
};

const AGENT_AVATAR_BACKGROUNDS = Object.freeze({
  claude: "#f7d9c8",
  codex: "#d8f3ea",
  agy: "#dceaff",
  deepseek: "#dbeaff",
  exaone: "#f5dfec",
  nokryong: "#f1e5d9",
  pepper: "#d4f2e7",
  songyi: "#fff0cf",
});

const chatArtwork = globalThis.codepetChatArtwork;

function selectedCharacter(dataset) {
  const agent = agentById(dataset.artworkAgent);
  return agent ? agent.character : dataset.savedCharacter;
}

function updateMessageEmoticon(image) {
  const { emoticonProvider, emoticonFile } = image.dataset;
  const character = chatArtwork.characterFor(emoticonProvider, currentAppearance?.localCharacter, selectedCharacter(image.dataset));
  const folder = chatArtwork.emoticonFolder(character);
  const url = chatArtwork.emoticonUrl(folder, emoticonFile);
  if (url && image.getAttribute("src") !== url) image.src = url;
  return Boolean(url);
}

function makeMessageEmoticon(providerId, emoticon, message) {
  const image = document.createElement("img");
  image.className = "message-emoticon";
  image.dataset.emoticonProvider = providerId;
  image.dataset.artworkAgent = message.author;
  image.dataset.savedCharacter = message.agentMeta?.character || "";
  image.dataset.emoticonFile = emoticon.folder === "default" ? `${emoticon.key}.webp` : emoticon.file || "";
  image.alt = emoticon.key || uiText("이모티콘");
  image.title = emoticon.key || "";
  image.loading = "lazy";
  image.draggable = false;
  return updateMessageEmoticon(image) ? image : null;
}

function renderAgentMessageContent(bubble, message) {
  const providerId = message.agentMeta?.providerId || agentById(message.author)?.providerId || message.author;
  if (!Array.isArray(message.contentParts)) {
    renderRichText(bubble, message.text);
    return;
  }

  let rendered = false;
  let emoticonCount = 0;
  let emoticonRow = null;
  for (const part of message.contentParts.slice(0, 20)) {
    if (part?.type === "text" && part.text) {
      const segment = document.createElement("div");
      segment.className = "message-text-segment";
      renderRichText(segment, part.text);
      bubble.append(segment);
      rendered = true;
      emoticonRow = null;
      continue;
    }
    if (part?.type !== "emoticon" || emoticonCount >= 1) continue;
    const image = makeMessageEmoticon(providerId, part, message);
    if (!image) continue;
    if (!emoticonRow) {
      emoticonRow = document.createElement("div");
      emoticonRow.className = "message-emoticons";
      emoticonRow.setAttribute("aria-label", uiText("에이전트 이모티콘"));
      bubble.append(emoticonRow);
    }
    emoticonRow.append(image);
    emoticonCount += 1;
    rendered = true;
  }
  if (!rendered) renderRichText(bubble, message.text);
}

const { effortLabel } = globalThis.chatModelLabels;

function modelLabel(value) {
  return value === "default" ? uiText("CLI 설정") : value || uiText("모델 확인 불가");
}

let currentAppearance = null;
const colorSchemeMedia = typeof window.matchMedia === "function"
  ? window.matchMedia("(prefers-color-scheme: dark)")
  : null;
colorSchemeMedia?.addEventListener?.("change", () => {
  if (currentAppearance) applyAppearance(currentAppearance);
});

function applyAppearance(appearance) {
  const old = currentAppearance;
  currentAppearance = appearance || {};
  composerHint.querySelector("kbd").textContent = currentAppearance.sendKey === "ctrl-enter" ? "Ctrl+Enter" : "Enter";
  const root = document.documentElement;
  if (globalThis.codepetTheme?.applyThemeToDocument) {
    globalThis.codepetTheme.applyThemeToDocument(root, currentAppearance);
  } else {
    const fontFamily = currentAppearance.fontFamily;
    if (fontFamily) root.style.setProperty("--user-font", `"${fontFamily}"`);
    else root.style.removeProperty("--user-font");
    const size = Number(currentAppearance.fontSize);
    root.style.setProperty("--chat-font-size", `${size >= 10 && size <= 20 ? Math.round(size) : 12}px`);
  }
  root.classList.toggle("work-mode", Boolean(currentAppearance.workMode));
  const sprites = currentAppearance.chatPetSprites || {};
  const spritesChanged = JSON.stringify(sprites) !== JSON.stringify(chatPetSprites);
  const characterChanged = old?.localCharacter !== currentAppearance.localCharacter;
  if (spritesChanged) {
    chatPetSprites = sprites;
    petAvatarImages.clear();
  }
  if (spritesChanged || characterChanged) {
    const selector = spritesChanged ? "[data-pet-provider]" : '[data-pet-provider="local"]';
    for (const avatar of document.querySelectorAll(selector)) updateAgentAvatarPet(avatar);
  }
  if (characterChanged) {
    for (const image of messageList.querySelectorAll(".message-emoticon")) updateMessageEmoticon(image);
  }
  terminalView?.applyTheme?.(currentAppearance);
  if (characterChanged) syncAgentRoom();
  syncWidgetThemes();
}

function agentById(id) {
  return agents.find((agent) => agent.id === id) || null;
}

function agentMention(agent) {
  return agent?.mention || agent?.id || "";
}

function providerById(id) {
  return providers.find((provider) => provider.id === id) || null;
}

function doctorStatus(diagnostic) {
  if (diagnostic.provider === "local" && diagnostic.installed === true) {
    return { tone: "warning", label: uiText("접속 미확인"), detail: diagnostic.message };
  }
  if (diagnostic.generalProbe?.status === "failed") {
    return { tone: "error", label: uiText("일반 셸 시작 실패"), detail: diagnostic.generalProbe.message };
  }
  if (diagnostic.shellProbe?.status === "failed") {
    return diagnostic.shellProbe.separate
      ? { tone: "warning", label: uiText("별도 샌드박스 실패"), detail: diagnostic.shellProbe.message }
      : { tone: "error", label: uiText("셸 실행 실패"), detail: diagnostic.shellProbe.message };
  }
  if (diagnostic.shellProbe?.status === "ready" && diagnostic.loggedIn === true && !diagnostic.errorCode) {
    return { tone: "ready", label: diagnostic.shellProbe.separate ? uiText("별도 샌드박스 확인됨") : uiText("셸 실행 확인됨"), detail: diagnostic.shellProbe.message };
  }
  if (diagnostic.errorCode === "model-catalog-unavailable") {
    return { tone: "error", label: uiText("모델 조회 실패"), detail: diagnostic.message };
  }
  if (diagnostic.installed !== true) {
    return {
      tone: "error",
      label: diagnostic.errorCode === "gui-only" ? uiText("CLI 필요") : diagnostic.installed === null ? uiText("실행 오류") : uiText("설치 필요"),
      detail: diagnostic.message || uiText("CLI를 사용할 수 없습니다."),
    };
  }
  if (diagnostic.loggedIn === false) {
    return { tone: "error", label: uiText("로그인 필요"), detail: diagnostic.message || uiText("로그인이 필요합니다.") };
  }
  if (diagnostic.loggedIn === null) {
    return { tone: "warning", label: uiText("CLI 확인됨"), detail: diagnostic.message || uiText("로그인 상태는 자동 확인할 수 없습니다.") };
  }
  return { tone: "ready", label: uiText("준비됨"), detail: diagnostic.version || uiText("CLI와 로그인을 확인했습니다.") };
}

function renderDoctor() {
  doctorList.textContent = "";
  const readyCount = diagnostics.filter((diagnostic) => doctorStatus(diagnostic).tone === "ready").length;
  const attentionCount = diagnostics.length - readyCount;
  doctorSummary.textContent = attentionCount > 0
    ? uiText`${readyCount}개 준비됨 · ${attentionCount}개 확인이 필요해요.`
    : uiText`${readyCount}개 에이전트가 모두 준비됐어요.`;

  for (const diagnostic of diagnostics) {
    const status = doctorStatus(diagnostic);
    const item = document.createElement("article");
    item.className = `doctor-item is-${status.tone}`;

    const marker = document.createElement("span");
    marker.className = "doctor-marker";
    marker.setAttribute("aria-hidden", "true");

    const body = document.createElement("div");
    body.className = "doctor-item-body";
    const title = document.createElement("div");
    title.className = "doctor-item-title";
    const name = document.createElement("strong");
    name.textContent = diagnostic.accountLabel ? `${diagnostic.name} · ${diagnostic.accountLabel}` : diagnostic.name;
    const badge = document.createElement("span");
    badge.className = "doctor-badge";
    badge.textContent = status.label;
    title.append(name, badge);
    const detail = document.createElement("p");
    detail.textContent = status.detail;
    body.append(title, detail);
    if (diagnostic.shellProbe) {
      const scope = document.createElement("p");
      const permissions = { chat: uiText("대화"), "workspace-read": uiText("작업 폴더 읽기"), "workspace-write": uiText("작업 폴더 쓰기") };
      const permission = permissions[diagnostic.permissionMode] || uiText("현재 권한");
      scope.textContent = diagnostic.shellProbe.message === status.detail ? permission : `${permission} · ${diagnostic.shellProbe.message}`;
      body.append(scope);
    }
    if (diagnostic.generalProbe) {
      const general = document.createElement("p");
      general.textContent = uiText`일반 셸 · ${diagnostic.generalProbe.message}`;
      body.append(general);
    }

    const actions = document.createElement("div");
    actions.className = "doctor-item-actions";
    if (diagnostic.installed !== true && diagnostic.installUrl) {
      const install = document.createElement("button");
      install.className = "button button-small";
      install.type = "button";
      install.textContent = uiText("설치 안내");
      install.addEventListener("click", () => call(window.chatApi.openExternal(diagnostic.installUrl)));
      actions.append(install);
    } else if (diagnostic.loggedIn === false && diagnostic.loginCommand) {
      const login = document.createElement("button");
      login.className = "button button-small";
      login.type = "button";
      login.textContent = uiText("로그인 명령 복사");
      login.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(diagnostic.loginCommand);
          flashNotice(uiText`${diagnostic.loginCommand} 명령을 복사했습니다.`, false);
        } catch {
          flashNotice(uiText`터미널에서 ${diagnostic.loginCommand} 명령을 실행해 주세요.`);
        }
      });
      actions.append(login);
    }
    for (const check of ["general", "sandbox"]) {
      const field = check === "general" ? "generalProbe" : "shellProbe";
      if (!diagnostic[field]?.supported) continue;
      const probe = document.createElement("button");
      probe.className = "button button-small";
      probe.type = "button";
      probe.textContent = check === "general" ? uiText("일반 셸 확인")
        : diagnostic.shellProbe.separate ? uiText("샌드박스 확인") : uiText("셸 실행 확인");
      probe.addEventListener("click", async () => {
        const sessionId = activeSessionId;
        probe.disabled = true;
        probe.textContent = uiText("확인 중…");
        const result = await call(window.chatApi.diagnosticProbe(sessionId, diagnostic.agentId, check));
        if (sessionId !== activeSessionId || !diagnostics.includes(diagnostic)) return;
        if (result?.[field]) diagnostic[field] = { ...diagnostic[field], ...result[field] };
        renderDoctor();
      });
      actions.append(probe);
    }
    item.append(marker, body, actions);
    doctorList.append(item);
  }
}

let doctorTrigger = null;
function openDoctor({ firstRun = false } = {}) {
  if (firstRun && window.workspacePages?.isOpen()) return;
  if (doctorBackdrop.hidden) {
    const focused = document.activeElement;
    doctorTrigger = focused?.shadowRoot?.activeElement || focused;
  }
  renderDoctor();
  doctorBackdrop.hidden = false;
  if (firstRun) doctorBackdrop.dataset.firstRun = "true";
  doctorDone.focus();
}

function closeDoctor() {
  doctorBackdrop.hidden = true;
  delete doctorBackdrop.dataset.firstRun;
  localStorage.setItem(DOCTOR_SEEN_KEY, "true");
  doctorTrigger?.focus();
  doctorTrigger = null;
}

async function extractPetAvatar({ url, spriteVersionNumber }) {
  const sprite = new Image();
  sprite.src = url;
  await sprite.decode();
  const { naturalWidth: width, naturalHeight: height } = sprite;
  const { SPRITE_COLS, detectSpriteRows } = CodePetSpriteLayout;
  const rows = detectSpriteRows({ width, height, spriteVersionNumber });
  if (!width || !height || width % SPRITE_COLS || height % rows) return null;

  const canvas = document.createElement("canvas");
  canvas.width = 96;
  canvas.height = 104;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(sprite, 0, 0, width / SPRITE_COLS, height / rows, 0, 0, canvas.width, canvas.height);
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return data.some((value, index) => index % 4 === 3 && value > 0) ? canvas.toDataURL() : null;
}

function setAgentAvatarImage(avatar, src) {
  avatar.replaceChildren();
  if (src) {
    const image = document.createElement("img");
    image.src = src;
    image.alt = uiText`${avatar.dataset.profileName} 프로필`;
    image.draggable = false;
    avatar.append(image);
  } else {
    avatar.textContent = avatar.dataset.initial;
  }
}

function updateAgentAvatarPet(avatar) {
  const providerId = avatar.dataset.petProvider;
  const selected = selectedCharacter(avatar.dataset);
  const character = chatArtwork.characterFor(providerId, currentAppearance?.localCharacter, selected);
  avatar.dataset.activeCharacter = selected || "";
  const artwork = chatArtwork.avatarArtwork(character);
  const background = Object.hasOwn(AGENT_AVATAR_BACKGROUNDS, character) ? AGENT_AVATAR_BACKGROUNDS[character] : null;
  avatar.style.setProperty("--agent-bg", background || avatar.style.getPropertyValue("--agent-color"));
  avatar.classList.remove("has-pet-avatar");
  setAgentAvatarImage(avatar, artwork?.src);
  const sprite = selected ? null : chatPetSprites[providerId];
  if (!sprite?.url) return;
  if (!petAvatarImages.has(sprite.url)) {
    petAvatarImages.set(sprite.url, extractPetAvatar(sprite).catch(() => null));
  }
  petAvatarImages.get(sprite.url).then((src) => {
    if (!src || avatar.dataset.activeCharacter || avatar.dataset.petProvider !== providerId || chatPetSprites[providerId] !== sprite) return;
    avatar.classList.add("has-pet-avatar");
    setAgentAvatarImage(avatar, src);
  });
}

function makeAgentAvatar(agent, className = "avatar") {
  const avatar = document.createElement("span");
  avatar.className = className;
  avatar.dataset.petProvider = agent.providerId || agent.id;
  avatar.dataset.artworkAgent = agent.id;
  avatar.dataset.savedCharacter = agent.character || "";
  avatar.dataset.profileName = agent.name || agent.id || "?";
  avatar.dataset.initial = avatar.dataset.profileName.slice(0, 1).toUpperCase();
  avatar.style.setProperty("--agent-color", agent.color || "#52525b");
  updateAgentAvatarPet(avatar);
  return avatar;
}

function makeStatusAgentAvatar(agent) {
  const avatar = makeAgentAvatar(agent, "agent-avatar status-avatar");
  avatar.setAttribute("aria-hidden", "true");
  return avatar;
}

function flashNotice(text, isError = true) {
  storeWarning.textContent = text;
  storeWarning.classList.toggle("is-error", isError);
  storeWarning.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    storeWarning.hidden = true;
  }, 5000);
}

async function call(promise, { preserveFolderState = true } = {}) {
  // 선택 응답을 기다리는 동안 바뀐 폴더 접기 상태를 이전 값으로 덮어쓰지 않습니다.
  const folderRevision = folderCollapseRevision;
  try {
    const result = await promise;
    if (preserveFolderState && result?.projects) result.projects = mergeFolderChangesSince(result.projects, folderRevision);
    if (result && result.ok === false) {
      if (result.error) flashNotice(result.error);
      return null;
    }
    return result;
  } catch (error) {
    flashNotice(error?.message || String(error));
    return null;
  }
}

// --- 세션 사이드바 ---
function normalizeSessionSearchQuery(value) {
  return String(value || "").replace(/\s+/gu, " ").trim();
}

function formatRelativeTime(ts) {
  if (!ts) return "";
  const diff = Date.now() - ts;
  if (diff < 60_000) return uiText("방금");
  if (diff < 3_600_000) return uiText`${Math.floor(diff / 60_000)}분 전`;
  if (diff < 86_400_000) return uiText`${Math.floor(diff / 3_600_000)}시간 전`;
  return new Date(ts).toLocaleDateString(globalThis.codepetI18n.locale);
}

function baseName(dirPath) {
  const parts = String(dirPath || "").split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || dirPath || "";
}

function appendHighlightedText(container, value, query) {
  const text = String(value || "");
  const needle = normalizeSessionSearchQuery(query);
  if (!needle) {
    container.textContent = text;
    return;
  }

  const foldedText = text.toLowerCase();
  const foldedNeedle = needle.toLowerCase();
  let cursor = 0;
  let matchIndex = foldedText.indexOf(foldedNeedle);
  while (matchIndex >= 0) {
    if (matchIndex > cursor) {
      container.append(document.createTextNode(text.slice(cursor, matchIndex)));
    }
    const mark = document.createElement("mark");
    mark.textContent = text.slice(matchIndex, matchIndex + needle.length);
    container.append(mark);
    cursor = matchIndex + needle.length;
    matchIndex = foldedText.indexOf(foldedNeedle, cursor);
  }
  if (cursor < text.length) container.append(document.createTextNode(text.slice(cursor)));
}

function renderSessionSearchState(text) {
  const item = document.createElement("li");
  item.className = "session-search-state";
  item.textContent = text;
  sessionListEl.append(item);
}

function renderSessionSearchResults() {
  sessionListEl.setAttribute("aria-label", uiText("스레드 검색 결과"));
  sessionListEl.setAttribute("aria-busy", String(sessionSearchLoading));
  if (sessionSearchLoading) {
    renderSessionSearchState(uiText("검색 중…"));
    return;
  }
  if (sessionSearchFailed) {
    renderSessionSearchState(uiText("검색하지 못했습니다."));
    return;
  }
  if (sessionSearchResults.length === 0) {
    renderSessionSearchState(uiText("일치하는 메시지가 없습니다."));
    return;
  }

  for (const result of sessionSearchResults) {
    const item = document.createElement("li");
    item.className = "session-search-result";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "session-search-result-button";
    button.addEventListener("click", () => selectSession(result.sessionId));

    const titleLine = document.createElement("span");
    titleLine.className = "session-search-result-title";
    const title = document.createElement("strong");
    title.textContent = result.title || uiText("스레드");
    const time = document.createElement("span");
    time.textContent = formatRelativeTime(result.ts);
    titleLine.append(title, time);

    const snippet = document.createElement("span");
    snippet.className = "session-search-result-snippet";
    appendHighlightedText(snippet, result.snippet, sessionSearchQuery);
    button.append(titleLine, snippet);
    item.append(button);
    sessionListEl.append(item);
  }
}

function renderSidebarAttention() {
  const collapsed = appEl.classList.contains("is-sidebar-collapsed");
  const count = sessions.filter(entry => sessionRowState(entry)?.key && entry.status !== "interrupted").length;
  if (count) sidebarToggle.dataset.attentionCount = String(Math.min(count, 99));
  else delete sidebarToggle.dataset.attentionCount;
  const label = collapsed ? uiText("스레드 사이드바 펼치기") : uiText("스레드 사이드바 접기");
  const summary = count ? uiText`작업 상태가 있는 스레드 ${count}개` : "";
  sidebarToggle.title = [label, summary].filter(Boolean).join(" · ");
  sidebarToggle.setAttribute("aria-label", sidebarToggle.title);
}

function renderSessions() {
  renderSidebarAttention();
  // Session activity may arrive during an active drag. Keep the rows alive until it ends.
  if (sidebarDrag?.active) {
    sidebarRenderPending = true;
    return;
  }
  sidebarRenderPending = false;
  sessionListEl.textContent = "";
  if (sessionSearchQuery) {
    renderSessionSearchResults();
    return;
  }
  sessionListEl.setAttribute("aria-label", uiText("스레드 목록"));
  sessionListEl.removeAttribute("aria-busy");
  const { STANDALONE, orderEntries, threadGroup } = sidebarOrdering;
  const projectById = new Map(projects.map((project) => [project.id, project]));
  const threadsByGroup = new Map([[STANDALONE, []], ...projects.map(({ id }) => [id, []])]);
  const archivedByProject = new Map([[STANDALONE, []], ...projects.map(({ id }) => [id, []])]);
  const archivedByFolder = new Map();
  const pinnedIds = new Set(sidebarLayout.pinned);
  const pinnedThreads = [];
  const runningProjects = new Set();
  for (const entry of sessions) {
    if (entry.status === "running" && entry.projectId) runningProjects.add(entry.projectId);
    if (entry.archived) {
      const project = projectById.get(entry.projectId);
      const hasFolder = Boolean(project && entry.folderId && (project.folders || []).some((folder) => folder.id === entry.folderId));
      if (hasFolder) {
        const folderKey = `${project.id}:${entry.folderId}`;
        if (!archivedByFolder.has(folderKey)) archivedByFolder.set(folderKey, []);
        archivedByFolder.get(folderKey).push(entry);
      } else {
        archivedByProject.get(project ? project.id : STANDALONE).push(entry);
      }
    } else if (pinnedIds.has(entry.id)) {
      pinnedThreads.push(entry);
    } else {
      const project = projectById.get(entry.projectId);
      // Old hosts and stale snapshots can omit the folder catalog.
      const group = project && entry.folderId && !project.folders?.some(folder => folder.id === entry.folderId)
        ? project.id : threadGroup(entry, projectById);
      if (!threadsByGroup.has(group)) threadsByGroup.set(group, []);
      threadsByGroup.get(group).push(entry);
    }
  }
  const fragment = document.createDocumentFragment();
  if (pinnedThreads.length) {
    fragment.append(makeSidebarSection(uiText("고정한 대화")));
    for (const entry of orderEntries(pinnedThreads, sidebarLayout.pinned)) {
      fragment.append(makeSessionItem(entry, "pinned", projectById.get(entry.projectId)));
    }
  }
  fragment.append(makeSidebarSection(uiText("프로젝트")));
  for (const project of orderEntries(projects, sidebarLayout.projects)) {
    const ordered = (group) => orderEntries(threadsByGroup.get(group) || [], sidebarLayout.threads[group]);
    const folders = (project.folders || []).map((folder) => ({ folder, group: `${project.id}:${folder.id}` }));
    fragment.append(makeProjectGroup(project, {
      running: runningProjects.has(project.id),
      root: ordered(project.id),
      folders: folders.map(({ folder, group }) => ({
        folder,
        group,
        threads: ordered(group),
        archived: archivedByFolder.get(group) || [],
      })),
      archived: archivedByProject.get(project.id),
    }));
  }
  fragment.append(makeSidebarSection(uiText("채팅")));
  for (const entry of orderEntries(threadsByGroup.get(STANDALONE), sidebarLayout.threads[STANDALONE])) {
    fragment.append(makeSessionItem(entry, STANDALONE));
  }
  const standaloneArchive = makeArchiveSection(STANDALONE, archivedByProject.get(STANDALONE));
  if (standaloneArchive) fragment.append(standaloneArchive);
  sessionListEl.append(fragment);
}

async function updateSidebar(action) {
  const result = await call(window.chatApi.updateSidebar(action));
  if (!result?.sidebarLayout) return;
  sidebarLayout = result.sidebarLayout;
  renderSessions();
}

function animateSidebarRows(selector, previousRects) {
  const moves = Array.from(sessionListEl.querySelectorAll(selector), (row) => {
    const before = previousRects.get(row.dataset.sidebarOrderId);
    const after = row.getBoundingClientRect();
    return { row, x: before?.left - after.left, y: before?.top - after.top };
  });
  for (const { row, x, y } of moves) {
    if (!(Math.hypot(x, y) >= 1)) continue;
    row.animate([{ transform: `translate(${x}px, ${y}px)` }, { transform: "none" }],
      { id: "sidebar-reorder", duration: 180, easing: "cubic-bezier(0.2, 0.7, 0.3, 1)" });
  }
}

function startSidebarPreview(drag) {
  for (const animation of sessionListEl.getAnimations({ subtree: true })) {
    if (animation.id === "sidebar-reorder") animation.cancel();
  }
  const bounds = sessionListEl.getBoundingClientRect();
  const top = bounds.top - sessionListEl.scrollTop;
  drag.slots = Array.from(sessionListEl.querySelectorAll(drag.selector), (row) => {
    const rect = row.getBoundingClientRect();
    const anchor = row.querySelector(".project-head") || row;
    const anchorRect = anchor === row ? rect : anchor.getBoundingClientRect();
    return {
      row,
      id: row.dataset.sidebarOrderId,
      top: rect.top - top,
      height: rect.height,
      midpoint: anchorRect.top - top + anchorRect.height / 2,
    };
  });
  drag.sourceIndex = drag.slots.findIndex(({ row }) => row === drag.row);
  if (drag.sourceIndex < 0) return false;
  drag.siblings = drag.slots.filter(({ row }) => row !== drag.row);
  const source = drag.slots[drag.sourceIndex];
  const neighbor = drag.slots[drag.sourceIndex + 1];
  const previous = drag.slots[drag.sourceIndex - 1];
  drag.extent = neighbor ? neighbor.top - source.top
    : source.height + (previous ? source.top - previous.top - previous.height : 0);

  const rect = drag.handleRow.getBoundingClientRect();
  drag.grabX = drag.startX - rect.left;
  drag.grabY = drag.startY - rect.top;
  const preview = document.createElement("div");
  preview.className = "sidebar-drag-preview";
  preview.inert = true;
  preview.setAttribute("aria-hidden", "true");
  preview.style.width = `${rect.width}px`;
  const content = drag.handleRow.cloneNode(true);
  content.removeAttribute("data-sidebar-order-group");
  content.removeAttribute("data-sidebar-order-id");
  preview.append(content);
  document.body.append(preview);
  drag.preview = preview;
  drag.row.classList.add("is-sidebar-dragging");
  for (const { row } of drag.slots) {
    row.classList.add("sidebar-preview-row");
    if (drag.animate) row.classList.add("sidebar-preview-moving");
  }
  document.body.classList.add("is-sidebar-reordering");
  return true;
}

function finishSidebarDrag() {
  const drag = sidebarDrag;
  if (!drag) return;
  drag.events.abort();
  if (drag.frame) cancelAnimationFrame(drag.frame);
  sidebarDrag = null;
  // A click still needs its original target after pointerup.
  if (!drag.preview) return;
  const previousRects = drag.animate && new Map(drag.slots.map(({ row, id }) => [id,
    (row === drag.row ? drag.preview : row).getBoundingClientRect()]));
  drag.preview.remove();
  for (const { row } of drag.slots) {
    row.classList.remove("sidebar-preview-row", "sidebar-preview-moving", "is-sidebar-dragging");
    row.style.removeProperty("--sidebar-preview-offset");
  }
  document.body.classList.remove("is-sidebar-reordering");
  if (sidebarRenderPending) renderSessions();
  if (previousRects) animateSidebarRows(drag.selector, previousRects);
}

function renderSidebarPreview(drag, bounds) {
  const { slots, sourceIndex, siblings, extent } = drag;
  const y = drag.y - bounds.top + sessionListEl.scrollTop;
  const last = slots.at(-1);
  const inside = !storeReadOnly && drag.x >= bounds.left && drag.x <= bounds.right
    && drag.y >= bounds.top && drag.y <= bounds.bottom && y >= slots[0].top && y <= last.top + last.height;
  let index = sourceIndex;
  if (inside && siblings.length) {
    index = siblings.findIndex(({ midpoint }) => y < midpoint);
    if (index < 0) index = siblings.length;
  }
  const offset = index < sourceIndex ? slots[index].top - slots[sourceIndex].top
    : index > sourceIndex ? slots[index].top + slots[index].height - slots[sourceIndex].top - slots[sourceIndex].height : 0;
  if (drag.index !== index) {
    slots.forEach(({ row }, position) => {
      const shift = position === sourceIndex ? offset
        : index < sourceIndex && position >= index && position < sourceIndex ? extent
        : index > sourceIndex && position > sourceIndex && position <= index ? -extent : 0;
      row.style.setProperty("--sidebar-preview-offset", `${shift}px`);
    });
    drag.index = index;
  }
  drag.placement = index === sourceIndex ? null
    : { targetId: (siblings[index] || siblings.at(-1)).id, before: index < siblings.length };
  drag.preview.classList.toggle("is-outside-group", !inside);
  drag.preview.style.transform = `translate3d(${drag.x - drag.grabX}px, ${drag.y - drag.grabY}px, 0)`;
}

function updateSidebarDrop(scroll = true) {
  const drag = sidebarDrag;
  if (drag.frame) cancelAnimationFrame(drag.frame);
  drag.frame = 0;
  const bounds = sessionListEl.getBoundingClientRect();
  const inside = drag.x >= bounds.left && drag.x <= bounds.right && drag.y >= bounds.top && drag.y <= bounds.bottom;
  if (scroll && inside) {
    const direction = drag.y < bounds.top + 24 ? -1 : drag.y > bounds.bottom - 24 ? 1 : 0;
    const previous = sessionListEl.scrollTop;
    sessionListEl.scrollTop += direction * 8;
    if (sessionListEl.scrollTop !== previous) drag.frame = requestAnimationFrame(() => updateSidebarDrop());
  }
  renderSidebarPreview(drag, bounds);
}

function suppressSidebarDragClick() {
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  window.addEventListener("click", (click) => {
    if (click.detail === 0) return;
    click.preventDefault();
    click.stopImmediatePropagation();
    controller.abort();
  }, options);
  window.addEventListener("pointerdown", () => controller.abort(), options);
}

function bindSidebarReorder(row, target, type, group, id) {
  row.dataset.sidebarOrderGroup = group;
  row.dataset.sidebarOrderId = id;
  target.setAttribute("data-sidebar-drag-zone", "");
  target.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || event.pointerType === "touch" || sidebarDrag || storeReadOnly) return;
    if (event.target?.closest?.("button, input, textarea, select, a, .project-actions, .session-actions, [contenteditable]")) return;
    const events = new AbortController();
    const options = { signal: events.signal };
    const motion = document.documentElement.dataset.reducedMotion;
    const animate = motion !== "on" && (motion === "off" || !window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    sidebarDrag = { row, handleRow: target, selector: `[data-sidebar-order-group="${CSS.escape(group)}"]`,
      pointerId: event.pointerId, events, animate, startX: event.clientX, startY: event.clientY };
    window.addEventListener("pointermove", (move) => {
      if (sidebarDrag.pointerId !== move.pointerId) return;
      if (!(move.buttons & 1)) return finishSidebarDrag();
      const drag = sidebarDrag;
      if (!drag.active) {
        const vertical = Math.abs(move.clientY - drag.startY);
        const horizontal = Math.abs(move.clientX - drag.startX);
        if (vertical < 12 || vertical < horizontal) return;
        if (!startSidebarPreview(drag)) return finishSidebarDrag();
        drag.active = true;
        suppressSidebarDragClick();
      }
      move.preventDefault();
      drag.x = move.clientX;
      drag.y = move.clientY;
      updateSidebarDrop();
    }, options);
    window.addEventListener("pointerup", (up) => {
      if (sidebarDrag.pointerId !== up.pointerId || up.button !== 0) return;
      const drag = sidebarDrag;
      if (drag.active) {
        drag.x = up.clientX;
        drag.y = up.clientY;
        updateSidebarDrop(false);
      }
      drag.events.abort();
      if (drag.placement) void updateSidebar({ type, id, ...drag.placement }).finally(finishSidebarDrag);
      else finishSidebarDrag();
    }, options);
    window.addEventListener("pointercancel", (cancel) => {
      if (sidebarDrag.pointerId === cancel.pointerId) finishSidebarDrag();
    }, options);
    window.addEventListener("blur", finishSidebarDrag, options);
    window.addEventListener("keydown", (key) => {
      if (key.key !== "Escape" || !sidebarDrag?.active) return;
      key.preventDefault();
      key.stopImmediatePropagation();
      finishSidebarDrag();
    }, { ...options, capture: true });
    sessionListEl.addEventListener("scroll", () => {
      if (sidebarDrag?.preview) renderSidebarPreview(sidebarDrag, sessionListEl.getBoundingClientRect());
    }, options);
  });
}

function makeSidebarSection(title) {
  const item = document.createElement("li");
  item.className = "sidebar-section";
  const label = document.createElement("span");
  label.className = "sidebar-section-title";
  label.textContent = title;
  item.append(label);
  return item;
}

// 폴더 접기 저장을 순서대로 처리하고 응답이 올 때까지 화면의 최신 선택을 유지합니다.
function canOrganizeFolders() {
  return !storeReadOnly && !window.chatApi?.pcTarget?.unsupported?.includes("foldersCreate");
}

let folderCollapseQueue = Promise.resolve();
const pendingFolderCollapses = new Map();
let folderCollapseRevision = 0;
const recentFolderCollapses = new Map();

function mergeFolderChangesSince(entries, revision) {
  return entries.map(project => ({ ...project, folders: (project.folders || []).map(folder => {
    const change = recentFolderCollapses.get(`${project.id}:${folder.id}`);
    return change && change.revision > revision ? { ...folder, collapsed: change.collapsed } : folder;
  }) }));
}

function mergePendingFolderCollapses(entries) {
  return entries.map(project => ({ ...project, folders: (project.folders || []).map(folder => {
    const pending = pendingFolderCollapses.get(`${project.id}:${folder.id}`);
    return pending ? { ...folder, collapsed: pending.collapsed } : folder;
  }) }));
}

function persistFolderCollapsed(projectId, folderId, collapsed) {
  if (!canOrganizeFolders()) return Promise.resolve(null);
  const key = `${projectId}:${folderId}`;
  const existing = pendingFolderCollapses.get(key);
  const saved = projects.find(project => project.id === projectId)?.folders?.find(folder => folder.id === folderId);
  const intent = { collapsed, baseline: existing ? existing.baseline : saved?.collapsed === true };
  pendingFolderCollapses.set(key, intent);
  recentFolderCollapses.set(key, { collapsed, revision: ++folderCollapseRevision });
  projects = mergePendingFolderCollapses(projects);
  renderSessions();
  const write = async () => {
    const result = await call(window.chatApi.foldersSetCollapsed(projectId, folderId, collapsed), { preserveFolderState: false });
    const pending = pendingFolderCollapses.get(key);
    const confirmed = result?.projects?.find(project => project.id === projectId)?.folders?.find(folder => folder.id === folderId);
    if (pending && confirmed) pending.baseline = confirmed.collapsed === true;
    if (pending === intent) pendingFolderCollapses.delete(key);
    if (result) applyProjectState(result);
    else {
      if (pending === intent) recentFolderCollapses.set(key, { collapsed: intent.baseline, revision: ++folderCollapseRevision });
      if (pending === intent) projects = projects.map(project => project.id !== projectId ? project : {
        ...project, folders: (project.folders || []).map(folder => folder.id !== folderId ? folder : { ...folder, collapsed: intent.baseline }),
      });
      renderSessions();
    }
  };
  folderCollapseQueue = folderCollapseQueue.then(write, write);
  return folderCollapseQueue;
}

const ARCHIVE_OPEN_KEY = "codepet.chat.archiveOpen";

function archiveOpenGroups() {
  try {
    const saved = JSON.parse(localStorage.getItem(ARCHIVE_OPEN_KEY) || "[]");
    return new Set(Array.isArray(saved) ? saved : []);
  } catch {
    return new Set();
  }
}

function setArchiveOpen(group, open) {
  try {
    const groups = archiveOpenGroups();
    if (open) groups.add(group);
    else groups.delete(group);
    localStorage.setItem(ARCHIVE_OPEN_KEY, JSON.stringify([...groups]));
  } catch {}
}

// 보관한 스레드는 기본으로 접혀 있는 '보관됨' 영역에서만 보입니다.
function makeArchiveSection(group, threads) {
  if (!threads.length) return null;
  const item = document.createElement("li");
  item.className = "archive-group";
  const hasActive = threads.some((entry) => entry.id === activeSessionId);
  let open = hasActive || archiveOpenGroups().has(group);
  const head = document.createElement("button");
  head.type = "button";
  head.className = "archive-head";
  const label = document.createElement("span");
  label.className = "archive-label";
  label.textContent = uiText`보관됨 ${threads.length}`;
  const list = document.createElement("ul");
  list.className = "archive-threads";
  const sync = () => {
    head.setAttribute("aria-expanded", String(open));
    head.replaceChildren(Object.assign(document.createElement("span"), { className: "archive-caret", textContent: open ? "▾" : "▸" }), label);
    list.hidden = !open;
    list.replaceChildren();
    if (open) for (const entry of threads) list.append(makeSessionItem(entry, `archived:${group}`, null, true));
  };
  head.addEventListener("click", () => {
    open = !open;
    setArchiveOpen(group, open);
    sync();
  });
  sync();
  item.append(head, list);
  return item;
}

function makeFolderGroup(project, { folder, group, threads, archived = [] }) {
  const item = document.createElement("li");
  item.className = "project-folder";
  item.classList.toggle("is-active", [...threads, ...archived].some((entry) => entry.id === activeSessionId));
  const head = document.createElement("div");
  head.className = "folder-head";
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "project-toggle folder-toggle";
  toggle.disabled = !canOrganizeFolders();
  toggle.setAttribute("aria-label", folder.name);
  const name = document.createElement("span");
  name.className = "project-name folder-name";
  name.textContent = `📁 ${folder.name}`;
  name.title = folder.name;
  name.addEventListener("click", () => toggle.click());
  const count = document.createElement("span");
  count.className = "folder-count";
  count.textContent = String(threads.length);
  const list = document.createElement("ul");
  list.className = "project-threads folder-threads";
  const setCollapsed = (collapsed) => {
    item.classList.toggle("is-collapsed", collapsed);
    toggle.setAttribute("aria-expanded", String(!collapsed));
    toggle.textContent = collapsed ? "▸" : "▾";
    list.hidden = collapsed;
    list.replaceChildren();
    if (!collapsed) {
      for (const entry of threads) list.append(makeSessionItem(entry, group));
      const archive = makeArchiveSection(group, archived);
      if (archive) list.append(archive);
    }
  };
  // A disabled disclosure must not hide threads that only the host can expand.
  setCollapsed(canOrganizeFolders() && folder.collapsed === true);
  toggle.addEventListener("click", () => {
    const current = projects.find(entry => entry.id === project.id)?.folders?.find(entry => entry.id === folder.id);
    if (canOrganizeFolders() && current) void persistFolderCollapsed(project.id, folder.id, current.collapsed !== true);
  });
  const newThread = document.createElement("button");
  newThread.type = "button";
  newThread.className = "project-new-thread";
  newThread.textContent = "+";
  newThread.title = uiText`${folder.name} 폴더에 새 스레드`;
  newThread.setAttribute("aria-label", newThread.title);
  newThread.disabled = !canOrganizeFolders();
  newThread.addEventListener("click", () => createThread(project.id, newThread, false, folder.id));
  const menu = document.createElement("button");
  menu.type = "button";
  menu.className = "project-action";
  menu.textContent = "⋯";
  menu.title = uiText`${folder.name} 폴더 관리`;
  menu.setAttribute("aria-label", menu.title);
  menu.disabled = !canOrganizeFolders();
  menu.addEventListener("click", () => openFolderMenu(menu, project, folder));
  const actions = document.createElement("span");
  actions.className = "project-actions";
  actions.append(newThread, menu);
  head.append(toggle, name, count, actions);
  item.append(head, list);
  return item;
}

function openFolderMenu(anchor, project, folder) {
  if (!canOrganizeFolders()) return;
  let input;
  openPopover(anchor, (root) => {
    root.classList.add("project-popover");
    const head = document.createElement("div");
    head.className = "popover-head";
    const heading = document.createElement("strong");
    heading.textContent = uiText("폴더 관리");
    head.append(heading);
    const form = document.createElement("form");
    form.className = "project-menu-form";
    input = document.createElement("input");
    input.type = "text";
    input.maxLength = 80;
    input.required = true;
    input.value = folder.name;
    const nameField = makeField(uiText("폴더 이름"), input);
    nameField.classList.add("is-stacked");
    const save = document.createElement("button");
    save.type = "submit";
    save.className = "button button-primary popover-submit";
    save.textContent = uiText("이름 저장");
    form.append(nameField, save);
    form.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && event.isComposing) event.preventDefault();
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      save.disabled = true;
      const result = await call(window.chatApi.foldersRename(project.id, folder.id, input.value));
      save.disabled = false;
      if (!result) return;
      if (popover.contains(form)) closePopover();
      applyProjectState(result);
    });
    const divider = document.createElement("hr");
    divider.className = "popover-divider";
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "button button-danger popover-submit";
    remove.textContent = uiText("폴더 삭제");
    remove.addEventListener("click", async () => {
      if (!(await globalThis.codepetDialog.confirm(uiText`‘${folder.name}’ 폴더를 삭제할까요? 안에 있던 스레드는 프로젝트 루트로 이동합니다.`,
        { confirmLabel: uiText("삭제"), danger: true }))) return;
      remove.disabled = true;
      const result = await call(window.chatApi.foldersDelete(project.id, folder.id));
      remove.disabled = false;
      if (!result) return;
      if (popover.contains(form)) closePopover();
      applyProjectState(result);
      if (result.indexWarning) flashNotice(result.indexWarning);
    });
    root.append(head, form, divider, remove);
  });
  input.focus();
  input.select();
}

function openNewFolderMenu(anchor, project) {
  if (!canOrganizeFolders()) return;
  let input;
  openPopover(anchor, (root) => {
    root.classList.add("project-popover");
    const head = document.createElement("div");
    head.className = "popover-head";
    const heading = document.createElement("strong");
    heading.textContent = uiText("폴더 추가");
    head.append(heading);
    const form = document.createElement("form");
    form.className = "project-menu-form";
    input = document.createElement("input");
    input.type = "text";
    input.maxLength = 80;
    input.required = true;
    const nameField = makeField(uiText("새 폴더 이름"), input);
    nameField.classList.add("is-stacked");
    const create = document.createElement("button");
    create.type = "submit";
    create.className = "button button-primary popover-submit";
    create.textContent = uiText("폴더 추가");
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "button popover-submit";
    cancel.textContent = uiText("취소");
    cancel.addEventListener("click", closePopover);
    form.append(nameField, create, cancel);
    form.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && event.isComposing) event.preventDefault();
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!canOrganizeFolders() || create.disabled) return;
      const name = input.value.trim();
      if (!name) {
        flashNotice(uiText("폴더 이름을 입력해 주세요."));
        input.focus();
        return;
      }
      create.disabled = true;
      try {
        const result = await call(window.chatApi.foldersCreate(project.id, name));
        if (!result) return;
        if (popover.contains(form)) closePopover();
        applyProjectState(result);
      } finally {
        create.disabled = false;
      }
    });
    root.append(head, form);
  });
  input.focus();
}

function openSessionMenu(anchor, entry) {
  if (!canOrganizeFolders()) return;
  openPopover(anchor, (root) => {
    root.classList.add("project-popover", "session-menu-popover");
    const head = document.createElement("div");
    head.className = "popover-head";
    const heading = document.createElement("strong");
    heading.textContent = entry.title;
    head.append(heading);
    root.append(head);
    const addItem = (text, handler, current = false) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "button popover-submit session-menu-item";
      button.textContent = current ? `✓ ${text}` : text;
      button.disabled = current;
      button.addEventListener("click", async () => {
        button.disabled = true;
        const result = await call(handler());
        if (popover.contains(button)) closePopover();
        if (result) applyProjectState(result);
      });
      root.append(button);
    };
    const project = projects.find(({ id }) => id === entry.projectId);
    if (project) {
      const label = document.createElement("span");
      label.className = "project-section-label";
      label.textContent = uiText("폴더로 이동");
      root.append(label);
      addItem(uiText("프로젝트 루트"), async () => {
        const result = await window.chatApi.sessionsSetFolder(entry.id, null);
        if (result?.ok !== false && entry.archived) setArchiveOpen(project.id, true);
        return result;
      }, !entry.folderId);
      for (const folder of project.folders || []) {
        addItem(folder.name, async () => {
          const result = await window.chatApi.sessionsSetFolder(entry.id, folder.id);
          if (result?.ok !== false && entry.archived) setArchiveOpen(`${project.id}:${folder.id}`, true);
          return result;
        }, entry.folderId === folder.id);
      }
      const divider = document.createElement("hr");
      divider.className = "popover-divider";
      root.append(divider);
    }
    addItem(entry.archived ? uiText("보관 해제") : uiText("보관"), async () => {
      const nextArchived = !entry.archived;
      const result = await window.chatApi.sessionsSetArchived(entry.id, nextArchived);
      if (result?.ok !== false && nextArchived) {
        const hasFolder = Boolean(project && entry.folderId && (project.folders || []).some((folder) => folder.id === entry.folderId));
        const archiveGroup = hasFolder ? `${project.id}:${entry.folderId}` : project ? project.id : sidebarOrdering.STANDALONE;
        setArchiveOpen(archiveGroup, true);
      }
      return result;
    });
  });
}

function makeProjectGroup(project, { root: rootThreads, folders, archived, running }) {
  const threads = [
    ...rootThreads,
    ...folders.flatMap(({ threads: inFolder, archived: archivedInFolder = [] }) => [...inFolder, ...archivedInFolder]),
    ...archived,
  ];
  const item = document.createElement("li");
  item.className = "project-group";
  item.classList.toggle("is-active", threads.some((entry) => entry.id === activeSessionId));

  const head = document.createElement("div");
  head.className = "project-head";
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "project-toggle";
  toggle.title = project.path;
  toggle.setAttribute("aria-label", project.name);
  toggle.disabled = storeReadOnly;
  const name = document.createElement("span");
  name.className = "project-name";
  name.textContent = project.name;
  name.title = project.path;
  name.addEventListener("click", () => toggle.click());
  const list = document.createElement("ul");
  list.className = "project-threads";
  const setCollapsed = (collapsed) => {
    item.classList.toggle("is-collapsed", collapsed);
    toggle.setAttribute("aria-expanded", String(!collapsed));
    toggle.textContent = collapsed ? "▸" : "▾";
    list.hidden = collapsed;
    if (collapsed) {
      list.replaceChildren();
    } else {
      for (const folder of folders) list.append(makeFolderGroup(project, folder));
      for (const entry of rootThreads) list.append(makeSessionItem(entry, project.id));
      const archive = makeArchiveSection(project.id, archived);
      if (archive) list.append(archive);
    }
  };
  setCollapsed(!storeReadOnly && project.collapsed);

  let updating = false;
  toggle.addEventListener("click", async () => {
    if (updating) return;
    updating = true;
    try {
      const result = await call(window.chatApi.projectsSetCollapsed(project.id, !list.hidden));
      if (!result?.project) return;
      projects = projects.map((entry) => entry.id === project.id
        ? { ...entry, collapsed: result.project.collapsed }
        : entry);
      if (item.isConnected) setCollapsed(result.project.collapsed);
      else renderSessions();
    } finally {
      updating = false;
    }
  });

  const newThread = document.createElement("button");
  newThread.type = "button";
  newThread.className = "project-new-thread";
  newThread.textContent = "+";
  newThread.title = uiText`${project.name}에 새 스레드`;
  newThread.setAttribute("aria-label", newThread.title);
  newThread.disabled = storeReadOnly;
  newThread.addEventListener("click", () => createThread(project.id, newThread));

  const menu = document.createElement("button");
  menu.type = "button";
  menu.className = "project-action";
  menu.textContent = "⋯";
  menu.title = uiText`${project.name} 프로젝트 관리`;
  menu.setAttribute("aria-label", menu.title);
  menu.disabled = storeReadOnly;
  menu.addEventListener("click", () => openProjectMenu(menu, project));

  const actions = document.createElement("span");
  actions.className = "project-actions";
  actions.append(newThread, menu);
  if (!storeReadOnly) bindSidebarReorder(item, head, "projects", "projects", project.id);
  head.append(toggle, name, actions);
  if (running) {
    const dot = document.createElement("span");
    dot.className = "project-running-dot session-status is-running";
    dot.setAttribute("role", "img");
    dot.setAttribute("aria-label", uiText("작업 중"));
    head.append(dot);
  }
  item.append(head, list);
  return item;
}

function applyProjectState(result) {
  projects = mergePendingFolderCollapses(result.projects || projects);
  sessions = result.sessions || sessions;
  if (result.sidebarLayout) sidebarLayout = result.sidebarLayout;
  const prevWorkspace = sessionMeta?.workspace || null;
  const prevProjectId = sessionMeta?.projectId || null;
  if (result.meta && sessionMeta && result.meta.id === sessionMeta.id) {
    sessionMeta = result.meta;
    if (prevWorkspace !== (sessionMeta.workspace || null) || prevProjectId !== (sessionMeta.projectId || null)) setSidePanelOpen(false);
    renderHeader();
  } else {
    const entry = activeSessionEntry();
    if (entry && sessionMeta && (entry.projectId !== sessionMeta.projectId || entry.workspace !== sessionMeta.workspace)) {
      sessionMeta = { ...sessionMeta, projectId: entry.projectId, workspace: entry.workspace };
      if (prevWorkspace !== (sessionMeta.workspace || null) || prevProjectId !== (sessionMeta.projectId || null)) setSidePanelOpen(false);
      renderHeader();
    }
  }
  renderSessions();
  renderEmptyThread();
}

function openProjectMenu(anchor, project) {
  let input;
  openPopover(anchor, (root) => {
    root.classList.add("project-popover");

    const head = document.createElement("div");
    head.className = "popover-head";
    const heading = document.createElement("strong");
    heading.textContent = uiText("프로젝트 관리");
    head.append(heading);

    const form = document.createElement("form");
    form.className = "project-menu-form";
    input = document.createElement("input");
    input.type = "text";
    input.maxLength = 80;
    input.required = true;
    input.value = project.name;
    const nameField = makeField(uiText("프로젝트 이름"), input);
    nameField.classList.add("is-stacked");
    const save = document.createElement("button");
    save.type = "submit";
    save.className = "button button-primary popover-submit";
    save.textContent = uiText("이름 저장");
    form.append(nameField, save);
    form.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && event.isComposing) event.preventDefault();
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      save.disabled = true;
      const result = await call(window.chatApi.projectsRename(project.id, input.value));
      save.disabled = false;
      if (!result) return;
      if (popover.contains(form)) closePopover();
      applyProjectState(result);
    });

    const addFolder = document.createElement("button");
    addFolder.type = "button";
    addFolder.className = "button popover-submit";
    addFolder.textContent = uiText("폴더 추가");
    addFolder.disabled = !canOrganizeFolders();
    addFolder.addEventListener("click", () => openNewFolderMenu(anchor, project));

    const folderDivider = document.createElement("hr");
    folderDivider.className = "popover-divider";

    const folderSection = document.createElement("div");
    folderSection.className = "project-folder-section";
    const folderLabel = document.createElement("span");
    folderLabel.className = "project-section-label";
    folderLabel.textContent = uiText("프로젝트 폴더");
    const folderPath = document.createElement("div");
    folderPath.className = "project-folder-path";
    folderPath.textContent = project.path || "";
    folderPath.title = project.path || "";
    const changeFolder = document.createElement("button");
    changeFolder.type = "button";
    changeFolder.className = "button popover-submit";
    changeFolder.textContent = uiText("폴더 변경");
    changeFolder.addEventListener("click", async () => {
      changeFolder.disabled = true;
      const result = await call(window.chatApi.projectsChooseFolder(project.id));
      changeFolder.disabled = false;
      if (!result || result.canceled) return;
      if (popover.contains(folderSection)) closePopover();
      applyProjectState(result);
      flashNotice(uiText("프로젝트 폴더를 변경했습니다."));
    });
    const folderHint = document.createElement("p");
    folderHint.className = "popover-hint";
    folderHint.textContent = uiText("이 프로젝트의 일반 스레드 작업 폴더도 함께 바뀝니다.");
    folderSection.append(folderLabel, folderPath, changeFolder, folderHint);

    const removeDivider = document.createElement("hr");
    removeDivider.className = "popover-divider";

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "button button-danger popover-submit";
    remove.textContent = uiText("프로젝트 제거");
    remove.addEventListener("click", async () => {
      if (!(await globalThis.codepetDialog.confirm(uiText`‘${project.name}’ 프로젝트를 제거할까요? 스레드는 채팅으로 이동하고 작업 폴더는 유지됩니다.`,
        { confirmLabel: uiText("프로젝트 제거"), danger: true }))) return;
      remove.disabled = true;
      const result = await call(window.chatApi.projectsDelete(project.id));
      remove.disabled = false;
      if (!result) return;
      if (popover.contains(form)) closePopover();
      applyProjectState(result);
    });
    root.append(head, form, addFolder, folderDivider, folderSection, removeDivider, remove);
  });
  input.focus();
  input.select();
}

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
    const result = await call(window.chatApi.sessionsDelete(entry.id));
    if (result) {
      resetSessionSearchState();
      applyFullState(result);
      if (result.worktreeNotice) flashNotice(result.worktreeNotice, false);
    }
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

async function selectSession(sessionId) {
  if (sessionId === activeSessionId) {
    resetSessionSearchState(true);
    if (narrowLayout.matches) setSidebarCollapsed(true, false);
    return;
  }
  const result = await call(window.chatApi.sessionsSelect(sessionId));
  if (result) {
    applyFullState(result);
    if (narrowLayout.matches) setSidebarCollapsed(true, false);
  }
}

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
  sendButton.disabled = participantCount === 0;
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

const MAX_DIFF_LINES = 2500;
let changesRequest = 0;
let diffRequest = 0;
let sideTab = "changes";
let sideTabRequest = 0;
let terminalView;
let browserView;
let memoryView;
let roomView;
function roomCharacter(agentId, providerId) {
  return chatArtwork.characterFor(providerId || agentById(agentId)?.providerId || agentId, currentAppearance?.localCharacter);
}
const roomState = window.chatAgentRoom.createState({ characterFor: roomCharacter, text: uiText });

function syncAgentRoom() {
  const active = turnState.currentAgents?.length ? turnState.currentAgents : [turnState.current].filter(Boolean);
  roomState.sync([...typingAgents, ...active]);
}

function roomMention(character) {
  const agent = agents.find(item => item.available && item.enabled && roomCharacter(item.id) === character);
  return agent && !storeReadOnly && !sessionMeta?.readOnly ? agentMention(agent) : "";
}

function closeAgentRoom() {
  roomView?.dispose();
  roomView = null;
}

function changesNotice(text) {
  const item = document.createElement("p");
  item.className = "changes-empty";
  item.textContent = text;
  return item;
}

function setSidePanelOpen(open) {
  if (!sidePanelBody || !sidePanelButton || !sidePanel) return;
  if (sidePanel.hidden === !open) return;
  sidePanel.hidden = !open;
  sidePanelButton.setAttribute("aria-expanded", String(open));
  if (open) {
    if (sidePanelFullWidth) {
      appEl.classList.add("is-side-panel-full");
      sidePanel.classList.add("is-full-width");
      appEl.classList.remove("is-side-panel-wide");
    } else if (appEl.style.getPropertyValue("--side-panel-width")) {
      applySidePanelWidth(parseFloat(appEl.style.getPropertyValue("--side-panel-width")), false);
    }
    updateSidePanelExpandButton();
    const selected = sideTabs.find(button => button.dataset.tab === sideTab && !button.disabled);
    const fallback = sideTabs.find(button => !button.disabled);
    void selectSideTab((selected || fallback)?.dataset.tab || sideTab);
  } else {
    appEl.classList.remove("is-side-panel-full", "is-side-panel-wide");
    sidePanel.classList.remove("is-full-width");
    sideTabRequest++;
    changesRequest++;
    diffRequest++;
    closeAgentRoom();
    terminalView?.dispose?.();
    for (const button of sideTabs) document.getElementById(button.getAttribute("aria-controls"))?.replaceChildren();
    if (!sideTabs.length) sidePanelBody.replaceChildren();
    terminalView = null;
    browserView?.dispose();
    browserView = null;
    memoryView?.dispose?.();
    memoryView = null;
    window.chatApi.activateWorkspaceTool(activeSessionId, null).catch(() => {});
  }
}

async function selectSideTab(tab, focusTerminal = false) {
  if (!sidePanel || sidePanel.hidden) return;
  if (tab !== "room") closeAgentRoom();
  sideTab = tab;
  const request = ++sideTabRequest;
  const sessionId = activeSessionId;
  for (const button of sideTabs) {
    const selected = button.dataset.tab === tab;
    button.classList.toggle("is-active", selected);
    button.setAttribute("aria-selected", String(selected));
    button.tabIndex = selected ? 0 : -1;
    document.getElementById(button.getAttribute("aria-controls")).hidden = !selected;
  }
  if (!sideTabs.length) {
    void refreshWorkspaceChanges();
    return;
  }
  const panel = document.getElementById(`side-tab-${tab}`);
  if (!sessionId) {
    panel.replaceChildren(changesNotice(uiText("먼저 스레드를 열어 주세요.")));
    return;
  }
  if (window.chatApi.mountHostTool) {
    if (tab !== "terminal" && terminalView) {
      terminalView.dispose();
      terminalView = null;
      document.getElementById("side-tab-terminal")?.replaceChildren();
    }
    if (tab !== "browser" && browserView) {
      browserView.dispose();
      browserView = null;
      document.getElementById("side-tab-browser")?.replaceChildren();
    }
    if (tab === "terminal" || tab === "browser") {
      if (tab === "terminal") terminalView ||= window.chatApi.mountHostTool(panel, tab, sessionId);
      else browserView ||= window.chatApi.mountHostTool(panel, tab, sessionId);
      return;
    }
  }
  const result = await window.chatApi.activateWorkspaceTool(sessionId, tab).catch(() => null);
  if (request !== sideTabRequest) return;
  if (!result?.ok) {
    if (tab === "memory") {
      if (browserView) await window.chatApi.activateWorkspaceTool(sessionId, "changes").catch(() => null);
      if (request !== sideTabRequest) return;
    } else {
      panel.replaceChildren(changesNotice(result?.error || uiText("작업 탭을 열지 못했습니다.")));
      return;
    }
  }
  if (tab === "changes") {
    void refreshWorkspaceChanges();
    return;
  }
  if (tab === "room") {
    roomView ||= window.chatAgentRoom.mount(panel, roomState, {
      text: uiText, mention: insertAgentMention, mentionFor: roomMention,
    });
    return;
  }
  if (tab === "memory") {
    if (!panel.childElementCount && window.chatMemoryPanel?.mountMemoryPanel) {
      memoryView = window.chatMemoryPanel.mountMemoryPanel(panel, {
        sessionId,
        projectId: sessionMeta?.projectId || null,
        api: window.chatApi,
        navigateToMessage,
        formatRelativeTime,
        appendHighlightedText,
      });
    } else {
      void memoryView?.reload?.();
    }
    return;
  }
  if ((tab === "files" || tab === "terminal") && !sessionMeta?.workspace) {
    panel.replaceChildren(changesNotice(uiText("스레드의 작업 폴더를 선택해 주세요.")));
    return;
  }
  if (!panel.childElementCount) {
    if (tab === "files") mountWorkspaceFiles(panel, sessionId);
    if (tab === "terminal") {
      const fallback = () => {
        terminalView = { update: mountWorkspaceCommand(panel, sessionId) };
      };
      terminalView = workspaceTerminal.mount(panel, sessionId, fallback, currentAppearance);
    }
    if (tab === "browser") browserView = mountWorkspaceBrowser(panel, sessionId);
  }
  if (tab === "browser") browserView?.resize();
  if (tab === "terminal") {
    if (focusTerminal) terminalView?.focus?.();
    void terminalView?.start?.();
  }
}

for (const button of sideTabs) {
  button.addEventListener("click", (event) => {
    if (sideTab !== button.dataset.tab) void selectSideTab(button.dataset.tab, event.detail > 0);
  });
  button.addEventListener("keydown", (event) => {
    const available = sideTabs.filter(tab => !tab.disabled);
    const index = available.indexOf(button);
    const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: available.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const target = available[(next + available.length) % available.length];
    if (!target) return;
    target.focus();
    if (sideTab !== target.dataset.tab) void selectSideTab(target.dataset.tab);
  });
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden && sidePanel && !sidePanel.hidden) setSidePanelOpen(false);
});

if (sidePanelBody && sidePanelButton && sidePanel) {
  sidePanelButton.disabled = false;
  sidePanelButton.setAttribute("aria-controls", sidePanel.id);
  sidePanelButton.setAttribute("aria-expanded", "false");
  sidePanelButton.addEventListener("click", () => setSidePanelOpen(sidePanel.hidden));
}

async function refreshWorkspaceChanges(selectedPath) {
  if (!sidePanelBody || sidePanel?.hidden || sideTab !== "changes") return;
  const sessionId = activeSessionId;
  const request = ++changesRequest;
  diffRequest++;
  if (!sessionId || !sessionMeta?.workspace) {
    sidePanelBody.replaceChildren(changesNotice(uiText("작업 폴더를 선택하면 변경사항을 볼 수 있어요.")));
    return;
  }
  sidePanelBody.replaceChildren(changesNotice(uiText("변경사항 확인 중…")));
  const result = await window.chatApi.workspaceChanges(sessionId).catch(() => null);
  if (request !== changesRequest) return;

  if (!result?.ok) {
    sidePanelBody.replaceChildren(changesNotice(uiText("변경사항을 불러오지 못했어요.")));
    return;
  }
  if (!result.isRepo) {
    sidePanelBody.replaceChildren(changesNotice(uiText("작업 폴더에서 Git 저장소를 찾지 못했어요.")));
    return;
  }

  const summary = document.createElement("p");
  summary.className = "changes-summary";
  const branch = document.createElement("code");
  branch.textContent = result.branch || uiText("브랜치 없음");
  branch.title = branch.textContent;
  const count = document.createElement("span");
  count.textContent = uiText`변경 파일 ${result.files.length}${result.truncated ? "+" : ""}개`;
  summary.append(branch, count);
  if (result.files.length === 0) {
    sidePanelBody.replaceChildren(summary, changesNotice(uiText("변경된 파일이 없어요.")));
    return;
  }

  const list = document.createElement("ul");
  list.className = "changes-list";
  for (const file of result.files) {
    const item = document.createElement("li");
    item.className = "change-item";
    item.dataset.status = file.status;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "change-path";
    button.textContent = file.path;
    button.title = file.path;
    button.setAttribute("aria-pressed", "false");
    const stats = document.createElement("span");
    stats.className = "change-stat";
    for (const [value, cssClass, prefix] of [[file.added, "stat-add", "+"], [file.removed, "stat-del", "−"]]) {
      if (!Number.isFinite(value)) continue;
      const stat = document.createElement("span");
      stat.className = cssClass;
      stat.textContent = `${prefix}${value}`;
      stats.append(stat);
    }
    item.append(button, stats);
    list.append(item);
  }

  let selected = null;
  let detail = null;
  const select = (button) => {
    if (!button || detail?.getAttribute("aria-busy") === "true") return;
    selected?.setAttribute("aria-pressed", "false");
    selected?.parentElement.classList.remove("is-selected");
    selected = button;
    button.setAttribute("aria-pressed", "true");
    button.parentElement.classList.add("is-selected");
    if (!detail) {
      detail = document.createElement("div");
      detail.className = "changes-detail";
      list.after(detail);
    }
    void showFileDiff(sessionId, button.title, detail);
  };
  list.addEventListener("click", (event) => select(event.target.closest(".change-item")?.querySelector(".change-path")));
  sidePanelBody.replaceChildren(summary, list);
  if (typeof selectedPath === "string") {
    select([...list.querySelectorAll(".change-path")].find((button) => button.title === selectedPath));
  }
}

function workspaceControl(tag, className, label) {
  const element = document.createElement(tag);
  element.className = className;
  if (label) element.textContent = label;
  return element;
}

function mountWorkspaceFiles(panel, sessionId) {
  const search = workspaceControl("input", "file-search-input");
  search.type = "search";
  search.maxLength = 160;
  const searchBar = workspaceControl("div", "file-search-bar");
  // 켜면 파일 이름 대신 파일 내용을 검색합니다. 원격 PC가 지원하지 않으면 숨깁니다.
  const contentMode = workspaceControl("button", "file-search-mode", uiText("내용"));
  contentMode.type = "button";
  contentMode.title = uiText("파일 내용 검색");
  contentMode.setAttribute("aria-pressed", "false");
  contentMode.hidden = typeof window.chatApi.searchWorkspaceText !== "function";
  searchBar.append(search, contentMode);
  const tree = workspaceControl("ul", "files-tree");
  const results = workspaceControl("ul", "files-tree file-search-results");
  results.hidden = true;
  results.setAttribute("aria-label", uiText("검색"));
  const preview = workspaceControl("div", "file-preview");
  panel.append(searchBar, tree, results, preview);
  let selected;
  let searchingText = false;
  const updatePlaceholder = () => {
    search.placeholder = searchingText ? uiText("파일 내용 검색") : uiText("파일 이름 또는 경로 검색");
    search.setAttribute("aria-label", search.placeholder);
  };
  updatePlaceholder();
  contentMode.addEventListener("click", () => {
    if (searchingText) void window.chatApi.searchWorkspaceText(sessionId, "").catch(() => {});
    else void window.chatApi.searchWorkspaceFiles(sessionId, "").catch(() => {});
    searchingText = !searchingText;
    contentMode.setAttribute("aria-pressed", String(searchingText));
    updatePlaceholder();
    results.hidden = true;
    search.dispatchEvent(new Event("input"));
    search.focus();
  });
  let request = 0;
  let searchRequest = 0;
  let searchTimer;

  async function showFile(entry, button, line = 0) {
    selected?.removeAttribute("aria-pressed");
    selected = button;
    button.setAttribute("aria-pressed", "true");
    const open = workspaceControl("button", "text-button", uiText("외부에서 열기"));
    open.type = "button";
    open.addEventListener("click", () => call(window.chatApi.openWorkspaceFile(sessionId, entry.id)));
    const head = workspaceControl("div", "file-preview-head");
    const name = document.createElement("span");
    name.textContent = entry.path || entry.name;
    name.title = name.textContent;
    head.append(name, open);
    const content = workspaceControl("pre", "file-preview-code", uiText("불러오는 중…"));
    content.tabIndex = 0;
    preview.replaceChildren(head, content);
    const reading = ++request;
    const result = await window.chatApi.workspaceFilePreview(sessionId, entry.id).catch(() => null);
    if (reading !== request || !preview.isConnected) return;
    const truncatedSuffix = result?.ok && result.truncated ? uiText("\n\n[미리보기 한도에 도달했습니다.]") : "";
    content.textContent = result?.ok
      ? result.text + truncatedSuffix
      : result?.error || uiText("미리보기를 불러오지 못했습니다.");
    if (result?.ok && line > 0) revealPreviewLine(content, result.text, line);
    if (result?.ok) {
      void window.chatCodeHighlight?.highlightElement(content, {
        code: result.text,
        path: entry.path || entry.name || "",
        highlightLine: line,
        truncatedSuffix,
        request: window.chatApi?.highlightCode,
        isCurrent: () => reading === request && preview.isConnected,
        onRendered: ({ mark }) => {
          if (mark) scrollPreviewToMark(content, mark);
        },
      });
    }
  }

  function scrollPreviewToMark(content, mark) {
    content.scrollTop += mark.getBoundingClientRect().top - content.getBoundingClientRect().top - content.clientHeight / 2;
    content.scrollLeft = 0;
  }

  // 내용 검색 결과를 누르면 그 줄을 표시하고 미리보기 가운데로 스크롤합니다.
  function revealPreviewLine(content, text, line) {
    let start = 0;
    for (let current = 1; current < line; current += 1) {
      start = text.indexOf("\n", start) + 1;
      if (!start) return;
    }
    const end = text.indexOf("\n", start);
    const stop = end < 0 ? text.length : end;
    const mark = workspaceControl("mark", "file-preview-line");
    mark.textContent = text.slice(start, stop) || " ";
    const rest = content.textContent.slice(stop);
    content.replaceChildren(document.createTextNode(text.slice(0, start)), mark, document.createTextNode(rest));
    scrollPreviewToMark(content, mark);
  }

  function renderTextMatches(list, result) {
    const fragment = document.createDocumentFragment();
    if (!result.entries.length) fragment.append(workspaceControl("li", "changes-empty", uiText("검색 결과 없음")));
    for (const entry of result.entries) {
      const item = document.createElement("li");
      const button = workspaceControl("button", "file-tree-btn file-match-btn");
      button.type = "button";
      button.title = `${entry.path}:${entry.line}`;
      const location = workspaceControl("span", "file-match-path", button.title);
      const snippet = workspaceControl("span", "file-match-text");
      const text = String(entry.text || "");
      const prefix = entry.clippedStart ? "…" : "";
      const suffix = entry.clippedEnd ? "…" : "";
      if (Number.isInteger(entry.column) && entry.length > 0) {
        const hit = workspaceControl("mark", "file-match-hit", text.slice(entry.column, entry.column + entry.length));
        snippet.append(prefix + text.slice(0, entry.column).trimStart(), hit, text.slice(entry.column + entry.length) + suffix);
      } else {
        snippet.textContent = prefix + text.trim() + suffix;
      }
      button.append(location, snippet);
      button.addEventListener("click", () => showFile(entry, button, entry.line));
      const row = workspaceControl("div", "file-item");
      row.append(button);
      item.append(row);
      fragment.append(item);
    }
    if (result.truncated) fragment.append(workspaceControl("li", "changes-empty", uiText("일부 결과만 표시됩니다.")));
    list.replaceChildren(fragment);
  }

  async function populate(list, id = null) {
    list.replaceChildren(workspaceControl("li", "changes-empty", uiText("불러오는 중…")));
    const result = await window.chatApi.workspaceFiles(sessionId, id).catch(() => null);
    if (!list.isConnected) return false;
    if (!result?.ok) {
      list.replaceChildren(workspaceControl("li", "changes-empty", result?.error || uiText("폴더를 열지 못했습니다.")));
      return false;
    }
    renderEntries(list, result, uiText("표시할 항목이 없습니다."));
    return true;
  }

  function renderEntries(list, result, emptyText) {
    const fragment = document.createDocumentFragment();
    if (!result.entries.length) fragment.append(workspaceControl("li", "changes-empty", emptyText));
    for (const entry of result.entries) {
      const item = document.createElement("li");
      const row = workspaceControl("div", "file-item");
      const button = workspaceControl("button", "file-tree-btn");
      button.type = "button";
      button.title = entry.path || entry.name;
      const icon = workspaceControl("span", "file-tree-toggle", entry.directory ? "▸" : "·");
      icon.setAttribute("aria-hidden", "true");
      const name = workspaceControl("span", "file-tree-name", button.title);
      button.append(icon, name);
      row.append(button);
      item.append(row);
      if (entry.directory) {
        const children = workspaceControl("ul", "file-tree-children");
        children.hidden = true;
        button.setAttribute("aria-expanded", "false");
        button.addEventListener("click", async () => {
          const open = children.hidden;
          children.hidden = !open;
          icon.textContent = open ? "▾" : "▸";
          button.setAttribute("aria-expanded", String(open));
          if (open && !children.dataset.loaded) {
            button.disabled = true;
            if (await populate(children, entry.id)) children.dataset.loaded = "true";
            button.disabled = false;
          }
        });
        item.append(children);
      } else {
        button.addEventListener("click", () => showFile(entry, button));
      }
      fragment.append(item);
    }
    if (result.truncated) fragment.append(workspaceControl("li", "changes-empty", uiText("일부 항목만 표시됩니다.")));
    list.replaceChildren(fragment);
  }

  search.addEventListener("input", () => {
    clearTimeout(searchTimer);
    const querying = ++searchRequest;
    const query = search.value.trim();
    if (!query && results.hidden) return;
    selected?.removeAttribute("aria-pressed");
    selected = null;
    request++;
    preview.replaceChildren();
    tree.hidden = Boolean(query);
    results.hidden = !query;
    const textMode = searchingText;
    if (!query) {
      results.replaceChildren();
      void (textMode ? window.chatApi.searchWorkspaceText : window.chatApi.searchWorkspaceFiles)(sessionId, "").catch(() => {});
      return;
    }
    results.replaceChildren(workspaceControl("li", "changes-empty", uiText("검색 중…")));
    searchTimer = setTimeout(async () => {
      if (!results.isConnected) return;
      const result = await (textMode ? window.chatApi.searchWorkspaceText : window.chatApi.searchWorkspaceFiles)(sessionId, query)
        .catch(() => null);
      if (querying !== searchRequest || !results.isConnected) return;
      if (result?.ok && textMode) {
        renderTextMatches(results, result);
      } else if (result?.ok) {
        renderEntries(results, result, uiText("검색 결과 없음"));
      } else {
        results.replaceChildren(workspaceControl("li", "changes-empty", result?.error || uiText("검색하지 못했습니다.")));
      }
    }, textMode ? 300 : 180);
  });
  void populate(tree);
}

function mountWorkspaceCommand(panel, sessionId) {
  const form = workspaceControl("form", "terminal-form");
  const input = workspaceControl("input", "terminal-input");
  input.placeholder = uiText("작업 폴더에서 명령 실행");
  input.setAttribute("aria-label", uiText("실행할 명령"));
  input.maxLength = 8000;
  const run = workspaceControl("button", "terminal-run", uiText("실행"));
  const stop = workspaceControl("button", "terminal-stop", uiText("중지"));
  stop.type = "button";
  stop.disabled = true;
  const status = workspaceControl("p", "terminal-status");
  status.setAttribute("role", "status");
  status.textContent = uiText("대화형 터미널을 사용할 수 없어 명령 실행기를 열었어요.");
  const output = workspaceControl("pre", "terminal-output");
  output.tabIndex = 0;
  form.append(input, run, stop);
  panel.replaceChildren(form, status, output);
  function running(active) {
    run.disabled = active;
    input.disabled = active;
    stop.disabled = !active;
  }
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (run.disabled || !input.value.trim()) return;
    output.textContent = `$ ${input.value}\n`;
    status.textContent = uiText("실행 중…");
    running(true);
    const result = await window.chatApi.runWorkspaceCommand(sessionId, input.value).catch(() => null);
    if (!result?.ok) {
      status.textContent = result?.error || uiText("명령을 실행하지 못했습니다.");
      running(false);
    }
  });
  stop.addEventListener("click", () => call(window.chatApi.stopWorkspaceCommand(sessionId)));
  return (event) => {
    if (event.text) {
      const nearBottom = output.scrollHeight - output.scrollTop - output.clientHeight < 32;
      output.append(document.createTextNode(event.text));
      if (nearBottom) output.scrollTop = output.scrollHeight;
    }
    if (!event.done) return;
    status.textContent = event.error || (event.stopped ? uiText("중지됨") : uiText`종료 코드 ${event.code ?? "—"}`);
    running(false);
  };
}

// Keep page-controlled text, HTML and URLs out of the user's prompt. Encode
// Markdown delimiters and mention markers as equivalent CSS escapes.
function browserPickReference(pick) {
  const selector = pick.selector.replace(/\\?([@\x60\x00-\x1f\x7f\u2028-\u202e\u2066-\u2069])/gu,
    (_, char) => "\\" + char.codePointAt(0).toString(16) + " ");
  const { width, height } = pick.rect;
  return "CSS `" + selector + "` · " + Math.round(width) + " × " + Math.round(height) + " px";
}

async function addBrowserPickToDraft(sessionId, pick, image) {
  const writable = () => activeSessionId === sessionId && !storeReadOnly && !sessionMeta?.readOnly;
  if (!writable()) return false;
  if (image?.data) {
    const result = await call(window.chatApi.attachmentsAddPasted(sessionId, [image]));
    if (!result || !writable()) return false;
    applyPendingAttachmentResult(result);
    if (!result.attachments?.length) return false;
  }
  if (appEl.classList.contains("is-side-panel-full") || chatMainEl.clientWidth < 180) setSidePanelOpen(false);
  appendStarterDraft(browserPickReference(pick));
  return true;
}

function mountWorkspaceBrowser(panel, sessionId) {
  const form = workspaceControl("form", "browser-toolbar");
  const address = workspaceControl("input", "browser-url");
  address.placeholder = "http://localhost:3000";
  address.setAttribute("aria-label", uiText("브라우저 주소"));
  const status = workspaceControl("p", "browser-status");
  status.setAttribute("role", "status");
  const viewport = workspaceControl("div", "browser-viewport");
  const controls = new Map();
  for (const [action, label, icon] of [["back", uiText("뒤로"), "←"], ["forward", uiText("앞으로"), "→"], ["reload", uiText("새로고침"), "↻"]]) {
    const button = workspaceControl("button", "browser-nav-btn", icon);
    button.type = "button";
    button.title = label;
    button.setAttribute("aria-label", label);
    button.disabled = true;
    button.addEventListener("click", () => call(window.chatApi.workspaceBrowser(sessionId, action)));
    controls.set(action, button);
    form.append(button);
  }
  // 페이지에서 요소를 골라 선택자와 해당 영역 캡처를 얻습니다.
  const pickButton = workspaceControl("button", "browser-nav-btn browser-pick-btn", "⌖");
  pickButton.type = "button";
  pickButton.title = uiText("요소 선택");
  pickButton.setAttribute("aria-label", pickButton.title);
  pickButton.setAttribute("aria-pressed", "false");
  pickButton.disabled = true;
  form.append(pickButton, address, workspaceControl("button", "browser-go", uiText("이동")));
  const pickResult = workspaceControl("div", "browser-pick");
  pickResult.hidden = true;
  panel.append(form, status, pickResult, viewport);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const result = await window.chatApi.workspaceBrowser(sessionId, "navigate", address.value).catch(() => null);
    if (!result?.ok) status.textContent = result?.error || uiText("페이지를 열 수 없습니다.");
  });
  let picking = false;
  let pickImageUrl = "";
  const clearPick = () => {
    if (pickImageUrl) URL.revokeObjectURL(pickImageUrl);
    pickImageUrl = "";
    pickResult.replaceChildren();
    pickResult.hidden = true;
  };
  const setPicking = (active) => {
    picking = active;
    pickButton.setAttribute("aria-pressed", String(active));
    if (active) status.textContent = uiText("페이지에서 요소를 클릭하세요. Esc로 취소해요.");
    else if (status.textContent === uiText("페이지에서 요소를 클릭하세요. Esc로 취소해요.")) status.textContent = "";
  };
  const showPick = ({ pick, image }) => {
    clearPick();
    const head = workspaceControl("div", "browser-pick-head");
    const selector = workspaceControl("code", "browser-pick-selector", pick.selector);
    selector.title = pick.selector;
    const copy = workspaceControl("button", "browser-pick-action", uiText("선택자 복사"));
    copy.type = "button";
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(pick.selector);
        flashNotice(uiText("선택자를 복사했어요."), false);
      } catch {
        flashNotice(uiText("선택자를 복사하지 못했어요."));
      }
    });
    const close = workspaceControl("button", "browser-pick-action", "×");
    close.type = "button";
    close.title = uiText("닫기");
    close.setAttribute("aria-label", close.title);
    close.addEventListener("click", () => { clearPick(); resize(); });
    head.append(selector, copy, close);
    pickResult.append(head);
    if (image?.data) {
      pickImageUrl = URL.createObjectURL(new Blob([image.data], { type: image.type || "image/png" }));
      const preview = workspaceControl("img", "browser-pick-image");
      preview.src = pickImageUrl;
      preview.alt = uiText`${pick.tag} 요소 캡처`;
      pickResult.append(preview);
    }
    if (pick.text) pickResult.append(workspaceControl("p", "browser-pick-text", pick.text));
    if (!storeReadOnly && !sessionMeta?.readOnly) {
      const add = workspaceControl("button", "browser-pick-action browser-pick-add",
        image?.data ? uiText("채팅에 추가") : uiText("선택자만 추가"));
      add.type = "button";
      add.addEventListener("click", async () => {
        if (add.disabled) return;
        add.disabled = true;
        const added = await addBrowserPickToDraft(sessionId, pick, image);
        // A later pick may already have replaced this preview.
        if (!add.isConnected) return;
        if (added) { clearPick(); resize(); }
        else add.disabled = false;
      });
      pickResult.append(add);
    }
    pickResult.hidden = false;
    resize();
    // Selection alone is a preview. Only the add button changes the draft.
    window.dispatchEvent(new CustomEvent("codepet:browser-pick", { detail: { sessionId, pick, image } }));
  };
  pickButton.addEventListener("click", async () => {
    if (picking) {
      void window.chatApi.workspaceBrowser(sessionId, "pick-cancel").catch(() => {});
      return;
    }
    setPicking(true);
    const result = await window.chatApi.workspaceBrowser(sessionId, "pick").catch(() => null);
    if (!pickButton.isConnected) return;
    setPicking(false);
    if (!result?.ok) status.textContent = result?.error || uiText("요소를 선택하지 못했어요.");
    else if (result.pick) showPick(result);
  });

  let frame = null;
  let lastBounds = "";
  const overlays = [popoverBackdrop, doctorBackdrop, approvalBackdrop];
  const resize = () => {
    if (frame !== null) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      if (!viewport.isConnected || sideTab !== "browser") return;
      const { x, y, width, height } = viewport.getBoundingClientRect();
      const bounds = overlays.some((item) => !item.hidden) ? null : { x: x + 1, y: y + 1, width: width - 2, height: height - 2 };
      const key = JSON.stringify(bounds);
      if (lastBounds === key) return;
      lastBounds = key;
      window.chatApi.workspaceBrowser(sessionId, "bounds", bounds).catch(() => {});
    });
  };
  const sizeObserver = new ResizeObserver(resize);
  sizeObserver.observe(viewport);
  const overlayObserver = new MutationObserver(resize);
  for (const item of overlays) overlayObserver.observe(item, { attributes: true, attributeFilter: ["hidden"] });
  window.addEventListener("resize", resize);
  return {
    resize() { lastBounds = ""; resize(); },
    update(event) {
      if (event.url && document.activeElement !== address) address.value = event.url;
      controls.get("back").disabled = !event.back;
      controls.get("forward").disabled = !event.forward;
      controls.get("reload").disabled = !event.url;
      pickButton.disabled = !event.url;
      if (!picking || event.error) status.textContent = event.error || (event.loading ? uiText("불러오는 중…") : "");
    },
    dispose() {
      if (picking) void window.chatApi.workspaceBrowser(sessionId, "pick-cancel").catch(() => {});
      clearPick();
      sizeObserver.disconnect();
      overlayObserver.disconnect();
      window.removeEventListener("resize", resize);
      if (frame !== null) cancelAnimationFrame(frame);
    },
  };
}

const DIFF_VIEW_MODE_KEY = "codepet.chat.diffViewMode";

function getDiffViewMode() {
  try {
    return localStorage.getItem(DIFF_VIEW_MODE_KEY) === "split" ? "split" : "unified";
  } catch {
    return "unified";
  }
}

function setDiffViewMode(mode) {
  const next = mode === "split" ? "split" : "unified";
  try {
    localStorage.setItem(DIFF_VIEW_MODE_KEY, next);
  } catch {}
  return next;
}

async function showFileDiff(sessionId, path, detail, candidate = null) {
  const request = ++diffRequest;
  const notice = changesNotice(uiText("파일 변경 내용 확인 중…"));
  detail.replaceChildren(notice);
  const result = candidate ? { ok: true, kind: "candidate", diff: candidate.diff, truncated: candidate.truncated }
    : await window.chatApi.workspaceDiff(sessionId, path).catch(() => null);
  if (request !== diffRequest) return;
  if (!result?.ok || !result.diff) {
    notice.textContent = result?.ok ? uiText("표시할 변경 내용이 없어요.") : uiText("파일 변경 내용을 불러오지 못했어요.");
    return;
  }

  const pre = document.createElement("pre");
  pre.className = "diff-view";
  pre.tabIndex = 0;
  pre.setAttribute("aria-label", uiText`${path} 변경 내용`);
  const heading = workspaceControl("div", "diff-heading");
  const scopeTitle = workspaceControl("span", "diff-scope-title", candidate ? path
    : result.kind === "staged" ? uiText("스테이징됨") : uiText("작업 트리"));
  const status = workspaceControl("div", "diff-status");
  status.setAttribute("role", "status");
  status.hidden = true;
  let selector;
  let showStagedState = false;
  let viewMode = getDiffViewMode();
  let renderSeq = 0;
  const writable = !candidate && !storeReadOnly && !sessionMeta?.readOnly;
  let comments = result.comments || [];
  let commentForm;
  const commentLabel = ({ oldLine, newLine }) => newLine == null ? uiText`이전 ${oldLine}행` : uiText`${newLine}행`;
  const openComment = (row, scope, index, location, token, focusTarget = null) => {
    commentForm?.remove();
    const form = workspaceControl("form", "diff-comment-form");
    const input = workspaceControl("textarea", "diff-comment-input");
    input.maxLength = 2000;
    input.rows = 2;
    input.required = true;
    input.setAttribute("aria-label", uiText`${commentLabel(location)} 코멘트`);
    input.placeholder = uiText("코멘트 작성");
    const save = workspaceControl("button", "diff-action", uiText("저장"));
    save.type = "submit";
    const cancel = workspaceControl("button", "diff-action", uiText("취소"));
    cancel.type = "button";
    const restoreFocus = () => (focusTarget || row.querySelector("button"))?.focus();
    cancel.addEventListener("click", () => { form.remove(); restoreFocus(); });
    form.append(input, save, cancel);
    row.after(form);
    commentForm = form;
    input.focus();
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (save.disabled || !input.value.trim()) return;
      save.disabled = true;
      const response = await call(window.chatApi.commentWorkspaceDiff(sessionId, path, { scope, row: index, text: input.value, token }));
      if (request !== diffRequest) return;
      if (response?.comment) comments.push(response.comment);
      if (!form.isConnected) return;
      save.disabled = false;
      if (response?.stale) {
        status.textContent = uiText("재확인 필요 · 변경 내용이 바뀌었어요. 입력한 코멘트는 복사할 수 있어요.");
        status.hidden = false;
      } else if (response?.comment) {
        form.replaceWith(renderComment(response.comment, false));
        restoreFocus();
      }
    });
  };
  const renderComment = (comment, stale) => {
    const card = workspaceControl("div", "diff-comment");
    const label = workspaceControl("strong", "diff-comment-label", `${commentLabel(comment)}${stale ? uiText(" · 이전 변경 내용") : ""}`);
    const body = workspaceControl("p", "diff-comment-text", comment.text);
    const actions = workspaceControl("div", "diff-comment-actions");
    if (writable) {
      const remove = workspaceControl("button", "diff-action", uiText("삭제"));
      remove.type = "button";
      remove.addEventListener("click", async () => {
        remove.disabled = true;
        const response = await call(window.chatApi.commentWorkspaceDiff(sessionId, path, { removeId: comment.id }));
        if (response?.removed) {
          comments = comments.filter(({ id }) => id !== comment.id);
          card.remove();
        } else remove.disabled = false;
      });
      actions.append(remove);
      if (!stale) {
        const insert = workspaceControl("button", "diff-action", uiText("채팅 입력에 추가"));
        insert.type = "button";
        insert.addEventListener("click", () => {
          const destination = comment.newLine == null ? uiText`이전 ${comment.oldLine}행` : uiText`${comment.newLine}행`;
          const context = `${path} (${destination}, ${comment.scope === "staged" ? uiText("스테이징됨") : uiText("작업 트리")})\n> ${comment.line}\n${comment.text}`;
          composerInput.value = [composerInput.value.trimEnd(), context].filter(Boolean).join("\n\n");
          if (appEl.classList.contains("is-side-panel-full") || chatMainEl.clientWidth < 180) setSidePanelOpen(false);
          autoresize();
          composerInput.focus();
        });
        actions.prepend(insert);
      }
    }
    card.append(label, body, actions);
    return card;
  };

  const modeToggle = workspaceControl("div", "diff-mode-toggle");
  modeToggle.setAttribute("role", "group");
  modeToggle.setAttribute("aria-label", uiText("코드 비교 방식"));
  const modeButtons = new Map();
  const updateModeButtons = () => {
    for (const [mode, btn] of modeButtons) {
      const active = mode === viewMode;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", String(active));
    }
  };
  for (const [mode, label] of [["unified", uiText("통합")], ["split", uiText("좌우")]]) {
    const btn = workspaceControl("button", "diff-mode-btn", label);
    btn.type = "button";
    btn.dataset.diffMode = mode;
    btn.addEventListener("click", () => {
      if (detail.getAttribute("aria-busy") === "true" || viewMode === mode) return;
      viewMode = setDiffViewMode(mode);
      updateModeButtons();
      render(showStagedState);
    });
    modeButtons.set(mode, btn);
    modeToggle.append(btn);
  }
  updateModeButtons();

  const applyHunk = async (hunk, action) => {
    if (request !== diffRequest || detail.getAttribute("aria-busy") === "true") return;
    if (action === "revert") {
      const confirmed = await globalThis.codepetDialog.confirm(uiText`‘${path}’의 변경 묶음 ${hunk + 1}을 되돌릴까요?`,
        { confirmLabel: uiText("되돌리기"), danger: true });
      if (!confirmed || request !== diffRequest) return;
    }
    const controls = [...pre.querySelectorAll("button"), ...modeButtons.values(), ...(selector ? [selector] : [])];
    for (const button of controls) button.disabled = true;
    detail.setAttribute("aria-busy", "true");
    const applied = await call(window.chatApi.applyWorkspaceHunk(sessionId, path, result.review.token, hunk, action));
    if (request !== diffRequest) return;
    detail.removeAttribute("aria-busy");
    if (applied?.changed) {
      await refreshWorkspaceChanges(path);
      return;
    }
    if (applied?.stale) {
      const reload = workspaceControl("button", "diff-action", uiText("다시 불러오기"));
      reload.type = "button";
      reload.addEventListener("click", () => refreshWorkspaceChanges(path));
      status.replaceChildren(uiText("재확인 필요 · 변경 내용이 바뀌었어요."), reload);
      status.hidden = false;
      reload.focus();
      return;
    }
    for (const button of controls) button.disabled = false;
  };

  const makeHunkControls = (hunk) => {
    const controls = workspaceControl("span", "diff-hunk-actions");
    for (const [action, label] of [["stage", uiText("스테이징")], ["revert", uiText("되돌리기")]]) {
      const button = workspaceControl("button", "diff-action", label);
      button.type = "button";
      button.dataset.hunkAction = action;
      button.setAttribute("aria-label", uiText`변경 묶음 ${hunk + 1} ${label}`);
      button.addEventListener("click", () => applyHunk(hunk, action));
      controls.append(button);
    }
    return controls;
  };

  const applyDiffSyntax = (visibleLines, codeSlots, expectedRenderSeq) => {
    const requestHighlight = window.chatApi?.highlightCode;
    const renderLine = window.chatCodeHighlight?.renderSingleTokenLine;
    const collectSides = parseDiffLines.collectDiffSides;
    if (typeof requestHighlight !== "function" || typeof renderLine !== "function" || typeof collectSides !== "function") return;
    if (!codeSlots.length) return;
    const { oldCode, newCode, oldMap, newMap } = collectSides(visibleLines);
    const oldPromise = oldCode ? requestHighlight({ code: oldCode, path }).catch(() => null) : Promise.resolve(null);
    const newPromise = newCode ? requestHighlight({ code: newCode, path }).catch(() => null) : Promise.resolve(null);
    void Promise.all([oldPromise, newPromise]).then(([oldRes, newRes]) => {
      if (request !== diffRequest || expectedRenderSeq !== renderSeq || !pre.isConnected) return;
      const oldTokens = oldRes?.ok && Array.isArray(oldRes.lines) ? oldRes.lines : null;
      const newTokens = newRes?.ok && Array.isArray(newRes.lines) ? newRes.lines : null;
      if (!oldTokens && !newTokens) return;
      for (const slot of codeSlots) {
        const lineIndex = slot.side === "old" ? oldMap.get(slot.rowIndex) : newMap.get(slot.rowIndex);
        const tokens = slot.side === "old" ? oldTokens?.[lineIndex] : newTokens?.[lineIndex];
        if (tokens) renderLine(document, slot.node, tokens);
      }
    });
  };

  const render = (showStaged = false) => {
    showStagedState = showStaged;
    const currentRender = ++renderSeq;
    const diff = showStaged ? result.stagedDiff : result.diff;
    const lines = diff.split("\n", MAX_DIFF_LINES + 1);
    if (lines.at(-1) === "") lines.pop();
    const visibleLines = lines.slice(0, MAX_DIFF_LINES);
    const truncated = (showStaged ? result.stagedTruncated : result.truncated) || lines.length > MAX_DIFF_LINES;
    const scope = showStaged ? "staged" : result.kind;
    const token = result.commentTokens?.[scope];
    const anchors = parseDiffLines(visibleLines);
    const scopedComments = comments.filter((comment) => comment.scope === scope);
    const appendedComments = new Set();
    const positions = !showStaged && !truncated && !storeReadOnly && !sessionMeta?.readOnly ? result.review?.positions : null;
    const hunks = new Map((positions || []).map((line, hunk) => [line, hunk]));
    const rows = document.createDocumentFragment();
    const codeSlots = [];

    const appendRowComments = (rowIndices) => {
      for (const rowIndex of rowIndices) {
        if (rowIndex == null || !token || !anchors[rowIndex]) continue;
        for (const comment of scopedComments) {
          if (comment.row === rowIndex && comment.token === token && !appendedComments.has(comment.id)) {
            rows.append(renderComment(comment, false));
            appendedComments.add(comment.id);
          }
        }
      }
    };

    pre.classList.toggle("is-split", viewMode === "split");

    if (viewMode === "split" && typeof parseDiffLines.buildSplitDiffRows === "function") {
      const splitRows = parseDiffLines.buildSplitDiffRows(visibleLines, anchors);
      for (const entry of splitRows) {
        if (entry.kind === "hunk" || entry.kind === "meta") {
          if (hunks.has(entry.index)) rows.append(makeHunkControls(hunks.get(entry.index)));
          const row = document.createElement("span");
          row.className = entry.kind === "hunk" ? "diff-line is-hunk" : "diff-line is-meta";
          row.textContent = `${entry.text}\n`;
          rows.append(row);
          continue;
        }
        const splitRow = workspaceControl("span", "diff-split-row");
        const buildCell = (side, cell, allowComment) => {
          const cellEl = workspaceControl("span", "diff-split-cell");
          if (!cell) {
            cellEl.classList.add("is-empty");
            return cellEl;
          }
          if (cell.type === "del") cellEl.classList.add("is-del");
          else if (cell.type === "add") cellEl.classList.add("is-add");
          else cellEl.classList.add("is-ctx");

          const gutter = workspaceControl("span", "diff-line-number", cell.lineNumber == null ? "" : String(cell.lineNumber));
          gutter.setAttribute("aria-hidden", "true");
          cellEl.append(gutter);

          if (allowComment && token && cell.anchor && writable) {
            const button = workspaceControl("button", "diff-comment-trigger", "+");
            button.type = "button";
            button.setAttribute("aria-label", uiText`${commentLabel(cell.anchor)}에 코멘트 추가`);
            button.addEventListener("click", () => openComment(splitRow, scope, cell.index, cell.anchor, token, button));
            cellEl.append(button);
          }
          const sign = workspaceControl("span", "diff-sign", cell.prefix);
          sign.setAttribute("aria-hidden", "true");
          const codeEl = workspaceControl("span", "diff-code-text", cell.code);
          cellEl.append(sign, codeEl);
          codeSlots.push({ node: codeEl, rowIndex: cell.index, side });
          return cellEl;
        };

        const sameContext = entry.left && entry.right && entry.left.index === entry.right.index;
        splitRow.append(
          buildCell("old", entry.left, !sameContext),
          buildCell("new", entry.right, true)
        );
        rows.append(splitRow);
        const indices = sameContext
          ? [entry.right.index]
          : [entry.left?.index, entry.right?.index];
        appendRowComments(indices);
      }
    } else {
      let inHunk = false;
      for (const [index, line] of visibleLines.entries()) {
        if (hunks.has(index)) rows.append(makeHunkControls(hunks.get(index)));
        const row = document.createElement("span");
        row.className = "diff-line";
        if (line.startsWith("diff --")) inHunk = false;
        let lineType = "meta";
        if (line.startsWith("@@")) {
          inHunk = true;
          row.classList.add("is-hunk");
          lineType = "hunk";
        } else if (!inHunk || line.startsWith("\\")) {
          row.classList.add("is-meta");
        } else if (line.startsWith("+")) {
          row.classList.add("is-add");
          lineType = "add";
        } else if (line.startsWith("-")) {
          row.classList.add("is-del");
          lineType = "del";
        } else {
          lineType = "ctx";
        }
        const anchor = token ? anchors[index] : null;
        if (anchor) {
          for (const number of [anchor.oldLine, anchor.newLine]) {
            const gutter = workspaceControl("span", "diff-line-number", number == null ? "" : String(number));
            gutter.setAttribute("aria-hidden", "true");
            row.append(gutter);
          }
          if (writable) {
            const button = workspaceControl("button", "diff-comment-trigger", "+");
            button.type = "button";
            button.setAttribute("aria-label", uiText`${commentLabel(anchor)}에 코멘트 추가`);
            button.addEventListener("click", () => openComment(row, scope, index, anchor, token, button));
            row.append(button);
          }
        }
        if (lineType === "add" || lineType === "del" || lineType === "ctx") {
          const sign = workspaceControl("span", "diff-sign", line.slice(0, 1));
          const codeEl = workspaceControl("span", "diff-code-text", line.slice(1));
          row.append(sign, codeEl, "\n");
          codeSlots.push({ node: codeEl, rowIndex: index, side: lineType === "del" ? "old" : "new" });
        } else {
          row.append(`${line}\n`);
        }
        rows.append(row);
        appendRowComments([index]);
      }
    }

    pre.replaceChildren(rows);
    detail.replaceChildren(heading, status, pre);
    for (const comment of comments) {
      if (appendedComments.has(comment.id) || (comment.scope !== scope && result.commentTokens?.[comment.scope])) continue;
      pre.append(renderComment(comment, true));
    }
    if (truncated) detail.append(changesNotice(uiText("변경 내용이 길어 일부만 표시했어요.")));
    applyDiffSyntax(visibleLines, codeSlots, currentRender);
  };
  if (result.stagedDiff) {
    selector = workspaceControl("select", "diff-action");
    selector.setAttribute("aria-label", uiText("Git 변경 범위"));
    selector.append(new Option(uiText("작업 트리"), "working"), new Option(uiText("스테이징됨"), "staged"));
    selector.addEventListener("change", () => render(selector.value === "staged"));
    heading.replaceChildren(selector, modeToggle);
  } else {
    heading.replaceChildren(scopeTitle, modeToggle);
  }
  render();
}

async function openCompetition() {
  if (sessionMeta?.competitionParent) {
    const parent = sessionMeta.competitionParent;
    await selectSession(parent);
    if (activeSessionId !== parent) return;
  }
  if (!activeSessionId || !sessionMeta?.workspace || window.chatApi.pcTarget?.unsupported?.includes("competition")) return;
  if (sideTab === "browser" && sidePanel && !sidePanel.hidden) setSidePanelOpen(false);
  window.chatCompetition.open({
    sessionId: activeSessionId, agents, draft: composerInput.value,
    writable: !storeReadOnly && !sessionMeta.readOnly && sessionMeta.permissionMode === "workspace-write",
    selectSession, showFileDiff, formatWorkTime, refreshWorkspaceChanges,
  });
}
competitionButton?.addEventListener("click", openCompetition);

// --- 에이전트 칩 + 팝오버 ---
// 입력창 툴바는 항상 한 줄입니다. 공간이 모자라면 메인을 뺀 참가자를 프사만 남기고,
// 그래도 모자라면 뒤쪽부터 +N 버튼으로 묶습니다. 가로 스크롤은 쓰지 않습니다.
let agentPopoverTrigger = null;
const agentMoreButton = document.createElement("button");
agentMoreButton.type = "button";
agentMoreButton.className = "agent-more-btn";
agentMoreButton.hidden = true;
agentMoreButton.setAttribute("aria-controls", "popover");
agentMoreButton.setAttribute("aria-expanded", "false");
agentMoreButton.addEventListener("click", () => openParticipantsPopover(agentMoreButton));

function isDefaultCliAgent(agent) {
  return Boolean(agent) && agent.providerId !== "local" && !sessionMeta?.agents?.[agent.id]?.profileKey;
}

function orderedAgents() {
  const main = agents.find((agent) => agent.isMain);
  return main ? [main, ...agents.filter((agent) => agent !== main)] : agents;
}

function syncAgentMoreTyping() {
  const hiddenTyping = [...agentChipList.querySelectorAll(".agent-chip[hidden]")]
    .some((chip) => typingAgents.has(chip.dataset.agentId));
  agentMoreButton.classList.toggle("is-typing", hiddenTyping);
}

function layoutAgentChips() {
  const chips = [...agentChipList.querySelectorAll(".agent-chip")];
  for (const chip of chips) {
    chip.hidden = false;
    chip.classList.remove("is-compact");
  }
  agentMoreButton.hidden = true;
  const fits = () => agentChipList.scrollWidth <= agentChips.clientWidth + 0.5;
  if (chips.length && agentChips.clientWidth > 0 && !fits()) {
    chips.forEach((chip, index) => chip.classList.toggle("is-compact", index > 0));
    if (!fits()) {
      agentMoreButton.hidden = false;
      let visible = chips.length;
      do {
        visible -= 1;
        chips[visible].hidden = true;
        agentMoreButton.textContent = `+${chips.length - visible}`;
      } while (visible > 1 && !fits());
      if (!fits()) chips[0].classList.add("is-compact");
      const label = uiText`참가자 ${chips.length}명 모두 보기`;
      agentMoreButton.title = label;
      agentMoreButton.setAttribute("aria-label", label);
    }
  }
  syncAgentMoreTyping();
}

const agentChipObserver = new ResizeObserver(() => layoutAgentChips());
agentChipObserver.observe(agentChips);

function showContextUsage(node, sample) {
  const hasSample = Number.isFinite(sample?.used) && Number.isFinite(sample?.limit) && sample.limit > 0;
  node.hidden = !hasSample;
  if (!hasSample) return;
  const percent = Math.round(sample.used / sample.limit * 100);
  node.textContent = `${percent}%`;
  node.title = `${uiText("직전 요청 컨텍스트")} · ${sample.used.toLocaleString()} / ${sample.limit.toLocaleString()}`;
  node.setAttribute("aria-label", `${node.title} (${percent}%)`);
}

function renderAgents() {
  const chips = document.createDocumentFragment();
  const portraits = document.createDocumentFragment();
  for (const agent of orderedAgents()) {
    const alias = agentMention(agent);
    const canMention = agent.available && agent.enabled;
    const chip = document.createElement("div");
    chip.className = "agent-chip";
    if (agent.isMain) chip.classList.add("is-main");
    chip.dataset.agentId = agent.id;
    chip.style.setProperty("--agent-color", agent.color);
    if (!canMention) chip.classList.add("is-unavailable");
    if (typingAgents.has(agent.id)) chip.classList.add("is-typing");

    const mention = document.createElement("button");
    mention.type = "button";
    mention.className = "agent-chip-mention";
    const mentionLabel = uiText`@${alias} 멘션`;
    const unavailable = agent.available
      ? uiText("이 스레드에서 비활성화됨")
      : agent.reason || uiText("CLI를 찾지 못했습니다");
    mention.title = canMention ? mentionLabel : `${mentionLabel} · ${unavailable}`;
    mention.setAttribute("aria-label", mentionLabel);
    if (!canMention) {
      mention.setAttribute("aria-disabled", "true");
      mention.setAttribute("aria-description", unavailable);
    }

    const avatar = makeAgentAvatar(agent, "agent-avatar");
    avatar.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.className = "agent-chip-label";
    label.textContent = `@${alias}`;
    mention.append(avatar, label);
    // 프사만 남은 칩은 이름표 대신 설정을 엽니다. 멘션은 설정 상단 버튼으로 넣습니다.
    mention.addEventListener("click", () => {
      if (chip.classList.contains("is-compact")) openAgentPopover(mention, agent.id, { withMention: true });
      else if (canMention) insertAgentMention(alias);
    });

    const settings = document.createElement("button");
    settings.type = "button";
    settings.className = "agent-chip-settings";
    settings.title = uiText`@${alias} 참가자 설정`;
    settings.setAttribute("aria-label", settings.title);
    settings.setAttribute("aria-controls", "popover");
    settings.setAttribute("aria-expanded", "false");
    settings.append(agentSettingsIcon.content.cloneNode(true));
    settings.addEventListener("click", () => openAgentPopover(settings, agent.id));
    const context = document.createElement("span");
    context.className = "agent-context-usage";
    showContextUsage(context, contextUsage[agent.id]);
    chip.append(mention, context, settings);
    chips.append(chip);

    const portrait = makeAgentAvatar(agent, "agent-avatar");
    portrait.title = `${agent.name} (@${alias})`;
    portrait.setAttribute("role", "img");
    portrait.setAttribute("aria-label", portrait.title);
    portraits.append(portrait);
  }
  const focused = agentChipList.contains(document.activeElement) ? document.activeElement : null;
  const focusedAgent = focused?.closest(".agent-chip");
  const openAgent = agentPopoverTrigger?.closest(".agent-chip");
  const openTriggerClass = agentPopoverTrigger?.classList.contains("agent-chip-mention") ? ".agent-chip-mention" : ".agent-chip-settings";
  agentChipList.replaceChildren(chips, agentMoreButton);
  const rendered = [...agentChipList.children];
  if (focusedAgent) {
    const replacement = rendered.find((chip) => chip.dataset.agentId === focusedAgent.dataset.agentId);
    replacement?.querySelector(`.${focused.className}`)?.focus();
  }
  if (openAgent) {
    const replacement = rendered.find((chip) => chip.dataset.agentId === openAgent.dataset.agentId);
    agentPopoverTrigger = replacement?.querySelector(openTriggerClass) ?? null;
    agentPopoverTrigger?.setAttribute("aria-expanded", "true");
  }
  agentChips.hidden = agents.length === 0;
  emptyThreadParticipants.replaceChildren(portraits);
  emptyThreadParticipants.hidden = agents.length === 0;
  layoutAgentChips();
}

function closePopover() {
  popover.hidden = true;
  popover.textContent = "";
  popover.classList.remove("invocation-popover", "project-popover");
  popoverBackdrop.hidden = true;
  agentPopoverTrigger?.setAttribute("aria-expanded", "false");
  agentPopoverTrigger?.focus();
  agentPopoverTrigger = null;
}

function openPopover(anchor, build) {
  agentPopoverTrigger?.setAttribute("aria-expanded", "false");
  agentPopoverTrigger = null;
  popover.textContent = "";
  popover.classList.remove("invocation-popover", "project-popover");
  build(popover);
  popover.hidden = false;
  popoverBackdrop.hidden = false;
  const rect = anchor.getBoundingClientRect();
  const popRect = popover.getBoundingClientRect();
  let left = Math.min(rect.left, window.innerWidth - popRect.width - 12);
  let top = rect.bottom + 6;
  if (top + popRect.height > window.innerHeight - 8) {
    top = Math.max(8, rect.top - popRect.height - 6);
  }
  popover.style.left = `${Math.max(8, left)}px`;
  popover.style.top = `${top}px`;
}

popoverBackdrop.addEventListener("click", closePopover);
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !popover.hidden) closePopover();
  const mod = event.ctrlKey || event.metaKey;
  if (!mod || event.altKey || event.shiftKey || event.isComposing || window.workspacePages?.isOpen()) return;
  const key = event.key.toLowerCase();
  if (key === "n") {
    event.preventDefault();
    if (!event.repeat) void createThread(null, newSessionButton, true);
  } else if (key === "k") {
    event.preventDefault();
    if (appEl.classList.contains("is-sidebar-collapsed")) setSidebarCollapsed(false, false);
    sessionSearchInput.focus();
    sessionSearchInput.select();
  }
});

function makeField(labelText, control) {
  const field = document.createElement("label");
  field.className = "popover-field";
  const label = document.createElement("span");
  label.textContent = labelText;
  field.append(label, control);
  return field;
}

function openAgentPopover(anchor, agentId, { withMention = false } = {}) {
  const sessionId = activeSessionId;
  const agent = agentById(agentId);
  const provider = providerById(agentId);
  if (!agent || !provider) return;
  const config = sessionMeta?.agents?.[agentId] || {};

  openPopover(anchor, (root) => {
    const head = document.createElement("div");
    head.className = "popover-head";
    const dot = makeAgentAvatar(agent, "popover-avatar");
    const name = document.createElement("strong");
    name.textContent = `${agent.name} (@${agentMention(agent)})`;
    head.append(dot, name);
    root.append(head);
    const canEdit = !storeReadOnly && !sessionMeta?.readOnly;
    if (withMention && agent.available && agent.enabled && canEdit) {
      const mention = document.createElement("button");
      mention.type = "button";
      mention.className = "button";
      mention.textContent = uiText`@${agentMention(agent)} 멘션`;
      mention.addEventListener("click", () => {
        closePopover();
        insertAgentMention(agentMention(agent));
      });
      root.append(mention);
    }

    const status = document.createElement("p");
    status.className = "popover-status";
    if (provider.available) {
      if (agent.providerId === "local") {
        const mode = sessionMeta?.permissionMode || "chat";
        const enforcement = provider.permissions?.[mode]?.enforcement || "chat-only";
        status.textContent = (provider.kind === "api" ? "API" : uiText("로컬")) + " · " + ENFORCEMENT_LABEL[enforcement];
      } else status.textContent = uiText`CLI 확인됨 · ${provider.version || ""}`;
      if (agent.isMain) status.textContent = `${uiText("메인")} · ${status.textContent}`;
      if (agent.reason) status.textContent += ` · ${agent.reason}`;
    } else {
      status.classList.add("is-warning");
      status.textContent = provider.reason || uiText("CLI를 사용할 수 없습니다.");
    }
    root.append(status);
    if (agent.accountLabel) {
      const account = document.createElement("p");
      account.className = "popover-hint";
      account.textContent = agent.accountLabel;
      root.append(account);
    }

    const identityForm = document.createElement("form");
    identityForm.className = "agent-identity-form";
    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.maxLength = 40;
    nameInput.value = agent.name;
    nameInput.placeholder = provider.name;
    const mentionInput = document.createElement("input");
    mentionInput.type = "text";
    mentionInput.maxLength = 41;
    mentionInput.value = agentMention(agent);
    mentionInput.placeholder = agent.id;
    mentionInput.spellcheck = false;
    const saveIdentity = document.createElement("button");
    saveIdentity.type = "submit";
    saveIdentity.className = "button popover-submit";
    saveIdentity.textContent = uiText("이름 저장");
    identityForm.append(makeField(uiText("표시 이름"), nameInput), makeField(uiText("호출명 (@)"), mentionInput), saveIdentity);
    identityForm.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && event.isComposing) event.preventDefault();
    });
    identityForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (activeSessionId !== sessionId) return;
      const patch = {};
      if (nameInput.value !== agent.name) patch.name = nameInput.value;
      if (mentionInput.value !== agentMention(agent)) patch.mention = mentionInput.value;
      if (Object.keys(patch).length === 0) {
        closePopover();
        return;
      }
      saveIdentity.disabled = true;
      const result = await configureAgent(agentId, patch);
      saveIdentity.disabled = false;
      if (result && activeSessionId === sessionId && identityForm.isConnected) closePopover();
    });
    root.append(identityForm);

    const picker = chatArtwork.characterSelect(config.character, uiText("기본 캐릭터 사용"), uiText);
    picker.addEventListener("change", async () => {
      if (activeSessionId !== sessionId) return;
      picker.disabled = true;
      const result = await configureAgent(agentId, { character: picker.value });
      picker.disabled = false;
      if (result && sessionId === activeSessionId) updateAgentAvatarPet(dot);
      else picker.value = sessionMeta?.agents?.[agentId]?.character || "";
    });
    root.append(makeField(uiText("프로필과 이모티콘"), picker));

    // 참가 토글
    const enableToggle = document.createElement("input");
    enableToggle.type = "checkbox";
    enableToggle.checked = agent.enabled;
    enableToggle.disabled = !enableToggle.checked && !provider.available;
    enableToggle.addEventListener("change", async () => {
      if (activeSessionId !== sessionId) return;
      const enabled = enableToggle.checked;
      enableToggle.disabled = true;
      if (!(await configureAgent(agentId, { enabled }))) enableToggle.checked = !enabled;
      enableToggle.disabled = !enableToggle.checked && !provider.available;
    });
    root.append(makeField(uiText("이 스레드에 참여"), enableToggle));

    // 모델 선택
    const modelSelect = document.createElement("select");
    const modelOptions = provider.modelOptions || [];
    const inheritedModel = agent.defaultModel || "default";
    const inheritedEffort = agent.defaultEffort || "default";
    const inheritedModelLabel = modelOptions.find(({ id }) => id === inheritedModel)?.label || modelLabel(inheritedModel);
    modelSelect.append(new Option(uiText`앱 기본값 따름 · ${inheritedModelLabel}`, ""));
    const defaultModel = document.createElement("option");
    defaultModel.value = "default";
    defaultModel.textContent = provider.available ? uiText("CLI 설정 따름") : uiText("모델 목록 확인 불가");
    modelSelect.append(defaultModel);
    for (const model of modelOptions) {
      const option = document.createElement("option");
      option.value = model.id;
      option.textContent = model.label || model.id;
      modelSelect.append(option);
    }
    let savedModel = config.model || "";
    let savedEffort = config.effort || "";
    if (savedModel && savedModel !== "default" && !modelOptions.some((option) => option.id === savedModel)) {
      const legacyOption = document.createElement("option");
      legacyOption.value = savedModel;
      legacyOption.textContent = uiText`${savedModel} (현재 설정 · 목록에 없음)`;
      legacyOption.disabled = true;
      modelSelect.append(legacyOption);
    }
    modelSelect.value = savedModel;
    modelSelect.disabled = !provider.available;
    if (agent.providerId !== "local") root.append(makeField(uiText("모델"), modelSelect));

    // 추론 단계 선택
    const effortSelect = document.createElement("select");
    function effortsForModel(modelId) {
      const option = modelOptions.find((entry) => entry.id === modelId);
      return option?.efforts || [];
    }
    function populateEfforts(modelId, selected) {
      effortSelect.textContent = "";
      const effectiveModel = modelId || inheritedModel;
      const efforts = effortsForModel(effectiveModel);
      const defaultValue = effectiveModel === inheritedModel ? inheritedEffort : "default";
      effortSelect.append(new Option(uiText`앱 기본값 따름 · ${effortLabel(defaultValue)}`, ""));
      const cliDefault = document.createElement("option");
      cliDefault.value = "default";
      cliDefault.textContent = provider.available ? uiText("CLI 설정 따름") : uiText("조회 불가");
      effortSelect.append(cliDefault);
      for (const effort of efforts) {
        const option = document.createElement("option");
        option.value = effort;
        option.textContent = effortLabel(effort);
        effortSelect.append(option);
      }
      if (selected && selected !== "default" && !efforts.includes(selected)) {
        const stale = document.createElement("option");
        stale.value = selected;
        stale.textContent = uiText`${effortLabel(selected)} (지원 확인 불가)`;
        stale.disabled = true;
        effortSelect.append(stale);
      }
      effortSelect.value = selected;
      effortSelect.disabled = !provider.available || (efforts.length === 0 && !selected);
      effortSelect.title = efforts.length === 0 ? uiText("이 모델에서 CLI가 제공한 추론 선택지가 없습니다") : "";
    }
    populateEfforts(savedModel, savedEffort);
    modelSelect.addEventListener("change", async () => {
      const requested = modelSelect.value;
      modelSelect.disabled = true;
      effortSelect.disabled = true;
      if (await configureAgent(agentId, { model: requested, effort: "" })) {
        savedModel = requested;
        savedEffort = "";
      }
      modelSelect.value = savedModel;
      modelSelect.disabled = !provider.available;
      populateEfforts(savedModel, savedEffort);
    });
    effortSelect.addEventListener("change", async () => {
      const requested = effortSelect.value;
      modelSelect.disabled = true;
      effortSelect.disabled = true;
      if (await configureAgent(agentId, { effort: requested })) savedEffort = requested;
      modelSelect.disabled = !provider.available;
      populateEfforts(savedModel, savedEffort);
    });
    if (agent.providerId !== "local") root.append(makeField(uiText("추론"), effortSelect));

    const autoApproveToggle = document.createElement("input");
    autoApproveToggle.type = "checkbox";
    autoApproveToggle.checked = Boolean(config.autoApprove);
    const accessHint = document.createElement("p");
    accessHint.className = "popover-hint";
    let access;
    function renderApprovalAccess() {
      const reason = isRemoteMirror && !access ? uiText("대상 PC의 CodePet을 업데이트해 주세요.")
        : autoApproveToggle.checked ? ""
        : !provider.available ? uiText("CLI를 사용할 수 없습니다.")
        : sessionMeta?.permissionMode !== "workspace-write" ? uiText("워크스페이스 쓰기 권한에서만 사용할 수 있습니다")
        : isRemoteMirror && !access.canEnableAutoApprove ? uiText("대상 PC의 원격 접속 설정에서 이 기기의 자동 승인 켜기를 허용해 주세요.") : "";
      autoApproveToggle.disabled = Boolean(reason || storeReadOnly || sessionMeta?.readOnly);
      autoApproveToggle.title = reason || uiText("이 에이전트가 요청하는 도구 권한을 개별 확인 없이 승인합니다");
      accessHint.hidden = !isRemoteMirror || !reason;
      accessHint.textContent = reason;
    }
    autoApproveToggle.addEventListener("change", async () => {
      if (sessionId !== activeSessionId) return;
      const enabled = autoApproveToggle.checked;
      if (enabled) {
        const target = isRemoteMirror ? `${window.chatApi.pcTarget.pcName} · ${sessionMeta.title}\n\n` : "";
        // The remote PC/thread line goes under the question, not above it.
        const question = uiText`${agent.name}의 도구 자동 승인을 켤까요?\n명령 실행과 파일 변경이 개별 확인 없이 진행됩니다. 신뢰하는 워크스페이스에서만 사용하세요.`;
        const [title, ...details] = question.split("\n");
        const confirmed = await globalThis.codepetDialog.confirm([title, target.trim(), ...details].filter(Boolean).join("\n"),
          { confirmLabel: uiText("켜기") });
        if (!confirmed || sessionId !== activeSessionId) { autoApproveToggle.checked = false; return; }
      }
      autoApproveToggle.disabled = true;
      const result = await configureAgent(agentId, {
        autoApprove: enabled, ...(isRemoteMirror && enabled ? { confirmAutoApprove: true } : {}),
      });
      autoApproveToggle.checked = result ? Boolean(result.meta?.agents?.[agentId]?.autoApprove) : !enabled;
      renderApprovalAccess();
    });
    if (agent.providerId !== "local") {
      root.append(makeField(uiText("도구 자동 승인"), autoApproveToggle), accessHint);
      renderApprovalAccess();
      if (isRemoteMirror) {
        accessHint.hidden = true;
        window.chatApi.remoteAgentSettings(sessionId).then(settings => {
          access = settings;
          renderApprovalAccess();
        }).catch(() => {
          accessHint.textContent = uiText("이 PC에 연결할 수 없어요");
          accessHint.hidden = false;
        });
      }
    }
    const petSettings = document.createElement("button");
    petSettings.type = "button";
    petSettings.className = "button";
    petSettings.textContent = uiText("CLI별 채팅 기본값 설정");
    petSettings.addEventListener("click", () => {
      closePopover();
      window.chatApi.openPetSettings();
    });
    if (agent.providerId !== "local") root.append(petSettings);
    if (canEdit && !agent.isMain && isDefaultCliAgent(agent) && provider.available) {
      const makeMain = document.createElement("button");
      makeMain.type = "button";
      makeMain.className = "button";
      makeMain.textContent = uiText("메인으로 지정");
      makeMain.title = uiText("멘션 없이 보낸 메시지에 이 에이전트가 답합니다");
      makeMain.disabled = Boolean(turnState.current);
      makeMain.addEventListener("click", async () => {
        makeMain.disabled = true;
        const result = await configureAgent(agentId, { isMain: true });
        if (result && activeSessionId === sessionId) closePopover();
        else makeMain.disabled = Boolean(turnState.current);
      });
      root.append(makeMain);
    }
    if (canEdit && !agent.isMain) {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "button";
      remove.textContent = uiText("이 방에서 빼기");
      remove.disabled = Boolean(turnState.current);
      remove.addEventListener("click", async () => {
        const sessionId = activeSessionId;
        const result = await call(window.chatApi.agentRemove(sessionId, agentId));
        if (result && activeSessionId === sessionId) { closePopover(); applyFullState(result); }
      });
      root.append(remove);
    }

    if (agent.providerId !== "local" && (provider.status === "gui-only" || provider.status === "absent")) {
      const hint = document.createElement("p");
      hint.className = "popover-hint";
      hint.textContent =
        provider.status === "gui-only"
          ? uiText("GUI 앱은 감지되었지만 CLI가 없어 채팅에는 참여할 수 없습니다.")
          : uiText("CLI가 설치되어 있지 않습니다.");
      root.append(hint);
    }
  });
  agentPopoverTrigger = anchor;
  anchor.setAttribute("aria-expanded", "true");
  popover.querySelector("input:not([disabled]), select:not([disabled]), button:not([disabled])")?.focus();
}

function openParticipantsPopover(anchor) {
  const sessionId = activeSessionId;
  const list = orderedAgents();
  if (!sessionId || !list.length) return;
  openPopover(anchor, (root) => {
    const head = document.createElement("div");
    head.className = "popover-head";
    const title = document.createElement("strong");
    title.textContent = uiText`참가자 ${list.length}명`;
    head.append(title);
    root.append(head);
    const rows = document.createElement("div");
    rows.className = "participant-list";
    rows.setAttribute("role", "list");
    for (const agent of list) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "participant-row";
      row.setAttribute("role", "listitem");
      row.style.setProperty("--agent-color", agent.color);
      if (!(agent.available && agent.enabled)) row.classList.add("is-unavailable");
      if (typingAgents.has(agent.id)) row.classList.add("is-typing");
      const avatar = makeAgentAvatar(agent, "agent-avatar");
      avatar.setAttribute("aria-hidden", "true");
      const copy = document.createElement("span");
      copy.className = "participant-copy";
      const name = document.createElement("strong");
      name.textContent = agent.name;
      const detail = document.createElement("small");
      const state = !agent.available ? uiText("사용 불가") : !agent.enabled ? uiText("비활성화") : "";
      detail.textContent = [`@${agentMention(agent)}`, agent.isMain ? uiText("메인") : "", state].filter(Boolean).join(" · ");
      copy.append(name, detail);
      row.append(avatar, copy);
      row.title = uiText`@${agentMention(agent)} 참가자 설정`;
      row.addEventListener("click", () => {
        if (activeSessionId !== sessionId) return;
        openAgentPopover(anchor, agent.id, { withMention: true });
      });
      rows.append(row);
    }
    root.append(rows);
    if (!storeReadOnly && !sessionMeta?.readOnly) {
      const add = document.createElement("button");
      add.type = "button";
      add.className = "button";
      add.textContent = uiText("참가자 추가");
      add.addEventListener("click", () => void openAddAgentPopover(anchor));
      root.append(add);
    }
  });
  agentPopoverTrigger = anchor;
  anchor.setAttribute("aria-expanded", "true");
  popover.querySelector(".participant-row")?.focus();
}

async function configureAgent(agentId, patch) {
  const sessionId = activeSessionId;
  const result = await call(window.chatApi.agentConfigure(sessionId, agentId, patch));
  if (result?.meta && activeSessionId === sessionId) {
    sessionMeta = result.meta;
    renderHeader();
  }
  return result;
}

async function openAddAgentPopover(anchor) {
  const sessionId = activeSessionId;
  if (!sessionId || storeReadOnly || sessionMeta?.readOnly) return;
  anchor.disabled = true;
  let result;
  try { result = await call(window.chatApi.accountsList()); }
  finally { anchor.disabled = !activeSessionId || storeReadOnly || Boolean(sessionMeta?.readOnly); }
  if (!result || activeSessionId !== sessionId) return;
  openPopover(anchor, (root) => {
    const heading = document.createElement("strong");
    heading.textContent = uiText("에이전트 추가");
    root.append(heading);
    const accounts = result.accounts.filter((account) => account.kind === "cli"
      ? !agentById(account.providerId)
      : !Object.values(sessionMeta?.agents || {}).some((config) => config.profileKey === account.key && config.providerId === (account.providerId || "codex")));
    if (!accounts.length) {
      const hint = document.createElement("p");
      hint.className = "popover-hint";
      hint.textContent = uiText("설정 → 에이전트에서 로컬 또는 API 모델을 등록할 수 있어요.");
      const settings = document.createElement("button");
      settings.className = "button";
      settings.textContent = uiText("계정 설정 열기");
      settings.addEventListener("click", () => {
        closePopover();
        if (window.chatApi.openAccountSettings) window.chatApi.openAccountSettings();
        else window.chatApi.openSettings();
      });
      // 계정·모델 등록 화면은 PC에서만 열 수 있습니다.
      root.append(hint, ...(isRemoteMirror ? [] : [settings]));
      return;
    }
    const select = document.createElement("select");
    for (const [index, account] of accounts.entries()) {
      if (account.kind === "cli") {
        const provider = providerById(account.providerId);
        select.append(new Option(`${provider?.name || account.label || account.providerId} · ${uiText("기본 CLI")}`, String(index)));
        continue;
      }
      if (account.providerId === "local") {
        select.append(new Option(account.label + (account.kind === "api" ? " · API" : uiText(" · 로컬 모델")), String(index)));
        continue;
      }
      const provider = providerById(account.providerId || "codex");
      select.append(new Option(`${account.email || account.label}(${provider?.name || account.providerId || "Codex"})${account.plan ? `(${account.plan})` : ""}`, String(index)));
    }
    const name = document.createElement("input");
    name.type = "text";
    name.maxLength = 40;
    name.placeholder = uiText("예: 검토 담당");
    const accountField = makeField(uiText("계정 또는 모델"), select);
    accountField.classList.add("account-picker");
    const character = chatArtwork.characterSelect("", uiText("기본 캐릭터 사용"), uiText);
    root.append(accountField, makeField(uiText("참가자 이름 (선택)"), name),
      makeField(uiText("프로필과 이모티콘"), character));
    const add = document.createElement("button");
    add.className = "button button-primary";
    add.textContent = uiText("추가");
    add.addEventListener("click", async () => {
      add.disabled = true;
      add.textContent = uiText("모델 확인 중…");
      const account = accounts[Number(select.value)];
      const added = await call(window.chatApi.agentAdd(sessionId, account.kind === "cli" ? "" : account.key, name.value, account.providerId || "codex", character.value));
      if (added && activeSessionId === sessionId) { closePopover(); applyFullState(added); }
      add.disabled = false;
      add.textContent = uiText("추가");
    });
    root.append(add);
  });
}

addAgentButton?.addEventListener("click", () => void openAddAgentPopover(addAgentButton));

// --- 토론 팝오버 ---
discussionButton.addEventListener("click", () => {
  openPopover(headerMenuTrigger || discussionButton, (root) => {
    const head = document.createElement("div");
    head.className = "popover-head";
    const title = document.createElement("strong");
    title.textContent = uiText("에이전트 토론");
    head.append(title);
    root.append(head);

    const desc = document.createElement("p");
    desc.className = "popover-status";
    desc.textContent = uiText("한 턴씩 차례로 말하고, 합의·결론·패스가 이어지면 스스로 끝냅니다.");
    root.append(desc);

    const checkboxes = [];
    for (const agent of agents) {
      if (!agent.available || !agent.enabled) continue;
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = true;
      checkbox.dataset.agentId = agent.id;
      checkboxes.push(checkbox);
      root.append(makeField(`@${agentMention(agent)} (${agent.name})`, checkbox));
    }

    const startBtn = document.createElement("button");
    startBtn.type = "button";
    startBtn.className = "button button-primary popover-submit";
    startBtn.textContent = uiText("토론 시작");
    startBtn.addEventListener("click", async () => {
      const agentIds = checkboxes
        .filter((checkbox) => checkbox.checked)
        .map((checkbox) => checkbox.dataset.agentId);
      if (agentIds.length < 2) {
        flashNotice(uiText("토론에는 두 명 이상을 선택해야 합니다."));
        return;
      }
      closePopover();
      await call(window.chatApi.discussionStart(activeSessionId, agentIds));
    });
    root.append(startBtn);
  });
});

// --- 워크스페이스 / 권한 ---
workspaceButton.addEventListener("click", async () => {
  if (!activeSessionId || sessionMeta?.worktree) return;
  if (sessionMeta?.projectId) {
    if (storeReadOnly) return;
    const project = projects.find((entry) => entry.id === sessionMeta.projectId);
    if (project) openProjectMenu(workspaceButton, project);
    return;
  }
  const sessionId = activeSessionId;
  const result = await call(window.chatApi.workspaceChoose(sessionId));
  if (result?.meta && sessionId === activeSessionId) {
    if (sessionMeta?.workspace !== result.meta.workspace) setSidePanelOpen(false);
    sessionMeta = result.meta;
    sessions = result.sessions || sessions;
    renderSessions();
    renderHeader();
  }
});

workspaceButton.addEventListener("contextmenu", async (event) => {
  event.preventDefault();
  if (!sessionMeta?.workspace || sessionMeta.projectId || sessionMeta.worktree) return;
  const sessionId = activeSessionId;
  const result = await call(window.chatApi.workspaceClear(sessionId));
  if (result?.meta && sessionId === activeSessionId) {
    setSidePanelOpen(false);
    sessionMeta = result.meta;
    sessions = result.sessions || sessions;
    renderSessions();
    renderHeader();
  }
});

permissionSelect.addEventListener("change", async () => {
  const result = await call(window.chatApi.permissionSet(activeSessionId, permissionSelect.value));
  if (result?.meta) {
    sessionMeta = result.meta;
  }
  renderHeader();
});

// --- 메시지 렌더링 (모든 텍스트는 textContent로만 삽입) ---
function makeLocalLink(token) {
  const anchor = document.createElement("a");
  anchor.href = "#";
  anchor.className = "local-file-link";
  anchor.textContent = token.text;
  anchor.title = token.path;
  anchor.addEventListener("click", (event) => {
    event.preventDefault();
    void call(window.chatApi.openLocalLink(token.path));
  });
  anchor.addEventListener("auxclick", (event) => event.preventDefault());
  anchor.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    void call(window.chatApi.showLocalLinkMenu(token.path));
  });
  return anchor;
}

function renderInlineTokens(container, tokens) {
  for (const token of tokens) {
    if (token.type === "code") {
      const code = document.createElement("code");
      code.className = "inline-code";
      code.textContent = token.text;
      container.append(code);
    } else if (token.type === "bold") {
      const strong = document.createElement("strong");
      strong.textContent = token.text;
      container.append(strong);
    } else if (token.type === "italic") {
      const emphasis = document.createElement("em");
      emphasis.textContent = token.text;
      container.append(emphasis);
    } else if (token.type === "strike") {
      const deleted = document.createElement("del");
      deleted.textContent = token.text;
      container.append(deleted);
    } else if (token.type === "local-link") {
      container.append(makeLocalLink(token));
    } else if (token.type === "link") {
      const anchor = document.createElement("a");
      anchor.href = token.href;
      anchor.textContent = token.text;
      anchor.rel = "noreferrer noopener";
      anchor.title = token.href;
      const open = (event) => {
        event.preventDefault();
        void call(window.chatApi.openWebLink(token.href));
      };
      anchor.addEventListener("click", open);
      anchor.addEventListener("auxclick", (event) => { if (event.button === 1) open(event); });
      container.append(anchor);
    } else if (token.type === "mention") {
      const span = document.createElement("span");
      span.className = "mention";
      span.textContent = token.text;
      container.append(span);
    } else {
      container.append(document.createTextNode(token.text));
    }
  }
}

// Interactive widgets: ```widget blocks run as self-contained HTML in a sandboxed,
// network-less iframe (opaque origin, no preload). They load only when scrolled into view.
const WIDGET_LANGS = new Set(["widget", "html-widget", "codepet-widget"]);
const WIDGET_MAX_LIVE = 8;
const WIDGET_MAX_BYTES = 200 * 1024;
const widgetObserver = typeof IntersectionObserver === "function"
  ? new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      widgetObserver.unobserve(entry.target);
      entry.target.codepetStart?.();
    }
  }, { rootMargin: "300px 0px" })
  : null;

function widgetTitle(code) {
  const comment = /^\s*<!--\s*title:\s*([^\n]{1,80}?)\s*-->/i.exec(code)?.[1];
  const tag = /<title>([^<]{1,80})<\/title>/i.exec(code)?.[1];
  return (comment || tag || uiText("인터랙티브 위젯")).trim();
}

function currentWidgetThemePayload() {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const token = (name, fallback) => style.getPropertyValue(name).trim() || fallback;
  const mode = root.dataset.colorMode === "dark" ? "dark" : "light";
  return {
    mode,
    tokens: {
      "--ink": token("--ink", mode === "dark" ? "#f1f1ef" : "#171717"),
      "--ink-soft": token("--ink-soft", mode === "dark" ? "#d8d8d4" : "#2e2e2e"),
      "--muted": token("--muted", mode === "dark" ? "#9b9b96" : "#6b6b6b"),
      "--faint": token("--faint", mode === "dark" ? "#898984" : "#727272"),
      "--page": token("--page", mode === "dark" ? "#181818" : "#ffffff"),
      "--surface": token("--surface", mode === "dark" ? "#212121" : "#ffffff"),
      "--fill": token("--fill", mode === "dark" ? "#2a2a29" : "#f1f1f0"),
      "--code-bg": token("--code-bg", mode === "dark" ? "#1e1e1d" : "#f6f6f5"),
      "--line": token("--line", mode === "dark" ? "#2b2b29" : "#efefee"),
      "--line-strong": token("--line-strong", mode === "dark" ? "#3b3b38" : "#e2e2e0"),
      "--accent": token("--accent", mode === "dark" ? "#f1f1ef" : "#171717"),
      "--accent-contrast": token("--accent-contrast", mode === "dark" ? "#171717" : "#ffffff"),
      "--font-body": token("--user-font", "") || token("--font-body", "system-ui, sans-serif"),
      "--font-mono": token("--font-mono", "ui-monospace, monospace"),
    },
  };
}

function syncWidgetThemes() {
  const frames = document.querySelectorAll("iframe.chat-widget-frame");
  if (!frames.length) return;
  const payload = { type: "codepet-widget-theme", ...currentWidgetThemePayload() };
  for (const frame of frames) {
    frame.contentWindow?.postMessage(payload, "*");
  }
}

function widgetDocument(code) {
  const { mode, tokens } = currentWidgetThemePayload();
  const varsCss = Object.entries(tokens).map(([k, v]) => `${k}:${v}`).join(";");
  const csp = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:";
  return `<!doctype html><html data-color-mode="${mode}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<style>:root{color-scheme:${mode};${varsCss}}
html,body{margin:0;background:transparent;color:var(--ink);font:13px/1.5 var(--font-body)}body{padding:14px 16px}</style>
<script>(()=>{const post=()=>parent.postMessage({type:"codepet-widget-size",height:Math.ceil(document.documentElement.scrollHeight)},"*");addEventListener("load",post);new ResizeObserver(post).observe(document.documentElement);addEventListener("message",(e)=>{if(e.data?.type!=="codepet-widget-theme")return;const r=document.documentElement;if(e.data.mode){r.dataset.colorMode=e.data.mode;r.style.colorScheme=e.data.mode;}for(const[k,v]of Object.entries(e.data.tokens||{}))r.style.setProperty(k,v);});})();</script>
</head><body>${code}</body></html>`;
}

window.addEventListener("message", (event) => {
  if (event.data?.type !== "codepet-widget-size") return;
  for (const frame of document.querySelectorAll("iframe.chat-widget-frame")) {
    if (frame.contentWindow !== event.source) continue;
    const height = Math.max(60, Math.min(1200, Number(event.data.height) || 0));
    frame.style.height = `${height}px`;
    return;
  }
});

function renderWidgetBlock(container, block) {
  const card = document.createElement("div");
  card.className = "chat-widget";
  const bar = document.createElement("div");
  bar.className = "chat-widget-bar";
  const title = document.createElement("strong");
  title.className = "chat-widget-title";
  title.textContent = widgetTitle(block.code);
  const badge = document.createElement("span");
  badge.className = "chat-widget-badge";
  badge.textContent = uiText("실시간 렌더링");
  const codeToggle = document.createElement("button");
  codeToggle.type = "button";
  codeToggle.className = "chat-widget-action";
  codeToggle.textContent = uiText("코드");
  const rerun = document.createElement("button");
  rerun.type = "button";
  rerun.className = "chat-widget-action";
  rerun.textContent = uiText("다시 실행");
  bar.append(title, badge, codeToggle, rerun);
  const stage = document.createElement("div");
  stage.className = "chat-widget-stage";
  const pre = document.createElement("pre");
  pre.className = "chat-widget-code";
  pre.hidden = true;
  const code = document.createElement("code");
  code.textContent = block.code;
  pre.append(code);
  card.append(bar, stage, pre);
  container.append(card);

  let frame = null;
  const start = (force = false) => {
    if (!card.isConnected || frame) return;
    if (new Blob([block.code]).size > WIDGET_MAX_BYTES) {
      stage.textContent = uiText("위젯 코드가 너무 커서 실행하지 않았어요. 코드 보기에서 확인할 수 있어요.");
      stage.classList.add("is-note");
      return;
    }
    if (!force && messageList.querySelectorAll("iframe.chat-widget-frame").length >= WIDGET_MAX_LIVE) {
      // Many widgets in one view stay idle until asked, to keep memory flat.
      const run = document.createElement("button");
      run.type = "button";
      run.className = "chat-widget-run";
      run.textContent = uiText("위젯 실행");
      run.addEventListener("click", () => start(true), { once: true });
      stage.replaceChildren(run);
      return;
    }
    frame = document.createElement("iframe");
    frame.className = "chat-widget-frame";
    frame.setAttribute("sandbox", "allow-scripts");
    frame.setAttribute("referrerpolicy", "no-referrer");
    frame.setAttribute("title", title.textContent);
    frame.loading = "lazy";
    frame.srcdoc = widgetDocument(block.code);
    stage.replaceChildren(frame);
  };
  card.codepetStart = start;
  codeToggle.addEventListener("click", () => {
    pre.hidden = !pre.hidden;
    codeToggle.textContent = pre.hidden ? uiText("코드") : uiText("코드 숨기기");
  });
  rerun.addEventListener("click", () => {
    if (!frame) return start(true);
    frame.srcdoc = widgetDocument(block.code);
  });
  if (widgetObserver) widgetObserver.observe(card);
  else queueMicrotask(() => start());
}

function renderTableBlock(container, block) {
  const wrap = document.createElement("div");
  wrap.className = "md-table-wrap";
  const table = document.createElement("table");
  table.className = "md-table";
  const head = document.createElement("thead");
  const headRow = document.createElement("tr");
  block.header.forEach((tokens, column) => {
    const cell = document.createElement("th");
    if (block.align[column]) cell.style.textAlign = block.align[column];
    renderInlineTokens(cell, tokens);
    headRow.append(cell);
  });
  head.append(headRow);
  const body = document.createElement("tbody");
  for (const row of block.rows) {
    const tr = document.createElement("tr");
    row.forEach((tokens, column) => {
      const cell = document.createElement("td");
      if (block.align[column]) cell.style.textAlign = block.align[column];
      renderInlineTokens(cell, tokens);
      tr.append(cell);
    });
    body.append(tr);
  }
  table.append(head, body);
  wrap.append(table);
  container.append(wrap);
}

function renderRichText(container, text) {
  const blocks = chatMarkdown.tokenizeBlocks(text);
  if (blocks.length === 0) {
    container.textContent = text;
    return;
  }
  for (const block of blocks) {
    if (block.type === "fence" && WIDGET_LANGS.has(String(block.lang || "").toLowerCase()) && block.code.trim()) {
      renderWidgetBlock(container, block);
    } else if (block.type === "table") {
      renderTableBlock(container, block);
    } else if (block.type === "fence") {
      const wrap = document.createElement("div");
      wrap.className = "code-block";
      const bar = document.createElement("div");
      bar.className = "code-bar";
      const lang = document.createElement("span");
      lang.textContent = block.lang || "code";
      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "code-copy";
      copyBtn.textContent = uiText("복사");
      copyBtn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(block.code);
          copyBtn.textContent = uiText("복사됨");
          setTimeout(() => {
            copyBtn.textContent = uiText("복사");
          }, 1500);
        } catch {}
      });
      bar.append(lang, copyBtn);
      const pre = document.createElement("pre");
      const code = document.createElement("code");
      code.textContent = block.code;
      pre.append(code);
      wrap.append(bar, pre);
      container.append(wrap);
      if (block.lang) {
        void window.chatCodeHighlight?.highlightElement(code, {
          code: block.code,
          lang: block.lang,
          request: window.chatApi?.highlightCode,
        });
      }
    } else if (block.type === "list") {
      const list = document.createElement(block.ordered ? "ol" : "ul");
      list.className = "md-list";
      for (const itemTokens of block.items) {
        const item = document.createElement("li");
        renderInlineTokens(item, itemTokens);
        list.append(item);
      }
      container.append(list);
    } else if (block.type === "heading") {
      const level = Math.min(3, Math.max(1, Number(block.level) || 1));
      const heading = document.createElement(`h${level}`);
      heading.className = `md-heading md-heading-${level}`;
      renderInlineTokens(heading, block.tokens);
      container.append(heading);
    } else if (block.type === "quote") {
      const quote = document.createElement("blockquote");
      quote.className = "md-quote";
      block.lines.forEach((lineTokens, lineIndex) => {
        if (lineIndex > 0) quote.append(document.createElement("br"));
        renderInlineTokens(quote, lineTokens);
      });
      container.append(quote);
    } else {
      const paragraph = document.createElement("p");
      paragraph.className = "md-paragraph";
      block.lines.forEach((lineTokens, lineIndex) => {
        if (lineIndex > 0) paragraph.append(document.createElement("br"));
        renderInlineTokens(paragraph, lineTokens);
      });
      container.append(paragraph);
    }
  }
}

function renderTextWithMentions(container, text) {
  renderInlineTokens(container, chatMarkdown.tokenizePlain(text));
}

function formatBytes(size) {
  if (size < 1024) return `${size}B`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)}KB`;
  return `${(size / 1024 / 1024).toFixed(1)}MB`;
}

function makeAttachmentPill(attachment, { removable = false } = {}) {
  const pill = document.createElement("span");
  pill.className = "attachment-pill";
  pill.title = `${attachment.name} · ${attachment.mime} · ${formatBytes(attachment.size)}`;

  if (attachment.kind === "image") {
    const img = document.createElement("img");
    img.className = "attachment-thumb";
    img.alt = attachment.name;
    window.chatApi
      .attachmentsPreview(activeSessionId, attachment.id)
      .then((result) => {
        if (result?.ok && result.dataUrl) img.src = result.dataUrl;
      })
      .catch(() => {});
    pill.append(img);
  } else {
    const icon = document.createElement("span");
    icon.className = "attachment-icon";
    icon.textContent = attachment.kind === "text" ? "📄" : "📦";
    pill.append(icon);
  }

  const name = document.createElement("span");
  name.className = "attachment-name";
  name.textContent = attachment.name;
  pill.append(name);

  if (removable) {
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "attachment-remove";
    remove.textContent = "×";
    remove.title = uiText("첨부 제거");
    remove.addEventListener("click", async () => {
      const result = await call(window.chatApi.attachmentsRemove(activeSessionId, attachment.id));
      if (result) {
        pendingAttachments = result.pendingAttachments || [];
        renderPendingAttachments();
      }
    });
    pill.append(remove);
  }
  return pill;
}

function formatTime(ts) {
  const date = new Date(ts);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

const REPLY_EXCERPT_LIMIT = 200;

function makeReplyExcerpt(text) {
  const normalized = String(text || "").replace(/\s+/gu, " ").trim();
  if (normalized.length <= REPLY_EXCERPT_LIMIT) return normalized;
  return `${normalized.slice(0, REPLY_EXCERPT_LIMIT - 1)}…`;
}

function normalizeReplySnapshot(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const messageId = typeof value.messageId === "string" ? value.messageId.trim().slice(0, 160) : "";
  const author = typeof value.author === "string" ? value.author.trim().slice(0, 80) : "";
  const authorType = value.authorType === "user" || value.authorType === "agent"
    ? value.authorType
    : "";
  const excerpt = typeof value.excerpt === "string" ? makeReplyExcerpt(value.excerpt) : "";
  if (!messageId || !author || !authorType || !excerpt) return null;
  return { messageId, author, authorType, excerpt };
}

function replyAuthorLabel(replyTo) {
  if (replyTo.authorType === "user") return uiText("나");
  const agent = agentById(replyTo.author);
  return agent ? `${agent.name} · @${agentMention(agent)}` : `@${replyTo.author}`;
}

function makeReplyContext(replyTo) {
  const context = document.createElement("aside");
  context.className = "reply-context";
  const author = document.createElement("strong");
  author.dataset.replyAuthor = replyTo.author;
  author.dataset.replyAuthorType = replyTo.authorType;
  author.textContent = replyAuthorLabel(replyTo);
  const excerpt = document.createElement("span");
  excerpt.textContent = replyTo.excerpt;
  context.append(author, excerpt);
  return context;
}

function renderReplyPreview() {
  replyPreview.hidden = !pendingReplyTo;
  replyPreviewAuthor.textContent = pendingReplyTo ? uiText`${replyAuthorLabel(pendingReplyTo)}에게 답장` : "";
  replyPreviewExcerpt.textContent = pendingReplyTo?.excerpt || "";
}

function clearPendingReply() {
  pendingReplyTo = null;
  renderReplyPreview();
}

function quoteMessage(message) {
  pendingReplyTo = normalizeReplySnapshot({
    messageId: message.id,
    author: message.author,
    authorType: message.authorType,
    excerpt: message.text,
  });
  renderReplyPreview();
  if (pendingReplyTo) composerInput.focus();
}

function updateJumpLatest() {
  jumpLatestButton.hidden = isNearBottom();
}

chatScroll.addEventListener("scroll", updateJumpLatest, { passive: true });
jumpLatestButton.addEventListener("click", () => {
  chatScroll.scrollTo({ top: chatScroll.scrollHeight, behavior: "smooth" });
});
new ResizeObserver(() => {
  chatMainEl.style.setProperty("--composer-height", `${composerEl.offsetHeight}px`);
  updateJumpLatest();
}).observe(composerEl);
new ResizeObserver(updateJumpLatest).observe(messageList);

function isNearBottom() {
  return chatScroll.scrollHeight - chatScroll.scrollTop - chatScroll.clientHeight < 80;
}

function scrollToBottom(force = false) {
  if (force || isNearBottom()) chatScroll.scrollTop = chatScroll.scrollHeight;
}

function renderMessageLabel(nameEl, message, live = false) {
  const agent = agentById(message.author);
  const saved = message.agentMeta || {};
  const name = agent?.name || saved.name || message.author;
  // Unknown model or effort adds noise to every message, so only known values are shown.
  const details = [`@${agentMention(agent) || saved.mention || message.author}`];
  const model = saved.model || agent?.model;
  const effort = saved.effort || agent?.effort;
  if (model) details.push(modelLabel(model));
  if (effort && (saved.providerId || agent?.providerId) !== "local") details.push(effortLabel(effort));
  if (live) details.push(uiText("응답 중"));
  const detail = document.createElement("span");
  detail.className = "name-detail";
  detail.textContent = details.join(" · ");
  nameEl.replaceChildren(document.createTextNode(name + " "), detail);
  if (saved.fastMode) {
    const mark = document.createElement("span");
    mark.className = "message-fast-mode";
    mark.textContent = "↯";
    mark.setAttribute("aria-label", uiText("고속 모드"));
    nameEl.append(mark);
    details.push(uiText("고속 모드"));
  }
  nameEl.title = [name, ...details].join(" · ");
}

function refreshMessageLabels() {
  for (const label of messageList.querySelectorAll(".meta .name")) {
    const data = messageLabelData.get(label);
    if (!data) continue;
    renderMessageLabel(label, data.message, data.live);
    const { author, agentMeta } = data.message;
    const agent = agentById(author);
    const name = agent?.name || agentMeta?.name || author;
    const item = label.closest(".message");
    const avatar = item.querySelector(".avatar");
    if (avatar) {
      avatar.dataset.profileName = name;
      avatar.dataset.initial = name.slice(0, 1).toUpperCase();
      const providerId = agentMeta?.providerId || agent?.providerId || author;
      if (avatar.dataset.petProvider !== providerId || avatar.dataset.activeCharacter !== (selectedCharacter(avatar.dataset) || "")) {
        avatar.dataset.petProvider = providerId;
        updateAgentAvatarPet(avatar);
        for (const image of item.querySelectorAll(".message-emoticon")) updateMessageEmoticon(image);
      }
      const image = avatar.querySelector("img");
      if (image) image.alt = uiText`${name} 프로필`;
      else avatar.textContent = avatar.dataset.initial;
    }
    item.querySelector(".message-reply")?.setAttribute("aria-label", uiText`${name}의 메시지 인용`);
    item.querySelector(".message-fork")?.setAttribute("aria-label", uiText`${name}의 메시지에서 분기`);
  }
  for (const label of messageList.querySelectorAll("[data-reply-author]")) {
    label.textContent = replyAuthorLabel({ author: label.dataset.replyAuthor, authorType: label.dataset.replyAuthorType });
  }
  renderMentionDeliveryStatuses();
  renderReplyPreview();
}

function renderMessage(message) {
  const item = document.createElement("li");
  item.className = "message";
  if (message.id) item.dataset.messageId = message.id;

  if (message.authorType === "system") {
    item.classList.add("is-system");
    const bubble = document.createElement("div");
    bubble.className = "bubble";
    bubble.textContent = message.text;
    if (message.workTrace?.id) bubble.append(workReview.button(message.workTrace, uiText("실패 기록 보기")));
    item.append(bubble);
    return item;
  }

  const isUser = message.authorType === "user";
  if (isUser) item.classList.add("is-user");
  if (message.error) item.classList.add("is-error");
  if (!isUser && message.phase === "commentary") item.classList.add("is-commentary");

  const agent = isUser ? null : agentById(message.author);
  const name = isUser ? uiText("나") : agent ? agent.name : message.agentMeta?.name || message.author;
  const color = isUser ? "var(--accent)" : agent ? agent.color : "#52525b";

  const body = document.createElement("div");
  body.className = "body";

  const meta = document.createElement("div");
  meta.className = "meta";
  const nameEl = document.createElement("span");
  nameEl.className = "name";
  if (isUser) nameEl.textContent = name;
  else {
    messageLabelData.set(nameEl, { message });
    renderMessageLabel(nameEl, message);
  }
  const timeEl = document.createElement("span");
  timeEl.textContent = formatTime(message.ts);
  meta.append(nameEl, timeEl);
  if (message.workTrace?.id) meta.append(workReview.button(message.workTrace));
  if (!isUser && Number.isFinite(message.durationMs)) {
    const worked = document.createElement("span");
    worked.className = "work-time";
    worked.textContent = uiText`${formatWorkTime(message.durationMs)} 작업`;
    meta.append(worked);
  }

  const actions = document.createElement("span");
  actions.className = "message-actions";
  if (makeReplyExcerpt(message.text)) {
    const replyButton = document.createElement("button");
    replyButton.type = "button";
    replyButton.className = "message-reply";
    replyButton.textContent = uiText("인용");
    replyButton.setAttribute("aria-label", uiText`${name}의 메시지 인용`);
    replyButton.addEventListener("click", () => quoteMessage(message));
    actions.append(replyButton);
  }
  if (message.id) {
    const forkButton = document.createElement("button");
    forkButton.type = "button";
    forkButton.className = "message-fork";
    forkButton.textContent = uiText("여기서 분기");
    forkButton.title = uiText("이 메시지까지 복사해 새 스레드로 분기");
    forkButton.setAttribute("aria-label", uiText`${name}의 메시지에서 분기`);
    forkButton.disabled = storeReadOnly || Boolean(sessionMeta?.readOnly);
    forkButton.addEventListener("click", () => forkThread(activeSessionId, message.id, forkButton));
    actions.append(forkButton);
  }
  if (actions.childElementCount > 0) meta.append(actions);

  const bubble = document.createElement("div");
  bubble.className = "bubble";
  const replyTo = normalizeReplySnapshot(message.replyTo);
  if (replyTo) bubble.append(makeReplyContext(replyTo));
  if (message.error) {
    bubble.append(document.createTextNode(`⚠ ${message.text}`));
  } else if (isUser) {
    renderTextWithMentions(bubble, message.text);
  } else {
    bubble.classList.add("is-rich");
    renderAgentMessageContent(bubble, message);
  }

  if (Array.isArray(message.attachments) && message.attachments.length > 0) {
    const images = isUser ? [] : message.attachments.filter((attachment) => attachment.kind === "image");
    const files = isUser ? message.attachments : message.attachments.filter((attachment) => attachment.kind !== "image");
    if (images.length) bubble.append(chatImages.gallery(activeSessionId, images, (sessionId, result) => {
      if (sessionId !== activeSessionId) return;
      applyPendingAttachmentResult(result);
      composerInput.focus();
    }));
    const attachWrap = document.createElement("div");
    attachWrap.className = "message-attachments";
    for (const attachment of files) {
      attachWrap.append(makeAttachmentPill(attachment));
    }
    if (files.length) bubble.append(attachWrap);
  }
  // Which $skills were found and handed to the agents, so a typo or a missing skill is visible.
  if (isUser && Array.isArray(message.skills) && message.skills.length > 0) {
    const skillWrap = document.createElement("div");
    skillWrap.className = "message-skills";
    for (const skill of message.skills) {
      const pill = document.createElement("span");
      pill.className = "message-skill";
      pill.style.setProperty("--agent-color", skillColor(skill.provider));
      pill.textContent = `$${skill.name} · ${SKILL_PROVIDER_LABELS[skill.provider] || skill.provider}`;
      pill.title = uiText("이 스킬의 지침을 함께 전달했습니다.");
      skillWrap.append(pill);
    }
    bubble.append(skillWrap);
  }
  if (message.skippedImages > 0) {
    const status = document.createElement("div");
    status.className = "delivery-badge";
    status.textContent = uiText`이미지 ${message.skippedImages}장을 첨부하지 못했어요.`;
    bubble.append(status);
  }

  // 전달 배지: 일부 첨부가 이 에이전트로 전달되지 못한 경우 표시
  if (Array.isArray(message.deliveries)) {
    const failed = message.deliveries.filter((delivery) => delivery.method === "unsupported");
    if (failed.length > 0) {
      const badge = document.createElement("div");
      badge.className = "delivery-badge";
      badge.textContent = uiText`⚠ 첨부 ${failed.length}개는 이 에이전트에 전달되지 않았습니다`;
      bubble.append(badge);
    }
  }

  if (message.workspaceChangeSet?.id) {
    const changeSet = message.workspaceChangeSet;
    const review = document.createElement("section");
    review.className = "workspace-change-review";
    const title = document.createElement("strong");
    title.textContent = uiText("이전 대화의 변경 내역");
    const files = document.createElement("ul");
    for (const change of (changeSet.changes || []).slice(0, 32)) {
      const row = document.createElement("li");
      row.textContent = `${change.op === "delete" ? uiText("삭제") : uiText("변경")}: ${change.path}`;
      files.append(row);
    }
    const diff = document.createElement("pre");
    diff.textContent = changeSet.diff || uiText("표시용 diff가 없습니다. 적용에는 검증된 파일 스냅숏을 사용합니다.");
    review.append(title, files, diff);
    bubble.append(review);
  }

  body.append(meta, bubble);
  if (!isUser && Array.isArray(message.steps) && message.steps.length > 0 && window.chatRunStepsUi?.createCompletedStepsView) {
    const stepsEl = window.chatRunStepsUi.createCompletedStepsView(document, message.steps);
    if (stepsEl) body.append(stepsEl);
  }
  if (isUser) renderQueuedMessageAction(item, body);

  if (!isUser) {
    const source = window.ChatInvocations.provenance(message.invocation, activeSessionId);
    if (source) body.append(source);
    const providerId = message.agentMeta?.providerId || agent?.providerId;
    const avatar = makeAgentAvatar({ id: message.author, providerId, name, color, character: message.agentMeta?.character });
    item.append(avatar, body);
  } else {
    item.append(body);
  }
  return item;
}

function appendMessage(message) {
  if (message.id && displayedMessageIds.has(message.id)) return;
  roomState.message(message);
  const stick = isNearBottom();
  let finalMessage = message;
  const live = liveRuns.get(message.runId);
  // 같은 runId의 라이브 초안이 있으면 정식 메시지로 대체합니다.
  if (live && message.phase !== "commentary") {
    const liveSteps = live.stepsView?.getSteps?.() || [];
    if (!Array.isArray(message.steps) && liveSteps.length > 0) {
      finalMessage = { ...message, steps: liveSteps };
    }
    live.item.remove();
    liveRuns.delete(message.runId);
  }
  recordPeerInvocation(finalMessage);
  const item = renderMessage(finalMessage);
  if (live && message.phase === "commentary") messageList.append(item, live.item);
  else messageList.append(item);
  if (!emptyThreadHome?.hidden) renderEmptyThread();
  if (message.id) displayedMessageIds.add(message.id);
  renderMentionDeliveryStatuses();
  scrollToBottom(stick || message.authorType === "user");
}

function renderAllMessages(messages, history = {}) {
  historyEpoch += 1;
  historyBefore = history.before ?? null;
  historyHasMore = Boolean(history.hasMore);
  historyLoading = false;
  updateHistoryButton();
  cancelLiveUpdate();
  chatImages.release(messageList);
  widgetObserver?.disconnect();
  messageList.textContent = "";
  liveRuns.clear();
  displayedMessageIds.clear();
  completedPeerCalls.clear();
  for (const message of messages || []) recordPeerInvocation(message);
  const fragment = document.createDocumentFragment();
  for (const message of messages || []) {
    if (message.id && displayedMessageIds.has(message.id)) continue;
    fragment.append(renderMessage(message));
    if (message.id) displayedMessageIds.add(message.id);
  }
  messageList.append(fragment);
  renderMentionDeliveryStatuses();
  renderEmptyThread();
}

function updateHistoryButton(failed = false) {
  historyLoadButton.hidden = !historyHasMore;
  historyLoadButton.disabled = historyLoading;
  historyLoadButton.textContent = historyLoading ? uiText("불러오는 중…")
    : failed ? uiText("이전 대화 다시 불러오기") : uiText("이전 대화 불러오기");
}

async function loadOlderMessages() {
  if (historyLoading || !historyHasMore || !activeSessionId) return;
  const epoch = historyEpoch;
  const sessionId = activeSessionId;
  historyLoading = true;
  updateHistoryButton();
  try {
    const page = await window.chatApi.messagesHistory(sessionId, historyBefore);
    if (epoch !== historyEpoch || sessionId !== activeSessionId) return;
    if (!page?.ok) throw new Error(page?.error || "history unavailable");
    // 요청 도중 새 메시지가 와도, 삽입 직전의 화면 위치를 기준으로 복원합니다.
    const anchor = [...messageList.children].find((item) =>
      item.getBoundingClientRect().bottom > chatScroll.getBoundingClientRect().top);
    const top = anchor?.getBoundingClientRect().top;
    for (const message of page.messages || []) recordPeerInvocation(message);
    const fragment = document.createDocumentFragment();
    for (const message of page.messages || []) {
      if (message.id && displayedMessageIds.has(message.id)) continue;
      fragment.append(renderMessage(message));
      if (message.id) displayedMessageIds.add(message.id);
    }
    messageList.prepend(fragment);
    renderMentionDeliveryStatuses();
    historyBefore = page.before;
    historyHasMore = Boolean(page.hasMore);
    historyLoading = false;
    updateHistoryButton();
    if (anchor) chatScroll.scrollTop += anchor.getBoundingClientRect().top - top;
    historyScrollTop = chatScroll.scrollTop;
  } catch {
    if (epoch !== historyEpoch || sessionId !== activeSessionId) return;
    historyLoading = false;
    updateHistoryButton(true);
  }
}

async function navigateToMessage(sessionId, messageId) {
  if (!sessionId || !messageId) return;
  if (appEl.classList.contains("is-side-panel-full") || chatMainEl.clientWidth < 180) setSidePanelOpen(false);
  await selectSession(sessionId);
  if (activeSessionId !== sessionId) return;
  let target = [...messageList.children].find((item) => item.dataset.messageId === messageId);
  while (!target && historyHasMore && !historyLoading && activeSessionId === sessionId) {
    const before = historyBefore;
    await loadOlderMessages();
    if (activeSessionId !== sessionId) return;
    target = [...messageList.children].find((item) => item.dataset.messageId === messageId);
    if (before === historyBefore) break;
  }
  if (!target) { flashNotice(uiText("연결된 메시지를 불러오지 못했어요.")); return; }
  target.scrollIntoView({ block: "center" });
  target.classList.add("is-invocation-target");
  setTimeout(() => target.classList.remove("is-invocation-target"), 2000);
}

historyLoadButton.addEventListener("click", loadOlderMessages);
window.ChatInvocations.init({
  openPopover, closePopover, activeSession: () => activeSessionId,
  navigateToMessage,
});
chatScroll.addEventListener("scroll", () => {
  const top = chatScroll.scrollTop;
  const upward = top < historyScrollTop;
  historyScrollTop = top;
  if (upward && top < 160) void loadOlderMessages();
}, { passive: true });

function cancelLiveUpdate() {
  if (liveFrame !== null) cancelAnimationFrame(liveFrame);
  if (liveTimer !== null) clearTimeout(liveTimer);
  liveFrame = null;
  liveTimer = null;
}

function scheduleLiveUpdate() {
  if (liveFrame !== null || liveTimer !== null) return;
  liveTimer = setTimeout(() => {
    liveTimer = null;
    liveFrame = requestAnimationFrame(() => {
      liveFrame = null;
      const stick = isNearBottom();
      for (const live of liveRuns.values()) {
        if (!live.dirty) continue;
        if (live.resetText) {
          live.textNode.data = live.text;
          live.resetText = false;
        } else {
          live.textNode.appendData(live.text.slice(live.renderedLength));
        }
        live.renderedLength = live.text.length;
        live.statusEl.textContent = "";
        live.dirty = false;
      }
      if (stick) scrollToBottom(true);
    });
  }, 100);
}

// --- 실시간 실행 이벤트 (스트리밍/상태) ---
function handleRunEvent(payload) {
  if (payload.sessionId !== activeSessionId) return;
  const { runId, agentId, kind } = payload;
  if (kind === "run-start" || kind === "step" || kind === "status" || kind === "run-end") roomState.run(payload);
  if (kind === "context-usage") {
    contextUsage[agentId] = { used: payload.used, limit: payload.limit };
    const chip = agentChipList.querySelector(`.agent-chip[data-agent-id="${CSS.escape(agentId)}"]`);
    const indicator = chip?.querySelector(".agent-context-usage");
    if (indicator) showContextUsage(indicator, contextUsage[agentId]);
    return;
  }

  if (kind === "run-start") {
    const stick = isNearBottom();
    const agent = agentById(agentId);
    const item = document.createElement("li");
    item.className = "message is-live";
    const avatar = makeAgentAvatar(agent || { id: agentId, name: agentId });
    const body = document.createElement("div");
    body.className = "body";
    const meta = document.createElement("div");
    meta.className = "meta";
    const nameEl = document.createElement("span");
    nameEl.className = "name";
    const liveMessage = { author: agentId, agentMeta: { providerId: agent?.providerId, model: agent?.model, effort: agent?.effort } };
    messageLabelData.set(nameEl, { message: liveMessage, live: true });
    renderMessageLabel(nameEl, liveMessage, true);
    const workEl = document.createElement("span");
    workEl.className = "work-time is-running";
    workEl.setAttribute("aria-hidden", "true");
    workEl.dataset.startedAt = String(Number.isFinite(payload.startedAt) ? payload.startedAt : Date.now());
    meta.append(nameEl, workEl);
    const bubble = document.createElement("div");
    bubble.className = "bubble is-live-bubble";
    const statusEl = document.createElement("div");
    statusEl.className = "live-status";
    statusEl.textContent = "…";
    const stepsView = window.chatRunStepsUi?.createLiveStepsView?.(document, {
      onUpdate: () => {
        if (isNearBottom()) scrollToBottom(true);
      },
    }) || null;
    const textEl = document.createElement("div");
    textEl.className = "live-text";
    const textNode = document.createTextNode("");
    textEl.append(textNode);
    if (stepsView) bubble.append(statusEl, stepsView.el, textEl);
    else bubble.append(statusEl, textEl);
    body.append(meta, bubble);
    if (payload.peerMessageId && window.ChatInvocations?.provenance) {
      const caller = agentById(payload.calledBy);
      const liveSource = window.ChatInvocations.provenance(
        { kind: "peer", messageId: payload.peerMessageId, author: payload.calledBy, name: caller?.name || payload.calledBy },
        activeSessionId
      );
      if (liveSource) {
        liveSource.classList.add("is-live-invocation");
        body.append(liveSource);
      }
    }
    item.append(avatar, body);
    messageList.append(item);
    liveRuns.set(runId, { item, statusEl, stepsView, textEl, textNode, text: "", renderedLength: 0 });
    renderMentionDeliveryStatuses();
    updateWorkTimes();
    if (stick) scrollToBottom(true);
    return;
  }

  const live = liveRuns.get(runId);
  if (!live) return;
  if (kind === "step" && payload.step) {
    if (live.stepsView?.push(payload.step)) {
      live.statusEl.hidden = true;
    }
  } else if (kind === "status") {
    live.statusEl.textContent = payload.label || "";
  } else if (kind === "delta") {
    live.text += payload.text || "";
    // 스트리밍 미리보기만 제한하며 최종 메시지는 별도로 온전하게 표시합니다.
    if (live.text.length > 64 * 1024) {
      live.text = `…\n${live.text.slice(-60 * 1024)}`;
      live.resetText = true;
    }
    live.dirty = true;
    scheduleLiveUpdate();
  } else if (kind === "run-end") {
    live.item.querySelector(".work-time")?.remove();
    // 정식 메시지가 곧 도착하므로 초안은 짧게 유지하되, 실패 시 즉시 제거합니다.
    if (!payload.ok) {
      live.item.remove();
      liveRuns.delete(runId);
      renderMentionDeliveryStatuses();
    }
  }
}

// --- 타이핑 표시 ---
function renderTyping() {
  syncAgentRoom();
  typingRow.textContent = "";
  const active = [...typingAgents].map(agentById).filter(Boolean);
  typingRow.hidden = active.length === 0;
  for (const agent of active) {
    const pill = document.createElement("span");
    pill.className = "typing-pill";
    pill.style.setProperty("--agent-color", agent.color);
    const dots = document.createElement("span");
    dots.className = "dots";
    dots.append(document.createElement("i"), document.createElement("i"), document.createElement("i"));
    pill.append(makeStatusAgentAvatar(agent), dots, document.createTextNode(uiText`${agent.name} 입력 중`));
    typingRow.append(pill);
  }
  for (const chip of agentChipList.querySelectorAll(".agent-chip")) {
    chip.classList.toggle("is-typing", typingAgents.has(chip.dataset.agentId));
  }
  syncAgentMoreTyping();
  scrollToBottom();
}

// --- 발언 큐 표시와 제어 ---
// --- 작업 시간 ---
function formatWorkTime(ms) {
  const seconds = Math.max(0, Math.floor(Number(ms) / 1000) || 0);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours) return uiText`${hours}시간 ${minutes}분`;
  return minutes ? uiText`${minutes}분 ${seconds % 60}초` : uiText`${seconds}초`;
}

let workTimer = null;

// 실행 중인 표시가 있을 때만 1초마다 갱신하고, 없거나 창이 가려지면 멈춥니다.
function updateWorkTimes() {
  clearTimeout(workTimer);
  workTimer = null;
  const running = document.querySelectorAll(".work-time.is-running");
  if (!running.length || document.hidden) return;
  const now = Date.now();
  for (const element of running) {
    const text = formatWorkTime(now - Number(element.dataset.startedAt));
    element.textContent = element.classList.contains("is-compact") ? text : uiText`${text}째 작업 중`;
  }
  workTimer = setTimeout(updateWorkTimes, 1000);
}

document.addEventListener("visibilitychange", updateWorkTimes);

function normalizeTurnState(value) {
  const normalizeQueue = (queue) => Array.isArray(queue)
    ? queue.filter((turn) =>
      turn
      && typeof turn.turnId === "string"
      && typeof turn.agentId === "string"
    )
    : [];
  return {
    current: typeof value?.current === "string" ? value.current : null,
    currentAgents: Array.isArray(value?.currentAgents) ? value.currentAgents.filter((id) => typeof id === "string") : [],
    runs: Array.isArray(value?.runs)
      ? value.runs.filter((run) => run && typeof run.agentId === "string" && Number.isFinite(run.startedAt))
      : [],
    queue: normalizeQueue(value?.queue),
    deferred: normalizeQueue(value?.deferred),
    queuedUserMessages: Array.isArray(value?.queuedUserMessages)
      ? value.queuedUserMessages.filter((message) => message && typeof message.messageId === "string")
      : [],
  };
}

function renderQueuedMessageAction(item, body = item.querySelector(".body")) {
  const messageId = item.dataset.messageId;
  const queued = turnState.queuedUserMessages?.find((message) => message.messageId === messageId);
  item.querySelector(".queued-message-action")?.remove();
  if (!queued || !body || !queued.agentIds?.length) return;

  const action = document.createElement("div");
  action.className = "queued-message-action";
  const status = document.createElement("span");
  const labels = queued.agentIds.map((id) => agentById(id)?.name || id).join(", ");
  status.textContent = uiText`${labels} 전달 대기`;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "queued-message-send-now";
  const requestKey = `${activeSessionId}:${messageId}`;
  const sending = Boolean(queued.sendingNow || sendingQueuedMessages.has(requestKey));
  const supported = Boolean(queued.steerableAgentIds?.length);
  button.textContent = sending ? uiText("보내는 중…") : uiText("지금 보내기");
  button.disabled = sending || !supported || storeReadOnly || Boolean(sessionMeta?.readOnly);
  button.title = supported ? uiText("실행 중인 작업에 이 메시지 전달") : uiText("현재 실행은 작업 중 전달을 지원하지 않아 응답 후 전달해요");
  button.setAttribute("aria-label", uiText`${labels}에게 지금 보내기`);
  button.addEventListener("click", async () => {
    const sessionId = activeSessionId;
    sendingQueuedMessages.add(requestKey);
    renderQueuedMessageActions();
    try {
      const result = await window.chatApi.turnSendNow(sessionId, messageId);
      if (sessionId === activeSessionId && (result?.delivered?.length || result?.uncertain?.length)) {
        const consumed = new Set([...(result.delivered || []), ...(result.uncertain || [])]);
        turnState.queuedUserMessages = turnState.queuedUserMessages.map((message) => message.messageId === messageId
          ? { ...message, agentIds: message.agentIds.filter((id) => !consumed.has(id)),
            steerableAgentIds: message.steerableAgentIds.filter((id) => !consumed.has(id)) }
          : message).filter((message) => message.agentIds.length);
      }
      if (sessionId === activeSessionId && !result?.ok && !result?.uncertain?.length && !result?.requested?.length) {
        flashNotice(result?.error || uiText("지금 전달하지 못해 대기열에 남겼어요."), Boolean(result?.error));
      }
    } catch (error) {
      if (sessionId === activeSessionId) flashNotice(error?.message || uiText("메시지를 전달하지 못했어요."));
    } finally {
      sendingQueuedMessages.delete(requestKey);
      if (sessionId === activeSessionId) renderQueuedMessageActions();
    }
  });
  action.append(status, button);
  body.append(action);
}

function renderQueuedMessageActions() {
  for (const item of messageList.querySelectorAll(".message.is-user[data-message-id]")) {
    renderQueuedMessageAction(item);
  }
}

function makeTurnAgentDot(agent) {
  const dot = document.createElement("span");
  dot.className = "turn-agent-dot";
  dot.style.setProperty("--turn-agent-color", agent?.color || "#52525b");
  dot.setAttribute("aria-hidden", "true");
  return dot;
}

function renderTurnQueue() {
  renderQueuedMessageActions();
  renderMentionDeliveryStatuses();
  const currentAgent = turnState.current ? agentById(turnState.current) : null;
  const waiting = [
    ...turnState.queue.map((turn) => ({ ...turn, deferred: false })),
    ...turnState.deferred.map((turn) => ({ ...turn, deferred: true })),
  ];

  turnCurrent.textContent = "";
  turnCurrent.hidden = !turnState.current;
  if (turnState.current) {
    const currentIds = turnState.currentAgents.length ? turnState.currentAgents : [turnState.current];
    const avatars = currentIds.map(agentById).filter(Boolean).map(makeStatusAgentAvatar);
    turnCurrent.style.setProperty("--turn-agent-color", currentAgent?.color || "#52525b");
    turnCurrent.append(...avatars, makeTurnAgentDot(currentAgent));
    currentIds.forEach((id, index) => {
      if (index) turnCurrent.append(document.createTextNode(", "));
      turnCurrent.append(document.createTextNode(agentById(id)?.name || `@${id}`));
      const run = turnState.runs.find((candidate) => candidate.agentId === id);
      if (!run) return;
      const workEl = document.createElement("span");
      workEl.className = "work-time is-running is-compact";
      workEl.setAttribute("aria-hidden", "true");
      workEl.dataset.startedAt = String(run.startedAt);
      turnCurrent.append(workEl);
    });
    turnCurrent.append(document.createTextNode(uiText(" 작업 중")));
    updateWorkTimes();
  }

  turnQueueList.textContent = "";
  turnQueueList.hidden = waiting.length === 0;
  turnNextLabel.hidden = waiting.length === 0;
  for (const turn of waiting) {
    const agent = agentById(turn.agentId);
    const agentLabel = `@${agentMention(agent) || turn.agentId}`;
    const chip = document.createElement("span");
    chip.className = "turn-queue-chip";
    chip.setAttribute("role", "listitem");
    if (turn.deferred) chip.classList.add("is-deferred");
    chip.title = turn.deferred
      ? uiText`${agentLabel} · 토론이 끝난 뒤 대기`
      : turn.discussion
        ? `${agentLabel}${uiText(" · 토론")}`
        : turn.peerMessageId
          ? uiText`${agentLabel} · 호출 전달 대기`
          : agentLabel;

    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "turn-cancel";
    cancel.textContent = "×";
    cancel.disabled = Boolean(turn.sendingNow);
    cancel.title = uiText`${agentLabel} 턴 취소`;
    cancel.setAttribute("aria-label", uiText`${agentLabel} 대기 턴 취소`);
    cancel.addEventListener("click", async () => {
      cancel.disabled = true;
      const result = await call(window.chatApi.turnCancel(activeSessionId, turn.turnId));
      if (!result) cancel.disabled = false;
    });

    if (agent) chip.append(makeStatusAgentAvatar(agent));
    chip.append(makeTurnAgentDot(agent), document.createTextNode(agentLabel), cancel);
    turnQueueList.append(chip);
  }

  interjectButton.hidden = !turnState.current;
  clearTurnsButton.hidden = waiting.length === 0;
  turnQueueBar.hidden = !turnState.current && waiting.length === 0;
}

function recordPeerInvocation(message) {
  if (message?.authorType !== "agent" || message.error) return;
  if (!message.author) return;
  const ids = [...(message.steeredPeerMessageIds || [])];
  if (message.invocation?.kind === "peer") ids.push(message.invocation.messageId);
  for (const id of ids) {
    if (!id) continue;
    if (!completedPeerCalls.has(id)) completedPeerCalls.set(id, new Set());
    completedPeerCalls.get(id).add(message.author);
  }
}

// Use the scheduler's exact source IDs, including after a thread switch. Re-parsing
// text would attribute a queued request to unrelated mentions of the same peer.
function renderMentionDeliveryStatuses() {
  const deliveries = new Map();
  function mark(id, target, state, deferred = false) {
    if (!id || !target) return;
    if (!deliveries.has(id)) deliveries.set(id, new Map());
    deliveries.get(id).set(target, { state, deferred });
  }
  for (const [id, targets] of completedPeerCalls) {
    for (const target of targets) mark(id, target, "delivered");
  }
  for (const turn of turnState.queue || []) mark(turn.peerMessageId, turn.agentId, "queued");
  for (const turn of turnState.deferred || []) mark(turn.peerMessageId, turn.agentId, "queued", true);
  for (const run of turnState.runs || []) {
    mark(run.peerMessageId, run.agentId, "active");
    for (const id of run.steeredPeerMessageIds || []) mark(id, run.agentId, "active");
  }

  for (const item of messageList.querySelectorAll(".message[data-message-id]:not(.is-user):not(.is-system)")) {
    const targets = deliveries.get(item.dataset.messageId);
    item.querySelector(".mention-delivery-status")?.remove();
    if (!targets) continue;
    const body = item.querySelector(".body");
    if (!body) continue;
    const chips = [];
    for (const [targetId, { state, deferred }] of targets) {
      const agent = agentById(targetId);
      const label = `@${agentMention(agent) || targetId}`;
      const chip = document.createElement("span");
      chip.className = `mention-delivery-chip is-${state}`;
      chip.dataset.agentId = targetId;
      chip.dataset.state = state;
      const text = state === "active"
        ? uiText`${label} 전달됨 · 작업 중`
        : state === "queued"
          ? uiText`${label} 전달 대기`
          : uiText`${label} 전달됨`;
      chip.append(makeTurnAgentDot(agent), document.createTextNode(text));
      if (state === "queued" && deferred) chip.title = uiText`${label} · 토론이 끝난 뒤 대기`;
      chips.push(chip);
    }

    const status = document.createElement("div");
    status.className = "mention-delivery-status";
    status.setAttribute("aria-label", uiText("전달 상태"));
    status.append(...chips);
    const provenanceEl = body.querySelector(".message-invocation");
    if (provenanceEl) body.insertBefore(status, provenanceEl);
    else body.append(status);
  }
}

// --- 첨부 (작성 중) ---
function renderPendingAttachments() {
  attachmentRow.textContent = "";
  attachmentRow.hidden = pendingAttachments.length === 0;
  for (const attachment of pendingAttachments) {
    attachmentRow.append(makeAttachmentPill(attachment, { removable: true }));
  }
}

function applyPendingAttachmentResult(result) {
  if (!result) return;
  pendingAttachments = result.pendingAttachments || pendingAttachments;
  for (const failure of result.errors || []) {
    flashNotice(`${failure.name}: ${failure.error}`);
  }
  renderPendingAttachments();
}

attachButton.addEventListener("click", async () => {
  const result = await call(window.chatApi.attachmentsAdd(activeSessionId));
  applyPendingAttachmentResult(result);
});

composerBox.addEventListener("dragover", (event) => {
  event.preventDefault();
  composerBox.classList.add("is-dragover");
});
composerBox.addEventListener("dragleave", () => composerBox.classList.remove("is-dragover"));
composerBox.addEventListener("drop", async (event) => {
  event.preventDefault();
  composerBox.classList.remove("is-dragover");
  const files = [...(event.dataTransfer?.files || [])];
  const input = window.chatApi.pcTarget?.remote ? files : files.map(file => window.chatApi.pathForFile(file)).filter(Boolean);
  if (input.length === 0) return;
  const sessionId = activeSessionId;
  const result = await call(window.chatApi.attachmentsAddDropped(sessionId, input));
  if (sessionId === activeSessionId) applyPendingAttachmentResult(result);
});

composerInput.addEventListener("paste", async (event) => {
  const files = chatClipboard.clipboardImageFiles(event.clipboardData);
  if (files.length === 0) return;

  // 이미지가 포함된 붙여넣기만 가로챕니다. 일반 텍스트 붙여넣기는 브라우저 기본 동작을 유지합니다.
  event.preventDefault();
  const sessionId = activeSessionId;
  const serialized = await chatClipboard.serializeClipboardImages(files);
  for (const failure of serialized.errors) {
    flashNotice(`${failure.name}: ${failure.error}`);
  }
  if (serialized.images.length === 0 || !sessionId) return;

  const result = await call(window.chatApi.attachmentsAddPasted(sessionId, serialized.images));
  // 읽는 동안 세션을 바꿨다면 이전 세션에는 저장하되 현재 화면의 첨부 목록은 덮어쓰지 않습니다.
  if (sessionId === activeSessionId) applyPendingAttachmentResult(result);
  composerInput.focus();
});

// --- 멘션 자동완성 ---
function allAgentsAlias() {
  return globalThis.codepetI18n.locale === "ko" ? "모두" : "all";
}

function mentionTargets() {
  const targets = agents.filter((agent) => agent.available && agent.enabled).map((agent) => ({
    alias: agentMention(agent),
    label: agent.name,
    color: agent.color,
  }));
  if (targets.length) {
    targets.push({ alias: allAgentsAlias(), label: uiText("참여 중인 에이전트"), color: "#52525b" });
  }
  return targets;
}

function closeMentionPopup() {
  skillPopupRequest += 1;
  mentionState = null;
  mentionPopup.hidden = true;
  mentionPopup.textContent = "";
  composerInput.removeAttribute("aria-activedescendant");
}

const PARTIAL_MENTION = /(^|[\s([{])@([\p{L}\p{N}_-]*)$/u;
const PARTIAL_SKILL = /(^|[\s([{])\$([\p{L}\p{N}_:.-]*)$/u;
const SKILL_PROVIDER_LABELS = Object.freeze({ claude: "Claude", codex: "Codex", agy: "AGY" });
const SKILL_POPUP_LIMIT = 60;

// Skills from every CLI on this computer and in the thread's workspace, for the $ picker.
let skillCatalog = { sessionId: null, at: 0, skills: [], loading: null };
let skillPopupRequest = 0;
// Which entry the user picked for a $name, so a name two CLIs share sends the chosen one.
const pickedSkills = new Map();

function loadSkillCatalog() {
  const sessionId = activeSessionId;
  if (skillCatalog.sessionId === sessionId && (skillCatalog.loading || Date.now() - skillCatalog.at < 10_000)) {
    return skillCatalog.loading || Promise.resolve(skillCatalog.skills);
  }
  const loading = window.chatApi.listSkills(sessionId).then((result) => {
    const skills = Array.isArray(result?.skills) ? result.skills : [];
    if (skillCatalog.loading === loading) skillCatalog = { sessionId, at: Date.now(), skills, loading: null };
    return skills;
  }).catch(() => {
    if (skillCatalog.loading === loading) skillCatalog = { ...skillCatalog, loading: null, at: Date.now() };
    return [];
  });
  skillCatalog = { sessionId, at: skillCatalog.sessionId === sessionId ? skillCatalog.at : 0,
    skills: skillCatalog.sessionId === sessionId ? skillCatalog.skills : [], loading };
  return loading;
}

function skillColor(providerId) {
  return agents.find((agent) => (agent.providerId || agent.id) === providerId)?.color || "#71717a";
}

function skillTargets(query) {
  const needle = query.toLowerCase();
  const scored = [];
  for (const skill of skillCatalog.skills) {
    const name = skill.name.toLowerCase();
    const rank = name.startsWith(needle) ? 0 : name.includes(needle) ? 1
      : needle && String(skill.description || "").toLowerCase().includes(needle) ? 2 : -1;
    if (rank >= 0) scored.push({ rank, skill });
  }
  scored.sort((a, b) => a.rank - b.rank || a.skill.name.localeCompare(b.skill.name));
  return scored.slice(0, SKILL_POPUP_LIMIT).map(({ skill }) => ({
    kind: "skill",
    alias: skill.name,
    key: skill.id,
    id: skill.id,
    label: SKILL_PROVIDER_LABELS[skill.provider] || skill.provider,
    description: skill.description,
    color: skillColor(skill.provider),
  }));
}

function updateMentionPopup() {
  const caret = composerInput.selectionStart;
  const value = composerInput.value.slice(0, caret);
  const skillMatch = value.match(PARTIAL_SKILL);
  if (skillMatch) {
    updateSkillPopup(caret, skillMatch[2]);
    return;
  }
  const match = value.match(PARTIAL_MENTION);
  if (!match) {
    closeMentionPopup();
    return;
  }
  const query = match[2].toLowerCase();
  const options = mentionTargets().filter((target) =>
    target.alias.toLowerCase().startsWith(query)
  );
  if (options.length === 0) {
    closeMentionPopup();
    return;
  }
  const start = caret - query.length;
  const previousAlias =
    mentionState && mentionState.options[mentionState.index]
      ? mentionState.options[mentionState.index].alias
      : null;
  const keptIndex = options.findIndex((option) => option.alias === previousAlias);
  mentionState = { start, query, options, index: keptIndex >= 0 ? keptIndex : 0 };

  mentionPopup.textContent = "";
  options.forEach((option, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "mention-option";
    button.setAttribute("role", "option");
    if (index === mentionState.index) button.classList.add("is-active");
    button.style.setProperty("--agent-color", option.color);

    const dot = document.createElement("i");
    dot.className = "dot";
    const alias = document.createElement("span");
    alias.className = "alias";
    alias.textContent = `@${option.alias}`;
    const desc = document.createElement("span");
    desc.className = "desc";
    desc.textContent = option.label;
    button.append(dot, alias, desc);
    button.addEventListener("mousedown", (event) => {
      event.preventDefault();
      acceptMention(index);
    });
    mentionPopup.append(button);
  });
  mentionPopup.hidden = false;
}

function updateSkillPopup(caret, query) {
  const sessionId = activeSessionId;
  if (skillCatalog.sessionId !== sessionId || Date.now() - skillCatalog.at >= 10_000) {
    closeMentionPopup();
    const request = ++skillPopupRequest;
    loadSkillCatalog().then(() => {
      // Redraw only if the user is still typing the same $ token in the same thread.
      if (request !== skillPopupRequest || sessionId !== activeSessionId || document.activeElement !== composerInput) return;
      const now = composerInput.value.slice(0, composerInput.selectionStart).match(PARTIAL_SKILL);
      if (now) updateSkillPopup(composerInput.selectionStart, now[2]);
    });
    return;
  }
  const options = skillTargets(query);
  if (options.length === 0) {
    closeMentionPopup();
    return;
  }
  const previousKey = mentionState?.kind === "skill" ? mentionState.options[mentionState.index]?.key : null;
  const keptIndex = options.findIndex((option) => option.key === previousKey);
  mentionState = { kind: "skill", start: caret - query.length, query, options, index: keptIndex >= 0 ? keptIndex : 0 };

  mentionPopup.textContent = "";
  options.forEach((option, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "mention-option skill-option";
    button.id = `skill-pick-${index}`;
    button.setAttribute("role", "option");
    button.setAttribute("aria-selected", String(index === mentionState.index));
    if (index === mentionState.index) button.classList.add("is-active");
    button.style.setProperty("--agent-color", option.color);
    button.title = option.description || option.alias;

    const dot = document.createElement("i");
    dot.className = "dot";
    const text = document.createElement("span");
    text.className = "skill-text";
    const alias = document.createElement("span");
    alias.className = "alias";
    alias.textContent = `$${option.alias}`;
    const summary = document.createElement("span");
    summary.className = "skill-summary";
    summary.textContent = option.description || "";
    text.append(alias, summary);
    const desc = document.createElement("span");
    desc.className = "desc";
    desc.textContent = option.label;
    button.append(dot, text, desc);
    button.addEventListener("mousedown", (event) => {
      event.preventDefault();
      acceptMention(index);
    });
    mentionPopup.append(button);
  });
  mentionPopup.hidden = false;
  sizeSkillPopup();
  focusSkillOption();
}

function sizeSkillPopup() {
  if (mentionPopup.hidden || mentionState?.kind !== "skill") return;
  const room = Math.max(24, composerBox.getBoundingClientRect().top - 24);
  mentionPopup.style.setProperty("--skill-popup-room", `${room}px`);
}

window.addEventListener("resize", sizeSkillPopup);

function focusSkillOption() {
  const active = mentionPopup.children[mentionState.index];
  if (!active) return;
  composerInput.setAttribute("aria-activedescendant", active.id);
  active.scrollIntoView?.({ block: "nearest" });
}

function acceptMention(index) {
  if (!mentionState) return;
  const option = mentionState.options[index];
  if (!option) return;
  if (option.kind === "skill") insertSkill(option);
  else insertAgentMention(option.alias);
}

function insertSkill(option) {
  const { value, selectionStart, selectionEnd } = composerInput;
  const partial = value.slice(0, selectionStart).match(PARTIAL_SKILL);
  if (!partial) return;
  const start = selectionStart - partial[2].length - 1;
  const end = selectionStart === selectionEnd
    ? selectionEnd + (value.slice(selectionEnd).match(/^[\p{L}\p{N}_:.-]*/u)?.[0].length ?? 0)
    : selectionEnd;
  const existingSpace = /[ \t]/u.test(value[end] || "");
  pickedSkills.set(option.alias.toLowerCase(), option.id);
  replaceComposerText(`$${option.alias}${existingSpace ? value[end] : " "}`, start, end + Number(existingSpace));
}

// The picks whose $name is still in the text being sent.
function pickedSkillIds(text) {
  const names = new Set([...String(text).matchAll(/(^|[\s([{])\$([\p{L}\p{N}_][\p{L}\p{N}_:.-]*)/gu)]
    .map((match) => match[2].replace(/[.:]+$/, "").toLowerCase()));
  return [...pickedSkills].filter(([name]) => names.has(name)).map(([, id]) => id);
}

function insertAgentMention(alias) {
  const { value, selectionStart, selectionEnd } = composerInput;
  const before = value.slice(0, selectionStart);
  const partial = before.match(PARTIAL_MENTION);
  const start = partial ? selectionStart - partial[2].length - 1 : selectionStart;
  const leading = !partial && before && !/[\s([{]$/u.test(before) ? " " : "";
  const end = partial && selectionStart === selectionEnd
    ? selectionEnd + (value.slice(selectionEnd).match(/^[\p{L}\p{N}_-]*/u)?.[0].length ?? 0)
    : selectionEnd;
  const existingSpace = /[ \t]/u.test(value[end] || "");
  const trailing = existingSpace ? value[end] : " ";
  replaceComposerText(`${leading}@${alias}${trailing}`, start, end + Number(existingSpace));
}

function replaceComposerText(text, start, end) {
  composerInput.setRangeText(text, start, end, "end");
  closeMentionPopup();
  autoresize();
  composerInput.focus();
}

function appendStarterDraft(prompt) {
  const draft = composerInput.value;
  const separator = draft.trim() ? "\n\n" : "";
  replaceComposerText(`${separator}${prompt}\n\n`, separator ? draft.length : 0, draft.length);
}

emptyDiscussionButton.addEventListener("click", () => {
  appendStarterDraft(`@${allAgentsAlias()} ${uiText("다음 주제로 의견을 나누고, 합의한 점과 남은 쟁점을 정리해 주세요.")}`);
});
emptyReviewButton.addEventListener("click", () => {
  appendStarterDraft(uiText("다음 변경사항을 리뷰해 주세요. 버그와 회귀 가능성을 우선으로 보고, 관련 파일과 줄 번호를 알려 주세요."));
});

function moveMentionSelection(delta) {
  if (!mentionState) return;
  const count = mentionState.options.length;
  mentionState.index = (mentionState.index + delta + count) % count;
  [...mentionPopup.children].forEach((child, index) => {
    child.classList.toggle("is-active", index === mentionState.index);
    if (mentionState.kind === "skill") child.setAttribute("aria-selected", String(index === mentionState.index));
  });
  if (mentionState.kind === "skill") focusSkillOption();
  else mentionPopup.children[mentionState.index]?.scrollIntoView?.({ block: "nearest" });
}

// --- 입력창 ---
function autoresize() {
  composerInput.style.height = "auto";
  composerInput.style.height = `${Math.min(composerInput.scrollHeight, 132)}px`;
}

async function sendCurrentMessage() {
  if (sendButton.disabled) return;
  const text = composerInput.value.trim();
  if (!text && pendingAttachments.length === 0) return;
  const sessionId = activeSessionId;
  const attachmentIds = pendingAttachments.map((attachment) => attachment.id);
  const replyTo = pendingReplyTo;
  const skillIds = pickedSkillIds(text);
  composerInput.value = "";
  pickedSkills.clear();
  closeMentionPopup();
  autoresize();
  const result = await call(window.chatApi.send(sessionId, text, attachmentIds, replyTo, skillIds));
  if (result && sessionId === activeSessionId) {
    pendingAttachments = [];
    renderPendingAttachments();
    if (pendingReplyTo === replyTo) clearPendingReply();
  }
  composerInput.focus();
}

composerInput.addEventListener("input", () => {
  autoresize();
  updateMentionPopup();
});

composerInput.addEventListener("click", updateMentionPopup);

composerInput.addEventListener("keydown", (event) => {
  if (event.isComposing) return;
  if (event.key === "Escape" && skillCatalog.loading && mentionPopup.hidden) {
    event.preventDefault();
    closeMentionPopup();
    return;
  }
  const ctrlEnter = currentAppearance?.sendKey === "ctrl-enter";
  const enterToSend = event.key === "Enter" && event.ctrlKey === ctrlEnter && !event.shiftKey && !event.altKey && !event.metaKey;
  if (mentionState && !mentionPopup.hidden) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveMentionSelection(1);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      moveMentionSelection(-1);
      return;
    }
    if (event.key === "Tab" || (event.key === "Enter" && !event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey)) {
      event.preventDefault();
      acceptMention(mentionState.index);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      closeMentionPopup();
      return;
    }
  }
  if (enterToSend) {
    event.preventDefault();
    sendCurrentMessage();
  }
});

composerInput.addEventListener("blur", () => {
  setTimeout(closeMentionPopup, 120);
});

sendButton.addEventListener("click", sendCurrentMessage);
clearReplyButton.addEventListener("click", () => {
  clearPendingReply();
  composerInput.focus();
});
interjectButton.addEventListener("click", async () => {
  if (!activeSessionId) return;
  const sessionId = activeSessionId;
  interjectButton.disabled = true;
  await call(window.chatApi.turnInterject(sessionId));
  if (sessionId === activeSessionId) interjectButton.disabled = false;
});
clearTurnsButton.addEventListener("click", async () => {
  if (!activeSessionId) return;
  const hasCurrent = Boolean(turnState.current);
  const prompt = hasCurrent
    ? uiText("현재 응답과 대기 중인 모든 턴을 중지할까요?")
    : uiText("대기 중인 모든 턴을 비울까요?");
  if (!(await globalThis.codepetDialog.confirm(prompt, { danger: true })) || !activeSessionId) return;
  const sessionId = activeSessionId;
  clearTurnsButton.disabled = true;
  await call(window.chatApi.stop(sessionId));
  if (sessionId === activeSessionId) clearTurnsButton.disabled = false;
});

let creatingThread = false;
async function createThread(projectId, button, inheritProject = false, folderId = null) {
  if (creatingThread || storeReadOnly) return;
  creatingThread = true;
  button.disabled = true;
  try {
    const result = await call(window.chatApi.sessionsCreate(projectId, inheritProject, folderId));
    if (result) {
      applyFullState(result);
      if (narrowLayout.matches) setSidebarCollapsed(true, false);
      if (result.worktreeNotice) flashNotice(result.worktreeNotice, true);
    }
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
    const result = await call(window.chatApi.sessionsFork(sessionId, untilMessageId));
    if (result) {
      resetSessionSearchState();
      applyFullState(result);
      flashNotice(uiText("스레드를 분기했습니다."), false);
    }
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
        if (!doctorBackdrop.hidden) renderDoctor();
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
    const full = await call(window.chatApi.state({ backgroundProviders: true }));
    if (full) applyFullState(full);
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
  if (Object.hasOwn(full, "activeSessionId")) activeSessionId = full.activeSessionId;
  if (previousSessionId !== activeSessionId) workReview.close();
  if (previousSessionId !== activeSessionId) window.chatCompetition?.close();
  if (previousSessionId !== activeSessionId) {
    roomState.reset();
    closeMentionPopup();
    pickedSkills.clear();
  }
  if (previousSessionId !== activeSessionId) setSidePanelOpen(false);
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
  if (!doctorBackdrop.hidden) renderDoctor();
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
  document.getElementById("approval-warning").hidden = scope === "command" || scope === "tool";
  approvalApprove.textContent = scope === "command" ? uiText("이 명령만 승인")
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
  const sessionId = activeSessionId;
  const full = await call(window.chatApi.state({ backgroundProviders: true }));
  if (full && sessionId === activeSessionId) applyFullState(full);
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

const deviceRoomUi = (() => {
  const entry = document.getElementById("btn-device-room");
  const page = document.getElementById("device-room-page");
  const workspace = document.getElementById("chat-workspace");
  if (isRemoteMirror || !entry || !page || typeof window.chatApi?.deviceRoom !== "function" || !window.codepetDeviceRoom) return null;
  let view = null;

  function close() {
    if (page.hidden) return;
    view?.close();
    page.hidden = true;
    workspace.classList.remove("is-device-room");
    entry.setAttribute("aria-pressed", "false");
    entry.classList.remove("is-active");
  }

  function open() {
    window.workspacePages?.close?.();
    view ||= window.codepetDeviceRoom.mount({
      root: page,
      request: (input) => window.chatApi.deviceRoom(input),
      subscribe: typeof window.chatApi?.onDeviceRoomChanged === "function"
        ? (listener) => window.chatApi.onDeviceRoomChanged(listener)
        : null,
      onBack: close,
      platform: "desktop",
      renderMarkdown: (node, text, message, agent) => renderAgentMessageContent(node, {
        text, contentParts: message.contentParts, author: message.agentId,
        agentMeta: { providerId: agent?.providerId || message.agentId?.split(":").pop() },
      }),
    });
    workspace.classList.add("is-device-room");
    page.hidden = false;
    entry.setAttribute("aria-pressed", "true");
    entry.classList.add("is-active");
    void view.open();
  }

  entry.hidden = false;
  entry.addEventListener("click", () => (page.hidden ? open() : close()));
  document.addEventListener("workspace-page-open", close);
  // Selecting a thread, starting one or switching PCs returns to the regular chat.
  document.getElementById("session-list")?.addEventListener("click", (event) => {
    if (event.target.closest(".session-select")) close();
  });
  document.getElementById("btn-new-session")?.addEventListener("click", close);
  document.getElementById("pc-switch-list")?.addEventListener("click", close);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !page.hidden && !event.defaultPrevented && !document.querySelector(".popover:not([hidden])")) close();
  });
  return { open, close, isOpen: () => !page.hidden };
})();

(async () => {
  const full = await call(window.chatApi.state({ backgroundProviders: true }));
  if (full) {
    applyFullState(full);
    if (!isRemoteMirror && !providersLoading && localStorage.getItem(DOCTOR_SEEN_KEY) !== "true") openDoctor({ firstRun: true });
  }
  composerInput.focus();
})();
