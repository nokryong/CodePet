const { t: uiText } = require("../ui-i18n");
function webUrl(value) {
  if (typeof value !== "string" || value.length > 4096 || !/^https?:\/\//i.test(value)) return null;
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function inputUrl(value) {
  if (typeof value !== "string") return null;
  const input = value.trim();
  if (!input) return null;
  if (/^(localhost|127\.0\.0\.1|\[::1\])([:/?#]|$)/i.test(input)) return webUrl(`http://${input}`);
  if (/^[\w-]+(?:\.[\w-]+)+(?::\d+)?(?:[/?#]|$)/.test(input) || /^[\w-]+(?:[/?#]|$)/.test(input)) {
    return webUrl(`https://${input}`);
  }
  return webUrl(input);
}

const { pickElement, cancelPick } = require("./chat-browser-picker");

const downloadGuards = new WeakMap();
function guardDownloads(browserSession) {
  let guard = downloadGuards.get(browserSession);
  if (!guard) {
    guard = { count: 0, deny: event => event.preventDefault() };
    browserSession.on("will-download", guard.deny);
    downloadGuards.set(browserSession, guard);
  }
  guard.count++;
  return () => {
    if (--guard.count === 0) {
      browserSession.off("will-download", guard.deny);
      downloadGuards.delete(browserSession);
    }
  };
}

function createWorkspaceBrowser(win, onEvent, View = require("electron").WebContentsView) {
  if (!View || !win.contentView) throw new Error(uiText("이 환경에서는 내장 브라우저를 열 수 없습니다."));
  const view = new View({
    webPreferences: {
      partition: "codepet-workspace-browser",
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      navigateOnDragDrop: false,
    },
  });
  const contents = view.webContents;
  const browserSession = contents.session;
  let closed = false;
  let error = "";
  let picking = null;
  // Navigating, crashing or closing drops the injected picker, so settle the request.
  const abandonPick = () => picking?.(null);
  contents.on("did-start-navigation", (details) => { if (details?.isMainFrame !== false) abandonPick(); });
  contents.on("render-process-gone", abandonPick);
  browserSession.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
  browserSession.setPermissionCheckHandler(() => false);
  const releaseDownloadGuard = guardDownloads(browserSession);
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  const guardNavigation = (event, oldUrl) => {
    const url = event.url || oldUrl;
    if (url !== "about:blank" && !webUrl(url)) event.preventDefault();
  };
  contents.on("will-frame-navigate", guardNavigation);
  contents.on("will-redirect", guardNavigation);
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.on("will-prevent-unload", (event) => event.preventDefault());

  const alive = () => !closed && !contents.isDestroyed() && !contents.isCrashed?.();
  const state = () => alive() ? {
    url: webUrl(contents.getURL()) || "",
    back: contents.navigationHistory.canGoBack(),
    forward: contents.navigationHistory.canGoForward(),
    loading: contents.isLoading(),
    error,
  } : { url: "", back: false, forward: false, loading: false, error };
  const publish = () => { if (alive()) onEvent(state()); };
  contents.on("did-start-loading", () => { error = ""; publish(); });
  contents.on("did-navigate", publish);
  contents.on("did-stop-loading", publish);
  contents.on("did-navigate-in-page", publish);
  contents.on("did-fail-load", (_event, code, description, _url, isMainFrame) => {
    if (isMainFrame && code !== -3) {
      error = description;
      publish();
    }
  });

  win.contentView.addChildView(view);
  view.setVisible(false);

  return {
    alive, state,
    async navigate(input) {
      const url = inputUrl(input);
      if (!url) throw new Error(uiText("올바른 HTTP 또는 HTTPS 주소를 입력하세요."));
      try {
        await contents.loadURL(url);
      } catch (failure) {
        if (!closed && failure.code !== "ERR_ABORTED") throw new Error(uiText("페이지를 열 수 없습니다."));
      }
    },
    action(action) {
      const history = contents.navigationHistory;
      if (action === "back" && history.canGoBack()) history.goBack();
      else if (action === "forward" && history.canGoForward()) history.goForward();
      else if (action === "reload") contents.reload();
    },
    bounds(bounds) {
      if (!bounds || !["x", "y", "width", "height"].every((key) => Number.isFinite(bounds[key]))) {
        view.setVisible(false);
        return;
      }
      const zoom = win.webContents.getZoomFactor();
      const content = win.getContentBounds();
      const x = Math.max(0, Math.round(bounds.x * zoom));
      const y = Math.max(0, Math.round(bounds.y * zoom));
      const width = Math.min(content.width - x, Math.floor(bounds.width * zoom));
      const height = Math.min(content.height - y, Math.floor(bounds.height * zoom));
      if (width <= 0 || height <= 0) {
        view.setVisible(false);
        return;
      }
      view.setBounds({ x, y, width, height });
      view.setVisible(true);
    },
    async pick() {
      if (picking) {
        await this.cancelPick();
        return { cancelled: true };
      }
      if (!webUrl(contents.getURL())) throw new Error(uiText("먼저 페이지를 열어 주세요."));
      const abandoned = new Promise((resolve) => { picking = resolve; });
      try {
        const result = await Promise.race([pickElement(contents), abandoned]);
        return result || { cancelled: true };
      } finally {
        picking = null;
      }
    },
    async cancelPick() {
      if (!picking) return;
      abandonPick();
      if (alive()) await cancelPick(contents);
    },
    close() {
      if (closed) return;
      abandonPick();
      closed = true;
      releaseDownloadGuard();
      if (!win.isDestroyed()) win.contentView.removeChildView(view);
      if (!contents.isDestroyed()) contents.close();
    },
  };
}

module.exports = { createWorkspaceBrowser, inputUrl };
