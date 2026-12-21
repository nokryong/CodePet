const assert = require("node:assert/strict");
const path = require("node:path");
const { ActivityBubbleState } = require("../../src/activity-bubble-state");

// Run the real main-process handlers with isolated timers, windows and watchers.
function createPetMotionHarness({ manualPaused = true, send = () => {}, claudeWatcher,
  mainPath = require.resolve("../../src/main.js") } = {}) {
  const fromMain = file => require(path.join(path.dirname(mainPath), "main", file));
  const { createPetMotion } = fromMain("pet-motion");
  const { createProviderWatchers } = fromMain("provider-watchers");
  const display = { workArea: { x: 0, y: 0, width: 1920, height: 1080 } };
  const sent = [];
  const bubbles = [];
  const timers = new Map();
  let timerId = 0;
  let movementTimer = null;
  const context = {
    uiText: require("../../src/ui-i18n").t,
    screen: { getDisplayNearestPoint: () => display, getPrimaryDisplay: () => display },
    runtime: {
      width: 192, height: 208, x: 100, y: 100, direction: 1,
      velocityX: 1, velocityY: 0, spriteRows: 11, idleState: "waiting",
      currentState: "idle", movementPhase: "idle", manualPaused,
      pauseReasons: new Set(), pauseStates: new Map(),
    },
    petWindow: { setBounds() {}, isDestroyed: () => false, webContents: { send(channel, state) {
      sent.push(state);
      send(channel, state);
    } } },
    IPC_CHANNELS: { SET_STATE: "pet:set-state" },
    get movementTimer() { return movementTimer; },
    BUBBLE_CONFIG: { doneAutoHideMs: 5000 },
    activeActivityBubbles: new ActivityBubbleState(),
    codexWatcher: { working: false }, antigravityWatcher: { working: false },
    chatActivityState: null,
    claudeWatcher: claudeWatcher || { working: false },
    setTimeout(fn) { const id = ++timerId; timers.set(id, fn); return id; },
    clearTimeout(id) { timers.delete(id); },
    setInterval(fn) { movementTimer = ++timerId; timers.set(movementTimer, fn); return movementTimer; },
    clearInterval(id) { timers.delete(id); if (id === movementTimer) movementTimer = null; },
    writeSettings() {}, refreshTrayMenu() {},
    detectPetSpriteRows: () => 11,
    truncateForBubble: (text) => text,
    showWatcherActivityBubble(data) { bubbles.push(data); return true; },
    showActiveActivityBubble() { bubbles.push(context.activeActivityBubbles.toBubbleData()); return true; },
    showCodexActivityBubble(data, source) {
      if (context.activeActivityBubbles.upsert(source?.threadId, data, source)) context.showActiveActivityBubble();
    },
    restoreActiveActivityBubble() {},
  };
  Object.assign(context, createPetMotion({ ...context, desktop: context, timers: context }));
  Object.assign(context, createProviderWatchers({ ...context, desktop: context }));
  return {
    context, sent, bubbles,
    finishReaction() {
      const id = [...timers.keys()].at(-1);
      const callback = timers.get(id);
      assert.ok(callback, "reaction timer exists");
      timers.delete(id);
      callback();
    },
  };
}

module.exports = { createPetMotionHarness };
