(function attachAppearanceSettings(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.codepetTheme = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createAppearanceSettings() {
  const COLOR_MODES = Object.freeze(["system", "light", "dark"]);
  const REDUCED_MOTION_MODES = Object.freeze(["system", "on", "off"]);
  const DIFF_DISPLAY_MODES = Object.freeze(["color", "sign"]);
  const SEND_KEY_MODES = Object.freeze(["enter", "ctrl-enter"]);
  const PERMISSION_MODES = Object.freeze(["chat", "workspace-read", "workspace-write"]);
  const WORKSPACE_MODES = Object.freeze(["local", "worktree"]);

  // Open-licensed palettes (MIT / Primer / Catppuccin / Gruvbox / Everforest / Atom One / Nord)
  const THEME_PRESETS = Object.freeze([
    Object.freeze({
      id: "codepet",
      label: "CodePet 기본",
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
        faint: "#9b9b9b",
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
        faint: "#70706b",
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
        faint: "#818b98",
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
        faint: "#6e7681",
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
        muted: "#6c6f85",
        faint: "#8c8fa1",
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
        faint: "#7f849c",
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
        faint: "#928374",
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
        muted: "#a89984",
        faint: "#83786b",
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
        muted: "#829181",
        faint: "#939f91",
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
        muted: "#9da9a0",
        faint: "#859289",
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
        muted: "#696c77",
        faint: "#a0a1a7",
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
        muted: "#848b98",
        faint: "#5c6370",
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
        faint: "#7b88a1",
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
        muted: "#a5b1c2",
        faint: "#7b88a1",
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
    Object.freeze({ id: "default", label: "기본", light: "", dark: "" }),
    Object.freeze({ id: "blue", label: "파란색", light: "#2563eb", dark: "#60a5fa" }),
    Object.freeze({ id: "green", label: "초록색", light: "#15803d", dark: "#4ade80" }),
    Object.freeze({ id: "yellow", label: "노란색", light: "#ca8a04", dark: "#facc15" }),
    Object.freeze({ id: "pink", label: "분홍색", light: "#db2777", dark: "#f472b6" }),
    Object.freeze({ id: "orange", label: "주황색", light: "#ea580c", dark: "#fb923c" }),
    Object.freeze({ id: "purple", label: "보라색", light: "#7c3aed", dark: "#a78bfa" }),
    Object.freeze({ id: "black", label: "검은색", light: "#171717", dark: "#f1f1ef" }),
    Object.freeze({ id: "custom", label: "사용자 지정", light: "", dark: "" }),
  ]);

  const DEFAULT_THEME_SETTINGS = Object.freeze({
    colorMode: "system",
    themePreset: "codepet",
    accentPreset: "default",
    accentColor: "",
    bgColor: "",
    fgColor: "",
    fontFamily: "",
    uiFontSize: 13,
    fontSize: 12,
    codeFontSize: 12,
    reducedMotion: "system",
    contrast: 50,
    fullWidth: false,
    diffDisplay: "color",
    pointerCursor: true,
  });

  const DEFAULT_GENERAL_SETTINGS = Object.freeze({
    closeToTray: true,
    autoUpdate: true,
    notifyOnComplete: true,
    sendKey: "enter",
    defaultPermissionMode: "chat",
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

  function normalizeContrast(value, fallback = 50) {
    const num = Number(value);
    if (!Number.isFinite(num)) return fallback;
    return Math.max(0, Math.min(100, Math.round(num)));
  }

  function normalizeDiffDisplay(value) {
    return DIFF_DISPLAY_MODES.includes(value) ? value : DEFAULT_THEME_SETTINGS.diffDisplay;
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

  function normalizeThemeSettings(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    return {
      colorMode: normalizeColorMode(source.colorMode),
      themePreset: normalizeThemePreset(source.themePreset),
      accentPreset: normalizeAccentPreset(source.accentPreset),
      accentColor: normalizeHexColor(source.accentColor),
      bgColor: normalizeHexColor(source.bgColor),
      fgColor: normalizeHexColor(source.fgColor),
      uiFontSize: normalizeUiFontSize(source.uiFontSize, DEFAULT_THEME_SETTINGS.uiFontSize),
      fontSize: normalizeFontSize(source.fontSize, DEFAULT_THEME_SETTINGS.fontSize),
      codeFontSize: normalizeCodeFontSize(source.codeFontSize, DEFAULT_THEME_SETTINGS.codeFontSize),
      reducedMotion: normalizeReducedMotion(source.reducedMotion),
      contrast: normalizeContrast(source.contrast, DEFAULT_THEME_SETTINGS.contrast),
      fullWidth: source.fullWidth === true,
      diffDisplay: normalizeDiffDisplay(source.diffDisplay),
      pointerCursor: source.pointerCursor !== false,
    };
  }

  function normalizeGeneralSettings(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    return {
      closeToTray: source.closeToTray !== false,
      autoUpdate: source.autoUpdate !== false,
      notifyOnComplete: source.notifyOnComplete !== false,
      sendKey: normalizeSendKey(source.sendKey),
      defaultPermissionMode: normalizePermissionMode(source.defaultPermissionMode),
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
    const isDefaultVisual = theme.themePreset === "codepet"
      && !hasCustomAccent
      && !theme.bgColor
      && !theme.fgColor
      && theme.contrast === 50;

    if (isDefaultVisual) {
      return { resolvedMode, theme, vars: {}, palette: base };
    }

    const tokens = { ...base };
    const fgTarget = theme.fgColor || tokens.ink;
    const bgTarget = theme.bgColor || tokens.page;

    if (theme.bgColor) {
      const darkBg = relativeLuminance(bgTarget) < 0.32;
      const liftTarget = darkBg ? "#ffffff" : "#000000";
      tokens.page = bgTarget;
      tokens.sidebar = darkBg ? mixHex(bgTarget, "#000000", 0.22) : mixHex(bgTarget, liftTarget, 0.03);
      tokens.surface = darkBg ? mixHex(bgTarget, "#ffffff", 0.05) : mixHex(bgTarget, "#ffffff", 0.5);
      tokens.surfaceMuted = darkBg ? mixHex(bgTarget, "#ffffff", 0.025) : mixHex(bgTarget, liftTarget, 0.03);
      tokens.fill = mixHex(bgTarget, fgTarget, darkBg ? 0.09 : 0.06);
      tokens.fillStrong = mixHex(bgTarget, fgTarget, darkBg ? 0.15 : 0.1);
      tokens.codeBg = darkBg ? mixHex(bgTarget, "#000000", 0.14) : mixHex(bgTarget, liftTarget, 0.04);
      tokens.line = mixHex(bgTarget, fgTarget, darkBg ? 0.11 : 0.07);
      tokens.lineStrong = mixHex(bgTarget, fgTarget, darkBg ? 0.18 : 0.13);
    }

    if (theme.fgColor) {
      tokens.ink = fgTarget;
      tokens.inkSoft = mixHex(fgTarget, tokens.page, 0.14);
      tokens.muted = mixHex(fgTarget, tokens.page, 0.42);
      tokens.faint = mixHex(fgTarget, tokens.page, 0.58);
      if (theme.themePreset === "codepet" && !hasCustomAccent) {
        tokens.accent = fgTarget;
        tokens.accentStrong = mixHex(fgTarget, tokens.page, 0.18);
        tokens.accentInk = fgTarget;
        tokens.accentContrast = pickContrastText(fgTarget);
      }
    }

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

    // Adjust subtle contrast (lines, muted/faint text, fills) around midpoint 50
    const delta = (theme.contrast - 50) / 50; // -1 .. +1
    if (delta !== 0) {
      const target = delta > 0 ? tokens.ink : tokens.page;
      const strength = Math.abs(delta);
      tokens.line = mixHex(tokens.line, target, strength * 0.22);
      tokens.lineStrong = mixHex(tokens.lineStrong, target, strength * 0.28);
      tokens.muted = mixHex(tokens.muted, target, strength * 0.25);
      tokens.faint = mixHex(tokens.faint, target, strength * 0.22);
      tokens.fill = mixHex(tokens.fill, target, strength * 0.08);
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
      "--focus": focusColor,
      "--ring": `0 0 0 1px ${tokens.lineStrong}, 0 0 0 4px ${tokens.fill}`,
      "--selection": selectionColor,
      "--scrollbar": scrollbar,
      "--scrollbar-hover": scrollbarHover,
    };

    return { resolvedMode, theme, vars, palette: tokens };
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
      targetEl.dataset.fullWidth = String(theme.fullWidth);
      targetEl.dataset.diffDisplay = theme.diffDisplay;
      targetEl.dataset.pointerCursor = String(theme.pointerCursor);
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
    DIFF_DISPLAY_MODES,
    SEND_KEY_MODES,
    PERMISSION_MODES,
    WORKSPACE_MODES,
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
    normalizeContrast,
    normalizeDiffDisplay,
    normalizeSendKey,
    normalizePermissionMode,
    normalizeWorkspaceMode,
    normalizeThemeSettings,
    normalizeGeneralSettings,
    resolveColorMode,
    getThemePreset,
    getAccentPreset,
    resolveThemeTokens,
    detectSystemDark,
    applyThemeToDocument,
  };
});
