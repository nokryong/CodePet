const fs = require("node:fs");
const path = require("node:path");
const { releaseHiddenWindow } = require("../idle-window-release");
const { rendererArguments, t: uiText } = require("../ui-i18n");

// 채팅 창 생성. 설정창과 같은 프레임리스 패턴을 따릅니다.
function createChatWindow({ BrowserWindow, onReady, onClosed, platform = process.platform, resourcesPath = process.resourcesPath }) {
  // On Windows the taskbar button needs its own multi-size ICO, even when the preview already shows an icon.
  const icon = platform === "win32" && [
    resourcesPath && path.join(resourcesPath, "icon.ico"),
    path.join(__dirname, "..", "..", "build", "icon.ico"),
  ].find((candidate) => candidate && fs.existsSync(candidate));
  const win = new BrowserWindow({
    width: 900,
    height: 700,
    minWidth: 560,
    minHeight: 480,
    show: false,
    frame: false,
    ...(icon ? { icon } : {}),
    title: uiText("CodePet 채팅"),
    backgroundColor: "#ffffff",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "..", "chat-preload.js"),
      additionalArguments: rendererArguments(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  win.webContents.setWindowOpenHandler?.(() => ({ action: "deny" }));
  win.webContents.on?.("will-navigate", (event) => event.preventDefault());
  // Chat widgets run in sandboxed srcdoc frames; they may not navigate anywhere else.
  win.webContents.on?.("will-frame-navigate", (event) => {
    if (!event.isMainFrame && !/^about:(?:srcdoc|blank)$/.test(event.url)) event.preventDefault();
  });
  releaseHiddenWindow(win);

  win.on("maximize", () => {
    win.webContents.send("chat:maximized-state", true);
  });
  win.on("unmaximize", () => {
    win.webContents.send("chat:maximized-state", false);
  });

  win.setMenuBarVisibility(false);
  win.once("ready-to-show", () => {
    win.show();
    win.focus();
    if (typeof onReady === "function") onReady(win);
  });
  win.on("closed", () => {
    if (typeof onClosed === "function") onClosed();
  });
  win.loadFile(path.join(__dirname, "..", "chat.html"));
  return win;
}

module.exports = { createChatWindow };
