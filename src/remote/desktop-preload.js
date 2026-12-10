const { contextBridge } = require("electron");

const prefix = "--codepet-ui-locale=";
const locale = process.argv.find(arg => arg.startsWith(prefix))?.slice(prefix.length);
contextBridge.exposeInMainWorld("codepetSystemLocale", locale || "ko");
