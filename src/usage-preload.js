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
contextBridge.exposeInMainWorld("codepetSystemLocale", resolveRendererLocale());
contextBridge.exposeInMainWorld("usageApi", {
  get: () => ipcRenderer.invoke("usage-monitor:get"),
  history: () => ipcRenderer.invoke("usage-monitor:history"),
  refresh: () => ipcRenderer.invoke("usage-monitor:refresh"),
  action: (action) => ipcRenderer.send("usage-monitor:action", action),
  onAppearance: (handler) => {
    const listener = (_event, value) => handler(value);
    ipcRenderer.on("appearance:update", listener);
    return () => ipcRenderer.removeListener("appearance:update", listener);
  },
  onUpdate: (handler) => {
    const listener = (_event, value) => handler(value);
    ipcRenderer.on("usage-monitor:update", listener);
    return () => ipcRenderer.removeListener("usage-monitor:update", listener);
  },
});
