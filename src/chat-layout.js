// 채팅 창: 사이드바·작업 패널 너비와 접기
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
// 최초 적용은 세션 행 렌더러까지 로드된 뒤 chat.js에서 합니다.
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
