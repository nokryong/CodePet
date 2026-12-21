const path = require("node:path");
const { ActivityBubbleState, applyActivityPrivacy } = require("../activity-bubble-state");
const { buildChatNotificationBubble, chatNotificationActivityKey } = require("../chat-notification");
const { rateWindowLabel } = require("../codex-usage-label");
const { releaseHiddenWindow } = require("../idle-window-release");

function createBubbles({
  desktop, BrowserWindow, Notification, ipcMain, shell, rendererArguments, uiText, BUBBLE_CHANNELS,
  BUBBLE_ACTIONS, ACTIVITY_BUBBLE_MODES, WINDOW_CONFIG, readSettings, writeSettings, BUBBLE_CONFIG,
  chatFeature, codexAccountSwitcher, runtime, getCurrentWorkArea, playReaction, isAnyProviderWorking,
  openCodexLoginTerminal, saveCurrentCodexAccount, showCodexAccountSwitchMenu, refreshTrayMenu,
  ensurePetWindowVisibleForBubble, maybeWarnUsage, readGeneralSettings, getAppearancePayload,
}) {
  const CODEX_THREAD_ID_PATTERN =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  function getActivityBubbleMode() {
    const savedMode = readSettings().activityBubbleMode;
    return Object.values(ACTIVITY_BUBBLE_MODES).includes(savedMode)
      ? savedMode
      : ACTIVITY_BUBBLE_MODES.FULL;
  }

  function setActivityBubbleMode(mode) {
    if (!Object.values(ACTIVITY_BUBBLE_MODES).includes(mode)) return;

    writeSettings({ activityBubbleMode: mode });
    refreshTrayMenu();

    // 수동으로 연 사용량/계정 말풍선은 건드리지 않고 자동 작업 말풍선만 즉시 갱신합니다.
    if (desktop.pendingBubbleData?.activityPrivacy) {
      if (desktop.pendingBubbleData.activitySource === "active") {
        restoreActiveActivityBubble();
      } else {
        const visibleData = createVisibleActivityBubble(currentActivityBubbleData);
        if (visibleData) showBubble(visibleData);
        else hideBubble();
      }
      return;
    }

    // off에서 다시 켰을 때 새 watcher 이벤트를 기다리지 않고 현재 활성 목록을 즉시 복원합니다.
    // 사용량/계정 같은 수동 말풍선이 떠 있으면 그 화면은 그대로 둡니다.
    if (
      !desktop.pendingBubbleData &&
      mode !== ACTIVITY_BUBBLE_MODES.OFF &&
      isAnyProviderWorking() &&
      activeActivityBubbles.size > 0
    ) {
      restoreActiveActivityBubble();
    }
  }

  function buildActivityBubbleModeSubmenu() {
    const currentMode = getActivityBubbleMode();
    return [
      {
        label: uiText("전체 내용"),
        type: "radio",
        checked: currentMode === ACTIVITY_BUBBLE_MODES.FULL,
        click: () => setActivityBubbleMode(ACTIVITY_BUBBLE_MODES.FULL),
      },
      {
        label: uiText("상태만"),
        type: "radio",
        checked: currentMode === ACTIVITY_BUBBLE_MODES.STATUS,
        click: () => setActivityBubbleMode(ACTIVITY_BUBBLE_MODES.STATUS),
      },
      {
        label: uiText("끄기"),
        type: "radio",
        checked: currentMode === ACTIVITY_BUBBLE_MODES.OFF,
        click: () => setActivityBubbleMode(ACTIVITY_BUBBLE_MODES.OFF),
      },
    ];
  }

  let bubbleRenderFallbackTimer = null;
  let bubbleLoadWatchdogTimer = null;
  let bubbleRecreateTimer = null;

  // 말풍선 창 renderer가 아직 로드 전이어도 Codex 대화 이벤트를 잃지 않기 위한 상태입니다.
  let bubbleReady = false;

  // 내용 갱신(UPDATE) 후 renderer가 높이를 보고(RESIZE)해야 창을 보여줍니다.
  // 그 사이에 hide 요청이 오면 표시를 취소하기 위한 플래그입니다.
  let bubblePendingShow = false;
  let bubbleHeight = 80;
  // 현재 화면에 올린 자동 작업 말풍선 원본입니다. 개인정보 모드 변경 시 같은 내용을 다시 필터링합니다.
  let currentActivityBubbleData = null;
  // rollout thread별 마지막 활동입니다. 다중 작업이면 renderer에 sections로 전달합니다.
  const activeActivityBubbles = new ActivityBubbleState();

  function positionBubble() {
    if (!desktop.bubbleWindow || desktop.bubbleWindow.isDestroyed()) return;

    const area = getCurrentWorkArea();
    let x = Math.round(runtime.x + runtime.width / 2 - BUBBLE_CONFIG.width / 2);
    x = Math.min(Math.max(x, area.x), area.x + area.width - BUBBLE_CONFIG.width);

    let y = Math.round(runtime.y - bubbleHeight - BUBBLE_CONFIG.gapPx);
    if (y < area.y) {
      y = Math.round(runtime.y + runtime.height + BUBBLE_CONFIG.gapPx);
    }

    desktop.bubbleWindow.setBounds({ x, y, width: BUBBLE_CONFIG.width, height: bubbleHeight });
  }

  // 준비된 말풍선 renderer로 보류 중인 데이터를 보냅니다.
  // Codex 대화 말풍선은 앱 시작 직후에도 바로 들어올 수 있으므로, load 전 UPDATE 유실을 막아야 합니다.
  function clearBubbleLoadWatchdog() {
    clearTimeout(bubbleLoadWatchdogTimer);
    bubbleLoadWatchdogTimer = null;
  }

  function ensureBubbleWindow() {
    if (desktop.isQuitting || !desktop.petWindow || desktop.petWindow.isDestroyed()) return null;
    if (desktop.bubbleWindow && !desktop.bubbleWindow.isDestroyed()) return desktop.bubbleWindow;

    createBubbleWindow();
    return desktop.bubbleWindow;
  }

  function scheduleBubbleLoadWatchdog(reason) {
    clearBubbleLoadWatchdog();
    bubbleLoadWatchdogTimer = setTimeout(() => {
      if (!bubblePendingShow) return;

      if (bubbleReady && desktop.bubbleWindow && !desktop.bubbleWindow.isDestroyed()) {
        flushPendingBubbleData();
        return;
      }

      console.warn("[desktop-pet] Bubble window did not become ready. Recreating.", reason);
      recreateBubbleWindow(reason);
    }, BUBBLE_CONFIG.loadTimeoutMs);
  }

  function recreateBubbleWindow(reason) {
    clearTimeout(bubbleRecreateTimer);
    bubbleRecreateTimer = setTimeout(() => {
      if (desktop.isQuitting || !bubblePendingShow || !desktop.petWindow || desktop.petWindow.isDestroyed()) return;

      const oldWindow = desktop.bubbleWindow;
      desktop.bubbleWindow = null;
      bubbleReady = false;
      clearTimeout(bubbleRenderFallbackTimer);
      bubbleRenderFallbackTimer = null;

      if (oldWindow && !oldWindow.isDestroyed()) {
        oldWindow.removeAllListeners("closed");
        oldWindow.destroy();
      }

      console.warn("[desktop-pet] Recreated bubble window.", reason);
      createBubbleWindow();
      scheduleBubbleLoadWatchdog(`recreate:${reason}`);
    }, BUBBLE_CONFIG.recreateDelayMs);
  }

  function flushPendingBubbleData() {
    const window = ensureBubbleWindow();
    if (!desktop.pendingBubbleData || !window || window.isDestroyed()) return;

    if (!bubbleReady || window.webContents.isDestroyed()) {
      scheduleBubbleLoadWatchdog("flush-not-ready");
      return;
    }

    try {
      window.webContents.send(BUBBLE_CHANNELS.UPDATE, desktop.pendingBubbleData);
      clearBubbleLoadWatchdog();
    } catch (error) {
      console.warn("[desktop-pet] Failed to send bubble update. Recreating.", error.message);
      recreateBubbleWindow("send-failed");
      return;
    }

    // 정상 경로는 bubble.js가 내용 높이를 보고하고 RESIZE 핸들러에서 showInactive()를 호출하는 것입니다.
    // 그래도 renderer IPC가 한 번 누락되면 계속 숨겨지는 문제가 생기므로 기본 높이로라도 표시하는 fallback을 둡니다.
    clearTimeout(bubbleRenderFallbackTimer);
    bubbleRenderFallbackTimer = setTimeout(() => {
      if (!bubblePendingShow || !desktop.bubbleWindow || desktop.bubbleWindow.isDestroyed()) return;

      try {
        positionBubble();
        if (!desktop.bubbleWindow.isVisible()) {
          desktop.bubbleWindow.showInactive();
        }
        desktop.bubbleWindow.moveTop();
        desktop.usageWindows?.bringToFront();
      } catch (error) {
        console.warn("[desktop-pet] Failed to show bubble fallback. Recreating.", error.message);
        recreateBubbleWindow("fallback-show-failed");
      }
    }, BUBBLE_CONFIG.renderFallbackMs);
  }

  // 말풍선 내용을 갱신합니다. 창이 아직 로드 전이면 pendingBubbleData에 보관했다가 로드 후 보냅니다.
  function showBubble(data) {
    if (!ensurePetWindowVisibleForBubble()) return;
    if (!ensureBubbleWindow()) return;

    clearTimeout(desktop.bubbleHideTimer);
    desktop.bubbleHideTimer = null;
    desktop.pendingBubbleData = data;
    bubblePendingShow = true;
    flushPendingBubbleData();
  }

  function createVisibleActivityBubble(data) {
    const visible = applyActivityPrivacy(data, getActivityBubbleMode());
    return visible ? { ...visible, activityPrivacy: true } : null;
  }

  function buildActiveActivityBubble() {
    return activeActivityBubbles.toBubbleData();
  }

  function showWatcherActivityBubble(data, { active = false } = {}) {
    const activityData = {
      ...data,
      activityPrivacy: true,
      activitySource: active ? "active" : "temporary",
    };
    currentActivityBubbleData = activityData;

    // 더블클릭 사용량이나 계정 결과처럼 사용자가 직접 연 말풍선은 자동 작업 이벤트보다 우선합니다.
    // 최신 작업 상태는 위에서 저장해 두고, 수동 말풍선의 타이머가 끝난 뒤 복원합니다.
    if (desktop.pendingBubbleData && !desktop.pendingBubbleData.activityPrivacy) return false;

    const visibleData = createVisibleActivityBubble(activityData);
    if (visibleData) {
      showBubble(visibleData);
      return true;
    } else if (desktop.pendingBubbleData?.activityPrivacy) {
      hideBubble();
    }
    return false;
  }

  function showActiveActivityBubble({ force = false } = {}) {
    // 완료/사용량/계정 화면이 정해진 시간 동안 유지되는 동안에는 상태만 갱신하고 화면은 덮지 않습니다.
    if (!force && desktop.pendingBubbleData && desktop.pendingBubbleData.activitySource !== "active") return false;

    const data = buildActiveActivityBubble();
    if (!data) {
      return false;
    }
    return showWatcherActivityBubble(data, { active: true });
  }

  async function openCodexThread(threadId) {
    const normalizedThreadId = String(threadId || "").trim().toLowerCase();
    if (!CODEX_THREAD_ID_PATTERN.test(normalizedThreadId)) {
      console.warn("[desktop-pet] Invalid Codex thread id ignored.", threadId);
      return;
    }

    try {
      hideBubble();
      // 이전 버전의 watcher 말풍선도 persistent CodePet session의 thread를 들고 있을 수 있습니다.
      // 이 경우 외부 Codex를 열지 않고 저장된 CodePet 방으로 안전하게 되돌립니다.
      const sessionId = chatFeature.findCodexSession(normalizedThreadId);
      if (sessionId) {
        chatFeature.openWindow(sessionId);
        return;
      }
      await shell.openExternal(`codex://threads/${normalizedThreadId}`);
    } catch (error) {
      showBubble({
        kind: "activity",
        title: uiText("Codex 작업 열기 실패"),
        busy: false,
        text: error.message || String(error),
      });
      desktop.bubbleHideTimer = setTimeout(hideBubble, BUBBLE_CONFIG.doneAutoHideMs);
    }
  }

  function restoreActiveActivityBubble() {
    if (!isAnyProviderWorking() || activeActivityBubbles.size === 0) {
      hideBubble();
      return;
    }

    if (!showActiveActivityBubble({ force: true })) {
      hideBubble();
    }
  }

  function hideBubble() {
    clearTimeout(desktop.bubbleHideTimer);
    clearTimeout(bubbleRenderFallbackTimer);
    clearTimeout(bubbleRecreateTimer);
    clearBubbleLoadWatchdog();
    desktop.bubbleHideTimer = null;
    bubbleRenderFallbackTimer = null;
    bubbleRecreateTimer = null;
    desktop.pendingBubbleData = null;
    bubblePendingShow = false;

    if (desktop.bubbleWindow && !desktop.bubbleWindow.isDestroyed()) {
      desktop.bubbleWindow.hide();
    }
  }

  // agent_message는 마크다운 원문이므로 말풍선용 평문으로 정리합니다.
  // 완벽한 파싱이 아니라 자주 쓰이는 기호(코드블록/백틱/볼드/헤더/링크)만 걷어냅니다.
  function stripMarkdown(text) {
    return String(text ?? "")
      .replace(/```[\s\S]*?```/g, uiText(" [코드] "))
      .replace(/`([^`]*)`/g, "$1")
      .replace(/^#{1,6}\s+/gm, "")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/\*([^*]+)\*/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/\n{3,}/g, "\n\n");
  }

  // 말풍선에 넣기 좋게 메시지를 정리합니다. 너무 길면 잘라서 화면을 덮지 않게 합니다.
  function truncateForBubble(text) {
    const trimmed = stripMarkdown(text).trim();
    if (trimmed.length <= BUBBLE_CONFIG.activityMaxChars) return trimmed;
    return `${trimmed.slice(0, BUBBLE_CONFIG.activityMaxChars)}…`;
  }

  // window_minutes를 "5시간 한도", "주간 한도" 같은 라벨로 바꿉니다.
  // reset_at/resets_at(unix 초)을 "7/3 14:22 (3시간 12분 후 초기화)" 형태로 만듭니다.
  function formatResetInfo(resetsAtSec) {
    if (!Number.isFinite(resetsAtSec)) return uiText("초기화 정보 없음");

    const resetDate = new Date(resetsAtSec * 1000);
    const diffMinutes = Math.round((resetDate.getTime() - Date.now()) / 60000);

    let relative;
    if (diffMinutes <= 0) {
      relative = uiText("곧 초기화");
    } else {
      const days = Math.floor(diffMinutes / 1440);
      const hours = Math.floor((diffMinutes % 1440) / 60);
      const minutes = diffMinutes % 60;
      const parts = [];
      if (days > 0) parts.push(uiText`${days}일`);
      if (hours > 0) parts.push(uiText`${hours}시간`);
      if (minutes > 0 && days === 0) parts.push(uiText`${minutes}분`);
      relative = uiText`${parts.join(" ") || uiText("1분 미만")} 후 초기화`;
    }

    const pad = (n) => String(n).padStart(2, "0");
    const clock = `${resetDate.getMonth() + 1}/${resetDate.getDate()} ${pad(resetDate.getHours())}:${pad(resetDate.getMinutes())}`;
    return `${clock} (${relative})`;
  }

  // Codex 버전에 따라 reset_at 또는 resets_at으로 들어오므로 화면 로직에서는 이 helper만 사용합니다.
  function getResetAtSec(rateWindow) {
    const resetAt = Number(rateWindow?.resets_at ?? rateWindow?.reset_at);
    return Number.isFinite(resetAt) ? resetAt : null;
  }

  // 현재 live ~/.codex/auth.json의 토큰으로 직접 조회한 rate_limits를 말풍선 렌더링용 데이터로 바꿉니다.
  function buildUsageBubbleData(usage) {
    const { rateLimits, recordedAt } = usage;
    const gauges = [];

    for (const window of rateLimits.windows || [rateLimits.primary, rateLimits.secondary]) {
      if (!window) continue;

      const resetAtSec = getResetAtSec(window);
      const value = window.used_percent;
      if (value == null || !Number.isFinite(Number(value))) continue;
      gauges.push({
        label: rateWindowLabel(window),
        usedPercent: Math.max(0, Math.min(100, Number(value))),
        resetText: formatResetInfo(resetAtSec),
      });
    }

    const footerParts = [];
    const account = usage.profile || codexAccountSwitcher.getCurrentAccountSummary();
    const planType = rateLimits.plan_type || account.planType;
    if (planType) footerParts.push(planType);
    if (recordedAt) {
      const recorded = new Date(recordedAt);
      if (!Number.isNaN(recorded.getTime())) {
        const pad = (n) => String(n).padStart(2, "0");
        footerParts.push(uiText`${pad(recorded.getHours())}:${pad(recorded.getMinutes())} 기준`);
      }
    }

    footerParts.push(
      account.hasAuth === false ? uiText("계정 없음") : `${account.displayId || account.shortId || account.label}`
    );

    return {
      kind: "usage",
      title: uiText("Codex 사용량"),
      gauges,
      footer: footerParts.join(" · "),
      actions: [],
    };
  }

  // 더블클릭 시 호출됩니다. 로그/세션 캐시는 쓰지 않고 현재 live auth로 즉시 조회합니다.
  async function showUsageBubble() {
    showBubble({
      kind: "activity",
      title: uiText("Codex 사용량"),
      busy: true,
      text: uiText("현재 선택된 Codex 프로필의 사용량을 조회하는 중입니다."),
      actions: [],
    });

    try {
      const usage = await codexAccountSwitcher.fetchCurrentUsage();
      const data = buildUsageBubbleData(usage);
      showBubble(data);
      maybeWarnUsage(usage);
    } catch (error) {
      const current = codexAccountSwitcher.getCurrentAccountSummary();
      showBubble({
        kind: "activity",
        title: uiText("Codex 사용량"),
        busy: false,
        text: uiText`현재 프로필: ${current.label}\n사용량을 직접 조회하지 못했습니다.\n${error.message || String(error)}`,
        actions: [],
      });
    }

    desktop.bubbleHideTimer = setTimeout(() => {
      restoreActiveActivityBubble();
    }, BUBBLE_CONFIG.usageAutoHideMs);
  }

  // Codex 세션 이벤트를 펫 애니메이션과 말풍선에 연결합니다.
  function showCodexActivityBubble(data, context) {
    const threadId = context?.threadId;
    if (!activeActivityBubbles.upsert(threadId, data, context)) return false;
    return showActiveActivityBubble();
  }

  function removeCodexActivityBubble(threadId) {
    activeActivityBubbles.remove(threadId);
  }

  // 채팅 실행기는 watcher를 우회하므로, 수명주기 알림을 같은 다중 작업 상태에 합칩니다.
  // cancelled는 typing 종료 신호이므로, 작업 상태만 정리하고 별도 취소 말풍선은 만들지 않습니다.
  function suppressSuccessNotification() {
    if (readGeneralSettings().notifyOnComplete) return false;
    if (desktop.bubbleHideTimer === null && (desktop.pendingBubbleData?.activitySource === "active" || currentActivityBubbleData?.activitySource === "active")) {
      restoreActiveActivityBubble();
    }
    return true;
  }

  // The pet bubble is easy to miss while the chat window is behind other windows, so a finished,
  // failed or waiting thread also gets one OS notification. A newer one for the same thread replaces it.
  const chatAttentionNotices = new Map();
  const CHAT_ATTENTION_TITLES = Object.freeze({ done: () => uiText("작업 완료"), failed: () => uiText("확인 필요"), approval: () => uiText("승인 대기") });

  function showChatAttentionNotification(attention) {
    const label = CHAT_ATTENTION_TITLES[attention?.kind]?.();
    const sessionId = typeof attention?.sessionId === "string" ? attention.sessionId : "";
    if (!label || !sessionId || desktop.isQuitting || !Notification.isSupported()) return;
    if (attention.kind === "done" && !readGeneralSettings().notifyOnComplete) return;
    chatAttentionNotices.get(sessionId)?.close();
    const thread = String(attention.title || "").trim() || uiText("CodePet 채팅");
    const agent = String(attention.agentName || "").trim();
    const body = attention.kind === "approval" ? uiText("작업 승인을 기다리고 있습니다.") : uiText("대화를 열어 확인해 주세요.");
    const notice = new Notification({ title: `${thread} · ${label}`, body: agent ? `${agent} · ${body}` : body });
    chatAttentionNotices.set(sessionId, notice);
    notice.once("click", () => chatFeature.openWindow(sessionId));
    notice.once("close", () => { if (chatAttentionNotices.get(sessionId) === notice) chatAttentionNotices.delete(sessionId); });
    notice.show();
  }

  function showChatNotificationBubble(notification) {
    const bubble = buildChatNotificationBubble({ ...notification, text: truncateForBubble(notification?.text) });
    if (!bubble) return;

    const activityId = chatNotificationActivityKey(notification.sessionId, notification.agentId);
    if (!activityId) return;
    if (notification.kind === "cancelled") {
      activeActivityBubbles.remove(activityId);
      if (activeActivityBubbles.size === 0 && currentActivityBubbleData?.activitySource === "active") currentActivityBubbleData = null;
      if (desktop.pendingBubbleData?.activitySource === "active") {
        if (activeActivityBubbles.size > 0) showActiveActivityBubble({ force: true });
        else hideBubble();
      }
      return;
    }

    if (!bubble.terminal) {
      const { terminal: _terminal, ...activityData } = bubble;
      activeActivityBubbles.upsert(activityId, activityData);
      showActiveActivityBubble();
      return;
    }

    activeActivityBubbles.remove(activityId);
    if (notification.kind === "completed" && suppressSuccessNotification()) return;
    if (notification.kind === "failed") playReaction("failed");
    else if (notification.kind === "completed") playReaction("jumping");

    const { terminal: _terminal, ...completionData } = bubble;
    const completionVisible = showWatcherActivityBubble(completionData);
    if (completionVisible) {
      desktop.bubbleHideTimer = setTimeout(() => {
        restoreActiveActivityBubble();
      }, BUBBLE_CONFIG.doneAutoHideMs);
    }
  }

  // 말풍선용 투명 창을 만듭니다. 포커스를 뺏지 않도록 focusable을 끕니다.
  function createBubbleWindow() {
    bubbleReady = false;

    desktop.bubbleWindow = new BrowserWindow({
      ...WINDOW_CONFIG,
      width: BUBBLE_CONFIG.width,
      height: bubbleHeight,
      show: false,
      focusable: false,
      webPreferences: {
        preload: path.join(__dirname, "..", "bubble-preload.js"),
        additionalArguments: rendererArguments(),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        // 숨겨진 동안에도 renderer가 스로틀링 없이 IPC를 처리하고 바로 다시 열릴 수 있게 합니다.
        backgroundThrottling: false,
      },
    });
    const createdWindow = desktop.bubbleWindow;
    releaseHiddenWindow(createdWindow, { canRelease: () => !bubblePendingShow });

    createdWindow.setMenuBarVisibility(false);

    // 이 이벤트를 놓치면 Codex watcher 시작이나 대화 말풍선 표시가 막히므로 loadFile 전에 등록합니다.
    createdWindow.webContents.on("did-finish-load", () => {
      if (desktop.bubbleWindow !== createdWindow) return;
      bubbleReady = true;
      createdWindow.webContents.send("appearance:update", getAppearancePayload());
      clearBubbleLoadWatchdog();
      flushPendingBubbleData();
    });

    createdWindow.webContents.on("did-fail-load", (_event, errorCode, errorDescription) => {
      if (desktop.bubbleWindow !== createdWindow) return;
      bubbleReady = false;
      console.warn("[desktop-pet] Bubble window failed to load.", errorCode, errorDescription);
      if (bubblePendingShow) recreateBubbleWindow("did-fail-load");
    });

    createdWindow.webContents.on("render-process-gone", (_event, details) => {
      if (desktop.bubbleWindow !== createdWindow) return;
      bubbleReady = false;
      console.warn("[desktop-pet] Bubble renderer exited.", details);
      if (bubblePendingShow) recreateBubbleWindow("render-process-gone");
    });

    createdWindow.webContents.on("unresponsive", () => {
      if (desktop.bubbleWindow !== createdWindow) return;
      bubbleReady = false;
      console.warn("[desktop-pet] Bubble renderer became unresponsive.");
      if (bubblePendingShow) recreateBubbleWindow("unresponsive");
    });

    createdWindow.loadFile(path.join(__dirname, "..", "bubble.html")).catch((error) => {
      if (desktop.bubbleWindow !== createdWindow) return;
      bubbleReady = false;
      console.warn("[desktop-pet] Bubble window loadFile failed.", error.message);
      if (bubblePendingShow) recreateBubbleWindow("loadFile-failed");
    });

    createdWindow.on("closed", () => {
      if (desktop.bubbleWindow !== createdWindow) return;
      bubbleReady = false;
      desktop.bubbleWindow = null;

      if (desktop.isQuitting || !desktop.petWindow || desktop.petWindow.isDestroyed()) {
        desktop.pendingBubbleData = null;
        bubblePendingShow = false;
        clearBubbleLoadWatchdog();
        return;
      }

      if (bubblePendingShow) {
        recreateBubbleWindow("closed");
      }
    });

    if (bubblePendingShow) {
      scheduleBubbleLoadWatchdog("create");
    }
  }

  function registerBubbleIpc() {
    // 말풍선 renderer가 내용 높이를 보고하면 창 크기와 위치를 맞춘 뒤 표시합니다.
    ipcMain.on(BUBBLE_CHANNELS.RESIZE, (_event, height) => {
      if (!desktop.bubbleWindow || desktop.bubbleWindow.isDestroyed()) return;

      const nextHeight = Math.round(Number(height));
      if (Number.isFinite(nextHeight)) {
        bubbleHeight = Math.min(
          Math.max(nextHeight, BUBBLE_CONFIG.minHeight),
          BUBBLE_CONFIG.maxHeight
        );
      }

      positionBubble();
      clearTimeout(bubbleRenderFallbackTimer);
      bubbleRenderFallbackTimer = null;
      clearBubbleLoadWatchdog();

      if (bubblePendingShow && !desktop.bubbleWindow.isVisible()) {
        try {
          desktop.bubbleWindow.showInactive();
          desktop.bubbleWindow.moveTop();
          desktop.usageWindows?.bringToFront();
        } catch (error) {
          console.warn("[desktop-pet] Failed to show resized bubble. Recreating.", error.message);
          recreateBubbleWindow("resize-show-failed");
        }
      } else if (bubblePendingShow) {
        desktop.bubbleWindow.moveTop();
        desktop.usageWindows?.bringToFront();
      }
    });

    ipcMain.on(BUBBLE_CHANNELS.DISMISS, hideBubble);
    ipcMain.on(BUBBLE_CHANNELS.ACTION, (_event, actionId, payload) => {
      if (actionId === BUBBLE_ACTIONS.LOGIN_CODEX_ACCOUNT) {
        openCodexLoginTerminal();
        return;
      }

      if (actionId === BUBBLE_ACTIONS.SAVE_CODEX_ACCOUNT) {
        saveCurrentCodexAccount();
        return;
      }

      if (actionId === BUBBLE_ACTIONS.SWITCH_CODEX_ACCOUNT) {
        showCodexAccountSwitchMenu();
        return;
      }

      if (actionId === BUBBLE_ACTIONS.OPEN_CODEX_THREAD) {
        openCodexThread(payload?.threadId);
        return;
      }

      if (actionId === BUBBLE_ACTIONS.OPEN_CHAT_SESSION) {
        const sessionId = typeof payload?.sessionId === "string" ? payload.sessionId : null;
        if (sessionId && chatFeature.openWindow(sessionId)) hideBubble();
        return;
      }

      console.warn("[desktop-pet] Unknown bubble action ignored.", actionId);
    });
  }

  return {
    setActivityBubbleMode, activeActivityBubbles, positionBubble, showBubble, showWatcherActivityBubble,
    showActiveActivityBubble, restoreActiveActivityBubble, hideBubble, truncateForBubble, formatResetInfo,
    getResetAtSec, buildUsageBubbleData, showUsageBubble, showCodexActivityBubble, removeCodexActivityBubble,
    suppressSuccessNotification, showChatAttentionNotification, showChatNotificationBubble,
    registerBubbleIpc,
  };
}

module.exports = { createBubbles };
