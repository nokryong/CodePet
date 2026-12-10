const os = require("node:os");
const { t: uiText } = require("../ui-i18n");
const {
  desktopRemotePreferences, desktopRemoteUrl, guardDesktopRemoteContents, isDesktopPeerHost,
} = require("./desktop-window");

const PEER_POLL_MS = 10_000;
const BOUNDS_KEYS = ["x", "y", "width", "height"];

function normalizeRemoteBounds(rect) {
  if (!rect || !BOUNDS_KEYS.every(key => Number.isFinite(rect[key]) && Math.abs(rect[key]) <= 2 ** 31 - 1)
      || rect.width <= 0 || rect.height <= 0) return null;
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}

function boundsInWindow(win, rect) {
  if (!rect) return null;
  const zoom = win.webContents.getZoomFactor();
  const content = win.getContentBounds();
  const x = Math.max(0, Math.ceil(rect.x * zoom));
  const y = Math.max(0, Math.ceil(rect.y * zoom));
  const width = Math.min(content.width, Math.floor((rect.x + rect.width) * zoom)) - x;
  const height = Math.min(content.height, Math.floor((rect.y + rect.height) * zoom)) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

function createDesktopPcView(win, { WebContentsView, getRemoteSession, onCrash = () => {} }) {
  let view = null;
  let rect = null;
  let host = null;
  let shown = false;
  let loaded = false;
  let loading = null;

  function updateBounds() {
    if (!view || win.isDestroyed()) return;
    const bounds = shown ? boundsInWindow(win, rect) : null;
    if (bounds) view.setBounds(bounds);
    view.setVisible(Boolean(bounds && loaded));
  }

  function releaseView() {
    const current = view;
    view = null;
    host = null;
    loaded = false;
    loading = null;
    if (!current) return;
    const contents = current.webContents;
    if (!win.isDestroyed()) win.contentView.removeChildView(current);
    if (contents && !contents.isDestroyed()) contents.close();
  }

  win.on("resize", updateBounds);
  return {
    async show(remote, target) {
      const url = desktopRemoteUrl(target);
      if (!view) {
        const current = new WebContentsView({ webPreferences: desktopRemotePreferences(getRemoteSession(remote)) });
        view = current;
        guardDesktopRemoteContents(current.webContents, { embedded: true });
        current.webContents.on("render-process-gone", () => {
          if (view !== current) return;
          const wasShown = shown;
          shown = false;
          releaseView();
          if (wasShown && !win.isDestroyed()) {
            win.webContents.focus();
            onCrash();
          }
        });
        current.setVisible(false);
        win.contentView.addChildView(current);
      }
      shown = true;
      if (host !== target || (loaded && view.webContents.getURL() !== url)) {
        host = target;
        loaded = false;
        updateBounds();
        loading = view.webContents.loadURL(url);
      }
      const request = loading;
      updateBounds();
      try {
        await request;
      } catch {
        if (loading !== request) return;
        host = null;
        loading = null;
        shown = false;
        updateBounds();
        throw new Error(uiText("원격 창을 열지 못했어요."));
      }
      if (loading === request) {
        loaded = true;
        updateBounds();
      }
    },
    showLocal() {
      const focused = view?.webContents.isFocused?.();
      shown = false;
      updateBounds();
      if (focused && !win.isDestroyed()) win.webContents.focus();
    },
    ownsVisibleFrame(event) {
      const contents = view?.webContents;
      return Boolean(shown && loaded && contents && !contents.isDestroyed() && event?.sender === contents
        && event.senderFrame === contents.mainFrame && contents.getURL().startsWith("codepet-remote://desktop/chat/?"));
    },
    setBounds(value) {
      rect = normalizeRemoteBounds(value);
      updateBounds();
    },
    close() {
      win.removeListener("resize", updateBounds);
      shown = false;
      releaseView();
    },
  };
}

async function discoverPeers(remote, previous, signal) {
  const request = await remote.requestDesktop("/peers", { method: "GET", signal });
  if (!request?.ok) throw new Error("Remote peer discovery is unavailable");
  const body = await request.json();
  if (!Array.isArray(body?.peers)) throw new Error("Invalid remote peer list");
  const candidates = new Map();
  for (const entry of body.peers) {
    if (isDesktopPeerHost(entry?.host)) candidates.set(entry.host, entry.online === true);
  }
  const previousNames = new Map(previous.map(peer => [peer.host, peer.name]));
  return Promise.all([...candidates].map(async ([host, online]) => {
    let name = previousNames.get(host) || host;
    if (online && name === host) {
      try {
        const health = await remote.requestDesktop(`/pc/${host}/v1/health`, { method: "GET", signal });
        if (health?.ok) {
          const { pcName } = await health.json();
          if (typeof pcName === "string") name = pcName.trim().slice(0, 160) || host;
        }
      } catch {}
    }
    return { host, online, name };
  }));
}

function createDesktopPcDirectory({ getRemote, onChange }) {
  const closed = new AbortController();
  let timer;
  let pending;
  let snapshot = { self: { pcId: null, pcName: os.hostname() }, peers: [] };

  async function read() {
    const remote = getRemote();
    const status = remote?.status();
    const self = { pcId: status?.pcId || null, pcName: status?.pcName || os.hostname() };
    let peers = snapshot.peers.map(peer => ({ ...peer, online: false }));
    if (remote?.hasDesktopClient() && !closed.signal.aborted) {
      const signal = AbortSignal.any([closed.signal, AbortSignal.timeout(5_000)]);
      try { peers = await discoverPeers(remote, snapshot.peers, signal); } catch {}
      if (!remote.hasDesktopClient()) peers = peers.map(peer => ({ ...peer, online: false }));
    }
    if (closed.signal.aborted) return snapshot;
    const next = { self, peers };
    if (JSON.stringify(next) !== JSON.stringify(snapshot)) {
      snapshot = next;
      onChange(next);
    }
    return snapshot;
  }

  function refresh() {
    pending ||= read().finally(() => { pending = null; });
    return pending;
  }

  return {
    list() {
      if (!timer) {
        timer = setInterval(() => void refresh().catch(() => {}), PEER_POLL_MS);
        timer.unref();
      }
      return refresh();
    },
    refresh,
    close() {
      closed.abort();
      clearInterval(timer);
    },
  };
}

module.exports = { createDesktopPcDirectory, createDesktopPcView };
