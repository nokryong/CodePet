const fs = require("node:fs/promises");
const path = require("node:path");
const { t: uiText, rendererArguments } = require("../ui-i18n");

const SCHEME = "codepet-remote";
const ORIGIN = `${SCHEME}://desktop`;
const PARTITION = "persist:codepet-desktop-remote";
const PEER_HOST = String.raw`codepet-[a-f0-9]{8}(?:-[0-9]+)?\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ts\.net`;
const PEER_ROUTE = new RegExp(`^/pc/${PEER_HOST}/v1/`);
const PEER_HOST_PATTERN = new RegExp(`^${PEER_HOST}$`);
const API_METHODS = new Set(["GET", "POST", "PATCH", "DELETE"]);
const CSP = "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
const SCRIPT_TYPE = "application/javascript; charset=utf-8";
const ASSETS = new Map([
  ["/", ["remote-web/index.html", "text/html; charset=utf-8"]],
  ["/styles.css", ["remote-web/styles.css", "text/css; charset=utf-8"]],
  ...["app", "app-update", "protocol-client", "state", "markdown-lite"].map(name =>
    [`/${name}.js`, [`remote-web/${name}.js`, SCRIPT_TYPE]]),
  ...["ui-messages", "ui-i18n"].map(name => [`/${name}.js`, [`${name}.js`, SCRIPT_TYPE]]),
  ...[["claude", "검토완료"], ["gpt", "내가볼게"], ["gemini", "검토완료"]].map(([agent, emote]) =>
    [`/avatar-${agent}.webp`, [`chat-icon/emoticons/new/${agent}/${emote}.webp`, "image/webp"]]),
]);
const REMOTE_TYPES = new Set([
  "application/json", "text/event-stream", "image/png", "image/jpeg", "image/gif", "image/webp",
]);

function registerDesktopRemoteScheme(protocol) {
  protocol.registerSchemesAsPrivileged([{
    scheme: SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  }]);
}

function isDesktopPeerHost(host) {
  return typeof host === "string" && host.length <= 253 && PEER_HOST_PATTERN.test(host) && !/\s/.test(host);
}

function desktopRemoteUrl(host) {
  if (!isDesktopPeerHost(host)) throw new Error(uiText("연결할 PC를 선택해 주세요."));
  const url = new URL(ORIGIN + "/");
  url.searchParams.set("embed", "1");
  url.searchParams.set("pc", host);
  return url.href;
}

function createDesktopRemoteHandler(remote, { readFile = fs.readFile } = {}) {
  return async (request) => {
    const url = new URL(request.url);
    if (url.protocol !== `${SCHEME}:` || url.host !== "desktop" || url.username || url.password) {
      return new Response(null, { status: 404 });
    }
    const respond = (body, status, type) => new Response(body, { status, headers: {
      "Content-Type": type,
      "Content-Security-Policy": CSP,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    } });
    if (request.method === "GET" && url.pathname === "/local/status") {
      const { enabled, pcName, tailnet } = remote.status();
      return respond(JSON.stringify({
        pcName,
        state: !enabled ? "Disabled" : (tailnet?.state || "Unavailable"),
        ready: remote.hasDesktopClient(),
      }), 200, "application/json");
    }
    const allowedPeerRoute = PEER_ROUTE.test(url.pathname) && API_METHODS.has(request.method);
    const listing = url.pathname === "/peers" && request.method === "GET";
    if (listing || allowedPeerRoute) {
      const headers = new Headers();
      for (const name of ["Authorization", "Content-Type", "Accept", "Last-Event-ID"]) {
        const value = request.headers.get(name);
        if (value) headers.set(name, value);
      }
      try {
        const response = await remote.requestDesktop(url.pathname + url.search, {
          method: request.method, headers, body: request.body, signal: request.signal, duplex: "half",
        });
        if (response) {
          const type = response.headers.get("Content-Type") || "";
          const safeType = REMOTE_TYPES.has(type.split(";")[0].toLowerCase()) ? type : "text/plain; charset=utf-8";
          return respond(response.body, response.status, safeType);
        }
      } catch {}
      return respond(JSON.stringify({ error: "remote_unavailable", message: uiText("원격 연결 모듈에 연결하지 못했어요.") }),
        503, "application/json");
    }
    const asset = ASSETS.get(url.pathname);
    if (!asset || request.method !== "GET") return new Response(null, { status: 404 });
    try {
      return respond(await readFile(path.join(__dirname, "..", asset[0])), 200, asset[1]);
    } catch {
      return new Response(null, { status: 404 });
    }
  };
}

function createDesktopRemoteSession(session) {
  let remoteSession;
  let activeRemote;
  let handle;
  return (remote) => {
    if (activeRemote !== remote) {
      handle = createDesktopRemoteHandler(remote);
      activeRemote = remote;
    }
    if (!remoteSession) {
      const next = session.fromPartition(PARTITION);
      next.setPermissionRequestHandler((_, _permission, callback) => callback(false));
      next.setPermissionCheckHandler(() => false);
      next.protocol.handle(SCHEME, (request) => handle(request));
      remoteSession = next;
    }
    return remoteSession;
  };
}

function desktopRemotePreferences(remoteSession) {
  return {
    session: remoteSession, contextIsolation: true, sandbox: true, nodeIntegration: false,
    navigateOnDragDrop: false, preload: path.join(__dirname, "desktop-preload.js"),
    additionalArguments: rendererArguments(),
  };
}

function guardDesktopRemoteContents(contents) {
  const prevent = (event) => event.preventDefault();
  contents.on("will-frame-navigate", prevent);
  contents.on("will-redirect", prevent);
  contents.on("will-attach-webview", prevent);
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
}

function createDesktopRemoteWindow({ BrowserWindow, session, getRemoteSession = createDesktopRemoteSession(session) }) {
  let window = null;
  return async (remote) => {
    if (window && !window.isDestroyed()) {
      window.show();
      window.focus();
      return;
    }
    const next = new BrowserWindow({
      title: uiText("CodePet 원격"), width: 840, height: 760, minWidth: 360, minHeight: 480, show: false,
      webPreferences: desktopRemotePreferences(getRemoteSession(remote)),
    });
    window = next;
    next.removeMenu();
    guardDesktopRemoteContents(next.webContents);
    next.once("closed", () => {
      window = null;
    });
    try {
      await next.loadURL(`${ORIGIN}/`);
      if (!next.isDestroyed()) next.show();
    } catch (error) {
      if (!next.isDestroyed()) next.destroy();
      throw error;
    }
  };
}

module.exports = {
  registerDesktopRemoteScheme, createDesktopRemoteHandler, createDesktopRemoteWindow,
  createDesktopRemoteSession, desktopRemotePreferences, guardDesktopRemoteContents, desktopRemoteUrl, isDesktopPeerHost,
};
