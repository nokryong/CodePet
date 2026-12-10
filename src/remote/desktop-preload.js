const { contextBridge, ipcRenderer } = require("electron");

const prefix = "--codepet-ui-locale=";
const locale = process.argv.find(arg => arg.startsWith(prefix))?.slice(prefix.length);
contextBridge.exposeInMainWorld("codepetSystemLocale", locale || "ko");

if (location.protocol === "codepet-remote:" && location.host === "desktop" && location.pathname === "/chat/") {
  contextBridge.exposeInMainWorld("codepetMirrorWindow", {
    openSettings: section => ipcRenderer.invoke("chat:remote:pcs:openLocalSettings", section),
  });
}
