// 채팅 창: 작업 패널 탭·에이전트 룸·변경사항 목록
const MAX_DIFF_LINES = 2500;
let changesRequest = 0;
let diffRequest = 0;
let sideTab = "changes";
let sideTabRequest = 0;
let sideTabSuspended = false;
const sessionSidePanels = new Map();
let sidePanelScroll = {};
// Only preserve presentation, not process state or workspace contents.
const PANEL_SCROLL_TARGETS = {
  changes: [".changes-list"],
  files: [".files-tree:not(.file-search-results):not([hidden])"],
  memory: [".memory-body"],
  room: [":scope"],
};

function captureSidePanelScroll(tab) {
  const panel = document.getElementById(`side-tab-${tab}`);
  if (!panel || panel.hidden) return;
  const saved = sidePanelScroll[tab] ||= {};
  for (const selector of PANEL_SCROLL_TARGETS[tab] || []) {
    const node = selector === ":scope" ? panel : panel.querySelector(selector);
    if (node && node.scrollHeight > node.clientHeight) saved[selector] = node.scrollTop;
  }
}

function restoreSidePanelScroll(tab, request) {
  if (request !== sideTabRequest || sidePanel?.hidden || sideTab !== tab) return;
  const panel = document.getElementById(`side-tab-${tab}`);
  for (const [selector, top] of Object.entries(sidePanelScroll[tab] || {})) {
    const node = selector === ":scope" ? panel : panel?.querySelector(selector);
    if (node) node.scrollTop = top;
  }
}

function saveSessionSidePanel(sessionId) {
  if (!sessionId || !sidePanel) return;
  if (!sidePanel.hidden) captureSidePanelScroll(sideTab);
  sessionSidePanels.set(sessionId, { open: !sidePanel.hidden, tab: sideTab, scroll: sidePanelScroll });
}

function restoreSessionSidePanel(sessionId) {
  const state = sessionSidePanels.get(sessionId);
  sideTab = state?.tab || "changes";
  sidePanelScroll = state?.scroll || {};
  if (sessionId && state?.open) setSidePanelOpen(true, { restore: true });
}

function pruneSessionSidePanels(entries) {
  const ids = new Set(entries.map(({ id }) => id));
  for (const id of sessionSidePanels.keys()) if (!ids.has(id)) sessionSidePanels.delete(id);
}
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

function setSidePanelOpen(open, { deactivate = true, restore = false } = {}) {
  if (!sidePanelBody || !sidePanelButton || !sidePanel) return;
  if (sidePanel.hidden === !open) return;
  if (!open && deactivate) captureSidePanelScroll(sideTab);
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
    void selectSideTab((selected || fallback)?.dataset.tab || sideTab, false, { restore });
  } else {
    appEl.classList.remove("is-side-panel-full", "is-side-panel-wide");
    sidePanel.classList.remove("is-full-width");
    sideTabSuspended = false;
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
    if (deactivate) window.chatApi.activateWorkspaceTool(activeSessionId, null).catch(() => {});
  }
}

async function selectSideTab(tab, focusTerminal = false, { restore = false } = {}) {
  if (!sidePanel || sidePanel.hidden) return;
  if (tab !== sideTab) captureSidePanelScroll(sideTab);
  if (tab !== "room") closeAgentRoom();
  if (sideTabSuspended) document.getElementById(`side-tab-${sideTab}`)?.replaceChildren();
  sideTabSuspended = false;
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
  // Never restart a shell or create a browser just from restoring the UI.
  // A local browser can restore an already-loaded view without navigation.
  const showResume = () => {
    sideTabSuspended = true;
    const resume = workspaceControl("button", "button", uiText("작업 탭 열기"));
    resume.type = "button";
    resume.addEventListener("click", () => {
      if (sessionId === activeSessionId && request === sideTabRequest) void selectSideTab(tab, true);
    });
    panel.replaceChildren(changesNotice(uiText("작업 탭을 다시 열려면 버튼을 눌러 주세요.")), resume);
  };
  if (restore && (tab === "terminal" || (tab === "browser" && window.chatApi.mountHostTool))) {
    showResume();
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
  const restoreBrowser = restore && tab === "browser";
  const result = await window.chatApi.activateWorkspaceTool(sessionId, restoreBrowser ? "browser-restore" : tab).catch(() => null);
  if (request !== sideTabRequest || sessionId !== activeSessionId) return;
  if (restoreBrowser && (!result?.ok || !result.retained)) {
    showResume();
    return;
  }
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
    await refreshWorkspaceChanges();
    restoreSidePanelScroll(tab, request);
    return;
  }
  if (tab === "room") {
    roomView ||= window.chatAgentRoom.mount(panel, roomState, {
      text: uiText, mention: insertAgentMention, mentionFor: roomMention,
    });
    restoreSidePanelScroll(tab, request);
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
      await memoryView.ready;
    } else {
      await memoryView?.reload?.();
    }
    restoreSidePanelScroll(tab, request);
    return;
  }
  if ((tab === "files" || tab === "terminal") && !sessionMeta?.workspace) {
    panel.replaceChildren(changesNotice(uiText("스레드의 작업 폴더를 선택해 주세요.")));
    return;
  }
  if (!panel.childElementCount) {
    if (tab === "files") {
      await mountWorkspaceFiles(panel, sessionId);
      restoreSidePanelScroll(tab, request);
      return;
    }
    if (tab === "terminal") {
      const fallback = () => {
        terminalView = { update: mountWorkspaceCommand(panel, sessionId) };
      };
      terminalView = workspaceTerminal.mount(panel, sessionId, fallback, currentAppearance);
    }
    if (tab === "browser") browserView = mountWorkspaceBrowser(panel, sessionId);
  }
  if (tab === "files") restoreSidePanelScroll(tab, request);
  if (tab === "browser") {
    if (result.browserState) browserView?.update(result.browserState);
    browserView?.resize();
  }
  if (tab === "terminal") {
    if (focusTerminal) terminalView?.focus?.();
    void terminalView?.start?.();
  }
}

for (const button of sideTabs) {
  button.addEventListener("click", (event) => {
    if (sideTab !== button.dataset.tab || sideTabSuspended) void selectSideTab(button.dataset.tab, event.detail > 0);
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
    if (sideTab !== target.dataset.tab || sideTabSuspended) void selectSideTab(target.dataset.tab);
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
