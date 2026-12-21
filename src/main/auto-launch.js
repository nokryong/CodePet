const { isLinuxAutoLaunchEnabled, setLinuxAutoLaunchEnabled } = require("../linux-auto-launch");

function createAutoLaunch({ app, dialog, uiText, refreshTrayMenu, host = process }) {
  // 윈도우 로그인 시 자동 실행 설정입니다.
  // - portable exe: 임시 폴더의 execPath가 아니라 원래 exe 경로를 등록해야 합니다.
  // - 개발 모드(npm run dev): 실행 파일이 electron.exe라서 앱 경로를 인자로 함께 등록합니다.
  // - 설치형/일반 패키징: 실행 파일 자체를 등록하면 됩니다.
  function getLoginItemOptions() {
    if (host.platform === "linux") {
      return {
        path: host.env.APPIMAGE || host.execPath,
        args: app.isPackaged ? [] : [app.getAppPath()],
      };
    }
    if (host.env.PORTABLE_EXECUTABLE_FILE) {
      return { path: host.env.PORTABLE_EXECUTABLE_FILE };
    }
    return app.isPackaged
      ? {}
      : { path: host.execPath, args: [app.getAppPath()] };
  }

  function autoLaunchStatus() {
    if (host.platform === "linux") return { enabled: isLinuxAutoLaunchEnabled() };
    const options = getLoginItemOptions();
    const settings = app.getLoginItemSettings(options);
    if (host.platform !== "win32" || !settings.openAtLogin) return { enabled: settings.openAtLogin };

    // openAtLogin only checks the Run command. Startup Apps can leave it
    // registered but disabled. Electron filters launchItems by executable.
    const args = options.args || [];
    const enabled = settings.executableWillLaunchAtLogin && settings.launchItems.some(item =>
      item.scope === "user" && item.enabled && item.args.length === args.length &&
      item.args.every((arg, i) => arg === args[i]));
    return { enabled, blocked: !enabled };
  }

  function isAutoLaunchEnabled() {
    return autoLaunchStatus().enabled;
  }

  function setAutoLaunchEnabled(enabled) {
    try {
      const options = getLoginItemOptions();
      if (host.platform === "linux") {
        setLinuxAutoLaunchEnabled(enabled, { executable: options.path, args: options.args });
        return true;
      }
      app.setLoginItemSettings({
        openAtLogin: enabled,
        ...(host.platform === "win32" && enabled ? { enabled: true } : {}),
        ...options,
      });
      if (host.platform !== "win32") return true;
      const actual = autoLaunchStatus();
      return actual.enabled === enabled && !actual.blocked;
    } catch {
      return false;
    }
  }

  function autoLaunchError() {
    return host.platform === "win32"
      ? uiText("자동 실행을 변경하지 못했어요. Windows 설정 → 앱 → 시작 프로그램에서 CodePet을 확인해 주세요.")
      : uiText("자동 실행을 변경하지 못했어요.");
  }

  function toggleAutoLaunch() {
    if (!setAutoLaunchEnabled(!isAutoLaunchEnabled())) {
      dialog.showErrorBox(uiText("로그인 시 자동 실행"), autoLaunchError());
    }
    refreshTrayMenu();
  }

  return { autoLaunchStatus, isAutoLaunchEnabled, setAutoLaunchEnabled, autoLaunchError, toggleAutoLaunch };
}

module.exports = { createAutoLaunch };
