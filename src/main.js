require("./host-environment").dropCodexDesktopEnvironment();
const { app, BrowserWindow, Menu, Notification, Tray, nativeImage, ipcMain, screen, shell, dialog, powerMonitor, clipboard, protocol, session, WebContentsView } = require("electron");
const { registerDesktopRemoteScheme, createDesktopRemoteSession, createDesktopRemoteWindow } = require("./remote/desktop-window");
const { createDesktopPcView } = require("./remote/desktop-pcs");
registerDesktopRemoteScheme(protocol);
const fs = require("node:fs");
const { readSettingsFile, updateSettingsFile } = require("./atomic-json");
const os = require("node:os");
const path = require("node:path");
const { prepareX11Relaunch } = require("./linux-window-backend");
const { listPetAssets, migrateArtworkSettings } = require("./pet-assets");
const nativePetUi = process.platform === "win32" && process.argv.includes("--native-pet-ui");
if (nativePetUi) process.stdout.on("error", () => {}); // The native launcher can exit while chat continues.

// Wayland는 일반 앱의 절대 위치 이동을 허용하지 않아 데스크톱 펫의
// 자동 보행과 always-on-top 계약을 지킬 수 없습니다. XWayland가 있는
// Linux Wayland 세션에서는 사용자가 백엔드를 명시하지 않은 경우만 X11로
// 한 번 재실행합니다. Ozone 백엔드는 main.js가 실행되기 전에 고르므로
// app.commandLine.appendSwitch로는 너무 늦습니다.
const relaunchingForX11 = prepareX11Relaunch(app);
const uiI18n = require("./ui-i18n");
const { setLocale, rendererArguments, resolvePreferredLocales, t: uiText } = uiI18n;
function readSavedUiLanguage() {
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(app.getPath("userData"), "settings.json"), "utf8"));
    return saved?.uiLanguage;
  } catch {
    return undefined;
  }
}
setLocale(resolvePreferredLocales(readSavedUiLanguage(), app.getPreferredSystemLanguages()));
const instanceReady = relaunchingForX11 ? null : require("./app-instance").claimInstance(
  app, require("./chat/chat-store").defaultRoot(), (argv) => {
    if (argv.includes("--chat")) openChatWindow();
    if (argv.includes("--settings")) openSettingsWindow();
    if (argv.includes("--live")) liveFeature.openWindow();
    if (argv.includes("--usage")) openSettingsWindow("usage");
  });
if (!relaunchingForX11 && !instanceReady) return;
setLocale(resolvePreferredLocales(readSavedUiLanguage(), app.getPreferredSystemLanguages()));
const { CodexAccountSwitcher } = require("./codex-account-switcher");
const { CodexWatcher } = require("./codex-watcher");
const { AntigravityWatcher } = require("./antigravity-watcher");
const { ClaudeWatcher } = require("./claude-watcher");
const { ClaudeAccountSwitcher } = require("./claude-account-switcher");
const { AntigravityAccountSwitcher } = require("./antigravity-account-switcher");
const { createAntigravityCredentialStore } = require("./antigravity-credential");
const { createClaudeLiveStore } = require("./claude-live-credentials");
const { CHAT_NOTIFICATION_ACTION } = require("./chat-notification");
const { normalizeWindowSize } = require("./window-geometry");
const { normalizeFontSize, normalizeThemeSettings, normalizeGeneralSettings } = require("./appearance-settings");
const { UsageMonitor } = require("./usage-monitor");
const { createUsageWindows, taskbarPreferences } = require("./usage-windows");
const { registerWindowIcons, repairStartMenuShortcut } = require("./window-icon");
registerWindowIcons(app);
const { chatPetSprites } = require("./chat/chat-pets");
const { API_PRESETS, checkProvider, deleteApiModelKey, listLocalModels, readApiModelKey, saveApiModelKey } = require("./chat/local-models");
const { localCharacter } = require("./chat-artwork");
const { embeddingSettings } = require("./chat/chat-memory-embeddings");
const { createChatFeature } = require("./chat/chat-ipc");
const { createLiveFeature } = require("./live/live-feature");
const { AppUpdateChecker, prefetchPortableUpdate } = require("./app-updates");
const { AppUpdateInstaller } = require("./app-update-installer");
const { getInstalledFonts } = require("./installed-fonts");
const { createAutoLaunch } = require("./main/auto-launch");
const {
  DEFAULT_SPRITE_ROWS,
  V2_SPRITE_ROWS,
  detectSpriteRows,
} = require("./sprite-layout");

const { createProviderLogin } = require("./main/provider-login");
const { createProxyMode } = require("./main/proxy-mode");
const { createPetMotion } = require("./main/pet-motion");
const { createPetWindow } = require("./main/pet-window");
const { createAccountActions } = require("./main/account-actions");
const { createTrayMenu } = require("./main/tray-menu");
const { createBubbles } = require("./main/bubbles");
const { createProviderWatchers } = require("./main/provider-watchers");
const { createUsage } = require("./main/usage");
const { registerSettingsIpc } = require("./main/settings-ipc");
const { registerModelIpc } = require("./main/model-ipc");
const { registerPreferencesIpc } = require("./main/preferences-ipc");

app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");

// IPC 채널명은 main/preload/renderer가 같은 문자열을 써야 하므로 상수로 모아 둡니다.
// 나중에 기능을 늘릴 때도 이 객체에 채널을 추가하면 검색과 변경이 쉬워집니다.
const IPC_CHANNELS = Object.freeze({
  GET_APP_CONFIG: "pet:get-app-config",
  SET_STATE: "pet:set-state",
  SET_VISIBLE: "pet:set-visible",
  REQUEST_REACTION: "pet:request-reaction",
  SHOW_CONTEXT_MENU: "pet:show-context-menu",
  DRAG_START: "pet:drag-start",
  DRAG_MOVE: "pet:drag-move",
  DRAG_END: "pet:drag-end",
  RESIZE_WINDOW: "pet:resize-window",
  RESIZE_END: "pet:resize-end",
  SHOW_CODEX_STATUS: "pet:show-codex-status",
  OPEN_WORKSPACE: "pet:open-workspace",
  SET_SPRITE: "pet:set-sprite",
});

// 말풍선 창 전용 채널입니다. bubble-preload.js와 같은 문자열을 사용해야 합니다.
const BUBBLE_CHANNELS = Object.freeze({
  UPDATE: "bubble:update",
  RESIZE: "bubble:resize",
  DISMISS: "bubble:dismiss",
  ACTION: "bubble:action",
});

// 말풍선 버튼에서 main process로 전달하는 action id입니다.
// renderer에는 인증 파일 경로나 토큰을 넘기지 않고, 이 id만 넘깁니다.
const BUBBLE_ACTIONS = Object.freeze({
  LOGIN_CODEX_ACCOUNT: "codex-account:login",
  SAVE_CODEX_ACCOUNT: "codex-account:save-current",
  SWITCH_CODEX_ACCOUNT: "codex-account:switch",
  OPEN_CODEX_THREAD: "codex-thread:open",
  OPEN_CHAT_SESSION: CHAT_NOTIFICATION_ACTION,
});

const ACTIVITY_BUBBLE_MODES = Object.freeze({
  FULL: "full",
  STATUS: "status",
  OFF: "off",
});

// 창 크기는 스프라이트 한 칸의 크기와 같게 맞춥니다.
// 다른 셀 크기의 스프라이트시트로 바꾸면 WINDOW_CONFIG와 renderer.js의 SPRITE_CONFIG를 같이 바꾸세요.
const WINDOW_CONFIG = Object.freeze({
  frame: false,
  transparent: true,
  alwaysOnTop: true,
  resizable: false,
  skipTaskbar: true,
  backgroundColor: "#00000000",
  hasShadow: false,
});

// 개발 중 DevTools를 열고 싶으면 PowerShell에서 `$env:PET_DEVTOOLS="1"; npm run dev`처럼 실행합니다.
// 운영처럼 조용히 확인하려면 환경변수를 비워 두면 됩니다.
const OPEN_DEVTOOLS =
  process.env.PET_DEVTOOLS === "1" || process.argv.includes("--devtools");

// renderer에서 크기 조절 요청이 들어와도 main process에서 다시 검증합니다.
// 잘못된 IPC 값이 BrowserWindow API까지 도달하면 드래그 때처럼 main process 예외가 날 수 있습니다.
const RESIZE_CONFIG = Object.freeze({
  minWidth: 64,
  maxWidth: 512,
  aspectRatio: 208 / 192,
});

// Codex CLI가 설치한 펫 에셋 폴더입니다. 폴더마다 pet.json + spritesheet.webp가 들어 있고,
// renderer가 실제 이미지 비율로 v1(8x9)과 v2(8x11)를 자동 판별합니다.
const CODEX_PETS_DIR = path.join(os.homedir(), ".codex", "pets");

// 개발 모드에서는 프로젝트 루트, 패키징된 exe에서는 exe가 있는 폴더입니다.
// 사용자가 커스텀 스프라이트를 두는 위치의 기준이 됩니다.
// portable exe는 실행 시 임시 폴더에 풀리므로 process.execPath 대신
// electron-builder가 넣어주는 PORTABLE_EXECUTABLE_DIR(원래 exe 위치)를 사용해야 합니다.
function getBaseDir() {
  if (process.env.PORTABLE_EXECUTABLE_DIR) {
    return process.env.PORTABLE_EXECUTABLE_DIR;
  }
  return app.isPackaged ? path.dirname(process.execPath) : path.join(__dirname, "..");
}

// 트레이 아이콘은 개발 중에는 build/icon.ico를, 패키징된 exe에서는 extraResources로 복사된 icon.ico를 우선 사용합니다.
// 아이콘 파일을 못 찾더라도 트레이 기능 자체가 죽지 않게 투명한 1px PNG를 fallback으로 만듭니다.
function createTrayIcon() {
  // macOS 메뉴바는 .ico를 읽지 못하므로 png를 우선 사용하고, 메뉴바 크기에 맞게 줄입니다.
  const iconNames = process.platform === "win32" ? ["icon.ico", "icon.png"] : ["icon.png", "icon.ico"];
  const iconCandidates = iconNames.flatMap((name) => [
    path.join(process.resourcesPath || "", name),
    path.join(__dirname, "..", "build", name),
    path.join(getBaseDir(), name),
  ]);

  const iconPath = iconCandidates.find((candidate) => candidate && fs.existsSync(candidate));
  if (iconPath) {
    const image = nativeImage.createFromPath(iconPath);
    if (!image.isEmpty()) {
      return process.platform === "darwin" ? image.resize({ width: 18, height: 18 }) : image;
    }
  }

  console.warn("[desktop-pet] Tray icon not found. Using transparent fallback icon.");
  return nativeImage.createFromDataURL(
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII="
  );
}

// 선택한 펫 같은 간단한 설정을 userData/settings.json에 저장합니다.
function getSettingsPath() {
  return path.join(app.getPath("userData"), "settings.json");
}

function readSettings(forWrite = false) {
  try {
    return migrateArtworkSettings(readSettingsFile(getSettingsPath(), forWrite).settings);
  } catch (error) {
    if (forWrite) throw error;
    return {};
  }
}

function writeSettings(patch) {
  try {
    return updateSettingsFile(getSettingsPath(), (saved) => {
      const current = migrateArtworkSettings(saved);
      delete current.themeSource;
      delete current.followMouse;
      return { ...current, ...patch };
    }, { recoverCorrupt: true });
  } catch (error) {
    console.warn("[desktop-pet] Failed to save settings.", error.message);
    return false;
  }
}

function listAvailablePets() {
  return listPetAssets({ baseDir: getBaseDir(), codexPetsDir: CODEX_PETS_DIR });
}

// 저장된 선택이 유효하면 그 펫을, 아니면(첫 실행, 펫 삭제됨 등) 목록의 첫 번째를 사용합니다.
function resolveSelectedPet() {
  const pets = listAvailablePets();
  if (pets.length === 0) return null;

  const savedKey = readSettings().petKey;
  return pets.find((pet) => pet.key === savedKey) || pets[0];
}

function detectPetSpriteRows(pet = resolveSelectedPet()) {
  if (!pet?.spritePath) return null;

  try {
    const size = nativeImage.createFromPath(pet.spritePath).getSize();
    return detectSpriteRows({
      width: size.width,
      height: size.height,
      spriteVersionNumber: pet.spriteVersionNumber,
    });
  } catch (error) {
    console.warn("[desktop-pet] Failed to detect sprite rows for menu.", error.message);
    return Number(pet.spriteVersionNumber) === 2 ? V2_SPRITE_ROWS : null;
  }
}

// 스프라이트 파일을 renderer가 바로 쓸 수 있는 data URL로 바꿉니다.
// portable exe에서는 내장 assets가 app.asar 안에 들어가고, renderer가 file:// 경로를 직접 읽으면
// 투명창만 뜨는 식으로 실패할 수 있습니다. main process가 파일을 읽어서 넘기면
// 내장 스프라이트, ~/.codex/pets, exe 옆 pet 폴더를 같은 방식으로 안정적으로 처리할 수 있습니다.
function createSpritePayload(pet) {
  if (!pet) {
    return {
      spriteUrl: null,
      spritePath: "pet/spritesheet.webp (not found)",
      assetExists: false,
    };
  }

  try {
    const spriteBuffer = fs.readFileSync(pet.spritePath);
    const spriteUrl = `data:image/webp;base64,${spriteBuffer.toString("base64")}`;

    return {
      spriteUrl,
      spritePath: pet.spritePath,
      spriteVersionNumber: pet.spriteVersionNumber || null,
      assetExists: true,
    };
  } catch (error) {
    console.error(`[desktop-pet] Failed to read sprite: ${pet.spritePath}`, error);

    return {
      spriteUrl: null,
      spritePath: pet.spritePath,
      assetExists: false,
    };
  }
}

// 메뉴에서 펫을 고르면 저장하고 renderer의 스프라이트를 즉시 교체합니다.
function applyPet(petKey) {
  if (!writeSettings({ petKey })) return false;

  const pet = resolveSelectedPet();
  if (!pet) return true;
  runtime.spriteRows = detectPetSpriteRows(pet) || DEFAULT_SPRITE_ROWS;
  if (!desktop.petWindow || desktop.petWindow.isDestroyed()) return true;

  desktop.petWindow.webContents.send(IPC_CHANNELS.SET_SPRITE, createSpritePayload(pet));
  refreshTrayMenu();
  return true;
}

// 말풍선 창 관련 설정입니다. 너비는 고정하고 높이는 내용에 맞춰 renderer가 보고합니다.
const BUBBLE_CONFIG = Object.freeze({
  width: 270,
  minHeight: 48,
  maxHeight: 420,
  gapPx: 2,
  renderFallbackMs: 350,
  loadTimeoutMs: 2500,
  recreateDelayMs: 250,
  usageAutoHideMs: 12000,
  doneAutoHideMs: 8000,
  activityMaxChars: 240,
});

// Windows and timers are replaced during the app lifetime.
const desktop = {
  petWindow: null,
  chatActivityState: null,
  tray: null,
  usageWindows: null,
  usageMonitor: null,
  isQuitting: false,
  petHiddenToTray: false,
  bubbleWindow: null,
  bubbleHideTimer: null,
  pendingBubbleData: null,
  codexProxyActive: false,
  codexProxyStartupPromise: null,
  codexProxyLastError: null,
};

const liveFeature = createLiveFeature({
  electron: { BrowserWindow, ipcMain, powerMonitor, dialog },
  root: path.join(os.homedir(), ".codepet", "live"),
  defaultWorkspace: os.homedir(),
  getAccount: () => codexAccountSwitcher.getCurrentAccountSummary(),
  getAppearance: () => getAppearancePayload(),
  onWindowReady: () => sendAppearanceToWindows(),
});

// 채팅 기능은 창·세션·IPC·프로세스 실행을 chat/chat-ipc.js가 조립합니다.
const getRemoteSession = createDesktopRemoteSession(session);
const chatFeature = createChatFeature({
  startMemorySync: true,
  openRemoteDesktop: createDesktopRemoteWindow({ BrowserWindow, getRemoteSession }),
  createDesktopPcView: (win, onCrash) => createDesktopPcView(win, { WebContentsView, getRemoteSession, onCrash }),
  // 설치 패키지에 연결 프로그램이 없으면 null이 되고, 원격 창구는 PC 안에서만 열립니다.
  createRemoteSidecar: require("./remote-sidecar").createRemoteSidecarFactory({
    stateDir: path.join(require("./chat/chat-store").defaultRoot(), "remote", "tsnet"),
  }),
  electron: { ipcMain, dialog, BrowserWindow, shell, Menu, clipboard },
  onWindowReady: () => {
    sendAppearanceToWindows();
    applyChatAttentionBadge();
  },
  getAppearance: () => getAppearancePayload(),
  getChatAppearance: getChatAppearancePayload,
  getGeneralSettings: readGeneralSettings,
  remotePreferences(patch) {
    if (!writeSettings(patch)) throw new Error(uiText("설정 파일을 저장하지 못했습니다."));
    return {};
  },
  async remoteUsage() {
    const data = await desktop.usageWindows?.loadHistory();
    if (!data?.ok) return { ok: false };
    return { from: data.from, through: data.through, providers: data.providers.map(p => ({
      id: p.id, tokens: p.accounts.reduce((sum, account) => sum + account.hours.reduce((n, h) => n + h.total, 0), 0),
    })) };
  },
  async remoteUpdate(install, version, check) {
    const result = await appUpdateChecker.check({ force: !install });
    const { status, currentVersion, latestVersion } = result;
    if (install) {
      if (!updater.supported || status !== "available" || !version || latestVersion !== version) {
        throw new Error(uiText("지금 다운로드할 새 버전을 확인하지 못했습니다."));
      }
      check();
      await updater.install(result);
    }
    return { status, currentVersion, latestVersion, supported: updater.supported };
  },
  getDefaultIdentities: () => readSettings().chatAgentDefaults,
  getAgentPresets: () => readSettings().chatAgentPresets || {},
  getMainAgent: () => readSettings().chatMainAgent || "",
  getAdditionalAgents: () => readSettings().chatAdditionalAgents,
  getLocalModels: () => readSettings().localModels || [],
  getApiModelKey: (key, baseUrl) => readApiModelKey(key, undefined, baseUrl),
  getModelDefaults: () => readSettings().chatModelDefaults,
  getMemoryEmbeddings: () => readSettings().memoryEmbeddings,
  getAutoDelegate: () => normalizeAutoDelegate(readSettings().chatAutoDelegate),
  loadAccountQuota: (...args) => loadChatAccountQuota(...args),
  getCodexAccountSwitcher: () => codexAccountSwitcher,
  getAccountSwitcher: (provider) => ({ claude: claudeAccountSwitcher, agy: antigravityAccountSwitcher })[provider],
  openSettings: openSettingsWindow,
  openChatPetSettings: () => openSettingsWindow("chat-pets"),
  prepareAgent: ({ agent }) => prepareChatAgent(agent),
  onActivity: (state) => {
    desktop.chatActivityState = state || null;
    if (nativePetUi) {
      process.stdout.write(`codepet-native-state:${state || "idle"}\n`);
      if (!state) scheduleNativePetUiQuit();
      return;
    }
    if (state) pauseAutoMovement("chat", state);
    else resumeAutoMovement("chat");
  },
  onChatNotification: (notification) => showChatNotificationBubble(notification),
  onChatAttention: (attention) => showChatAttentionNotification(attention),
  onAttentionCount: (count) => applyChatAttentionBadge(count),
  onWindowClose: (event, win) => {
    if (desktop.isQuitting) return;
    const { closeToTray } = readGeneralSettings();
    if (nativePetUi && closeToTray) return;
    event.preventDefault();
    if (closeToTray) win.hide();
    else app.quit();
  },
});

const codexAccountSwitcher = new CodexAccountSwitcher();

codexAccountSwitcher.cleanupLegacyCodePetState();
codexAccountSwitcher.ensureCurrentAccountProfile();
const codexWatcher = new CodexWatcher({
  // CodePet이 소유한 persistent session은 chat 실행기가 직접 알리므로 rollout watcher에서 제외합니다.
  // 외부 Codex thread는 false가 되어 기존 watcher 알림을 그대로 유지합니다.
  shouldIgnoreThread: (threadId) => Boolean(chatFeature.findCodexSession(threadId)),
});
const antigravityWatcher = new AntigravityWatcher();
const claudeWatcher = new ClaudeWatcher();
// macOS에서는 Claude Code live 자격 증명이 Keychain에 있으므로 플랫폼 저장소를 주입합니다.
const claudeLiveStore = createClaudeLiveStore();
const claudeAccountSwitcher = new ClaudeAccountSwitcher({ liveStore: claudeLiveStore });
// AGY live 자격 증명은 OS마다 위치가 달라 전용 저장소로 읽습니다.
const antigravityCredentialStore = createAntigravityCredentialStore();
const antigravityAccountSwitcher = new AntigravityAccountSwitcher({
  read: async () => JSON.parse(await antigravityCredentialStore.read()),
  write: async (value) => antigravityCredentialStore.write(value),
  clear: async () => antigravityCredentialStore.clear(),
  restart: (...args) => restartAntigravityApp(...args),
});

// runtime은 현재 창 위치, 이동 방향, 수동 일시정지 상태처럼 실행 중 계속 바뀌는 값입니다.
const runtime = {
  width: 192,
  height: 208,
  x: 0,
  y: 0,
  direction: 1,
  velocityX: 1,
  velocityY: 0,
  spriteRows: DEFAULT_SPRITE_ROWS,
  idleState: "waiting",
  currentState: "idle",
  movementPhase: "idle",
  manualPaused: false,
  pauseReasons: new Set(),
  pauseStates: new Map(),
};

const { autoLaunchStatus, isAutoLaunchEnabled, setAutoLaunchEnabled, autoLaunchError, toggleAutoLaunch } =
  createAutoLaunch({ app, dialog, uiText, refreshTrayMenu: () => refreshTrayMenu() });

const appUpdateChecker = new AppUpdateChecker({ currentVersion: app.getVersion() });
const updater = new AppUpdateInstaller({ app });
let announcedUpdateVersion;
let updateNotice;

function readGeneralSettings() {
  return normalizeGeneralSettings(readSettings());
}

function checkForAutomaticUpdate() {
  if (desktop.isQuitting || process.env.CODEPET_PACKAGE_SMOKE_OUTPUT || !readGeneralSettings().autoUpdate) return;
  void appUpdateChecker.check().then((result) => {
    if (desktop.isQuitting || !readGeneralSettings().autoUpdate) return;
    prefetchPortableUpdate(updater, result);
    if (result.status !== "available" || result.latestVersion === announcedUpdateVersion || !Notification.isSupported()) return;
    announcedUpdateVersion = result.latestVersion;
    const notice = new Notification({ title: uiText("CodePet 업데이트"), body: uiText`새 버전 ${result.latestVersion}을 사용할 수 있습니다.` });
    updateNotice = notice;
    notice.once("click", () => openSettingsWindow());
    notice.once("close", () => { if (updateNotice === notice) updateNotice = null; });
    notice.show();
  }).catch(() => {});
}

const {
  appendDebugLog, openLoginScript, openCodexLoginTerminal, resolveAgyCommand, restartAntigravityApp,
  writeClaudeLoginScript, getClaudeAuthStatus, stopCodexDesktopApp, launchCodexDesktopApp,
} = createProviderLogin({
  app, shell, uiText, codexAccountSwitcher,
  showCodexAccountBubble: (...args) => showCodexAccountBubble(...args),
});

const {
  invalidateProxyAccountsCache, codexProxy, isCodexProxyModeEnabled, prepareChatAgent, setCodexProxyMode,
  restoreCodexProxyMode, teardownCodexProxyOnQuit,
} = createProxyMode({
  desktop, nativePetUi, uiText, readSettings, writeSettings, codexAccountSwitcher, appendDebugLog,
  showCodexAccountBubble: (...args) => showCodexAccountBubble(...args),
  refreshTrayMenu: (...args) => refreshTrayMenu(...args),
});

const {
  MOVEMENT_CONFIG, restoreMovementPreferences, getCurrentWorkArea, moveWindowTo, resendCurrentPetState,
  pauseAutoMovement, resumeAutoMovement, persistWindowGeometry, initializeWindowGeometry, stopMovementLoop,
  startMovementLoop, playReaction, playManualReaction, isAnyProviderWorking, toggleManualPause,
  handleDragStart, handleDragMove, handleDragEnd,
} = createPetMotion({
  desktop, screen, IPC_CHANNELS, RESIZE_CONFIG, readSettings, writeSettings, detectPetSpriteRows,
  codexWatcher, antigravityWatcher, claudeWatcher, runtime,
  refreshTrayMenu: (...args) => refreshTrayMenu(...args),
  positionBubble: (...args) => positionBubble(...args),
});

const {
  shouldHideDesktopPet, hidePetWindowToTray, showPetWindowFromTray, quitApp, getRendererConfig,
  ensurePetWindowVisibleForBubble, createWindow,
} = createPetWindow({
  desktop, app, BrowserWindow, nativePetUi, rendererArguments, IPC_CHANNELS, WINDOW_CONFIG, OPEN_DEVTOOLS,
  RESIZE_CONFIG, CODEX_PETS_DIR, readSettings, writeSettings, resolveSelectedPet, createSpritePayload,
  chatFeature, codexWatcher, antigravityWatcher, claudeWatcher, runtime, resendCurrentPetState,
  initializeWindowGeometry, stopMovementLoop, startMovementLoop,
  refreshTrayMenu: (...args) => refreshTrayMenu(...args), hideBubble: (...args) => hideBubble(...args),
  sendAppearanceToWindows,
});

const {
  showCodexAccountBubble, saveCurrentCodexAccount, showCodexAccountSwitchMenu, switchCodexAccount,
  switchProviderAccount, deleteProviderAccount, startProviderLogin, buildProviderAccountSubmenu,
} = createAccountActions({
  desktop, Menu, uiText, BUBBLE_ACTIONS, BUBBLE_CONFIG, codexAccountSwitcher, invalidateProxyAccountsCache,
  codexProxy, isCodexProxyModeEnabled, claudeAccountSwitcher, antigravityAccountSwitcher, playReaction,
  appendDebugLog, openLoginScript, openCodexLoginTerminal, writeClaudeLoginScript, getClaudeAuthStatus,
  stopCodexDesktopApp, launchCodexDesktopApp, refreshTrayMenu: (...args) => refreshTrayMenu(...args),
  shouldHideDesktopPet, showPetWindowFromTray, showBubble: (...args) => showBubble(...args),
  restoreActiveActivityBubble: (...args) => restoreActiveActivityBubble(...args),
});

const {
  refreshTrayMenu, applyChatAttentionBadge, createTray, showContextMenu,
} = createTrayMenu({
  desktop, app, Menu, Tray, nativeImage, uiText, createTrayIcon, readSettings, listAvailablePets,
  resolveSelectedPet, detectPetSpriteRows, applyPet, liveFeature, chatFeature, isCodexProxyModeEnabled,
  setCodexProxyMode, runtime, playManualReaction, toggleManualPause, isAutoLaunchEnabled, toggleAutoLaunch,
  shouldHideDesktopPet, hidePetWindowToTray, showPetWindowFromTray, quitApp, buildProviderAccountSubmenu,
  openSettingsWindow, openChatWindow,
});

const {
  setActivityBubbleMode, activeActivityBubbles, positionBubble, showBubble, showWatcherActivityBubble,
  showActiveActivityBubble, restoreActiveActivityBubble, hideBubble, truncateForBubble, formatResetInfo,
  getResetAtSec, buildUsageBubbleData, showUsageBubble, showCodexActivityBubble, removeCodexActivityBubble,
  suppressSuccessNotification, showChatAttentionNotification, showChatNotificationBubble, registerBubbleIpc,
} = createBubbles({
  desktop, BrowserWindow, Notification, ipcMain, shell, rendererArguments, uiText, BUBBLE_CHANNELS,
  BUBBLE_ACTIONS, ACTIVITY_BUBBLE_MODES, WINDOW_CONFIG, readSettings, writeSettings, BUBBLE_CONFIG,
  chatFeature, codexAccountSwitcher, runtime, getCurrentWorkArea, playReaction, isAnyProviderWorking,
  openCodexLoginTerminal, saveCurrentCodexAccount, showCodexAccountSwitchMenu, refreshTrayMenu,
  ensurePetWindowVisibleForBubble, maybeWarnUsage: (...args) => maybeWarnUsage(...args), readGeneralSettings,
  getAppearancePayload,
});

const {
  registerCodexWatcher, maybeWarnUsage, registerExternalWatcher,
} = createProviderWatchers({
  desktop, uiText, BUBBLE_ACTIONS, MOVEMENT_CONFIG, BUBBLE_CONFIG, activeActivityBubbles, codexWatcher,
  pauseAutoMovement, resumeAutoMovement, playReaction, isAnyProviderWorking, showBubble,
  showWatcherActivityBubble, showActiveActivityBubble, restoreActiveActivityBubble, hideBubble,
  truncateForBubble, formatResetInfo, getResetAtSec, showCodexActivityBubble, removeCodexActivityBubble,
  suppressSuccessNotification,
});

const {
  codexAccountRows, loadCodexUsage, loadChatAccountQuota, loadAntigravityProvider, loadClaudeProvider,
} = createUsage({
  uiText, codexAccountSwitcher, claudeLiveStore, claudeAccountSwitcher, antigravityAccountSwitcher,
  resolveAgyCommand, getClaudeAuthStatus, buildUsageBubbleData,
});

function registerIpcHandlers() {
  ipcMain.handle(IPC_CHANNELS.GET_APP_CONFIG, getRendererConfig);
  ipcMain.on(IPC_CHANNELS.REQUEST_REACTION, (_event, stateName) => {
    playManualReaction(stateName);
  });
  ipcMain.on(IPC_CHANNELS.SHOW_CONTEXT_MENU, showContextMenu);
  ipcMain.on(IPC_CHANNELS.DRAG_START, (_event, screenPoint) => {
    handleDragStart(screenPoint);
  });
  ipcMain.on(IPC_CHANNELS.DRAG_MOVE, (_event, screenPoint) => {
    handleDragMove(screenPoint);
  });
  ipcMain.on(IPC_CHANNELS.DRAG_END, handleDragEnd);
  ipcMain.on(IPC_CHANNELS.RESIZE_WINDOW, (_event, w, h) => {
    if (!desktop.petWindow || desktop.petWindow.isDestroyed()) return;

    const nextSize = normalizeWindowSize(Number(w), RESIZE_CONFIG);
    if (!nextSize) {
      console.warn("[desktop-pet] Invalid resize request ignored.", w, h);
      return;
    }

    runtime.width = nextSize.width;
    runtime.height = nextSize.height;
    desktop.petWindow.setContentSize(runtime.width, runtime.height, false);
    moveWindowTo(runtime.x, runtime.y);
  });
  ipcMain.on(IPC_CHANNELS.RESIZE_END, () => {
    if (!desktop.petWindow || desktop.petWindow.isDestroyed()) return;
    persistWindowGeometry();
  });
  ipcMain.on(IPC_CHANNELS.SHOW_CODEX_STATUS, () => {
    void showUsageBubble();
  });
  ipcMain.on(IPC_CHANNELS.OPEN_WORKSPACE, (event) => {
    if (desktop.petWindow && !desktop.petWindow.isDestroyed() && event.sender === desktop.petWindow.webContents) openChatWindow();
  });

  registerBubbleIpc();
  registerSettingsIpc({
    ipcMain, shell, uiText, getInstalledFonts, chatFeature, openCodexLoginTerminal, switchCodexAccount,
    switchProviderAccount, deleteProviderAccount, startProviderLogin, appUpdateChecker, updater,
    readGeneralSettings, getSettingsData,
  });
  registerModelIpc({
    ipcMain, uiText, checkProvider, deleteApiModelKey, listLocalModels, readApiModelKey, saveApiModelKey,
    readSettings, writeSettings, chatFeature,
  });
  registerPreferencesIpc({
    desktop, app, ipcMain, setLocale, resolvePreferredLocales, uiText, getInstalledFonts,
    ACTIVITY_BUBBLE_MODES, readSettings, writeSettings, setActivityBubbleMode, listAvailablePets, applyPet,
    chatFeature, isAutoLaunchEnabled, setAutoLaunchEnabled, autoLaunchError, refreshTrayMenu,
    hidePetWindowToTray, showPetWindowFromTray, checkForAutomaticUpdate, applyUiLocaleChange,
    sendAppearanceToWindows, normalizeAutoDelegate, getSettingsData,
  });
  chatFeature.registerIpcHandlers();
  liveFeature.registerIpcHandlers();
}

// 앱 수명주기 진입점입니다.
if (!relaunchingForX11) app.whenReady().then(() => {
  void updater.trackStartup();
  const shortcut = repairStartMenuShortcut({ shell, packaged: app.isPackaged });
  if (shortcut === "repaired" || shortcut === "failed") console.log(`[CodePet] Start menu shortcut ${shortcut}`);
  if (process.env.CODEPET_UPDATE_FAILED === "1") {
    delete process.env.CODEPET_UPDATE_FAILED;
    dialog.showErrorBox(uiText("업데이트 실패"), uiText("새 버전을 시작하지 못해 기존 버전으로 복구했습니다. 잠시 후 다시 시도해 주세요."));
  }
  // macOS에서는 데스크톱 펫이 Dock에 남아 있을 이유가 없어 메뉴바(트레이)로만 동작하게 합니다.
  if (process.platform === "darwin" && app.dock) {
    app.dock.hide();
  }
  restoreMovementPreferences();
  desktop.petHiddenToTray = shouldHideDesktopPet();
  registerIpcHandlers();
  app.on("browser-window-focus", checkForAutomaticUpdate);
  checkForAutomaticUpdate();
  if (!nativePetUi) {
    registerCodexWatcher();
    registerExternalWatcher(antigravityWatcher, "AGY");
    registerExternalWatcher(claudeWatcher, "Claude");
    createTray();
    chatFeature.refreshAttentionBadge();
  }
  desktop.usageMonitor = new UsageMonitor([
    { id: "codex", label: "Codex", load: async () => {
      const before = codexAccountSwitcher.getCurrentAccountSummary();
      const usage = await loadCodexUsage();
      const current = codexAccountSwitcher.getCurrentAccountSummary();
      if (before.accountId !== current.accountId || before.email !== current.email) {
        return { usage: { gauges: [], error: uiText("계정이 변경됐습니다. 새로고침해 주세요.") }, accounts: [] };
      }
      return { usage, accounts: current.hasAuth ? [{ key: current.key || current.accountId || current.email || "current",
        active: true, hasAuth: true, email: current.email, label: current.label, plan: current.planType }] : [] };
    } },
    { id: "agy", label: "AGY", load: loadAntigravityProvider },
    { id: "claude", label: "Claude", load: loadClaudeProvider },
  ]);
  desktop.usageMonitor.on("update", chatFeature.updateUsageMini);
  chatFeature.updateUsageMini(desktop.usageMonitor.snapshot());
  if (!nativePetUi) createWindow();
  desktop.usageWindows = createUsageWindows({ electron: { BrowserWindow, ipcMain, screen, powerMonitor },
    monitor: desktop.usageMonitor, readSettings, writeSettings, openSettings: openSettingsWindow,
    historyOptions: {
      cacheFile: path.join(app.getPath("userData"), "usage-history.sqlite"),
      getProfiles: () => ({ codex: codexAccountRows(), claude: claudeAccountSwitcher.store.list() }),
    },
    taskbarEnabled: !nativePetUi,
    onVisibilityChange: refreshTrayMenu,
    getAppearance: () => getAppearancePayload(),
    getObstacles: () => [desktop.petWindow, desktop.bubbleWindow].filter((win) => win && !win.isDestroyed()).map((win) => win.getBounds()) });
  if (process.argv.includes("--settings")) {
    openSettingsWindow();
  }
  if (process.argv.includes("--chat")) {
    openChatWindow();
  }
  if (process.argv.includes("--live")) liveFeature.openWindow();
  if (process.argv.includes("--usage")) openSettingsWindow("usage");
  instanceReady?.();
  // 사용량 풍선은 수동 호출이라 문제가 없지만, 대화 말풍선은 watcher가 시작되지 않으면 절대 뜨지 않습니다.
  // 그래서 말풍선 renderer 로드 여부와 무관하게 감시를 바로 시작하고, 표시 데이터는 showBubble()에서 큐잉합니다.
  if (!nativePetUi) {
    codexWatcher.start();
    antigravityWatcher.start();
    claudeWatcher.start();
    desktop.codexProxyStartupPromise = restoreCodexProxyMode();
    void desktop.codexProxyStartupPromise;
  }
  if (process.env.CODEPET_PACKAGE_SMOKE_OUTPUT) {
    require("./package-smoke").runPackageSmoke({app, BrowserWindow, ipcMain}, process.env.CODEPET_PACKAGE_SMOKE_OUTPUT)
      .catch(error => { console.error(error); app.exit(1); });
  }

  app.on("activate", () => {
    if (!nativePetUi && !desktop.petHiddenToTray && !shouldHideDesktopPet() && BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

let shutdownComplete = false;
let shutdownPending = false;
app.on("before-quit", (event) => {
  if (shutdownComplete) return;
  event.preventDefault();
  if (shutdownPending) return;
  shutdownPending = true;
  desktop.isQuitting = true;
  stopMovementLoop();
  hideBubble();
  codexWatcher.stop();
  antigravityWatcher.stop();
  claudeWatcher.stop();
  desktop.usageWindows?.dispose();
  if (!nativePetUi) teardownCodexProxyOnQuit();
  Promise.resolve(chatFeature.shutdown()).finally(() => { shutdownComplete = true; app.quit(); });
  liveFeature.shutdown();
});

function scheduleNativePetUiQuit() {
  setImmediate(() => {
    if (!desktop.isQuitting && !desktop.chatActivityState && BrowserWindow.getAllWindows().length === 0) app.quit();
  });
}

// 일반 모드는 트레이를 유지하고, 네이티브 모드는 채팅 작업이 끝나면 UI를 종료합니다.
app.on("window-all-closed", () => {
  if (nativePetUi) scheduleNativePetUiQuit();
});

function getAppearancePayload() {
  const settings = readSettings();
  return {
    ...normalizeThemeSettings(settings),
    localCharacter: localCharacter(settings.localCharacter),
    hideDesktopPet: Boolean(settings.hideDesktopPet),
    workMode: Boolean(settings.workMode),
    fontFamily: settings.fontFamily || "",
    fontSize: normalizeFontSize(settings.fontSize),
    bubbleBgColor: settings.bubbleBgColor || "",
    bubbleTextColor: settings.bubbleTextColor || "",
  };
}

function getChatAppearancePayload(appearance = getAppearancePayload()) {
  const keys = readSettings().chatPetKeys;
  const sprites = keys && Object.keys(keys).length ? chatPetSprites(keys, listAvailablePets()) : {};
  return { ...appearance, chatPetSprites: sprites, sendKey: readGeneralSettings().sendKey };
}

function applyUiLocaleChange(reopenSettingsSection = null) {
  refreshTrayMenu();
  desktop.usageWindows?.refreshLocale?.();
  if (desktop.bubbleWindow && !desktop.bubbleWindow.isDestroyed()) {
    desktop.bubbleWindow.webContents.reload();
  }
  liveFeature.refreshLocale?.();
  const chatWindow = chatFeature.getWindow();
  if (chatWindow && !chatWindow.isDestroyed()) {
    chatWindow.setTitle(uiText("CodePet 채팅"));
    if (reopenSettingsSection) {
      chatWindow.webContents.once("did-finish-load", () => {
        if (!chatWindow.isDestroyed()) chatWindow.webContents.send("chat:open-page", reopenSettingsSection);
      });
    }
    chatWindow.webContents.reload();
  }
}

function sendAppearanceToWindows() {
  const payload = getAppearancePayload();
  if (desktop.petWindow && !desktop.petWindow.isDestroyed()) {
    desktop.petWindow.webContents.send("appearance:update", payload);
  }
  if (desktop.bubbleWindow && !desktop.bubbleWindow.isDestroyed()) {
    desktop.bubbleWindow.webContents.send("appearance:update", payload);
  }
  const chatWindow = chatFeature.getWindow();
  if (chatWindow) {
    chatWindow.webContents.send("appearance:update", getChatAppearancePayload(payload));
  }
  liveFeature.getWindow()?.webContents.send("appearance:update", payload);
  desktop.usageWindows?.sendAppearance?.(payload);
}

function normalizeAutoDelegate(value) {
  const input = value && typeof value === "object" ? value : {};
  const threshold = Math.round(Number(input.threshold));
  return {
    enabled: input.enabled !== false,
    threshold: Number.isFinite(threshold) ? Math.max(1, Math.min(50, threshold)) : 10,
  };
}

async function getSettingsData({ forceUsage = false } = {}) {
  const settings = readSettings();
  const pets = listAvailablePets();
  const [codexUsage, agy, claude, chatPetProviders] = await Promise.all([
    loadCodexUsage(),
    loadAntigravityProvider(forceUsage),
    loadClaudeProvider(forceUsage),
    chatFeature.mainAgentChoices(settings.chatAgentDefaults),
  ]);
  const codexAccounts = codexAccountRows();

  const autoLaunch = autoLaunchStatus();
  return {
    appearance: getAppearancePayload(),
    general: normalizeGeneralSettings(settings),
    taskbarWidget: process.platform === "win32" && !nativePetUi ? taskbarPreferences(settings) : null,
    pets: pets.map((pet) => ({ key: pet.key, label: pet.label })),
    petKey: resolveSelectedPet()?.key || "",
    chatPetKeys: settings.chatPetKeys || {},
    chatAgentDefaults: settings.chatAgentDefaults || {},
    chatAgentPresets: settings.chatAgentPresets || {},
    chatMainAgent: settings.chatMainAgent || "",
    chatAdditionalAgents: Array.isArray(settings.chatAdditionalAgents) ? settings.chatAdditionalAgents : [],
    chatModelDefaults: settings.chatModelDefaults || {},
    memoryEmbeddings: embeddingSettings(settings.memoryEmbeddings),
    chatAutoDelegate: normalizeAutoDelegate(settings.chatAutoDelegate),
    localModels: settings.localModels || [],
    apiPresets: API_PRESETS,
    chatPetProviders,
    activityBubbleMode: settings.activityBubbleMode || "full",
    autoStart: autoLaunch.enabled,
    autoStartBlocked: Boolean(autoLaunch.blocked),
    providers: [
      { id: "codex", label: "Codex", accounts: codexAccounts },
      { id: "agy", label: "AGY", accounts: agy.accounts },
      { id: "claude", label: "Claude", accounts: claude.accounts },
    ],
    usage: [codexUsage, agy.usage, claude.usage],
  };
}

function showWorkspacePage(page) {
  const win = chatFeature.openWindow();
  const contents = win.webContents;
  const navigate = () => {
    if (!win.isDestroyed()) contents.send("chat:open-page", page);
  };
  if (contents.isLoadingMainFrame()) contents.once("did-finish-load", navigate);
  else navigate();
}

function openSettingsWindow(section = "general") {
  showWorkspacePage(
    ["general", "theme", "pet", "agents", "accounts", "usage", "instructions", "chat-pets"].includes(section)
      ? section
      : "general"
  );
}

// 채팅 창 열기: 트레이/컨텍스트 메뉴에서 호출됩니다. 실제 구현은 chat/chat-window.js.
function openChatWindow() {
  showWorkspacePage("chat");
}
