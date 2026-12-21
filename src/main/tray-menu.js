const { badgeBitmap, badgeLabel, withAttentionDot } = require("../chat-attention-badge");
const { V2_SPRITE_ROWS } = require("../sprite-layout");

function createTrayMenu({
  desktop, app, Menu, Tray, nativeImage, uiText, createTrayIcon, readSettings, listAvailablePets,
  resolveSelectedPet, detectPetSpriteRows, applyPet, liveFeature, chatFeature, isCodexProxyModeEnabled,
  setCodexProxyMode, runtime, playManualReaction, toggleManualPause, isAutoLaunchEnabled, toggleAutoLaunch,
  shouldHideDesktopPet, hidePetWindowToTray, showPetWindowFromTray, quitApp, buildProviderAccountSubmenu,
  openSettingsWindow, openChatWindow,
}) {
  let chatAttentionCount = 0;
  let trayBaseIcon = null;
  let trayBadgeIcon = null;

  // 펫 선택 메뉴는 펫 우클릭 메뉴와 시스템 트레이 메뉴에서 같이 사용합니다.
  // 새 펫 소스를 추가할 때 listAvailablePets()만 확장하면 두 메뉴가 동시에 갱신됩니다.
  function buildPetSelectionSubmenu() {
    const currentPetKey = resolveSelectedPet()?.key;
    const pets = listAvailablePets();

    if (pets.length === 0) {
      return [
        {
          label: uiText("사용 가능한 스프라이트 없음"),
          enabled: false,
        },
      ];
    }

    return pets.map((pet) => ({
      label: pet.label,
      type: "radio",
      checked: pet.key === currentPetKey,
      click: () => applyPet(pet.key),
    }));
  }

  // 펫 우클릭과 시스템 트레이가 같은 기능과 표시 상태를 공유합니다.
  function buildAppMenu() {
    const isPetVisible = Boolean(desktop.petWindow && !desktop.petWindow.isDestroyed() && desktop.petWindow.isVisible());

    return Menu.buildFromTemplate([
      { label: uiText("남은 한도 보기…"), click: () => openSettingsWindow("usage") },
      { label: uiText("작업표시줄에 표시"), type: "checkbox", checked: readSettings().taskbarUsageVisible !== false,
        click: () => desktop.usageWindows?.toggleBar() },
      { type: "separator" },
      {
        label: uiText("설정…"),
        click: openSettingsWindow,
      },
      {
        label: uiText("에이전트 채팅방…"),
        click: openChatWindow,
      },
      {
        label: uiText("Live 음성 대화…"),
        click: () => liveFeature.openWindow(),
      },
      { type: "separator" },
      {
        label: uiText("CodePet 보이기"),
        enabled: !isPetVisible,
        click: showPetWindowFromTray,
      },
      {
        label: uiText("CodePet 숨기기"),
        enabled: isPetVisible,
        click: hidePetWindowToTray,
      },
      { type: "separator" },
      { label: uiText("계정"), submenu: buildProviderAccountSubmenu() },
      {
        label: uiText("Codex 재시작 없는 전환 (프록시)"),
        type: "checkbox",
        checked: isCodexProxyModeEnabled(),
        click: () => setCodexProxyMode(!isCodexProxyModeEnabled()),
      },
      {
        label: uiText("펫 바꾸기"),
        submenu: buildPetSelectionSubmenu(),
      },
      { type: "separator" },
      {
        label: runtime.manualPaused ? uiText("이동 다시 시작") : uiText("이동 일시 정지"),
        click: toggleManualPause,
      },
      {
        label: uiText("모션 실행"),
        submenu: buildManualMotionSubmenu(),
      },
      {
        label: uiText("로그인 시 자동 실행"),
        type: "checkbox",
        checked: isAutoLaunchEnabled(),
        click: toggleAutoLaunch,
      },
      { type: "separator" },
      {
        label: uiText("완전 종료"),
        click: quitApp,
      },
    ]);
  }

  // 트레이 메뉴는 현재 표시 상태, 일시정지 상태, 펫 선택 상태를 반영해야 하므로 상태가 바뀔 때마다 다시 만듭니다.
  function refreshTrayMenu() {
    if (!desktop.tray) return;
    desktop.tray.setContextMenu(buildAppMenu());
    applyChatAttentionBadge();
  }

  // Unseen chat threads show as a count on the chat window's taskbar button (Windows), the menu bar
  // title (macOS, whose Dock icon CodePet hides) or the launcher (Linux), and as a red dot on the tray
  // icon, which stays visible even when the chat window is closed.
  function applyChatAttentionBadge(count = chatAttentionCount) {
    chatAttentionCount = Math.max(0, Math.floor(Number(count) || 0));
    const label = badgeLabel(chatAttentionCount);
    const description = chatAttentionCount ? uiText`확인할 대화 ${chatAttentionCount}개` : "";
    try {
      if (process.platform === "win32") {
        const win = chatFeature.getWindow?.();
        if (win && !win.isDestroyed()) {
          win.setOverlayIcon(chatAttentionCount
            ? nativeImage.createFromBitmap(badgeBitmap(chatAttentionCount, 32), { width: 32, height: 32 })
            : null, description);
        }
      } else if (process.platform === "darwin") {
        app.dock?.setBadge?.(label);
        desktop.tray?.setTitle?.(label ? ` ${label}` : "");
      } else {
        app.setBadgeCount?.(chatAttentionCount);
      }
    } catch { /* Some desktops have no badge support; the sidebar still shows the threads. */ }
    try {
      if (desktop.tray && trayBaseIcon && process.platform !== "darwin") {
        if (chatAttentionCount && !trayBadgeIcon && !trayBaseIcon.isEmpty()) {
          const base = trayBaseIcon.resize({ width: 32, height: 32 });
          trayBadgeIcon = nativeImage.createFromBitmap(withAttentionDot(base.toBitmap(), 32), { width: 32, height: 32 });
        }
        desktop.tray.setImage(chatAttentionCount && trayBadgeIcon ? trayBadgeIcon : trayBaseIcon);
      }
      if (desktop.tray) desktop.tray.setToolTip(chatAttentionCount ? `CodePet · ${description}` : "CodePet");
    } catch { /* The tray badge is decoration only. */ }
  }

  // 시스템 트레이를 생성합니다.
  // 아이콘을 더 바꾸고 싶으면 build/icon.ico를 교체한 뒤 다시 빌드하면 됩니다.
  function createTray() {
    if (desktop.tray) return;

    trayBaseIcon = createTrayIcon();
    desktop.tray = new Tray(trayBaseIcon);
    desktop.tray.on("click", () => desktop.usageWindows?.togglePopup(desktop.tray.getBounds()));
    desktop.tray.on("double-click", () => {
      if (shouldHideDesktopPet()) chatFeature.openWindow();
      else showPetWindowFromTray();
    });
    refreshTrayMenu();
  }

  function buildManualMotionSubmenu() {
    const motions = [
      { label: uiText("기본 대기"), click: () => playManualReaction("idle") },
      { label: uiText("인사"), click: () => playManualReaction("waving") },
      { label: uiText("점프"), click: () => playManualReaction("jumping") },
      { label: uiText("축 처짐"), click: () => playManualReaction("failed") },
      { label: uiText("대기"), click: () => playManualReaction("waiting") },
      { label: uiText("검토 중"), click: () => playManualReaction("review") },
      { label: uiText("작업 중"), click: () => playManualReaction("running") },
      { label: uiText("오른쪽 이동"), click: () => playManualReaction("runningRight") },
      { label: uiText("왼쪽 이동"), click: () => playManualReaction("runningLeft") },
    ];

    if (detectPetSpriteRows() === V2_SPRITE_ROWS) {
      motions.push(
        { type: "separator" },
        { label: uiText("왼쪽 둘러보기"), click: () => playManualReaction("lookRow10") },
        { label: uiText("오른쪽 둘러보기"), click: () => playManualReaction("lookRow9") }
      );
    }

    return motions;
  }

  // renderer가 우클릭을 감지하면 main process에서 네이티브 메뉴를 띄웁니다.
  function showContextMenu() {
    if (!desktop.petWindow || desktop.petWindow.isDestroyed()) return;
    buildAppMenu().popup({ window: desktop.petWindow });
  }

  return {
    refreshTrayMenu, applyChatAttentionBadge, createTray, showContextMenu,
  };
}

module.exports = { createTrayMenu };
