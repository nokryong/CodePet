const uiI18n = require("../ui-i18n");
const { registerUpdateIpc } = require("../app-updates");

function registerSettingsIpc({
  ipcMain, shell, uiText, getInstalledFonts, chatFeature, openCodexLoginTerminal, switchCodexAccount,
  switchProviderAccount, deleteProviderAccount, startProviderLogin, appUpdateChecker, updater,
  readGeneralSettings, getSettingsData,
}) {
  updater.on("progress", (state) => {
    chatFeature.getWindow()?.webContents.send("settings:update-progress", state);
  });
  registerUpdateIpc({ ipcMain, shell, checker: appUpdateChecker, updater, autoUpdateEnabled: () => readGeneralSettings().autoUpdate });
  ipcMain.on("ui:get-locale", (event) => {
    event.returnValue = uiI18n.locale;
  });
  ipcMain.handle("settings:get", async () => ({
    ok: true,
    data: await getSettingsData(),
  }));
  ipcMain.handle("settings:usage", async () => ({
    ok: true,
    data: await getSettingsData({ forceUsage: true }),
  }));
  ipcMain.handle("settings:instructions", async () => ({
    ok: true,
    data: require("../agent-instructions").readInstructions(),
  }));
  ipcMain.handle("settings:instructions-save", async (_event, input) => {
    try {
      return { ok: true, data: require("../agent-instructions").saveInstruction(input || {}) };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });
  ipcMain.handle("settings:fonts", async () => ({
    ok: true,
    data: await getInstalledFonts(),
  }));
  ipcMain.handle("settings:chat-models", async (_event, input) => {
    try {
      return { ok: true, data: await chatFeature.loadModelCatalog(input?.force === true) };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });

  ipcMain.handle("settings:account", async (_event, input) => {
    try {
      const action = input?.action;
      let succeeded = false;

      if (["agy", "claude"].includes(input?.provider)) {
        if (action === "login") succeeded = await startProviderLogin(input.provider);
        else if (action === "switch" && typeof input.profileKey === "string") succeeded = await switchProviderAccount(input.provider, input.profileKey);
        else if (action === "delete" && typeof input.profileKey === "string") succeeded = Boolean(deleteProviderAccount(input.provider, input.profileKey));
        else return { ok: false, error: uiText("알 수 없는 계정 작업입니다.") };
        return succeeded ? { ok: true, data: await getSettingsData() } : { ok: false, error: uiText("작업을 완료하지 못했습니다.") };
      }

      if (input?.provider && input.provider !== "codex") {
        return { ok: false, error: uiText("지원하지 않는 계정 유형입니다.") };
      }

      if (action === "login") {
        succeeded = await openCodexLoginTerminal();
      } else if (action === "switch" && typeof input.profileKey === "string") {
        succeeded = await switchCodexAccount(input.profileKey);
      } else if (action === "delete" && typeof input.profileKey === "string") {
        succeeded = Boolean(deleteProviderAccount("codex", input.profileKey));
      } else {
        return { ok: false, error: uiText("알 수 없는 계정 작업입니다.") };
      }

      if (!succeeded) {
        return {
          ok: false,
          error: uiText("작업을 완료하지 못했습니다. 펫 말풍선의 안내를 확인해 주세요."),
        };
      }
      return { ok: true, data: await getSettingsData() };
    } catch (error) {
      return { ok: false, error: error.message || String(error) };
    }
  });
}

module.exports = { registerSettingsIpc };
