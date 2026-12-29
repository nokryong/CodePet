const test = require("node:test");
const assert = require("node:assert/strict");

const {
  THEME_PRESETS,
  DEFAULT_THEME_SETTINGS,
  DEFAULT_GENERAL_SETTINGS,
  normalizeFontFamily,
  normalizeFontSize,
  normalizeThemeSettings,
  normalizeGeneralSettings,
  normalizeHexColor,
  resolveThemeTokens,
  resolveTerminalTheme,
  applyThemeToDocument,
  quoteFontFamily,
} = require("../src/appearance-settings");

test("글꼴은 실제 설치 목록의 안전한 패밀리명만 허용한다", () => {
  const installed = ["Malgun Gothic", "Arial"];
  assert.equal(normalizeFontFamily(" Malgun Gothic ", installed), "Malgun Gothic");
  assert.equal(normalizeFontFamily("Missing Font", installed), null);
  assert.equal(normalizeFontFamily("x; color:red", ["x; color:red"]), null);
  assert.equal(normalizeFontFamily("line\nbreak", ["line\nbreak"]), null);
});

test("CSS에 전달할 글꼴명은 따옴표와 역슬래시를 이스케이프한다", () => {
  assert.equal(quoteFontFamily('A"B'), '"A\\"B"');
  assert.equal(quoteFontFamily("A\\B"), '"A\\\\B"');
  assert.equal(quoteFontFamily(null), null);
});

test("font size accepts integer pixels from 10 through 20", () => {
  assert.equal(normalizeFontSize(10), 10);
  assert.equal(normalizeFontSize("16"), 16);
  assert.equal(normalizeFontSize(14.7), 15);
  assert.equal(normalizeFontSize(9), 12);
  assert.equal(normalizeFontSize(21), 12);
  assert.equal(normalizeFontSize("invalid", 13), 13);
});

test("hex color normalizer expands 3-digit hex and rejects unsafe input", () => {
  assert.equal(normalizeHexColor("#ABC"), "#aabbcc");
  assert.equal(normalizeHexColor(" #1a2B3c "), "#1a2b3c");
  assert.equal(normalizeHexColor("red; background:url(x)"), "");
  assert.equal(normalizeHexColor("#12345"), "");
});

test("theme and general settings normalize safely with defaults", () => {
  assert.deepEqual(normalizeThemeSettings(null), {
    colorMode: DEFAULT_THEME_SETTINGS.colorMode,
    themePreset: "codepet",
    accentPreset: "default",
    accentColor: "",
    uiFontSize: 13,
    fontSize: 12,
    codeFontSize: 12,
    reducedMotion: "system",
  });

  const custom = normalizeThemeSettings({
    colorMode: "dark",
    themePreset: "catppuccin",
    accentPreset: "custom",
    accentColor: "#f0a",
    uiFontSize: 15,
    fontSize: 16,
    codeFontSize: 14,
    reducedMotion: "on",
  });
  assert.equal(custom.colorMode, "dark");
  assert.equal(custom.themePreset, "catppuccin");
  assert.equal(custom.accentColor, "#ff00aa");
  assert.equal(custom.uiFontSize, 15);
  assert.equal(custom.fontSize, 16);
  assert.equal(custom.codeFontSize, 14);
  assert.equal(custom.reducedMotion, "on");

  assert.deepEqual(normalizeGeneralSettings({}), DEFAULT_GENERAL_SETTINGS);
  assert.equal(normalizeGeneralSettings({ defaultToolAutoApprove: "true" }).defaultToolApproval, "manual");
  assert.equal(normalizeGeneralSettings({ defaultToolApproval: "full" }).defaultToolApproval, "full");
  assert.equal(normalizeGeneralSettings({ defaultToolApproval: "invalid", defaultToolAutoApprove: true }).defaultToolApproval, "manual");
  assert.equal(normalizeGeneralSettings({ defaultToolApproval: "manual", defaultToolAutoApprove: true }).defaultToolApproval, "manual");
  assert.deepEqual(normalizeGeneralSettings({
    uiLanguage: "ja",
    closeToTray: false,
    autoUpdate: false,
    notifyOnComplete: false,
    sendKey: "ctrl-enter",
    defaultPermissionMode: "workspace-write",
    defaultToolAutoApprove: true,
    defaultWorkspaceMode: "worktree",
  }), {
    uiLanguage: "ja",
    closeToTray: false,
    autoUpdate: false,
    notifyOnComplete: false,
    sendKey: "ctrl-enter",
    busyMessageMode: { codex: "steer", claude: "steer", agy: "steer" },
    defaultPermissionMode: "workspace-write",
    defaultToolApproval: "auto",
    defaultWorkspaceMode: "worktree",
  });
  assert.equal(normalizeGeneralSettings({ uiLanguage: "fr" }).uiLanguage, "system");
  assert.equal(normalizeGeneralSettings({ uiLanguage: "zh-Hant" }).uiLanguage, "zh-Hant");
});

test("busy message modes preserve explicit queue choices and default to live delivery", () => {
  const settings = normalizeGeneralSettings({ busyMessageMode: { codex: "steer", claude: "queue", agy: "invalid", local: "steer" } });
  assert.deepEqual(settings.busyMessageMode, { codex: "steer", claude: "queue", agy: "steer" });
  settings.busyMessageMode.codex = "queue";
  assert.equal(DEFAULT_GENERAL_SETTINGS.busyMessageMode.codex, "steer");
  assert.deepEqual(normalizeGeneralSettings({ busyMessageMode: null }).busyMessageMode, { codex: "steer", claude: "steer", agy: "steer" });
});

test("resolveThemeTokens and resolveTerminalTheme compute light, dark, and preset palettes", () => {
  assert.ok(THEME_PRESETS.length >= 7);
  const defLight = resolveThemeTokens({ colorMode: "system" }, { prefersDark: false });
  assert.equal(defLight.resolvedMode, "light");
  assert.deepEqual(defLight.vars, {});

  const defDark = resolveThemeTokens({ colorMode: "system" }, { prefersDark: true });
  assert.equal(defDark.resolvedMode, "dark");
  assert.deepEqual(defDark.vars, {});

  const nordDark = resolveThemeTokens({ colorMode: "dark", themePreset: "nord", accentPreset: "pink" });
  assert.equal(nordDark.resolvedMode, "dark");
  assert.equal(nordDark.vars["--page"], "#2e3440");
  assert.equal(nordDark.vars["--accent"], "#f472b6");

  const termLight = resolveTerminalTheme({ colorMode: "light", themePreset: "codepet", codeFontSize: 13 });
  assert.equal(termLight.resolvedMode, "light");
  assert.equal(termLight.fontSize, 13);
  assert.equal(termLight.theme.background, "#f6f6f5");
  assert.equal(termLight.theme.foreground, "#171717");

  const termDark = resolveTerminalTheme({ colorMode: "dark", themePreset: "catppuccin", codeFontSize: 14 });
  assert.equal(termDark.resolvedMode, "dark");
  assert.equal(termDark.fontSize, 14);
  assert.equal(termDark.theme.background, "#181825");
  assert.equal(termDark.theme.foreground, "#cdd6f4");
  assert.equal(termDark.theme.cursor, "#cba6f7");

  const props = new Map();
  const target = {
    dataset: {},
    style: {
      setProperty: (k, v) => props.set(k, v),
      removeProperty: (k) => props.delete(k),
    },
  };
  applyThemeToDocument(target, {
    colorMode: "dark",
    themePreset: "github",
    uiFontSize: 14,
    fontSize: 15,
    codeFontSize: 13,
    reducedMotion: "on",
    fontFamily: "D2Coding",
  });
  assert.equal(target.dataset.colorMode, "dark");
  assert.equal(target.dataset.reducedMotion, "on");
  assert.equal(props.get("--page"), "#0d1117");
  assert.equal(props.get("--ui-font-size"), "14px");
  assert.equal(props.get("--chat-font-size"), "15px");
  assert.equal(props.get("--code-font-size"), "13px");
  assert.equal(props.get("--user-font"), '"D2Coding"');
});
