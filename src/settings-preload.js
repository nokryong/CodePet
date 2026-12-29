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
  memorySync: {
    getStatus: () => ipcRenderer.invoke("chat:memory-sync:getStatus"),
    openLogin: () => ipcRenderer.invoke("chat:memory-sync:openLogin"),
    enable: (options) => ipcRenderer.invoke("chat:memory-sync:enable", { ...options, consent: true }),
    disable: (options) => ipcRenderer.invoke("chat:memory-sync:disable", options),
    setProjectSync: (projectId, on) => ipcRenderer.invoke("chat:memory-sync:setProjectSync", { projectId, on }),
    syncNow: () => ipcRenderer.invoke("chat:memory-sync:syncNow"),
    onStatus: (handler) => {
      if (typeof handler !== "function") return () => {};
      const listener = (_event, value) => handler(value);
      ipcRenderer.on("chat:memory-sync:status", listener);
      return () => ipcRenderer.removeListener("chat:memory-sync:status", listener);
    },
  },
  instructionsSync: {
    getStatus: () => ipcRenderer.invoke("chat:instructions-sync:getStatus"),
    setEnabled: (enabled) => ipcRenderer.invoke("chat:instructions-sync:setEnabled", { enabled: enabled === true }),
    upload: (options) => ipcRenderer.invoke("chat:instructions-sync:upload", options || {}),
    resolveConflict: (input) => ipcRenderer.invoke("chat:instructions-sync:resolveConflict", input || {}),
    syncNow: () => ipcRenderer.invoke("chat:instructions-sync:syncNow"),
    onStatus: (handler) => {
      if (typeof handler !== "function") return () => {};
      const listener = (_event, value) => handler(value);
      ipcRenderer.on("chat:instructions-sync:status", listener);
      return () => ipcRenderer.removeListener("chat:instructions-sync:status", listener);
    },
  },
  remote: {
    openDesktop: () => ipcRenderer.invoke("chat:remote:openDesktop"),
    getStatus: () => ipcRenderer.invoke("chat:remote:getStatus"),
    enable: () => ipcRenderer.invoke("chat:remote:enable"),
    disable: (options) => ipcRenderer.invoke("chat:remote:disable", options),
    startPairing: () => ipcRenderer.invoke("chat:remote:startPairing"),
    cancelPairing: () => ipcRenderer.invoke("chat:remote:cancelPairing"),
    setHostAccess: (deviceId, enabled) => ipcRenderer.invoke("chat:remote:setHostAccess", { deviceId, enabled }),
    setToolApprovalAccess: (deviceId, mode) => ipcRenderer.invoke("chat:remote:setToolApprovalAccess", { deviceId, mode }),
    setAutoApproveAccess: (deviceId, enabled) => ipcRenderer.invoke("chat:remote:setAutoApproveAccess", { deviceId, enabled }),
    revoke: (deviceId) => ipcRenderer.invoke("chat:remote:revoke", { deviceId }),
    openLogin: () => ipcRenderer.invoke("chat:remote:openLogin"),
    onStatus: (handler) => {
      if (typeof handler !== "function") return () => {};
      const listener = (_event, value) => handler(value);
      ipcRenderer.on("chat:remote:status", listener);
      return () => ipcRenderer.removeListener("chat:remote:status", listener);
    },
  },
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
