const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { readChatRenderer } = require("./helpers/chat-renderer");
const { readSettingsCss, readSettingsJs } = require("./helpers/settings-renderer");
const { createSettingsAgents } = require("../src/settings-agents");
const { createSettingsAccountsUsage } = require("../src/settings-accounts-usage");

function source(relativePath) {
  return fs.readFileSync(path.join(__dirname, "..", relativePath), "utf8");
}

const settingsHtml = source("src/settings.html");
const settingsEntryJs = source("src/settings.js");
const settingsJs = readSettingsJs();
const settingsCss = readSettingsCss();
const bubbleCss = source("src/bubble.css");
const bubbleJs = source("src/bubble.js");
const mainJs = [source("src/main.js"), ...fs.readdirSync(path.join(__dirname, "../src/main"))
  .filter(file => file.endsWith(".js")).map(file => source("src/main/" + file))].join("\n");
const rendererJs = source("src/renderer.js");
const packageJson = JSON.parse(source("package.json"));

test("클릭 가능한 말풍선 hover는 사용자 지정 배경색을 덮어쓰지 않는다", () => {
  assert.match(bubbleCss, /\.bubble\s*\{[^}]*background:\s*var\(--bubble-bg\)/s);
  assert.doesNotMatch(bubbleCss, /--bubble-hover/);
  assert.doesNotMatch(bubbleCss, /\.bubble\.clickable:hover/);
  assert.doesNotMatch(bubbleCss, /\.activity-section\.clickable:hover/);
});

test("설정 창은 테마·일반·펫·에이전트·계정·사용량 분류와 설치 글꼴을 제공한다", () => {
  assert.match(settingsHtml, /data-section="general"/);
  assert.match(settingsHtml, /data-section="theme"/);
  assert.match(settingsHtml, /data-section="pet"/);
  assert.match(settingsHtml, /data-section="agents"/);
  assert.match(settingsHtml, /data-section="accounts"/);
  assert.match(settingsHtml, /data-section="usage"/);
  assert.match(settingsHtml, /data-color-mode-choice="system"/);
  assert.match(settingsHtml, /data-color-mode-choice="light"/);
  assert.match(settingsHtml, /data-color-mode-choice="dark"/);
  assert.match(settingsHtml, /id="theme-preset"/);
  assert.match(settingsHtml, /id="ui-font-size"/);
  assert.match(settingsHtml, /id="code-font-size"/);
  assert.match(settingsHtml, /id="reduced-motion-group"/);
  assert.match(settingsHtml, /id="reset-theme"/);
  assert.doesNotMatch(settingsHtml, /id="theme-contrast"|id="full-width"|id="pointer-cursor"|id="diff-display-group"/);
  assert.match(settingsHtml, /id="font-search"/);
  assert.match(settingsHtml, /id="font-preview"/);
  assert.match(settingsHtml, /id="font-size"[^>]*min="10"[^>]*max="20"/);
  assert.match(settingsJs, /function resolveInstalledFontFamily/);
  assert.match(settingsJs, /fontSize:\s*selectedFontSize/);
  assert.match(settingsHtml, /id="provider-groups"/);
  assert.match(settingsHtml, /id="usage-cards"/);
  assert.match(settingsHtml, new RegExp(`VERSION ${packageJson.version.replaceAll(".", "\\.")}`));
  assert.match(settingsCss, /--font-body:\s*"Segoe UI Variable"/);
  assert.doesNotMatch(settingsHtml, /<link[^>]+href=["']https?:/);
  assert.doesNotMatch(settingsHtml, /\.\.\/assets\//);
  assert.equal(fs.existsSync(path.join(__dirname, "..", "assets")), false);
  assert.equal(
    fs.existsSync(path.join(__dirname, "..", "src", "default-pet", "spritesheet.webp")),
    true
  );
  assert.equal(fs.existsSync(path.join(__dirname, "../src/default-pet/spritesheet-classic.webp")), false);
  assert.equal(fs.existsSync(path.join(__dirname, "../src/live-assets/gpt-live-classic.png")), false);
  assert.ok(fs.existsSync(path.join(__dirname, "../src/live-assets/gpt-live.png")));
  assert.doesNotMatch(settingsHtml + settingsJs, /live-character|emoticon-pack/);
});

test("설정 Footer는 본문을 덮지 않고 보이는 글꼴만 미리보기한다", () => {
  const panelActionsRule = settingsCss.match(/\.panel-actions\s*\{[^}]*\}/)?.[0] || "";
  assert.doesNotMatch(panelActionsRule, /position:\s*sticky|bottom\s*:/);
  assert.match(settingsJs, /function createFontOption/);
  assert.match(settingsJs, /option\.style\.fontFamily\s*=\s*quoteFontFamily\(option\.value\)/);
  assert.match(settingsJs, /filteredFonts\.map\(\(font\) => createFontOption\(font, font\)\)/);
  assert.match(settingsJs, /IntersectionObserver/);
});

test("말풍선 글자 색상은 작업 제목과 모델 상태까지 함께 바꾼다", () => {
  assert.doesNotMatch(bubbleJs, /dataset\.theme|resolvedTheme/);
  assert.doesNotMatch(bubbleCss, /data-theme/);
  assert.match(bubbleCss, /\.title\s*\{[^}]*color:\s*var\(--bubble-ink\)/s);
  assert.match(bubbleCss, /\.activity-row-label\s*\{[^}]*color:\s*var\(--bubble-ink\)/s);
});

test("수동 일시정지는 설정 파일에 저장하고 시작 시 복원한다", () => {
  assert.match(mainJs, /restoreMovementPreferences\(\)/);
  assert.match(mainJs, /writeSettings\(movementPreferencesPatch\(runtime\)\)/);
  assert.match(mainJs, /persistMovementPreferences\(\)/);
});

test("클릭·작업 상태·정지 랜덤·2차원 배회를 동작 규칙대로 연결한다", () => {
  assert.match(mainJs, /isActivityOnlyReason\(reason\)/);
  assert.match(rendererJs, /requestReaction\("jumping"\)/);
  assert.match(rendererJs, /requestReaction\("waving"\)/);
  assert.match(mainJs, /initialDragState = runtime\.direction > 0 \? "runningRight" : "runningLeft"/);
  assert.match(mainJs, /function didTaskFail\(result\)/);
  assert.match(mainJs, /playReaction\(failed \? "failed" : "jumping"\)/);
  assert.match(mainJs, /pauseAutoMovement\("codex", "running"\)/);
  assert.match(mainJs, /function chooseRandomIdleState\(\)/);
  assert.match(mainJs, /states = \["waiting", "failed"\]/);
  assert.match(mainJs, /states\.push\("lookRow10", "lookRow9"\)/);
  assert.doesNotMatch(mainJs, /runtime\.followMouse|ensureMouseLookState|toggleFollowMouse/);
  assert.doesNotMatch(settingsHtml, /id="follow"|마우스 따라가기/);
  assert.doesNotMatch(settingsJs, /followMouse|#follow/);
  assert.match(mainJs, /runtime\.movementPhase === "walking"/);
  assert.match(mainJs, /createRoamingVector\(\)/);
  assert.match(mainJs, /advanceRoamingPosition\(\{/);
  assert.doesNotMatch(mainJs, /targetWorkArea/);
  assert.match(mainJs, /label: uiText\("왼쪽 둘러보기"\)[^\n]+lookRow10/);
  assert.match(mainJs, /label: uiText\("오른쪽 둘러보기"\)[^\n]+lookRow9/);
  assert.match(mainJs, /playManualReaction\("lookRow9"\)/);
  assert.match(mainJs, /playManualReaction\("lookRow10"\)/);
  assert.match(rendererJs, /scanSpriteFrameOccupancy/);
  assert.match(rendererJs, /playableFrameColumns\(rowOccupancy, expectedFrames\)/);
  assert.match(rendererJs, /nearestPlayableDirection/);
});

test("프로젝트 연결과 Codex 현재 저장·재실행 UI는 제거됐다", () => {
  assert.doesNotMatch(settingsHtml, /project-account|binding-list|save-binding|프로젝트 연결/);
  assert.doesNotMatch(settingsHtml, /현재 계정 저장|Codex Desktop 재실행/);
  assert.equal(fs.existsSync(path.join(__dirname, "..", "src", "project-account-bindings.js")), false);
});

test("사용량 카드는 한도만 렌더링하고 계정 action을 넣지 않는다", () => {
  const accountsUsageJs = source("src/settings-accounts-usage.js");
  const usageRenderer = accountsUsageJs.slice(
    accountsUsageJs.indexOf("function renderUsage"),
    accountsUsageJs.indexOf("function registerProviderControls")
  );
  assert.match(settingsJs, /function createUsageGauge/);
  assert.match(settingsJs, /function renderUsage/);
  assert.doesNotMatch(settingsHtml, /data-account=/);
  assert.doesNotMatch(usageRenderer, /runAccountAction\(/);
});

test("설정 renderer는 안전한 DOM API를 쓰고 성공 카드를 남기지 않는다", () => {
  assert.doesNotMatch(settingsJs, /\.innerHTML\s*=/);
  assert.match(settingsJs, /textContent/);
  assert.match(settingsHtml, /id="toast"/);
  assert.doesNotMatch(settingsHtml, /id="notice"/);
  assert.doesNotMatch(settingsJs, /완료했습니다|적용했습니다|setNotice/);
});

test("계정 설정은 비활성 프로필 삭제를 확인하고 삭제 중 상태를 표시한다", () => {
  assert.match(settingsJs, /action: "delete", profileKey: account\.key/);
  assert.ok(settingsJs.includes('codepetDialog.confirm(uiText`"${accountLabel}" 저장 계정을 삭제할까요?`'));
  assert.doesNotMatch(settingsJs, /window\.confirm/);
  assert.match(settingsJs, /deleteButton\.disabled = account\.active/);
  assert.match(settingsJs, /"삭제 중…"/);
  assert.match(settingsCss, /\.danger-button/);
});

test("Codex 프록시 계정 전환은 새 프로필을 확정한 뒤 기존 WebSocket을 재연결시킨다", () => {
  const switchStart = mainJs.indexOf("async function switchCodexAccount");
  const switchEnd = mainJs.indexOf("function buildCodexAccountSubmenu", switchStart);
  const switchSource = mainJs.slice(switchStart, switchEnd);

  assert.match(
    switchSource,
    /switchToProfile\(profileKey\)[\s\S]*invalidateProxyAccountsCache\(\)[\s\S]*disconnectWebSocketTunnels\("account-switch"\)/
  );
});

test("메뉴에서 사용량 보기와 활동 말풍선 항목을 제거하고 수동 모션을 세 번 재생한다", () => {
  assert.doesNotMatch(mainJs, /label:\s*(?:uiText\()?"Codex 사용량 보기"/);
  assert.doesNotMatch(mainJs, /label:\s*(?:uiText\()?"활동 말풍선"/);
  assert.match(mainJs, /label:\s*uiText\("설정…"\)/);
  assert.match(mainJs, /let remaining = 2/);
  assert.match(rendererJs, /window\.petApi\.showCodexStatus\(\)/);
  assert.match(mainJs, /SHOW_CODEX_STATUS[\s\S]*void showUsageBubble\(\)/);
  assert.match(mainJs, /readSettings\(\)\.codexProxyMode !== false/);
  assert.doesNotMatch(mainJs, /readSettings\(\)\.codexProxyMode === true/);
  assert.match(
    mainJs,
    /function showWatcherActivityBubble[\s\S]*pendingBubbleData && !desktop\.pendingBubbleData\.activityPrivacy/
  );
});

test("일반 설정은 수동 표시 언어 선택과 즉시 반영 경로를 제공한다", () => {
  assert.match(settingsHtml, /<select id="ui-language"[^>]*>/);
  for (const code of ["system", "ko", "en", "ja", "zh-Hans", "zh-Hant"]) {
    assert.match(settingsHtml, new RegExp(`<option value="${code}">`));
  }
  assert.match(settingsJs, /#ui-language/);
  assert.match(settingsJs, /uiLanguage:\s*\$\("#ui-language"\)/);
  assert.match(mainJs, /resolvePreferredLocales\(readSavedUiLanguage\(\)/);
  assert.match(mainJs, /ipcMain\.on\("ui:get-locale"/);
  assert.match(mainJs, /function applyUiLocaleChange\(/);
  for (const preloadFile of [
    "src/chat-preload.js",
    "src/settings-preload.js",
    "src/live-preload.js",
    "src/usage-preload.js",
    "src/bubble-preload.js",
    "src/preload.js",
  ]) {
    assert.match(source(preloadFile), /sendSync\("ui:get-locale"\)/, preloadFile);
  }
});

test("설정 UI는 적용 버튼 없이 즉시 저장하고 에이전트 탭에 진단·CLI 탐지를 배치한다", () => {
  assert.doesNotMatch(settingsHtml, /data-save-settings|id="save"/);
  assert.doesNotMatch(settingsHtml, /class="panel-actions"/);
  assert.match(settingsHtml, /id="settings-open-doctor"/);
  assert.match(settingsHtml, /id="settings-refresh-providers"/);
  assert.match(settingsHtml, /id="settings-refresh-providers-status"/);
});

test("즉시 저장은 실패 시 이전 값으로 복구하고 연속 변경에서 마지막 값을 유지한다", async () => {
  const saveSource = settingsEntryJs.slice(
    settingsEntryJs.indexOf("  function mergeSavePatch("),
    settingsEntryJs.indexOf("  function registerThemeControls(")
  );
  const elements = new Map();
  const makeEl = (props = {}) => ({ value: "", checked: false, dataset: {}, ...props });
  elements.set("#autostart", makeEl({ checked: false }));
  elements.set("#close-to-tray", makeEl({ checked: true }));
  elements.set("#default-permission-mode", makeEl({ value: "chat" }));
  const sendButtons = [
    makeEl({ dataset: { sendKey: "enter" } }),
    makeEl({ dataset: { sendKey: "ctrl-enter" } }),
  ];
  const errors = [];
  const requests = [];
  const resolvers = [];
  const context = vm.createContext({
    uiText: require("../src/ui-i18n").t,
    state: {
      autoStart: false,
      general: { closeToTray: true, sendKey: "enter", defaultPermissionMode: "chat" },
      appearance: { fontSize: 12 },
      petKey: "",
    },
    busyMessageModeDraft: new Map(),
    themeDraft: { fontSize: 12 },
    themeApi: require("../src/appearance-settings"),
    generalDraft: { closeToTray: true, sendKey: "enter", defaultPermissionMode: "chat" },
    selectedFont: "",
    selectedFontSize: 12,
    saveDebounceTimer: null,
    saveInFlight: null,
    pendingSavePatch: null,
    THEME_PATCH_KEYS: new Set(["colorMode", "themePreset", "accentPreset", "accentColor", "uiFontSize", "codeFontSize", "reducedMotion", "fontFamily", "fontSize"]),
    setTimeout,
    clearTimeout,
    setSegmentedValue(selector, dataAttr, value) {
      if (selector !== "[data-send-key]") return;
      for (const btn of sendButtons) btn.active = btn.dataset[dataAttr] === value;
    },
    hideError() {},
    showError(message) { errors.push(message); },
    responseError: (response, fallback) => response?.error || fallback,
    applyAppearance() {},
    renderArtworkPreview() {},
    renderThemeControls() {},
    renderFonts() {},
    syncBubbleBgControl() {},
    syncBubbleTextControl() {},
    resolveInstalledFontFamily: (value) => value || "",
    $: (selector) => elements.get(selector) || null,
    $$: () => [],
    api: {
      save: (payload) => {
        requests.push(payload);
        return new Promise((resolve) => resolvers.push(resolve));
      },
    },
  });
  vm.runInContext(saveSource, context);

  // 실패 시 이전 값으로 복구하고 알림을 표시한다
  elements.get("#autostart").checked = true;
  const failedSave = context.queueSettingsSave({ autoStart: true });
  resolvers.shift()({ ok: false, error: "디스크 쓰기 실패" });
  await failedSave;
  assert.equal(elements.get("#autostart").checked, false);
  assert.deepEqual(errors, ["디스크 쓰기 실패"]);

  // 빠른 연속 변경에서 첫 요청 중 들어온 마지막 값을 다음 배치로 유지한다
  elements.get("#default-permission-mode").value = "workspace-read";
  const first = context.queueSettingsSave({ defaultPermissionMode: "workspace-read" });
  elements.get("#default-permission-mode").value = "workspace-write";
  void context.queueSettingsSave({ defaultPermissionMode: "workspace-write" });
  resolvers.shift()({
    ok: true,
    data: { ...context.state, general: { ...context.state.general, defaultPermissionMode: "workspace-read" } },
  });
  await new Promise(setImmediate);
  assert.equal(elements.get("#default-permission-mode").value, "workspace-write");
  assert.equal(requests.length, 3);
  assert.equal(requests[2].defaultPermissionMode, "workspace-write");
  resolvers.shift()({
    ok: true,
    data: { ...context.state, general: { ...context.state.general, defaultPermissionMode: "workspace-write" } },
  });
  await first;
  assert.equal(elements.get("#default-permission-mode").value, "workspace-write");
});

test("additional agent controls retain saved choices and save an independent multi-selection", () => {
  const element = (tag) => ({
    tag, children: [], events: {},
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    addEventListener(name, callback) { this.events[name] = callback; },
    querySelectorAll() {
      return this.children.flatMap(label => label.children).filter(child => child.tag === "input" && child.checked);
    },
  });
  const group = element("div");
  const saves = [];
  const state = {
    chatMainAgent: "codex",
    chatAdditionalAgents: ["agy"],
    chatPetProviders: [
      { id: "codex", name: "Codex", available: true },
      { id: "claude", name: "Claude", available: true },
      { id: "agy", name: "Gemini", available: false },
      { id: "unavailable", name: "Offline", available: false },
    ],
  };
  const controller = createSettingsAgents({
    document: { createElement: element },
    getState: () => state,
    $: selector => selector === "#default-additional-agents" ? group : null,
    createElement: (tag, className, textContent) => Object.assign(element(tag), { className, textContent }),
    queueSettingsSave: patch => saves.push(patch),
  });
  controller.renderAdditionalAgentChoices();
  const inputs = group.children.map(label => label.children[0]);
  assert.deepEqual(inputs.map(input => [input.value, input.checked, input.disabled]), [
    ["codex", false, false], ["claude", false, false], ["agy", true, false], ["unavailable", false, true],
  ]);
  inputs[1].checked = true;
  inputs[1].events.change();
  assert.deepEqual(saves.at(-1), { chatAdditionalAgents: ["claude", "agy"] });
  inputs[2].checked = false;
  inputs[2].events.change();
  assert.deepEqual(saves.at(-1), { chatAdditionalAgents: ["claude"] });
  assert.equal(state.chatMainAgent, "codex");
  assert.match(settingsHtml, /id="default-additional-agents"[^>]*role="group"/);
});

test("에이전트 탭의 환경 진단·CLI 다시 탐지는 document 이벤트 규약과 미응답 처리를 따른다", async () => {
  const makeButton = (label) => ({
    textContent: label,
    disabled: false,
    dataset: {},
    events: {},
    addEventListener(name, fn) { this.events[name] = fn; },
  });
  const doctorBtn = makeButton("환경 진단");
  const refreshBtn = makeButton("CLI 다시 탐지");
  const refreshStatus = { textContent: "" };
  const docListeners = new Map();
  const doctorBackdrop = { hidden: true };
  const errors = [];
  let hiddenCount = 0;

  const agents = createSettingsAgents({
    uiText: require("../src/ui-i18n").t,
    embedded: true,
    providerRefreshTimeoutMs: 30,
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.cancelable = Boolean(init.cancelable);
        this.detail = init.detail;
        this.defaultPrevented = false;
      }
      preventDefault() { this.defaultPrevented = true; }
    },
    document: {
      getElementById: (id) => (id === "doctor-backdrop" ? doctorBackdrop : null),
      dispatchEvent(event) {
        const list = docListeners.get(event.type) || [];
        for (const fn of list) fn(event);
        return !event.defaultPrevented;
      },
    },
    $: (selector) => ({
      "#settings-open-doctor": doctorBtn,
      "#settings-refresh-providers": refreshBtn,
      "#settings-refresh-providers-status": refreshStatus,
    })[selector] || null,
    setButtonBusy(button, busy, label) {
      if (busy) {
        button.dataset.label = button.textContent;
        button.textContent = label;
        button.disabled = true;
      } else {
        button.textContent = button.dataset.label || button.textContent;
        button.disabled = false;
      }
    },
    hideError() { hiddenCount++; },
    showError(message) { errors.push(message); },
  });
  agents.registerCliDiagnosticsControls();

  // 리스너 없음 -> 미응답 안내 및 버튼 복구
  doctorBtn.events.click();
  assert.equal(errors.length, 1);
  assert.match(errors[0], /환경 진단을 열지 못/);

  refreshBtn.events.click();
  assert.equal(refreshBtn.disabled, true);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(refreshBtn.disabled, false);
  assert.equal(refreshBtn.textContent, "CLI 다시 탐지");
  assert.match(refreshStatus.textContent, /응답이 없습니다/);

  // 리스너 정상 응답
  docListeners.set("codepet:open-doctor", [() => { doctorBackdrop.hidden = false; }]);
  docListeners.set("codepet:refresh-providers", [(event) => {
    event.detail.done(true, "CLI 3개 탐지됨");
  }]);
  const prevErrors = errors.length;
  doctorBtn.events.click();
  assert.equal(errors.length, prevErrors);

  refreshBtn.events.click();
  assert.equal(refreshBtn.disabled, false);
  assert.equal(refreshStatus.textContent, "CLI 3개 탐지됨");
  assert.equal(hiddenCount, 1);
});

test("Live 창은 CSS 로드 순서를 통일하고 메뉴 아이콘에 SVG를 사용한다", () => {
  const liveHtml = source("src/live.html");
  const liveCss = source("src/live.css");
  const liveCssIdx = liveHtml.indexOf('href="live.css"');
  const themeCssIdx = liveHtml.indexOf('href="app-theme.css"');
  assert.ok(liveCssIdx > 0 && themeCssIdx > liveCssIdx, "live.css must load before app-theme.css");
  assert.doesNotMatch(liveHtml, /☰/);
  assert.match(liveHtml, /<symbol id="i-menu"/);
  assert.match(liveHtml, /id="history-open"[^>]*><svg[^>]*><use href="#i-menu"\/><\/svg><\/button>/);
  assert.match(liveCss, /@media\(max-width:360px\)[^\n]*\.titlebar \.titlebar-btn\s*\{\s*width:\s*38px;/);
});

test("텍스트 입력 설정은 input이 아닌 change(변경 확정) 시점에 저장한다", () => {
  assert.match(settingsJs, /nameInput\.addEventListener\("change"/);
  assert.match(settingsJs, /mentionInput\.addEventListener\("change"/);
  assert.match(settingsJs, /\$\("#accent-color"\)\.addEventListener\("change"/);
  assert.match(settingsJs, /\$\("#ui-font-size"\)\.addEventListener\("change"/);
  assert.match(settingsJs, /bgInput\.addEventListener\("change"/);
  assert.match(settingsJs, /textInput\.addEventListener\("change"/);
});

test("설정 사용량 탭은 optional 한도를 기본 접고 5시간을 7일 위에 표시한다", () => {
  class FakeEl {
    constructor(tag) { this.tag = tag; this.children = []; this.style = {}; this.events = {}; this.textContent = ""; }
    append(...nodes) { this.children.push(...nodes); }
    appendChild(node) { this.children.push(node); return node; }
    replaceChildren(...nodes) { this.children = nodes; }
    addEventListener(name, fn) { this.events[name] = fn; }
  }
  const usageCards = new FakeEl("div");
  const state = {
    usage: [{
      id: "agy",
      label: "Antigravity",
      gauges: [
        { label: "7일", groupLabel: "", optional: false, usedPercent: 44, resetText: "" },
        { label: "5시간", groupLabel: "", optional: false, usedPercent: 4, resetText: "" },
        { label: "7일", groupLabel: "Gemini 4 Argon", optional: false, usedPercent: 51, resetText: "" },
        { label: "7일", groupLabel: "Claude and GPT models", optional: true, usedPercent: 88, resetText: "" },
        { label: "5시간", groupLabel: "Claude and GPT models", optional: true, usedPercent: 0, resetText: "" },
      ],
    }],
  };
  const controller = createSettingsAccountsUsage({
    uiText: require("../src/ui-i18n").t,
    codepetI18n: require("../src/ui-i18n"),
    codepetQuotaDisplay: require("../src/quota-display"),
    embedded: false,
    $: (selector) => (selector === "#usage-cards" ? usageCards : { hidden: false }),
    $$: () => [],
    createElement(tag, className, text) {
      const el = new FakeEl(tag);
      if (className) el.className = className;
      if (text !== undefined && text !== null) el.textContent = String(text);
      return el;
    },
    getState: () => state,
    hasPendingKey: () => false,
  });
  controller.renderUsage();

  const card = usageCards.children[0];
  const primaryRows = card.children.filter((el) => el.className === "usage-gauge");
  assert.deepEqual(
    primaryRows.map((row) => row.children[0].children[0].textContent),
    ["Gemini · 5시간", "Gemini · 주간", "Gemini 4 Argon · 주간"]
  );

  const details = card.children.find((el) => el.tag === "details");
  assert.ok(details);
  assert.equal(details.open, false);
  assert.equal(details.children[0].textContent, "Claude·GPT (Sonnet·Opus 공유)");
  const optionalRows = details.children[1].children;
  assert.deepEqual(
    optionalRows.map((row) => row.children[0].children[0].textContent),
    ["5시간", "주간"]
  );

  // 펼침 상태는 재렌더 후에도 유지된다
  details.open = true;
  details.events.toggle();
  controller.renderUsage();
  assert.equal(usageCards.children[0].children.find((el) => el.tag === "details").open, true);
});

test("설정 펫 패널은 기존 스위치 행 디자인으로 바탕화면 펫만 숨기기 옵션을 제공한다", () => {
  const chatJs = readChatRenderer();
  assert.match(
    settingsHtml,
    /<label class="settings-row switch-row" for="hide-desktop-pet">[\s\S]*?<input id="hide-desktop-pet" type="checkbox"\s*\/>[\s\S]*?<label class="settings-row switch-row" for="work-mode">/
  );
  assert.match(settingsJs, /queueSettingsSave\(\{\s*hideDesktopPet:\s*\$\("#hide-desktop-pet"\)\.checked\s*\}\)/);
  assert.match(mainJs, /hideDesktopPet:\s*Boolean\(settings\.hideDesktopPet\)/);
  assert.doesNotMatch(chatJs, /hideDesktopPet/);
});

test("taskbar display controls expose saved choices only on supported hosts and submit independently", () => {
  const controls = ["taskbarHideUnavailable", "taskbarHideIcon"].map(key => {
    assert.ok(settingsHtml.includes(`data-taskbar-pref="${key}"`));
    return { dataset: { taskbarPref: key }, checked: false, addEventListener(name, fn) { this[name] = fn; } };
  });
  const group = { hidden: true };
  const patches = [];
  const state = { taskbarWidget: { taskbarHideUnavailable: true, taskbarHideIcon: false } };
  const controller = createSettingsAccountsUsage({
    getState: () => state,
    $: s => s === "#taskbar-widget-options" ? group : { addEventListener() {} },
    $$: s => { assert.equal(s, "[data-taskbar-pref]"); return controls; },
    hasPendingKey: () => false,
    queueSettingsSave: patch => patches.push({ ...patch }),
  });
  controller.registerProviderControls();
  controller.syncTaskbarControls();
  assert.equal(group.hidden, false);
  assert.deepEqual(controls.map(c => c.checked), [true, false]);
  controls[1].checked = true;
  controls[1].change();
  assert.deepEqual(patches, [{ taskbarHideIcon: true }]);
  state.taskbarWidget = null;
  controller.syncTaskbarControls();
  assert.equal(group.hidden, true);
});
