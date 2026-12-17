const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { t } = require("../ui-i18n");
const { inputUrl } = require("../chat/chat-workspace-browser");
const { startWorkspaceTerminal } = require("../chat/chat-workspace-terminal");

function assertAccess(context) {
  if (context.revoked || !context.canManageHost) throw new Error(t("대상 PC의 원격 접속 설정에서 PC 관리 및 터미널을 허용해 주세요."));
}

function validatePath(value) {
  if (typeof value !== "string" || !path.isAbsolute(value) || value.length > 4096 || /[\0\r\n]/.test(value)
    || (process.platform === "win32" && !/^[A-Z]:[\\/]/i.test(value))) throw new Error(t("폴더를 찾을 수 없습니다."));
  const real = fs.realpathSync(value);
  if (!fs.statSync(real).isDirectory()) throw new Error(t("폴더를 찾을 수 없습니다."));
  return real;
}

function selectedFolder(context, token) {
  assertAccess(context);
  const folder = context.folder;
  if (!folder || folder.token !== token || folder.expires < Date.now() || validatePath(folder.path) !== folder.path) {
    throw new Error(t("작업 폴더가 변경되었습니다. 다시 선택해 주세요."));
  }
  context.folder = null;
  return folder.path;
}

async function browse(context, input) {
  const base = validatePath(input.path || os.homedir());
  let dir = base;
  if (input.action === "mkdir") {
    if (typeof input.name !== "string" || !input.name.trim() || /[\\/:*?"<>|\0-\x1f]|[. ]$/.test(input.name)
      || input.name.length > 200 || selectedFolder(context, input.token) !== base) throw new Error(t("폴더를 찾을 수 없습니다."));
    dir = path.join(base, input.name);
    await fs.promises.mkdir(dir);
  }
  const entries = await fs.promises.readdir(dir, { withFileTypes: true });
  assertAccess(context);
  const names = entries.filter(e => e.isDirectory() && !e.isSymbolicLink()).map(e => e.name).sort((a,b) => a.localeCompare(b));
  const offset = Number.isSafeInteger(input.offset) && input.offset > 0 ? input.offset : 0;
  const token = randomUUID();
  context.folder = { token, path: dir, expires: Date.now() + 300000 };
  return { path: dir, parent: path.dirname(dir), token, names: names.slice(offset, offset + 200), total: names.length };
}

function openBrowser(BrowserWindow) {
  // No saved host sessions, native prompts, downloads or Node integration.
  const win = new BrowserWindow({ show: false, width: 1100, height: 760, useContentSize: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false,
      offscreen: true, backgroundThrottling: false, partition: "preview-" + randomUUID() } });
  const wc = win.webContents;
  wc.setWindowOpenHandler(() => ({ action: "deny" }));
  wc.session.setPermissionCheckHandler(() => false);
  wc.session.setPermissionRequestHandler((_wc, _permission, cb) => cb(false));
  wc.session.on("will-download", e => e.preventDefault());
  wc.session.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !/^(https?:|data:|blob:|wss?:)/i.test(details.url) }));
  wc.on("will-attach-webview", event => event.preventDefault());
  wc.setFrameRate(8);
  return win;
}

async function browser(tool, input) {
  const wc = tool.win.webContents;
  const url = inputUrl(input.url);
  if (input.op === "navigate") {
    if (!url) throw new Error(t("올바른 HTTP 또는 HTTPS 주소를 입력하세요."));
    await wc.loadURL(url);
  } else if (input.op === "back" && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
  else if (input.op === "reload") wc.reload();
  else if (input.op === "click" || input.op === "scroll") {
    const x = Math.floor(input.x * 1100), y = Math.floor(input.y * 760);
    if (!(x >= 0 && x < 1100 && y >= 0 && y < 760)) throw new Error("Invalid coordinates");
    if (input.op === "scroll") wc.sendInputEvent({ type: "mouseWheel", x, y, deltaX: 0, deltaY: input.up ? 450 : -450 });
    else for (const type of ["mouseDown", "mouseUp"]) wc.sendInputEvent({ type, x, y, button: "left", clickCount: 1 });
  } else if (input.op === "type") {
    if (typeof input.text !== "string" || input.text.length > 4096) throw new Error("Invalid input");
    await wc.insertText(input.text);
    if (input.enter) for (const type of ["keyDown", "keyUp"]) wc.sendInputEvent({ type, keyCode: "Enter" });
  }
  await new Promise(resolve => setTimeout(resolve, 160));
  const image = await wc.capturePage();
  if (image.isEmpty()) throw new Error(t("페이지를 열 수 없습니다."));
  return { image: image.toJPEG(78).toString("base64"), url: wc.getURL() };
}

async function hostAction(input, context, env) {
  const { action, sessionId, id } = input;
  if (action === "status") {
    const { busyMessageMode, notifyOnComplete } = env.generalSettings();
    return { canManageHost: context.canManageHost === true, busyMessageMode, notifyOnComplete, usage: env.usageMini };
  }
  if (action === "usage") return env.options.remoteUsage();
  assertAccess(context);
  env.requireWritableStore();
  if (action === "browse" || action === "mkdir") return browse(context, input);
  if (action === "settings") {
    const { provider, mode, notifyOnComplete } = input;
    if (typeof notifyOnComplete === "boolean") return env.options.remotePreferences({ notifyOnComplete });
    if (!["codex", "claude", "agy"].includes(provider) || !["steer", "queue"].includes(mode)) throw new Error("Invalid setting");
    return env.options.remotePreferences({ busyMessageMode: { ...env.generalSettings().busyMessageMode, [provider]: mode } });
  }
  if (action === "update") {
    const check = () => {
      assertAccess(context);
      if (env.busy() || context.tool) throw new Error(t("작업이 끝난 뒤 다시 시도해 주세요."));
    };
    if (input.install === true) check();
    return env.options.remoteUpdate(input.install === true, input.version, check);
  }
  if (action === "close") {
    if (context.tool?.id === id) context.disposeTools?.();
    return {};
  }
  if (!["browser", "terminal"].includes(action) || typeof id !== "string" || !/^[a-f0-9-]{36}$/i.test(id)) throw new Error("Invalid tool");
  const workspace = env.workspace(sessionId);
  if (input.op === "open") {
    context.disposeTools?.();
    const tool = { action, sessionId, workspace, id };
    context.tool = tool;
    context.disposeTools = () => {
      if (context.tool !== tool) return;
      clearTimeout(tool.timer);
      context.tool = null;
      context.disposeTools = null;
      if (tool.win && !tool.win.isDestroyed()) tool.win.destroy();
      tool.pty?.stop();
    };
    try {
      if (action === "browser") tool.win = openBrowser(env.BrowserWindow);
      else {
        tool.pty = (env.startTerminal || startWorkspaceTerminal)(workspace, input, event => { tool.output = event; });
        if (tool.pty.fallback) throw new Error(t("터미널을 시작할 수 없습니다."));
      }
    } catch (error) { context.disposeTools(); throw error; }
  }
  const tool = context.tool;
  if (!tool || tool.id !== id || tool.action !== action || tool.workspace !== workspace || tool.sessionId !== sessionId) {
    throw new Error(t("현재 스레드에서 작업 탭을 먼저 열어 주세요."));
  }
  clearTimeout(tool.timer);
  tool.timer = setTimeout(context.disposeTools, 60000);
  tool.timer.unref?.();
  if (input.op === "open" || input.op === "keepAlive") return {};
  if (action === "browser") return browser(tool, input);
  if (input.op === "write") tool.pty.write(input.text);
  else if (input.op === "resize") tool.pty.resize(input.cols, input.rows);
  else if (input.op === "poll") {
    if (input.sequence && input.sequence === tool.output?.sequence) {
      tool.output = null;
      tool.pty.acknowledge(input.sequence);
    }
    return { output: tool.output || null };
  } else throw new Error("Invalid terminal action");
  return {};
}

module.exports = { hostAction, selectedFolder };
