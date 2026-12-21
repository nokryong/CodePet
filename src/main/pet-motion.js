const { createStableWindowBounds, restoreWindowGeometry } = require("../window-geometry");
const { movementPreferencesPatch, normalizeMovementPreferences } = require("../movement-preferences");
const { advanceRoamingPosition, createRoamingVector, hasBlockingMovementReasons, isActivityOnlyReason } = require("../movement-policy");
const { DEFAULT_SPRITE_ROWS, V2_SPRITE_ROWS } = require("../sprite-layout");

function createPetMotion({
  timers = globalThis, desktop, screen, IPC_CHANNELS, RESIZE_CONFIG, readSettings, writeSettings, detectPetSpriteRows,
  codexWatcher, antigravityWatcher, claudeWatcher, runtime, refreshTrayMenu, positionBubble,
}) {
  const { setTimeout, clearTimeout, setInterval, clearInterval } = timers;
  // 이동 관련 값은 여기만 바꾸면 됩니다.
  // speedPxPerTick은 16ms마다 이동하는 픽셀 수라서 값을 키우면 펫이 더 빨리 걸어갑니다.
  const MOVEMENT_CONFIG = Object.freeze({
    tickMs: 16,
    speedPxPerTick: 0.725,
    dragDirectionThresholdPx: 2,
    minWalkMs: 3200,
    maxWalkMs: 6500,
    minIdleMs: 2100,
    maxIdleMs: 3300,
    idleAfterDragMs: 900,
    idleAfterReactionMs: 650,
  });

  // renderer.js의 PET_STATES와 같은 의미의 최소 정보입니다.
  // main process는 반응 애니메이션이 끝날 때까지 자동 이동을 멈추기 위해 duration만 계산합니다.
  const STATE_TIMING = Object.freeze({
    idle: { frames: 6, fps: 3 },
    runningRight: { frames: 8, fps: 5 },
    runningLeft: { frames: 8, fps: 5 },
    waving: { frames: 4, fps: 4 },
    jumping: { frames: 5, fps: 5 },
    failed: { frames: 8, fps: 4 },
    waiting: { frames: 8, fps: 3 },
    running: { frames: 8, fps: 4 },
    review: { frames: 8, fps: 3 },
    lookRow9: { frames: 8, fps: 4 },
    lookRow10: { frames: 8, fps: 4 },
  });

  let movementTimer = null;
  let phaseTimer = null;
  let reactionTimer = null;
  let dragSession = null;

  let hasInitializedWindowGeometry = false;

  function restoreMovementPreferences() {
    Object.assign(runtime, normalizeMovementPreferences(readSettings()));
  }

  function persistMovementPreferences() {
    writeSettings(movementPreferencesPatch(runtime));
  }

  // 주어진 최소/최대 범위 사이에서 랜덤 시간을 뽑습니다.
  function randomBetween(min, max) {
    return min + Math.floor(Math.random() * (max - min + 1));
  }

  function chooseRandomIdleState() {
    const states = ["waiting", "failed"];
    if (runtime.spriteRows === V2_SPRITE_ROWS) {
      states.push("lookRow10", "lookRow9");
    }
    return states[Math.floor(Math.random() * states.length)];
  }

  // renderer/preload에서 넘어온 드래그 좌표가 실제 숫자인지 확인합니다.
  // 좌표가 undefined나 NaN이면 BrowserWindow.setPosition이 main process 예외를 터뜨리므로 먼저 걸러냅니다.
  function isValidScreenPoint(screenPoint) {
    return (
      screenPoint &&
      Number.isFinite(screenPoint.screenX) &&
      Number.isFinite(screenPoint.screenY)
    );
  }

  // 여러 pause reason이 겹쳤을 때 화면에 보여줄 상태를 정합니다.
  // 예: Codex 작업 중(review) 사용자가 클릭해서 waving을 재생한 뒤에는 idle이 아니라 review로 돌아가야 합니다.
  function getActivePauseState() {
    for (const reason of ["drag", "reaction"]) {
      const stateName = runtime.pauseStates.get(reason);
      if (stateName) return stateName;
    }

    for (const [reason, stateName] of runtime.pauseStates) {
      if (!isActivityOnlyReason(reason) && stateName) return stateName;
    }

    return "idle";
  }

  function getActivityPetState() {
    return runtime.pauseStates.get("chat") || runtime.pauseStates.get("codex") || null;
  }

  function hasBlockingPauseReasons() {
    return hasBlockingMovementReasons(runtime.pauseReasons);
  }

  // 현재 펫이 있는 모니터의 사용 가능한 영역을 가져옵니다.
  // 작업 표시줄 영역을 피하려고 bounds가 아니라 workArea를 사용합니다.
  function getCurrentWorkArea(x = runtime.x, y = runtime.y) {
    const display = screen.getDisplayNearestPoint({
      x: Math.round(x + runtime.width / 2),
      y: Math.round(y + runtime.height / 2),
    });
    return display.workArea;
  }

  // 창이 화면 밖으로 나가지 않도록 좌표를 workArea 안쪽으로 제한합니다.
  function clampToWorkArea(nextX, nextY, preferredArea = null) {
    const area = preferredArea || getCurrentWorkArea(nextX, nextY);
    const maxX = area.x + area.width - runtime.width;
    const maxY = area.y + area.height - runtime.height;

    return {
      x: Math.min(Math.max(nextX, area.x), maxX),
      y: Math.min(Math.max(nextY, area.y), maxY),
    };
  }

  // BrowserWindow의 실제 위치를 runtime과 동기화해서 이동시킵니다.
  function moveWindowTo(nextX, nextY, { workArea = null } = {}) {
    if (!desktop.petWindow || desktop.petWindow.isDestroyed()) return;
    if (!Number.isFinite(nextX) || !Number.isFinite(nextY)) {
      console.warn("[desktop-pet] Invalid window position ignored.", nextX, nextY);
      return;
    }

    const clamped = clampToWorkArea(nextX, nextY, workArea);
    runtime.x = clamped.x;
    runtime.y = clamped.y;
    const bounds = createStableWindowBounds(
      runtime.x,
      runtime.y,
      runtime.width,
      runtime.height
    );
    if (!bounds) {
      console.warn("[desktop-pet] Invalid window bounds ignored.", bounds);
      return;
    }

    // Windows의 100%가 아닌 DPI 배율에서는 resizable:false 창을 setPosition으로 반복 이동할 때
    // 네이티브 창 크기가 누적해서 변할 수 있습니다. 위치와 의도한 크기를 함께 적용해 drift를 막습니다.
    desktop.petWindow.setBounds(bounds, false);

    // 말풍선이 떠 있으면 펫을 따라다니게 합니다.
    if (desktop.bubbleWindow && !desktop.bubbleWindow.isDestroyed() && desktop.bubbleWindow.isVisible()) {
      positionBubble();
    }
  }

  // renderer에 새 애니메이션 상태를 보냅니다.
  // 상태 이름을 잘못 보내도 renderer가 idle로 fallback하지만, main에서도 최대한 명확히 관리합니다.
  function sendPetState(stateName) {
    runtime.currentState = stateName;

    if (desktop.petWindow && !desktop.petWindow.isDestroyed()) {
      desktop.petWindow.webContents.send(IPC_CHANNELS.SET_STATE, stateName);
    }
  }

  function ensurePetState(stateName) {
    if (runtime.currentState === stateName) return;
    sendPetState(stateName);
  }

  function resendCurrentPetState() {
    sendPetState(runtime.currentState || "idle");
  }

  function ensureRoamingMotionState() {
    ensurePetState(runtime.direction > 0 ? "runningRight" : "runningLeft");
  }

  function syncMovementAnimation() {
    if (hasBlockingPauseReasons()) {
      ensurePetState(getActivePauseState());
      return;
    }

    // 이동 일시 정지는 위치만 고정합니다. 작업 상태와 클릭 반응은 계속 표시합니다.
    if (runtime.manualPaused) {
      ensurePetState(getActivityPetState() || "idle");
      return;
    }

    if (runtime.movementPhase === "walking") {
      ensureRoamingMotionState();
      return;
    }

    const activityState = getActivityPetState();
    if (activityState) {
      ensurePetState(activityState);
      return;
    }

    ensurePetState(runtime.idleState || "waiting");
  }

  // 지정 시간 뒤에 다음 이동 phase로 넘어가도록 예약합니다.
  function schedulePhase(callback, delayMs) {
    clearTimeout(phaseTimer);
    phaseTimer = setTimeout(callback, delayMs);
  }

  // 자동 이동이 잠깐 멈춰야 하는 이유를 등록합니다.
  // drag, reaction처럼 여러 이유가 겹칠 수 있어서 Set으로 관리합니다.
  function pauseAutoMovement(reason, stateName = "idle") {
    runtime.pauseReasons.add(reason);
    runtime.pauseStates.set(reason, stateName);

    if (isActivityOnlyReason(reason)) {
      syncMovementAnimation();
      return;
    }

    runtime.movementPhase = "paused";
    stopMovementTicks();
    clearTimeout(phaseTimer);
    sendPetState(stateName);
  }

  // 특정 일시정지 이유를 해제합니다.
  // 수동 Pause가 켜져 있으면 drag/reaction이 끝나도 자동 이동은 다시 시작하지 않습니다.
  function resumeAutoMovement(reason, delayMs = 0) {
    runtime.pauseReasons.delete(reason);
    runtime.pauseStates.delete(reason);

    if (runtime.manualPaused) {
      syncMovementAnimation();
      return;
    }

    if (hasBlockingPauseReasons()) {
      sendPetState(getActivePauseState());
      return;
    }

    if (isActivityOnlyReason(reason)) {
      syncMovementAnimation();
      return;
    }

    runtime.movementPhase = "idle";
    runtime.idleState = chooseRandomIdleState();
    ensurePetState(getActivityPetState() || runtime.idleState);
    schedulePhase(beginWalkingPhase, delayMs);
  }

  // 걸어가는 phase를 시작합니다.
  // 방향에 따라 runningRight/runningLeft 상태를 renderer에 보냅니다.
  function beginWalkingPhase() {
    if (runtime.manualPaused || hasBlockingPauseReasons()) return;

    const vector = createRoamingVector();
    runtime.velocityX = vector.x;
    runtime.velocityY = vector.y;
    if (Math.abs(vector.x) >= 0.05) runtime.direction = vector.x > 0 ? 1 : -1;
    runtime.movementPhase = "walking";
    stopMovementTicks();
    movementTimer = setInterval(updateMovementTick, MOVEMENT_CONFIG.tickMs);
    ensureRoamingMotionState();

    const walkMs = randomBetween(MOVEMENT_CONFIG.minWalkMs, MOVEMENT_CONFIG.maxWalkMs);
    schedulePhase(beginIdlePhase, walkMs);
  }

  // 잠시 멈추는 phase를 시작합니다.
  // 이동과 대기를 번갈아 쓰면 펫이 더 자연스럽게 보이고, idle 애니메이션도 확인하기 쉽습니다.
  function beginIdlePhase() {
    stopMovementTicks();
    if (runtime.manualPaused || hasBlockingPauseReasons()) {
      syncMovementAnimation();
      return;
    }

    runtime.movementPhase = "idle";
    runtime.idleState = chooseRandomIdleState();
    ensurePetState(getActivityPetState() || runtime.idleState);

    const idleMs = randomBetween(MOVEMENT_CONFIG.minIdleMs, MOVEMENT_CONFIG.maxIdleMs);
    schedulePhase(beginWalkingPhase, idleMs);
  }

  function updateMovementTick() {
    if (!desktop.petWindow || desktop.petWindow.isDestroyed()) return;
    if (runtime.manualPaused || hasBlockingPauseReasons()) return;

    if (runtime.movementPhase !== "walking") return;

    const area = getCurrentWorkArea();
    const next = advanceRoamingPosition({
      x: runtime.x,
      y: runtime.y,
      width: runtime.width,
      height: runtime.height,
      velocityX: runtime.velocityX,
      velocityY: runtime.velocityY,
      speed: MOVEMENT_CONFIG.speedPxPerTick,
      workArea: area,
      previousDirection: runtime.direction,
    });
    if (!next) return;

    runtime.velocityX = next.velocityX;
    runtime.velocityY = next.velocityY;
    runtime.direction = next.direction;
    ensureRoamingMotionState();
    moveWindowTo(next.x, next.y);
  }

  // 앱 시작 시 펫을 기본 모니터의 아래쪽 근처에 배치합니다.
  function placeInitialWindow() {
    const area = screen.getPrimaryDisplay().workArea;
    runtime.x = area.x + Math.floor(area.width * 0.55);
    runtime.y = area.y + area.height - runtime.height - 32;
    moveWindowTo(runtime.x, runtime.y);
  }

  // 사용자 조작으로 확정된 geometry만 저장합니다. 자동 보행 위치는 저장하지 않습니다.
  function persistWindowGeometry() {
    writeSettings({
      windowBounds: {
        x: Math.round(runtime.x),
        y: Math.round(runtime.y),
        width: runtime.width,
        height: runtime.height,
      },
    });
  }

  // 첫 창을 만들기 전에만 저장 geometry를 적용합니다. renderer 복구 창은 현재 runtime 위치를 유지합니다.
  function initializeWindowGeometry() {
    if (hasInitializedWindowGeometry) return;

    hasInitializedWindowGeometry = true;
    const restored = restoreWindowGeometry(
      readSettings().windowBounds,
      screen.getAllDisplays(),
      RESIZE_CONFIG
    );

    if (restored) {
      runtime.x = restored.x;
      runtime.y = restored.y;
      runtime.width = restored.width;
      runtime.height = restored.height;
      return;
    }

    placeInitialWindow();
  }

  // 자동 이동 타이머를 멈춥니다.
  // 창을 트레이로 숨길 때는 보이지 않는 창을 계속 움직일 필요가 없으므로 타이머를 정리합니다.
  function stopMovementTicks() {
    clearInterval(movementTimer);
    movementTimer = null;
  }

  function stopMovementLoop() {
    stopMovementTicks();
    clearTimeout(phaseTimer);
    clearTimeout(reactionTimer);
    movementTimer = null;
    phaseTimer = null;
    reactionTimer = null;
  }

  // 자동 이동 타이머를 시작합니다.
  // resetPosition이 true면 앱 시작처럼 화면 아래쪽에 새로 배치하고,
  // false면 트레이에서 다시 보이게 할 때처럼 사용자가 마지막으로 둔 위치를 유지합니다.
  function startMovementLoop({ resetPosition = true } = {}) {
    const activityStates = ["codex", "chat"].map((reason) => [reason, runtime.pauseStates.get(reason)]);
    runtime.spriteRows = detectPetSpriteRows() || DEFAULT_SPRITE_ROWS;
    stopMovementLoop();
    runtime.pauseReasons.clear();
    runtime.pauseStates.clear();
    for (const [reason, state] of activityStates) {
      if (!state) continue;
      runtime.pauseReasons.add(reason);
      runtime.pauseStates.set(reason, state);
    }
    runtime.movementPhase = "idle";

    if (resetPosition) {
      placeInitialWindow();
    } else {
      moveWindowTo(runtime.x, runtime.y);
    }

    beginIdlePhase();
  }

  // 반응 애니메이션의 재생 시간을 계산합니다.
  // fps를 바꾸면 이 계산도 같이 바뀌므로 메뉴/클릭 반응 후 복귀 시간이 자연스럽게 유지됩니다.
  function getStateDurationMs(stateName) {
    const timing = STATE_TIMING[stateName] || STATE_TIMING.idle;
    return Math.ceil((timing.frames / timing.fps) * 1000) + 80;
  }

  // 클릭/더블클릭/메뉴 테스트용 단발 애니메이션을 재생합니다.
  // 나중에 Codex 상태 연동을 붙이면, 상태 이벤트를 받아 이 함수나 sendPetState를 호출하면 됩니다.
  function playReaction(stateName) {
    const nextState = STATE_TIMING[stateName] ? stateName : "idle";

    clearTimeout(reactionTimer);

    if (nextState === "idle") {
      pauseAutoMovement("reaction", "idle");
      reactionTimer = setTimeout(() => {
        resumeAutoMovement("reaction", MOVEMENT_CONFIG.idleAfterReactionMs);
      }, getStateDurationMs("idle"));
      return;
    }

    pauseAutoMovement("reaction", nextState);
    reactionTimer = setTimeout(() => {
      resumeAutoMovement("reaction", MOVEMENT_CONFIG.idleAfterReactionMs);
    }, getStateDurationMs(nextState));
  }

  function playManualReaction(stateName) {
    const next = STATE_TIMING[stateName] ? stateName : "idle";
    clearTimeout(reactionTimer);
    pauseAutoMovement("reaction", next);
    const duration = getStateDurationMs(next);
    let remaining = 2;

    const repeat = () => {
      if (remaining > 0) {
        remaining -= 1;
        sendPetState(next);
        reactionTimer = setTimeout(repeat, duration);
        return;
      }
      resumeAutoMovement("reaction", MOVEMENT_CONFIG.idleAfterReactionMs);
    };
    reactionTimer = setTimeout(repeat, duration);
  }

  function isAnyProviderWorking() {
    return Boolean(desktop.chatActivityState) || codexWatcher.working || antigravityWatcher.working || claudeWatcher.working;
  }

  // 수동 Pause/Resume 메뉴 항목에서 자동 이동을 토글합니다.
  function toggleManualPause() {
    runtime.manualPaused = !runtime.manualPaused;
    persistMovementPreferences();

    if (runtime.manualPaused) {
      clearTimeout(phaseTimer);
      stopMovementTicks();
      syncMovementAnimation();
      refreshTrayMenu();
      return;
    }

    beginIdlePhase();
    refreshTrayMenu();
  }

  // 드래그 시작 시 자동 이동을 멈추고 기준 좌표를 저장합니다.
  function handleDragStart(screenPoint) {
    if (!desktop.petWindow || desktop.petWindow.isDestroyed()) return;
    if (!isValidScreenPoint(screenPoint)) {
      console.warn("[desktop-pet] Invalid drag start ignored.", screenPoint);
      return;
    }

    const bounds = desktop.petWindow.getBounds();
    const initialDragState = runtime.direction > 0 ? "runningRight" : "runningLeft";
    dragSession = {
      startScreenX: screenPoint.screenX,
      startScreenY: screenPoint.screenY,
      lastScreenX: screenPoint.screenX,
      lastScreenY: screenPoint.screenY,
      startWindowX: bounds.x,
      startWindowY: bounds.y,
      stateName: initialDragState,
    };

    pauseAutoMovement("drag", initialDragState);
  }

  // renderer에서 넘어온 현재 마우스 screen 좌표를 기준으로 창 위치를 갱신합니다.
  function handleDragMove(screenPoint) {
    if (!dragSession) return;
    if (!isValidScreenPoint(screenPoint)) {
      console.warn("[desktop-pet] Invalid drag move ignored.", screenPoint);
      return;
    }

    const deltaX = screenPoint.screenX - dragSession.startScreenX;
    const deltaY = screenPoint.screenY - dragSession.startScreenY;
    const stepX = screenPoint.screenX - dragSession.lastScreenX;

    // 드래그 중에도 실제 마우스 이동 방향에 맞춰 달리는 row를 재생합니다.
    // 아주 작은 흔들림은 무시해서 좌우 애니메이션이 빠르게 깜빡이지 않게 합니다.
    if (Math.abs(stepX) >= MOVEMENT_CONFIG.dragDirectionThresholdPx) {
      const nextDirection = stepX > 0 ? 1 : -1;
      const nextDragState = nextDirection > 0 ? "runningRight" : "runningLeft";

      runtime.direction = nextDirection;

      if (dragSession.stateName !== nextDragState) {
        dragSession.stateName = nextDragState;
        sendPetState(nextDragState);
      }
    }

    dragSession.lastScreenX = screenPoint.screenX;
    dragSession.lastScreenY = screenPoint.screenY;
    moveWindowTo(dragSession.startWindowX + deltaX, dragSession.startWindowY + deltaY);
  }

  // 드래그가 끝나면 잠깐 idle을 보여준 뒤 자동 이동을 재개합니다.
  function handleDragEnd() {
    if (!dragSession) return;

    dragSession = null;
    persistWindowGeometry();
    resumeAutoMovement("drag", MOVEMENT_CONFIG.idleAfterDragMs);
  }

  return {
    MOVEMENT_CONFIG, restoreMovementPreferences, getCurrentWorkArea, moveWindowTo, resendCurrentPetState,
    pauseAutoMovement, resumeAutoMovement, persistWindowGeometry, initializeWindowGeometry, stopMovementLoop,
    startMovementLoop, playReaction, playManualReaction, isAnyProviderWorking, toggleManualPause,
    handleDragStart, handleDragMove, handleDragEnd, beginWalkingPhase, beginIdlePhase, updateMovementTick,
  };
}

module.exports = { createPetMotion };
