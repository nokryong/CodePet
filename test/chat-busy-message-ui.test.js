const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { readChatRenderer } = require("./helpers/chat-renderer");

const renderer = readChatRenderer();
const actionSource = renderer.slice(renderer.indexOf("function renderQueuedMessageAction("), renderer.indexOf("function makeTurnAgentDot("));

class Element {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.dataset = {};
    this.listeners = new Map();
  }
  append(...children) {
    for (const child of children) {
      child.parent = this;
      this.children.push(child);
    }
  }
  querySelector(selector) {
    for (const child of this.children) {
      if (selector === child.tagName || child.className === selector.slice(1)) return child;
      const nested = child.querySelector(selector);
      if (nested) return nested;
    }
    return null;
  }
  remove() { this.parent.children = this.parent.children.filter(child => child !== this); }
  setAttribute(name, value) { this[name] = value; }
  addEventListener(name, handler) { this.listeners.set(name, handler); }
  click() { return this.disabled ? undefined : this.listeners.get("click")?.(); }
}

function fixture(steer = async () => ({ ok: true })) {
  const item = new Element("li");
  item.dataset.messageId = "message-1";
  const body = new Element("div");
  body.className = "body";
  const bubble = new Element("div");
  bubble.className = "bubble";
  body.append(bubble);
  item.append(body);
  const notices = [];
  const calls = [];
  const context = vm.createContext({
    uiText: require("../src/ui-i18n").t,
    document: { createElement: tag => new Element(tag) },
    messageList: { querySelectorAll: () => [item] },
    turnState: { queuedUserMessages: [{ messageId: "message-1", agentIds: ["codex"], steerableAgentIds: ["codex"] }] },
    activeSessionId: "session-1",
    sendingQueuedMessages: new Set(),
    storeReadOnly: false,
    sessionMeta: {},
    agentById: id => ({ name: id }),
    flashNotice: (...args) => notices.push(args),
    window: { chatApi: { turnSendNow: (...args) => { calls.push(args); return steer(...args); } } },
  });
  vm.runInContext(actionSource, context);
  context.renderQueuedMessageAction(item);
  return { context, body, item, calls, notices, button: () => body.querySelector("button") };
}

test("queued-message action is placed after the user bubble and disappears when consumed", () => {
  const ui = fixture();
  assert.equal(ui.body.children[0].className, "bubble");
  assert.equal(ui.body.children[1].className, "queued-message-action");
  assert.equal(ui.button().textContent, "지금 보내기");
  ui.context.turnState.queuedUserMessages = [];
  ui.context.renderQueuedMessageActions();
  assert.equal(ui.button(), null);
});

test("unsupported and read-only queued messages cannot dispatch", () => {
  const ui = fixture();
  ui.context.turnState.queuedUserMessages[0].steerableAgentIds = [];
  ui.context.renderQueuedMessageActions();
  assert.equal(ui.button().disabled, true);
  ui.button().click();
  assert.equal(ui.calls.length, 0);
  ui.context.turnState.queuedUserMessages[0].steerableAgentIds = ["codex"];
  ui.context.sessionMeta.readOnly = true;
  ui.context.renderQueuedMessageActions();
  assert.equal(ui.button().disabled, true);
});

test("in-flight delivery disables a recreated button and avoids a second dispatch", async () => {
  let complete;
  const ui = fixture(() => new Promise(resolve => { complete = resolve; }));
  const sending = ui.button().click();
  assert.equal(ui.button().disabled, true);
  assert.equal(ui.button().textContent, "보내는 중…");
  ui.context.renderQueuedMessageActions();
  ui.button().click();
  assert.equal(ui.calls.length, 1);
  assert.deepEqual(ui.calls[0], ["session-1", "message-1"]);
  complete({ ok: true, delivered: ["codex"], queued: [] });
  await sending;
  assert.equal(ui.button(), null);
  assert.equal(ui.notices.length, 0);
});

test("rejected delivery remains queued and becomes retryable", async () => {
  const ui = fixture(async () => ({ ok: false, queued: ["codex"] }));
  await ui.button().click();
  assert.equal(ui.button().disabled, false);
  assert.equal(ui.notices[0][0], "지금 전달하지 못해 대기열에 남겼어요.");
});

test("uncertain delivery uses the room notice without claiming a failed or confirmed send", async () => {
  const ui = fixture(async () => {
    return { ok: false, uncertain: ["codex"] };
  });
  await ui.button().click();
  assert.equal(ui.notices.length, 0);
  assert.equal(ui.button(), null);
});

test("a send-now intent waiting for the native runner stays pending without a failure notice", async () => {
  const ui = fixture(async () => {
    ui.context.turnState.queuedUserMessages[0].sendingNow = true;
    return { ok: false, delivered: [], queued: ["codex"], requested: ["codex"] };
  });
  await ui.button().click();
  assert.equal(ui.notices.length, 0);
  assert.equal(ui.button().disabled, true);
  assert.equal(ui.button().textContent, "보내는 중…");
  assert.equal(ui.context.turnState.queuedUserMessages[0].agentIds[0], "codex");
});

test("changing multiple provider preferences while save is in flight preserves the newer draft", async () => {
  const settings = fs.readFileSync(path.join(__dirname, "../src/settings.js"), "utf8");
  const saveSource = settings.slice(settings.indexOf("  function mergeSavePatch("), settings.indexOf("  function registerThemeControls("));
  const renderSource = settings.slice(settings.indexOf("  function renderGeneral("), settings.indexOf("    // Pet panel")) + "  }";
  const modes = ["codex", "claude", "agy"].map(providerId => ({ dataset: { busyMessageMode: providerId }, value: "queue" }));
  const elements = new Map();
  const drafts = new Map();
  const requests = [];
  const complete = [];
  const state = { general: { busyMessageMode: { codex: "queue", claude: "queue", agy: "queue" } }, appearance: {}, petKey: "" };
  const context = vm.createContext({
    uiText: require("../src/ui-i18n").t,
    state, busyMessageModeDraft: drafts, themeDraft: {}, themeApi: require("../src/appearance-settings"),
    generalDraft: {}, selectedFont: "", selectedFontSize: 12,
    saveDebounceTimer: null, saveInFlight: null, pendingSavePatch: null,
    THEME_PATCH_KEYS: new Set(["colorMode", "themePreset", "accentPreset", "accentColor", "uiFontSize", "codeFontSize", "reducedMotion", "fontFamily", "fontSize"]),
    setTimeout, clearTimeout, setSegmentedValue() {}, hideError() {}, applyAppearance() {},
    renderArtworkPreview() {}, renderThemeControls() {}, renderFonts() {}, syncBubbleBgControl() {}, syncBubbleTextControl() {},
    renderMainAgentChoice() {}, renderAdditionalAgentChoices() {}, renderToolApproval() {},
    resolveInstalledFontFamily: v => v || "",
    responseError: (response, fallback) => response?.error || fallback,
    showError(message) { throw Error(message); },
    $: selector => {
      if (!elements.has(selector)) elements.set(selector, { value: "", checked: false });
      return elements.get(selector);
    },
    $$: selector => selector === "[data-busy-message-mode]" ? modes : [],
    api: { save: payload => {
      requests.push(payload);
      return new Promise(resolve => complete.push(resolve));
    } },
  });
  vm.runInContext(renderSource + "\n" + saveSource, context);
  context.renderGeneral();
  modes[0].value = "steer";
  drafts.set("codex", "steer");
  const first = context.queueSettingsSave({ busyMessageMode: { codex: "steer" } });
  modes[0].value = "queue";
  modes[1].value = "steer";
  drafts.set("codex", "queue");
  drafts.set("claude", "steer");
  void context.queueSettingsSave({ busyMessageMode: { codex: "queue" } });
  void context.queueSettingsSave({ busyMessageMode: { claude: "steer" } });
  complete[0]({ ok: true, data: { ...state, general: { busyMessageMode: { codex: "steer", claude: "queue", agy: "queue" } } } });
  await new Promise(setImmediate);
  assert.deepEqual(modes.map(mode => mode.value), ["queue", "steer", "queue"]);
  assert.equal(drafts.size, 2);
  assert.equal(requests.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(requests[1].busyMessageMode)), { codex: "queue", claude: "steer" });
  complete[1]({ ok: true, data: { ...state, general: { busyMessageMode: { codex: "queue", claude: "steer", agy: "queue" } } } });
  await first;
  assert.equal(drafts.size, 0);
  assert.deepEqual(modes.map(mode => mode.value), ["queue", "steer", "queue"]);
});

test("an old session's send result cannot overwrite the current session's feedback", async () => {
  let complete;
  const ui = fixture(() => new Promise(resolve => { complete = resolve; }));
  const sending = ui.button().click();
  ui.context.activeSessionId = "session-2";
  complete({ ok: false, error: "old session error" });
  await sending;
  assert.equal(ui.notices.length, 0);
  assert.equal(ui.context.sendingQueuedMessages.size, 0);
});
