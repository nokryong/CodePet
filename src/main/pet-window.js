const path = require("node:path");
const { releaseHiddenWindow } = require("../idle-window-release");
const { acknowledgeUpdateStartup } = require("../app-update-installer");

function createPetWindow({
  desktop, app, BrowserWindow, nativePetUi, rendererArguments, IPC_CHANNELS, WINDOW_CONFIG, OPEN_DEVTOOLS,
  RESIZE_CONFIG, CODEX_PETS_DIR, readSettings, writeSettings, resolveSelectedPet, createSpritePayload,
  chatFeature, codexWatcher, antigravityWatcher, claudeWatcher, runtime, resendCurrentPetState,
  initializeWindowGeometry, stopMovementLoop, startMovementLoop, refreshTrayMenu, hideBubble,
  sendAppearanceToWindows,
}) {
  let lastPetVisualRefreshMs = 0;

  function shouldHideDesktopPet(settings = readSettings()) {
    return Boolean(settings.workMode || settings.hideDesktopPet);
  }

  function shouldPersistPetVisibility(options) {
    return !(options && typeof options === "object" && options.persist === false);
  }

  // 창을 숨기면 앱은 트레이에 남습니다.
  // 사용자가 창을 찾지 못하는 상황에서도 트레이의 "CodePet 보이기" 또는 "완전 종료"를 쓸 수 있습니다.
  function hidePetWindowToTray(options) {
    desktop.petHiddenToTray = true;
    stopMovementLoop();
    hideBubble();

    if (desktop.petWindow && !desktop.petWindow.isDestroyed()) {
      desktop.petWindow.hide();
    }

    if (shouldPersistPetVisibility(options) && !readSettings().hideDesktopPet) {
      if (writeSettings({ hideDesktopPet: true })) {
        sendAppearanceToWindows();
      }
    }

    refreshTrayMenu();
  }

  // 트레이에서 다시 보이기를 누르면 기존 창을 다시 보여주고, 창이 파괴된 상태라면 새로 만듭니다.
  function showPetWindowFromTray(options) {
    if (nativePetUi) return;
    if (readSettings().workMode) {
      chatFeature.openWindow();
      return;
    }
    if (shouldPersistPetVisibility(options) && readSettings().hideDesktopPet) {
      if (writeSettings({ hideDesktopPet: false })) {
        sendAppearanceToWindows();
      }
    }
    if (!desktop.petWindow || desktop.petWindow.isDestroyed()) {
      desktop.petHiddenToTray = false;
      createWindow();
      refreshTrayMenu();
      return;
    }

    desktop.petHiddenToTray = false;
    desktop.petWindow.showInactive();
    desktop.petWindow.moveTop();
    desktop.usageWindows?.bringToFront();
    startMovementLoop({ resetPosition: false });
    resendCurrentPetState();
    refreshPetSprite({ force: true });
    refreshTrayMenu();
  }

  // 실제 앱 종료는 이 함수만 통하게 합니다.
  // 일반 close는 트레이로 숨기고, "완전 종료"만 프로세스를 끝내도록 분리합니다.
  function quitApp() {
    desktop.isQuitting = true;
    stopMovementLoop();
    clearTimeout(desktop.bubbleHideTimer);
    codexWatcher.stop();
    antigravityWatcher.stop();
    claudeWatcher.stop();

    if (desktop.tray) {
      desktop.tray.destroy();
      desktop.tray = null;
    }

    app.quit();
  }

  // renderer가 쓸 수 있는 설정을 내려줍니다.
  // assetExists가 false면 renderer가 화면에 명확한 오류 메시지를 표시합니다.
  function getRendererConfig() {
    const pet = resolveSelectedPet();
    const spriteConfig = createSpritePayload(pet);

    if (!pet) {
      console.error(
        `[desktop-pet] No pet sprite found. Checked: pet/, ${CODEX_PETS_DIR}, default-pet/`
      );
    }

    return {
      ...spriteConfig,
      windowWidth: runtime.width,
      windowHeight: runtime.height,
    };
  }

  // 말풍선을 펫 머리 위 중앙에 배치합니다. 위쪽 공간이 부족하면 펫 아래에 표시합니다.
  function refreshPetSprite({ force = false } = {}) {
    if (!desktop.petWindow || desktop.petWindow.isDestroyed() || desktop.petWindow.webContents.isDestroyed()) return;

    const now = Date.now();
    if (!force && now - lastPetVisualRefreshMs < 2000) return;

    lastPetVisualRefreshMs = now;
    try {
      desktop.petWindow.webContents.send(IPC_CHANNELS.SET_SPRITE, createSpritePayload(resolveSelectedPet()));
    } catch (error) {
      console.warn("[desktop-pet] Failed to refresh pet sprite.", error.message);
    }
  }

  function recoverPetWindowVisuals({ forceSprite = false } = {}) {
    if (desktop.isQuitting || desktop.petHiddenToTray || !desktop.petWindow || desktop.petWindow.isDestroyed() || shouldHideDesktopPet()) return false;

    try {
      const wasVisible = desktop.petWindow.isVisible();
      if (!wasVisible) {
        desktop.petWindow.showInactive();
        startMovementLoop({ resetPosition: false });
      }

      desktop.petWindow.moveTop();
      desktop.usageWindows?.bringToFront();
      resendCurrentPetState();
      refreshPetSprite({ force: forceSprite || !wasVisible });
      refreshTrayMenu();
      return true;
    } catch (error) {
      console.warn("[desktop-pet] Failed to recover pet window visuals.", error.message);
      return false;
    }
  }

  function ensurePetWindowVisibleForBubble() {
    if (desktop.petHiddenToTray) return false;
    return recoverPetWindowVisuals();
  }

  function createWindow() {
    let didShowPetWindow = false;
    initializeWindowGeometry();

    desktop.petWindow = new BrowserWindow({
      ...WINDOW_CONFIG,
      // Windows에서 resizable:false 창을 반복 이동할 때 발생하는 크기 drift를 피하기 위해
      // 네이티브 속성은 true로 유지하고, 실제 사용자 리사이즈는 will-resize에서 차단합니다.
      resizable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      minWidth: RESIZE_CONFIG.minWidth,
      minHeight: Math.round(RESIZE_CONFIG.minWidth * RESIZE_CONFIG.aspectRatio),
      maxWidth: RESIZE_CONFIG.maxWidth,
      maxHeight: Math.round(RESIZE_CONFIG.maxWidth * RESIZE_CONFIG.aspectRatio),
      width: runtime.width,
      height: runtime.height,
      x: Math.round(runtime.x),
      y: Math.round(runtime.y),
      show: false,
      webPreferences: {
        preload: path.join(__dirname, "..", "preload.js"),
        additionalArguments: rendererArguments(),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        backgroundThrottling: false,
      },
    });
    const createdPetWindow = desktop.petWindow;
    releaseHiddenWindow(createdPetWindow, { canRelease: () => desktop.petHiddenToTray && !desktop.isQuitting });

    desktop.petWindow.setMenuBarVisibility(false);
    // OS 테두리/스냅을 통한 수동 리사이즈만 막습니다. renderer의 커스텀 핸들이 호출하는
    // setContentSize는 programmatic resize라 이 이벤트의 차단 대상이 아닙니다.
    desktop.petWindow.on("will-resize", (event) => {
      event.preventDefault();
    });
    desktop.petWindow.loadFile(path.join(__dirname, "..", "index.html"));

    if (OPEN_DEVTOOLS) {
      desktop.petWindow.webContents.openDevTools({ mode: "detach" });
    }

    // 투명 BrowserWindow는 렌더링 타이밍에 따라 ready-to-show가 기대보다 늦거나 애매하게 동작할 수 있습니다.
    // 그래서 ready-to-show와 did-finish-load fallback 둘 중 먼저 오는 쪽에서 한 번만 표시합니다.
    function showPetWindowOnce() {
      if (didShowPetWindow || !desktop.petWindow || desktop.petWindow.isDestroyed()) return;

      didShowPetWindow = true;
      if (shouldHideDesktopPet()) {
        hidePetWindowToTray({ persist: false });
        return;
      }
      desktop.petHiddenToTray = false;
      desktop.petWindow.showInactive();
      startMovementLoop({ resetPosition: false });

      // watcher가 창 로드 전에 상태를 복원했을 수 있으므로 현재 상태를 다시 보냅니다.
      resendCurrentPetState();
      refreshPetSprite({ force: true });
      refreshTrayMenu();
    }

    desktop.petWindow.once("ready-to-show", showPetWindowOnce);
    desktop.petWindow.webContents.once("did-finish-load", () => {
      acknowledgeUpdateStartup();
      createdPetWindow.webContents.send(IPC_CHANNELS.SET_VISIBLE, createdPetWindow.isVisible());
      setTimeout(showPetWindowOnce, 250);
    });

    // 사용자가 Alt+F4 등으로 창을 닫으면 프로세스를 끝내지 않고 트레이로 숨깁니다.
    // 실제 종료는 트레이/메뉴의 "완전 종료"만 사용합니다.
    desktop.petWindow.webContents.on("render-process-gone", (_event, details) => {
      if (desktop.petWindow !== createdPetWindow) return;
      console.warn("[desktop-pet] Pet renderer exited.", details);
      if (desktop.isQuitting || desktop.petHiddenToTray) return;

      const oldWindow = desktop.petWindow;
      desktop.petWindow = null;
      if (oldWindow && !oldWindow.isDestroyed()) {
        oldWindow.removeAllListeners("closed");
        oldWindow.destroy();
      }

      createWindow();
    });

    desktop.petWindow.webContents.on("unresponsive", () => {
      if (desktop.petWindow !== createdPetWindow) return;
      console.warn("[desktop-pet] Pet renderer became unresponsive.");
      recoverPetWindowVisuals({ forceSprite: true });
    });

    desktop.petWindow.on("close", (event) => {
      if (desktop.petWindow !== createdPetWindow) return;
      if (desktop.isQuitting) return;

      event.preventDefault();
      hidePetWindowToTray();
    });

    desktop.petWindow.on("hide", () => {
      if (desktop.petWindow !== createdPetWindow) return;
      createdPetWindow.webContents.send(IPC_CHANNELS.SET_VISIBLE, false);
      refreshTrayMenu();
      if (desktop.isQuitting || desktop.petHiddenToTray) return;

      setTimeout(() => {
        if (!desktop.petHiddenToTray && desktop.petWindow && !desktop.petWindow.isDestroyed() && !desktop.petWindow.isVisible()) {
          recoverPetWindowVisuals({ forceSprite: true });
        }
      }, 250);
    });

    desktop.petWindow.on("show", () => {
      if (desktop.petWindow !== createdPetWindow) return;
      createdPetWindow.webContents.send(IPC_CHANNELS.SET_VISIBLE, true);
      desktop.petHiddenToTray = false;
      refreshPetSprite({ force: true });
      refreshTrayMenu();
    });

    desktop.petWindow.on("closed", () => {
      if (desktop.petWindow !== createdPetWindow) return;
      desktop.petWindow = null;

      // 펫이 사라지면 말풍선만 남아있을 이유가 없으므로 같이 정리합니다.
      if (desktop.bubbleWindow && !desktop.bubbleWindow.isDestroyed()) {
        desktop.bubbleWindow.close();
      }

      refreshTrayMenu();
    });
  }

  return {
    shouldHideDesktopPet, hidePetWindowToTray, showPetWindowFromTray, quitApp, getRendererConfig,
    ensurePetWindowVisibleForBubble, createWindow,
  };
}

module.exports = { createPetWindow };
