(function attachAppearanceSettings(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.codepetTheme = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createAppearanceSettings() {
  const uiText = typeof module === "object" && module.exports ? require("./ui-i18n").t : globalThis.uiText;
  const COLOR_MODES = Object.freeze(["system", "light", "dark"]);
  const REDUCED_MOTION_MODES = Object.freeze(["system", "on", "off"]);
  const SEND_KEY_MODES = Object.freeze(["enter", "ctrl-enter"]);
  const PERMISSION_MODES = Object.freeze(["chat", "workspace-read", "workspace-write"]);
  const WORKSPACE_MODES = Object.freeze(["local", "worktree"]);
  const UI_LANGUAGES = Object.freeze(["system", "ko", "en", "ja", "zh-Hans", "zh-Hant"]);

  // Open-licensed palettes (MIT / Primer / Catppuccin / Gruvbox / Everforest / Atom One / Nord)
  const THEME_PRESETS = Object.freeze([
    Object.freeze({
      id: "codepet",
      label: uiText("CodePet 기본"),
      swatch: "#171717",
      light: Object.freeze({
        page: "#ffffff",
        sidebar: "#f8f8f7",
        surface: "#ffffff",
        surfaceMuted: "#f8f8f7",
        fill: "#f1f1f0",
        fillStrong: "#e9e9e7",
        codeBg: "#f6f6f5",
        ink: "#171717",
        inkSoft: "#2e2e2e",
        muted: "#6b6b6b",
        faint: "#727272",
        line: "#efefee",
        lineStrong: "#e2e2e0",
        accent: "#171717",
        accentStrong: "#3a3a3a",
        accentSoft: "#f1f1f0",
        accentInk: "#171717",
        accentContrast: "#ffffff",
      }),
      dark: Object.freeze({
        page: "#181818",
        sidebar: "#131313",
        surface: "#212121",
        surfaceMuted: "#1c1c1b",
        fill: "#2a2a29",
        fillStrong: "#343432",
        codeBg: "#1e1e1d",
        ink: "#f1f1ef",
        inkSoft: "#d8d8d4",
        muted: "#9b9b96",
        faint: "#898984",
        line: "#2b2b29",
        lineStrong: "#3b3b38",
        accent: "#f1f1ef",
        accentStrong: "#d8d8d4",
        accentSoft: "#2c2c2a",
        accentInk: "#f1f1ef",
        accentContrast: "#171717",
      }),
    }),
    Object.freeze({
      id: "github",
      label: "GitHub",
      swatch: "#0969da",
      light: Object.freeze({
        page: "#ffffff",
        sidebar: "#f6f8fa",
        surface: "#ffffff",
        surfaceMuted: "#f6f8fa",
        fill: "#eaeef2",
        fillStrong: "#dfe5ec",
        codeBg: "#f6f8fa",
        ink: "#1f2328",
        inkSoft: "#32383f",
        muted: "#59636e",
        faint: "#6a737e",
        line: "#e5eaf0",
        lineStrong: "#d0d7de",
        accent: "#0969da",
        accentStrong: "#0550ae",
        accentSoft: "#ddf4ff",
        accentInk: "#0969da",
        accentContrast: "#ffffff",
      }),
      dark: Object.freeze({
        page: "#0d1117",
        sidebar: "#090c10",
        surface: "#161b22",
        surfaceMuted: "#12171e",
        fill: "#21262d",
        fillStrong: "#30363d",
        codeBg: "#161b22",
        ink: "#e6edf3",
        inkSoft: "#c9d1d9",
        muted: "#8b949e",
        faint: "#7b838e",
        line: "#21262d",
        lineStrong: "#30363d",
        accent: "#2f81f7",
        accentStrong: "#58a6ff",
        accentSoft: "#16263b",
        accentInk: "#58a6ff",
        accentContrast: "#ffffff",
      }),
    }),
    Object.freeze({
      id: "catppuccin",
      label: "Catppuccin",
      swatch: "#8839ef",
      light: Object.freeze({
        page: "#eff1f5",
        sidebar: "#e6e9ef",
        surface: "#f7f8fb",
        surfaceMuted: "#e6e9ef",
        fill: "#dce0e8",
        fillStrong: "#ccd0da",
        codeBg: "#e6e9ef",
        ink: "#4c4f69",
        inkSoft: "#5c5f77",
        muted: "#5d6078",
        faint: "#64677e",
        line: "#dce0e8",
        lineStrong: "#bcc0cc",
        accent: "#8839ef",
        accentStrong: "#7227d6",
        accentSoft: "#eadcfb",
        accentInk: "#7227d6",
        accentContrast: "#ffffff",
      }),
      dark: Object.freeze({
        page: "#1e1e2e",
        sidebar: "#181825",
        surface: "#26263a",
        surfaceMuted: "#1f1f30",
        fill: "#313244",
        fillStrong: "#45475a",
        codeBg: "#181825",
        ink: "#cdd6f4",
        inkSoft: "#bac2de",
        muted: "#a6adc8",
        faint: "#888da6",
        line: "#313244",
        lineStrong: "#45475a",
        accent: "#cba6f7",
        accentStrong: "#b48ef0",
        accentSoft: "#342a4b",
        accentInk: "#cba6f7",
        accentContrast: "#181825",
      }),
    }),
    Object.freeze({
      id: "gruvbox",
      label: "Gruvbox",
      swatch: "#d79921",
      light: Object.freeze({
        page: "#fbf1c7",
        sidebar: "#f2e5bc",
        surface: "#fdf6d8",
        surfaceMuted: "#f2e5bc",
        fill: "#ebdbb2",
        fillStrong: "#d5c4a1",
        codeBg: "#f2e5bc",
        ink: "#3c3836",
        inkSoft: "#504945",
        muted: "#665c54",
        faint: "#70655b",
        line: "#e5d5ad",
        lineStrong: "#d5c4a1",
        accent: "#b57614",
        accentStrong: "#945f0f",
        accentSoft: "#efe2b4",
        accentInk: "#945f0f",
        accentContrast: "#fbf1c7",
      }),
      dark: Object.freeze({
        page: "#282828",
        sidebar: "#1d2021",
        surface: "#32302f",
        surfaceMuted: "#2c2a29",
        fill: "#3c3836",
        fillStrong: "#504945",
        codeBg: "#1d2021",
        ink: "#ebdbb2",
        inkSoft: "#d5c4a1",
        muted: "#ad9e87",
        faint: "#a29680",
        line: "#3c3836",
        lineStrong: "#504945",
        accent: "#d79921",
        accentStrong: "#fabd2f",
        accentSoft: "#423622",
        accentInk: "#fabd2f",
        accentContrast: "#1d2021",
      }),
    }),
    Object.freeze({
      id: "everforest",
      label: "Everforest",
      swatch: "#8da101",
      light: Object.freeze({
        page: "#fdf6e3",
        sidebar: "#f4f0d9",
        surface: "#fffbef",
        surfaceMuted: "#f4f0d9",
        fill: "#efebd4",
        fillStrong: "#e6e2cc",
        codeBg: "#f4f0d9",
        ink: "#5c6a72",
        inkSoft: "#6a7880",
        muted: "#5c6a72",
        faint: "#616f75",
        line: "#e6e2cc",
        lineStrong: "#d8d3ba",
        accent: "#8da101",
        accentStrong: "#728201",
        accentSoft: "#ebf0d0",
        accentInk: "#5e6c00",
        accentContrast: "#ffffff",
      }),
      dark: Object.freeze({
        page: "#2d353b",
        sidebar: "#232a2e",
        surface: "#343f44",
        surfaceMuted: "#2f383e",
        fill: "#3d484d",
        fillStrong: "#475258",
        codeBg: "#232a2e",
        ink: "#d3c6aa",
        inkSoft: "#b9c0ab",
        muted: "#afb3a3",
        faint: "#a7a998",
        line: "#3d484d",
        lineStrong: "#4f585e",
        accent: "#a7c080",
        accentStrong: "#bed49c",
        accentSoft: "#384639",
        accentInk: "#a7c080",
        accentContrast: "#232a2e",
      }),
    }),
    Object.freeze({
      id: "one",
      label: "One",
      swatch: "#4078f2",
      light: Object.freeze({
        page: "#fafafa",
        sidebar: "#f0f0f1",
        surface: "#ffffff",
        surfaceMuted: "#f2f2f3",
        fill: "#e5e5e6",
        fillStrong: "#dbdbdc",
        codeBg: "#f0f0f1",
        ink: "#383a42",
        inkSoft: "#4f525e",
        muted: "#636671",
        faint: "#6c6d74",
        line: "#e5e5e6",
        lineStrong: "#d4d4d6",
        accent: "#4078f2",
        accentStrong: "#2860db",
        accentSoft: "#e4edfd",
        accentInk: "#2860db",
        accentContrast: "#ffffff",
      }),
      dark: Object.freeze({
        page: "#282c34",
        sidebar: "#21252b",
        surface: "#2f343e",
        surfaceMuted: "#262a32",
        fill: "#353b45",
        fillStrong: "#3e4451",
        codeBg: "#21252b",
        ink: "#dcdfe4",
        inkSoft: "#abb2bf",
        muted: "#9fa5b0",
        faint: "#979ca5",
        line: "#353b45",
        lineStrong: "#4b5263",
        accent: "#61afef",
        accentStrong: "#7dc0f7",
        accentSoft: "#253849",
        accentInk: "#61afef",
        accentContrast: "#1d2128",
      }),
    }),
    Object.freeze({
      id: "nord",
      label: "Nord",
      swatch: "#5e81ac",
      light: Object.freeze({
        page: "#eceff4",
        sidebar: "#e5e9f0",
        surface: "#f8f9fb",
        surfaceMuted: "#e5e9f0",
        fill: "#d8dee9",
        fillStrong: "#cbd3e1",
        codeBg: "#e5e9f0",
        ink: "#2e3440",
        inkSoft: "#3b4252",
        muted: "#4c566a",
        faint: "#5f697d",
        line: "#d8dee9",
        lineStrong: "#c2cbd9",
        accent: "#5e81ac",
        accentStrong: "#4c6d96",
        accentSoft: "#dce5f0",
        accentInk: "#436085",
        accentContrast: "#ffffff",
      }),
      dark: Object.freeze({
        page: "#2e3440",
        sidebar: "#242933",
        surface: "#3b4252",
        surfaceMuted: "#323946",
        fill: "#434c5e",
        fillStrong: "#4c566a",
        codeBg: "#242933",
        ink: "#eceff4",
        inkSoft: "#d8dee9",
        muted: "#adb8c8",
        faint: "#a5aec0",
        line: "#3b4252",
        lineStrong: "#4c566a",
        accent: "#88c0d0",
        accentStrong: "#9fd0de",
        accentSoft: "#2f4450",
        accentInk: "#88c0d0",
        accentContrast: "#242933",
      }),
    }),
  ]);

  const ACCENT_PRESETS = Object.freeze([
    Object.freeze({ id: "default", label: uiText("기본"), light: "", dark: "" }),
    Object.freeze({ id: "blue", label: uiText("파란색"), light: "#2563eb", dark: "#60a5fa" }),
    Object.freeze({ id: "green", label: uiText("초록색"), light: "#15803d", dark: "#4ade80" }),
    Object.freeze({ id: "yellow", label: uiText("노란색"), light: "#ca8a04", dark: "#facc15" }),
    Object.freeze({ id: "pink", label: uiText("분홍색"), light: "#db2777", dark: "#f472b6" }),
    Object.freeze({ id: "orange", label: uiText("주황색"), light: "#ea580c", dark: "#fb923c" }),
    Object.freeze({ id: "purple", label: uiText("보라색"), light: "#7c3aed", dark: "#a78bfa" }),
    Object.freeze({ id: "black", label: uiText("검은색"), light: "#171717", dark: "#f1f1ef" }),
    Object.freeze({ id: "custom", label: uiText("사용자 지정"), light: "", dark: "" }),
  ]);

  const TERMINAL_ANSI_LIGHT = Object.freeze({
    black: "#24292f",
    red: "#cf222e",
    green: "#116329",
    yellow: "#9a6700",
    blue: "#0969da",
    magenta: "#8250df",
    cyan: "#1b7c83",
    white: "#6e7781",
    brightBlack: "#57606a",
    brightRed: "#a40e26",
    brightGreen: "#1a7f37",
    brightYellow: "#bf8700",
    brightBlue: "#218bff",
    brightMagenta: "#a475f9",
    brightCyan: "#3192aa",
    brightWhite: "#8c959f",
  });

  const TERMINAL_ANSI_DARK = Object.freeze({
    black: "#484f58",
    red: "#ff7b72",
    green: "#3fb950",
    yellow: "#d29922",
    blue: "#58a6ff",
    magenta: "#bc8cff",
    cyan: "#39c5cf",
    white: "#b1bac4",
    brightBlack: "#6e7681",
    brightRed: "#ffa198",
    brightGreen: "#56d364",
    brightYellow: "#e3b341",
    brightBlue: "#79c0ff",
    brightMagenta: "#d2a8ff",
    brightCyan: "#56d4dd",
    brightWhite: "#f0f6fc",
  });

  const DEFAULT_THEME_SETTINGS = Object.freeze({
    colorMode: "system",
    themePreset: "codepet",
    accentPreset: "default",
    accentColor: "",
    fontFamily: "",
    uiFontSize: 13,
    fontSize: 12,
    codeFontSize: 12,
    reducedMotion: "system",
  });

  const DEFAULT_GENERAL_SETTINGS = Object.freeze({
    uiLanguage: "system",
    closeToTray: true,
    autoUpdate: true,
    notifyOnComplete: true,
    sendKey: "enter",
    busyMessageMode: Object.freeze({ codex: "steer", claude: "steer", agy: "steer" }),
    defaultPermissionMode: "chat",
    defaultToolApproval: "manual",
    defaultWorkspaceMode: "local",
  });

  const MANAGED_CSS_VARS = Object.freeze([
    "--page",
    "--sidebar",
    "--surface",
    "--surface-strong",
    "--surface-muted",
    "--fill",
    "--fill-strong",
    "--code-bg",
    "--ink",
    "--ink-soft",
    "--muted",
    "--faint",
    "--line",
    "--line-strong",
    "--accent",
    "--accent-strong",
    "--accent-soft",
    "--accent-ink",
    "--accent-contrast",
    "--accent-fill",
    "--focus",
    "--ring",
    "--selection",
    "--scrollbar",
    "--scrollbar-hover",
  ]);

  function normalizeFontFamily(value, installedFonts = []) {
    if (typeof value !== "string") return null;
    const font = value.trim();
    if (!font || font.length > 120 || /[{};<>\n\r]/.test(font)) return null;
    return installedFonts.includes(font) ? font : null;
  }

  function quoteFontFamily(font) {
    return font ? `"${font.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"` : null;
  }

  function normalizeFontSize(value, fallback = 12) {
    const size = Number(value);
    return Number.isFinite(size) && size >= 10 && size <= 20
      ? Math.round(size)
      : fallback;
  }

  function normalizeUiFontSize(value, fallback = 13) {
    const size = Number(value);
    return Number.isFinite(size) && size >= 11 && size <= 18
      ? Math.round(size)
      : fallback;
  }

  function normalizeCodeFontSize(value, fallback = 12) {
    const size = Number(value);
    return Number.isFinite(size) && size >= 10 && size <= 20
      ? Math.round(size)
      : fallback;
  }

  function normalizeHexColor(value) {
    if (typeof value !== "string") return "";
    const trimmed = value.trim().toLowerCase();
    if (/^#[0-9a-f]{6}$/.test(trimmed)) return trimmed;
    if (/^#[0-9a-f]{3}$/.test(trimmed)) {
      return `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`;
    }
    return "";
  }

  function normalizeColorMode(value) {
    return COLOR_MODES.includes(value) ? value : DEFAULT_THEME_SETTINGS.colorMode;
  }

  function normalizeThemePreset(value) {
    return THEME_PRESETS.some((preset) => preset.id === value) ? value : DEFAULT_THEME_SETTINGS.themePreset;
  }

  function normalizeAccentPreset(value) {
    return ACCENT_PRESETS.some((preset) => preset.id === value) ? value : DEFAULT_THEME_SETTINGS.accentPreset;
  }

  function normalizeReducedMotion(value) {
    return REDUCED_MOTION_MODES.includes(value) ? value : DEFAULT_THEME_SETTINGS.reducedMotion;
  }

  function normalizeSendKey(value) {
    return SEND_KEY_MODES.includes(value) ? value : DEFAULT_GENERAL_SETTINGS.sendKey;
  }

  function normalizePermissionMode(value) {
    return PERMISSION_MODES.includes(value) ? value : DEFAULT_GENERAL_SETTINGS.defaultPermissionMode;
  }

  function normalizeWorkspaceMode(value) {
    return WORKSPACE_MODES.includes(value) ? value : DEFAULT_GENERAL_SETTINGS.defaultWorkspaceMode;
  }

  function normalizeUiLanguage(value) {
    return UI_LANGUAGES.includes(value) ? value : DEFAULT_GENERAL_SETTINGS.uiLanguage;
  }

  function normalizeThemeSettings(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    return {
      colorMode: normalizeColorMode(source.colorMode),
      themePreset: normalizeThemePreset(source.themePreset),
      accentPreset: normalizeAccentPreset(source.accentPreset),
      accentColor: normalizeHexColor(source.accentColor),
      uiFontSize: normalizeUiFontSize(source.uiFontSize, DEFAULT_THEME_SETTINGS.uiFontSize),
      fontSize: normalizeFontSize(source.fontSize, DEFAULT_THEME_SETTINGS.fontSize),
      codeFontSize: normalizeCodeFontSize(source.codeFontSize, DEFAULT_THEME_SETTINGS.codeFontSize),
      reducedMotion: normalizeReducedMotion(source.reducedMotion),
    };
  }

  function normalizeGeneralSettings(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    return {
      uiLanguage: normalizeUiLanguage(source.uiLanguage),
      closeToTray: source.closeToTray !== false,
      autoUpdate: source.autoUpdate !== false,
      notifyOnComplete: source.notifyOnComplete !== false,
      sendKey: normalizeSendKey(source.sendKey),
      busyMessageMode: Object.fromEntries(["codex", "claude", "agy"].map((providerId) => [
        providerId, source.busyMessageMode?.[providerId] === "queue" ? "queue" : "steer",
      ])),
      defaultPermissionMode: normalizePermissionMode(source.defaultPermissionMode),
      defaultToolApproval: ["manual", "auto", "full"].includes(source.defaultToolApproval)
        ? source.defaultToolApproval : source.defaultToolApproval === undefined && source.defaultToolAutoApprove === true ? "auto" : "manual",
      defaultWorkspaceMode: normalizeWorkspaceMode(source.defaultWorkspaceMode),
    };
  }

  function parseHex(hex) {
    const clean = normalizeHexColor(hex);
    if (!clean) return null;
    return [
      parseInt(clean.slice(1, 3), 16),
      parseInt(clean.slice(3, 5), 16),
      parseInt(clean.slice(5, 7), 16),
    ];
  }

  function formatHex([r, g, b]) {
    const clamp = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
    return `#${clamp(r)}${clamp(g)}${clamp(b)}`;
  }

  function mixHex(hexA, hexB, weightB) {
    const a = parseHex(hexA);
    const b = parseHex(hexB);
    if (!a || !b) return hexA || hexB || "#171717";
    const w = Math.max(0, Math.min(1, weightB));
    return formatHex([
      a[0] + (b[0] - a[0]) * w,
      a[1] + (b[1] - a[1]) * w,
      a[2] + (b[2] - a[2]) * w,
    ]);
  }

  function relativeLuminance(hex) {
    const rgb = parseHex(hex);
    if (!rgb) return 0;
    const linear = rgb.map((channel) => {
      const s = channel / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  }

  function pickContrastText(bgHex) {
    return relativeLuminance(bgHex) > 0.42 ? "#171717" : "#ffffff";
  }

  function resolveColorMode(colorMode, prefersDark = false) {
    const mode = normalizeColorMode(colorMode);
    if (mode === "dark") return "dark";
    if (mode === "light") return "light";
    return prefersDark ? "dark" : "light";
  }

  function getThemePreset(id) {
    return THEME_PRESETS.find((preset) => preset.id === id) || THEME_PRESETS[0];
  }

  function getAccentPreset(id) {
    return ACCENT_PRESETS.find((preset) => preset.id === id) || ACCENT_PRESETS[0];
  }

  function resolveThemeTokens(appearance, { prefersDark = false } = {}) {
    const theme = normalizeThemeSettings(appearance);
    const resolvedMode = resolveColorMode(theme.colorMode, prefersDark);
    const isDark = resolvedMode === "dark";
    const preset = getThemePreset(theme.themePreset);
    const base = preset[resolvedMode];

    const hasCustomAccent = theme.accentPreset !== "default" && (
      theme.accentPreset !== "custom" || Boolean(theme.accentColor)
    );
    const isDefaultVisual = theme.themePreset === "codepet" && !hasCustomAccent;

    if (isDefaultVisual) {
      return { resolvedMode, theme, vars: {}, palette: base };
    }

    const tokens = { ...base };
    if (hasCustomAccent) {
      const accentEntry = getAccentPreset(theme.accentPreset);
      const accentHex = theme.accentPreset === "custom"
        ? theme.accentColor
        : (isDark ? accentEntry.dark : accentEntry.light);
      if (accentHex) {
        tokens.accent = accentHex;
        tokens.accentStrong = mixHex(accentHex, isDark ? "#ffffff" : "#000000", 0.16);
        tokens.accentSoft = mixHex(tokens.page, accentHex, isDark ? 0.22 : 0.12);
        tokens.accentInk = accentHex;
        tokens.accentContrast = pickContrastText(accentHex);
      }
    }

    const focusColor = mixHex(tokens.ink, tokens.page, 0.42);
    const selectionColor = mixHex(tokens.page, tokens.accent, isDark ? 0.3 : 0.16);
    const scrollbar = mixHex(tokens.page, tokens.ink, isDark ? 0.2 : 0.15);
    const scrollbarHover = mixHex(tokens.page, tokens.ink, isDark ? 0.32 : 0.26);

    const vars = {
      "--page": tokens.page,
      "--sidebar": tokens.sidebar,
      "--surface": tokens.surface,
      "--surface-strong": tokens.surface,
      "--surface-muted": tokens.surfaceMuted,
      "--fill": tokens.fill,
      "--fill-strong": tokens.fillStrong,
      "--code-bg": tokens.codeBg,
      "--ink": tokens.ink,
      "--ink-soft": tokens.inkSoft,
      "--muted": tokens.muted,
      "--faint": tokens.faint,
      "--line": tokens.line,
      "--line-strong": tokens.lineStrong,
      "--accent": tokens.accent,
      "--accent-strong": tokens.accentStrong,
      "--accent-soft": tokens.accentSoft,
      "--accent-ink": tokens.accentInk,
      "--accent-contrast": tokens.accentContrast,
      "--accent-fill": hasCustomAccent ? mixHex(tokens.fillStrong, tokens.accent, isDark ? 0.3 : 0.18) : tokens.fillStrong,
      "--focus": focusColor,
      "--ring": `0 0 0 1px ${tokens.lineStrong}, 0 0 0 4px ${tokens.fill}`,
      "--selection": selectionColor,
      "--scrollbar": scrollbar,
      "--scrollbar-hover": scrollbarHover,
    };

    return { resolvedMode, theme, vars, palette: tokens };
  }

  function resolveTerminalTheme(appearance, options = {}) {
    const prefersDark = typeof options.prefersDark === "boolean" ? options.prefersDark : detectSystemDark();
    const { resolvedMode, theme, palette } = resolveThemeTokens(appearance, { prefersDark });
    const isDark = resolvedMode === "dark";
    const ansi = isDark ? TERMINAL_ANSI_DARK : TERMINAL_ANSI_LIGHT;
    const selectionBackground = mixHex(palette.codeBg, palette.accent, isDark ? 0.34 : 0.22);

    return {
      resolvedMode,
      fontSize: theme.codeFontSize,
      theme: {
        background: palette.codeBg,
        foreground: palette.ink,
        cursor: palette.accent,
        cursorAccent: palette.accentContrast,
        selectionBackground,
        selectionInactiveBackground: mixHex(palette.codeBg, palette.ink, 0.14),
        ...ansi,
      },
    };
  }

  function detectSystemDark() {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
    try {
      return Boolean(window.matchMedia("(prefers-color-scheme: dark)").matches);
    } catch {
      return false;
    }
  }

  function applyThemeToDocument(targetEl, appearance, options = {}) {
    if (!targetEl || !targetEl.style) return null;
    const prefersDark = typeof options.prefersDark === "boolean" ? options.prefersDark : detectSystemDark();
    const resolved = resolveThemeTokens(appearance, { prefersDark });
    const { resolvedMode, theme, vars } = resolved;

    if (targetEl.dataset) {
      targetEl.dataset.colorMode = resolvedMode;
      targetEl.dataset.themePreset = theme.themePreset;
      targetEl.dataset.reducedMotion = theme.reducedMotion;
    }

    for (const key of MANAGED_CSS_VARS) {
      if (Object.hasOwn(vars, key)) targetEl.style.setProperty(key, vars[key]);
      else targetEl.style.removeProperty(key);
    }

    targetEl.style.setProperty("--ui-font-size", `${theme.uiFontSize}px`);
    targetEl.style.setProperty("--chat-font-size", `${theme.fontSize}px`);
    targetEl.style.setProperty("--code-font-size", `${theme.codeFontSize}px`);

    const fontFamily = typeof appearance?.fontFamily === "string" ? appearance.fontFamily.trim() : "";
    const quoted = quoteFontFamily(fontFamily);
    if (quoted) {
      targetEl.style.setProperty("--user-font", quoted);
      targetEl.style.setProperty("--font-display", quoted);
    } else {
      targetEl.style.removeProperty("--user-font");
      targetEl.style.removeProperty("--font-display");
    }

    return resolved;
  }

  return {
    COLOR_MODES,
    REDUCED_MOTION_MODES,
    SEND_KEY_MODES,
    PERMISSION_MODES,
    WORKSPACE_MODES,
    UI_LANGUAGES,
    THEME_PRESETS,
    ACCENT_PRESETS,
    DEFAULT_THEME_SETTINGS,
    DEFAULT_GENERAL_SETTINGS,
    normalizeFontFamily,
    quoteFontFamily,
    normalizeFontSize,
    normalizeUiFontSize,
    normalizeCodeFontSize,
    normalizeHexColor,
    normalizeColorMode,
    normalizeThemePreset,
    normalizeAccentPreset,
    normalizeReducedMotion,
    normalizeSendKey,
    normalizePermissionMode,
    normalizeWorkspaceMode,
    normalizeUiLanguage,
    normalizeThemeSettings,
    normalizeGeneralSettings,
    resolveColorMode,
    getThemePreset,
    getAccentPreset,
    resolveThemeTokens,
    resolveTerminalTheme,
    detectSystemDark,
    applyThemeToDocument,
  };
});
