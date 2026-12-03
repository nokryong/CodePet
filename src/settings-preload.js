const { contextBridge, ipcRenderer } = require("electron");
function resolveRendererLocale() {
  try {
    if (typeof ipcRenderer?.sendSync === "function") {
      const live = ipcRenderer.sendSync("ui:get-locale");
      if (typeof live === "string" && live) return live;
    }
  } catch {}
  const systemLocale = process.argv.find((arg) => arg.startsWith("--codepet-ui-locale="));
  return systemLocale?.split("=")[1] || "ko";
}
const resolvedLocale = resolveRendererLocale();
contextBridge.exposeInMainWorld("codepetSystemLocale", resolvedLocale);

const CHANNELS = Object.freeze({
  GET: "settings:get",
  SAVE: "settings:save",
  FONTS: "settings:fonts",
  CHAT_MODELS: "settings:chat-models",
  ACCOUNT: "settings:account",
  USAGE: "settings:usage",
  CHECK_UPDATE: "settings:check-update",
  DOWNLOAD_UPDATE: "settings:download-update",
  UPDATE_PROGRESS: "settings:update-progress",
  APPEARANCE: "appearance:update",
  NAVIGATE: "settings:navigate",
});

contextBridge.exposeInMainWorld("settingsApi", {
  locale: resolvedLocale,
  get: () => ipcRenderer.invoke(CHANNELS.GET),
  save: (value) => ipcRenderer.invoke(CHANNELS.SAVE, value),
  localModel: (input) => ipcRenderer.invoke("settings:local-model", input),
  fonts: () => ipcRenderer.invoke(CHANNELS.FONTS),
  chatModels: (force = false) => ipcRenderer.invoke(CHANNELS.CHAT_MODELS, { force }),
  account: (value) => ipcRenderer.invoke(CHANNELS.ACCOUNT, value),
  usage: () => ipcRenderer.invoke(CHANNELS.USAGE),
  instructions: () => ipcRenderer.invoke("settings:instructions"),
  saveInstruction: (value) => ipcRenderer.invoke("settings:instructions-save", value),
  checkUpdate: (force = false) => ipcRenderer.invoke(CHANNELS.CHECK_UPDATE, { force: force === true }),
  downloadUpdate: () => ipcRenderer.invoke(CHANNELS.DOWNLOAD_UPDATE),
  onUpdateProgress: (handler) => {
    if (typeof handler !== "function") return () => {};
    const listener = (_event, value) => handler(value);
    ipcRenderer.on(CHANNELS.UPDATE_PROGRESS, listener);
    return () => ipcRenderer.removeListener(CHANNELS.UPDATE_PROGRESS, listener);
  },
  onAppearance: (handler) => {
    if (typeof handler !== "function") return () => {};
    const listener = (_event, value) => handler(value);
    ipcRenderer.on(CHANNELS.APPEARANCE, listener);
    return () => ipcRenderer.removeListener(CHANNELS.APPEARANCE, listener);
  },
  onNavigate: (handler) => {
    if (typeof handler !== "function") return () => {};
    const listener = (_event, section) => handler(section);
    ipcRenderer.on(CHANNELS.NAVIGATE, listener);
    return () => ipcRenderer.removeListener(CHANNELS.NAVIGATE, listener);
  },
  minimize: () => ipcRenderer.send("settings:minimize"),
  maximize: () => ipcRenderer.send("settings:maximize"),
  close: () => ipcRenderer.send("settings:close"),
  onMaximizedState: (handler) => {
    if (typeof handler !== "function") return () => {};
    const listener = (_event, isMaximized) => handler(isMaximized);
    ipcRenderer.on("settings:maximized-state", listener);
    return () => ipcRenderer.removeListener("settings:maximized-state", listener);
  },
});
