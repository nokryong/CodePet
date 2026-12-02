const { contextBridge, ipcRenderer } = require("electron");
const systemLocale = process.argv.find((arg) => arg.startsWith("--codepet-ui-locale="));
contextBridge.exposeInMainWorld("codepetSystemLocale", systemLocale?.split("=")[1] || "ko");
contextBridge.exposeInMainWorld("usageApi", {
  get: () => ipcRenderer.invoke("usage-monitor:get"),
  refresh: () => ipcRenderer.invoke("usage-monitor:refresh"),
  action: (action) => ipcRenderer.send("usage-monitor:action", action),
  onUpdate: (handler) => {
    const listener = (_event, value) => handler(value);
    ipcRenderer.on("usage-monitor:update", listener);
    return () => ipcRenderer.removeListener("usage-monitor:update", listener);
  },
});
