const { t: uiText } = require("../../ui-i18n");
const { GITHUB_DEVICE_LOGIN_URL } = require("../chat-memory-sync");
const { createDesktopPcDirectory } = require("../../remote/desktop-pcs");

function registerSyncIpc({
  services, options, openSettings, ipcMain, shell, ensureStore, broadcast, requireWritableStore, wrap,
  requireLocalLinkWindow, desktopView,
}) {
  // Start pulling configured memory even when CodePet launches into the tray.
  if (options.startMemorySync) setImmediate(() => { if (!services.shuttingDown) ensureStore(); });
  function syncHandler(action) {
    return wrap(async (input, event) => {
      requireLocalLinkWindow(event);
      if (action === "getStatus") {
        ensureStore();
        return services.memorySync ? services.memorySync.getStatus() : { enabled: false, readOnly: true };
      }
      requireWritableStore();
      if (action === "enable") return services.memorySync.enable({
        consent: input.consent === true, useExisting: typeof input.useExisting === "boolean" ? input.useExisting : undefined,
        account: typeof input.account === "string" ? input.account : undefined,
      });
      if (action === "disable") return services.memorySync.disable({ deleteRemote: input.deleteRemote === true });
      if (action === "setProjectSync") return services.memorySync.setProjectSync(input.projectId, input.on);
      await services.memorySync.syncNow();
      return services.memorySync.status();
    });
  }
  for (const action of ["getStatus", "enable", "disable", "setProjectSync", "syncNow"]) {
    ipcMain.handle(`chat:memory-sync:${action}`, syncHandler(action));
  }
  for (const action of ["getStatus", "configure", "runNow", "undo"]) {
    ipcMain.handle(`chat:memory-sleep:${action}`, wrap((input, event) => {
      requireLocalLinkWindow(event);
      ensureStore();
      if (action === "getStatus") return services.memorySleep?.status() || { enabled: false, time: "04:00", running: false, syncEnabled: false, history: [] };
      requireWritableStore();
      return services.memorySleep[action](input);
    }));
  }
  for (const action of ["getStatus", "setEnabled", "upload", "resolveConflict", "syncNow"]) {
    ipcMain.handle(`chat:instructions-sync:${action}`, wrap(async (input = {}, event) => {
      requireLocalLinkWindow(event);
      if (action === "getStatus") {
        ensureStore();
        return services.instructionsSync ? services.instructionsSync.status() : { enabled: false, memorySyncEnabled: false, readOnly: true, items: [], conflicts: [] };
      }
      requireWritableStore();
      if (action === "setEnabled") return services.instructionsSync.setEnabled(input.enabled === true);
      if (action === "upload") return services.instructionsSync.upload({ id: typeof input.id === "string" ? input.id : undefined });
      if (action === "resolveConflict") return services.instructionsSync.resolveConflict({ id: input.id, choice: input.choice });
      return services.instructionsSync.syncNow();
    }));
  }
  function remoteHandler(action) {
    return wrap(async (input = {}, event) => {
      requireLocalLinkWindow(event);
      if (!ensureStore() || !services.remote) return { enabled: false, running: false, readOnly: true, devices: [] };
      if (action === "getStatus") return services.remote.status();
      if (action === "enable") return services.remote.enable();
      if (action === "disable") return services.remote.disable({ forgetDevices: input.forgetDevices === true });
      if (action === "startPairing") return services.remote.startPairing();
      if (action === "cancelPairing") return services.remote.cancelPairing();
      if (action === "setHostAccess") return services.remote.setHostAccess(input.deviceId, input.enabled);
      if (action === "setToolApprovalAccess") return services.remote.setToolApprovalAccess(input.deviceId, input.mode);
      if (action === "setAutoApproveAccess") return services.remote.setAutoApproveAccess(input.deviceId, input.enabled);
      return services.remote.revoke(input.deviceId);
    });
  }
  for (const action of ["getStatus", "enable", "disable", "startPairing", "cancelPairing", "setHostAccess", "setToolApprovalAccess", "setAutoApproveAccess", "revoke"]) {
    ipcMain.handle(`chat:remote:${action}`, remoteHandler(action));
  }
  ipcMain.handle("chat:remote:openDesktop", wrap(async (_input, event) => {
    requireLocalLinkWindow(event);
    if (!ensureStore() || !services.remote || !options.openRemoteDesktop) throw new Error(uiText("원격 접속 기능을 준비하는 중이에요."));
    await options.openRemoteDesktop(services.remote);
  }));
  ipcMain.handle("chat:remote:pcs:list", wrap((_input, event) => {
    requireLocalLinkWindow(event);
    ensureStore();
    services.desktopPcDirectory ||= createDesktopPcDirectory({
      getRemote: () => services.remote,
      onChange: summary => broadcast("chat:remote:pcs:changed", summary),
    });
    return services.desktopPcDirectory.list();
  }));
  ipcMain.handle("chat:remote:pcs:show", wrap(async ({ host }, event) => {
    const win = requireLocalLinkWindow(event);
    if (!ensureStore() || !services.remote) throw new Error(uiText("원격 접속 기능을 준비하는 중이에요."));
    await desktopView(win).show(services.remote, host);
  }));
  ipcMain.handle("chat:remote:pcs:showLocal", wrap((_input, event) => {
    requireLocalLinkWindow(event);
    services.desktopPcView?.showLocal();
  }));
  ipcMain.handle("chat:remote:pcs:openLocalSettings", wrap((section, event) => {
    if (!services.desktopPcView?.ownsVisibleFrame?.(event) || !["general", "accounts", "usage"].includes(section)) {
      throw new Error(uiText("채팅창에서만 이 기능을 사용할 수 있습니다."));
    }
    openSettings?.(section === "general" ? undefined : section);
  }));
  ipcMain.handle("chat:remote:pcs:setBounds", wrap((rect, event) => {
    desktopView(requireLocalLinkWindow(event)).setBounds(rect);
  }));
  ipcMain.handle("chat:remote:openLogin", wrap(async (_input, event) => {
    requireLocalLinkWindow(event);
    const url = services.remote?.status().tailnet?.authUrl;
    if (!url || !/^https:\/\/login\.tailscale\.com\//.test(url)) throw new Error(uiText("열 수 있는 로그인 주소가 없습니다."));
    await shell.openExternal(url);
  }));
  if (options.startMemorySync) setImmediate(() => { if (!services.shuttingDown && ensureStore()) services.remote?.resume(); });
  ipcMain.handle("chat:memory-sync:openLogin", wrap(async (_input, event) => {
    requireLocalLinkWindow(event);
    await shell.openExternal(GITHUB_DEVICE_LOGIN_URL);
  }));
}

module.exports = { registerSyncIpc };
