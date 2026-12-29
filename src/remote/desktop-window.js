const fs = require("node:fs/promises");
const path = require("node:path");
const { avatarFolders, emoticonFile } = require("../chat-artwork");
const { BUNDLED_EMOTES } = require("../remote-web/protocol-client");
const { t: uiText, rendererArguments } = require("../ui-i18n");
const { windowIcon } = require("../window-icon");

const { WEB_ASSET_FILES, SHARED_ASSET_FILES } = require("./web-assets");

const SCHEME = "codepet-remote";
const ORIGIN = `${SCHEME}://desktop`;
const PARTITION = "persist:codepet-desktop-remote";
const PEER_HOST = String.raw`codepet-[a-f0-9]{8}(?:-[0-9]+)?\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ts\.net`;
const PEER_ROUTE = new RegExp(`^/pc/${PEER_HOST}/v1/`);
const MIRROR_ROUTE = new RegExp(`^/pc/${PEER_HOST}/v4/(invoke|events)$`);
const PEER_HOST_PATTERN = new RegExp(`^${PEER_HOST}$`);
const API_METHODS = new Set(["GET", "POST", "PATCH", "DELETE"]);
const CSP = "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
const SCRIPT_TYPE = "application/javascript; charset=utf-8";
const CHAT_STYLES = [
  "chat", "chat-side-panel", "chat-side-diff", "chat-side-memory", "chat-memory-sleep",
  "chat-agent-room", "chat-sidebar", "chat-sidebar-threads", "chat-sidebar-footer", "chat-thread",
  "chat-work-review", "chat-competition", "chat-composer", "chat-content", "chat-overlays",
  "chat-responsive", "app-theme", "workspace-pages",
];
const CHAT_SCRIPTS = [
  "ui-messages", "ui-i18n", "chat-local-path", "chat-web-url", "chat-markdown", "chat-code-highlight",
  "chat-diff-lines", "chat-clipboard", "sprite-layout", "tool-approval-select", "chat-model-labels", "chat-artwork",
  "appearance-settings", "app-dialog", "workspace-pages", "chat-terminal", "chat-images",
  "chat-invocations-ui", "chat-work-review", "chat-competition-ui", "chat-sidebar-layout",
  "chat-memory-panel", "qr-svg", "settings-memory-sync", "settings-instructions-sync",
  "settings-remote-access", "chat-remote-pcs", "chat-remote-mirror", "chat-run-steps-ui",
  "chat-agent-room-scene", "chat-agent-room", "quota-display", "chat-state", "chat-layout",
  "chat-appearance", "chat-doctor", "chat-avatars", "chat-sidebar", "chat-sidebar-folders",
  "chat-sidebar-sessions", "chat-header", "chat-workspace", "chat-workspace-files",
  "chat-workspace-browser", "chat-workspace-diff", "chat-agent-chips", "chat-agent-picker",
  "chat-rich-text", "chat-messages", "chat-stream", "chat-turn-queue", "chat-composer-assist",
  "chat-composer", "chat-thread-actions", "chat",
];
const MIRROR_BOOTSTRAP = [
  "../state.js", "../protocol-client.js", "desktop-chat-contract.js", "desktop-chat-legacy.js", "../host-tools.js", "remote-chat-api.js",
].map(src => `<script src="${src}"></script>`).join("\n");
const ASSETS = new Map([
  ["/", ["remote-web/index.html", "text/html; charset=utf-8"]],
  ["/xterm.js", ["../node_modules/@xterm/xterm/lib/xterm.js", SCRIPT_TYPE]],
  ["/xterm.css", ["../node_modules/@xterm/xterm/css/xterm.css", "text/css; charset=utf-8"]],
  ["/addon-fit.js", ["../node_modules/@xterm/addon-fit/lib/addon-fit.js", SCRIPT_TYPE]],
  ["/chat/", ["chat.html", "text/html; charset=utf-8"]],
  ...CHAT_STYLES.map(name => [`/chat/${name}.css`, [`${name}.css`, "text/css; charset=utf-8"]]),
  ...CHAT_SCRIPTS.map(name => [`/chat/${name}.js`, [`${name}.js`, SCRIPT_TYPE]]),
  ...require("../chat-agent-room-scene").assets.map(name =>
    [`/chat/agent-room-assets/${name}.webp`, [`agent-room-assets/${name}.webp`, "image/webp"]]),
  ...["desktop-chat-contract", "desktop-chat-legacy", "remote-chat-api"].map(name => [`/chat/${name}.js`, [`remote/${name}.js`, SCRIPT_TYPE]]),
  ...WEB_ASSET_FILES.filter(file => file !== "index.html").map(file =>
    ["/" + file, ["remote-web/" + file, file.endsWith(".css") ? "text/css; charset=utf-8" : SCRIPT_TYPE]]),
  ...SHARED_ASSET_FILES.map(file => ["/" + file, [file, SCRIPT_TYPE]]),
  ...["claude", "gpt", "gemini"].map(agent =>
    [`/avatar-${agent}.png`, [`chat-assets/${agent}.png`, "image/png"]]),
  ...BUNDLED_EMOTES.map(({ folder, key, file }) =>
    ["/" + file, [`chat-icon/emoticons/new/${folder}/${key}.webp`, "image/webp"]]),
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

function desktopRemoteUrl(host, { mirror = true } = {}) {
  if (!isDesktopPeerHost(host)) throw new Error(uiText("연결할 PC를 선택해 주세요."));
  const url = new URL(ORIGIN + (mirror ? "/chat/" : "/"));
  url.searchParams.set("embed", "1");
  url.searchParams.set("pc", host);
  return url.href;
}

function mirrorAsset(pathname) {
  if (!pathname.startsWith("/chat/")) return null;
  let relative;
  try { relative = decodeURIComponent(pathname.slice("/chat/".length)); } catch { return null; }
  const avatar = /^chat-assets\/([a-z]+)\.png$/u.exec(relative);
  if (avatar && avatarFolders.includes(avatar[1])) return [relative, "image/png"];
  const emote = /^chat-icon\/emoticons\/(?:new\/)?([a-z]+)\/([^/]+)$/u.exec(relative);
  if (emote) {
    const name = emoticonFile(emote[1], emote[2]);
    if (name) return [`chat-icon/emoticons/new/${emote[1]}/${name}`, "image/webp"];
  }
  return null;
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
    const mirror = MIRROR_ROUTE.exec(url.pathname);
    const allowedPeerRoute = (PEER_ROUTE.test(url.pathname) && API_METHODS.has(request.method))
      || (mirror?.[1] === "invoke" && request.method === "POST")
      || (mirror?.[1] === "events" && request.method === "GET");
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
    const asset = ASSETS.get(url.pathname) || mirrorAsset(url.pathname);
    if (!asset || request.method !== "GET") return new Response(null, { status: 404 });
    try {
      const body = await readFile(path.join(__dirname, "..", asset[0]));
      const content = url.pathname === "/chat/"
        ? body.toString("utf8").replace(/<script\s/iu, script => `${MIRROR_BOOTSTRAP}\n    ${script}`)
        : body;
      return respond(content, 200, asset[1]);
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

function guardDesktopRemoteContents(contents, { embedded = false } = {}) {
  const prevent = (event) => event.preventDefault();
  contents.on("will-frame-navigate", (event) => {
    if (embedded && event.isMainFrame) {
      try {
        const source = new URL(contents.getURL());
        const dest = new URL(event.url);
        const host = source.searchParams.get("pc");
        const mirror = dest.pathname === "/chat/";
        if (isDesktopPeerHost(host) && dest.href === desktopRemoteUrl(host, { mirror })
          && source.href === desktopRemoteUrl(host, { mirror: !mirror })) return;
      } catch {}
    }
    prevent(event);
  });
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
      ...(windowIcon() ? { icon: windowIcon() } : {}),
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
