// Shiki 기반 코드 문법 강조 토큰화 모듈.
// WASM 없는 순수 JS 정규식 엔진(@shikijs/engine-javascript)과 필요한 언어 문법만 지연 로드합니다.
// HTML 문자열이 아닌 압축 토큰 튜플 배열만 반환하므로 렌더러는 textContent/DOM API로만 안전하게 그립니다.
const path = require("node:path");

const LIGHT_THEME = "github-light";
const DARK_THEME = "github-dark";
const DEFAULT_LIGHT_COLOR = "#24292e";
const DEFAULT_DARK_COLOR = "#e1e4e8";

const MAX_HIGHLIGHT_CHARS = 120_000;
const MAX_HIGHLIGHT_LINES = 2500;
const MAX_LINE_LENGTH = 4000;
const MAX_CACHE_ENTRIES = 128;

const STYLE_ITALIC = 1;
const STYLE_BOLD = 2;
const STYLE_UNDERLINE = 4;

const SUPPORTED_LANGS = Object.freeze([
  "javascript",
  "typescript",
  "jsx",
  "tsx",
  "json",
  "jsonc",
  "html",
  "css",
  "markdown",
  "shellscript",
  "powershell",
  "python",
  "csharp",
  "go",
  "rust",
  "java",
  "kotlin",
  "c",
  "yaml",
  "toml",
  "sql",
  "xml",
  "diff",
  "dockerfile",
  "ini",
]);

const SUPPORTED_SET = new Set(SUPPORTED_LANGS);

const LANG_ALIASES = Object.freeze({
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  node: "javascript",
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  json5: "jsonc",
  htm: "html",
  md: "markdown",
  mdx: "markdown",
  sh: "shellscript",
  bash: "shellscript",
  zsh: "shellscript",
  shell: "shellscript",
  console: "shellscript",
  ps1: "powershell",
  psm1: "powershell",
  psd1: "powershell",
  pwsh: "powershell",
  py: "python",
  pyw: "python",
  cs: "csharp",
  "c#": "csharp",
  dotnet: "csharp",
  golang: "go",
  rs: "rust",
  kt: "kotlin",
  kts: "kotlin",
  h: "c",
  yml: "yaml",
  svg: "xml",
  plist: "xml",
  csproj: "xml",
  xaml: "xml",
  patch: "diff",
  docker: "dockerfile",
  cfg: "ini",
  conf: "ini",
  properties: "ini",
  env: "ini",
});

const FILENAME_LANGS = Object.freeze({
  dockerfile: "dockerfile",
  "tsconfig.json": "jsonc",
  "jsconfig.json": "jsonc",
  ".env": "ini",
  ".editorconfig": "ini",
  ".npmrc": "ini",
});

function normalizeLangToken(value) {
  const token = String(value || "").trim().toLowerCase().split(/[\s,{]/)[0];
  if (!token) return null;
  if (SUPPORTED_SET.has(token)) return token;
  return LANG_ALIASES[token] || null;
}

function resolveSyntaxLang({ lang = "", path: filePath = "" } = {}) {
  const explicit = normalizeLangToken(lang);
  if (explicit) return explicit;
  const rawPath = String(filePath || "").trim();
  if (!rawPath) return null;
  const base = path.basename(rawPath).toLowerCase();
  if (FILENAME_LANGS[base]) return FILENAME_LANGS[base];
  if (base.startsWith("dockerfile.")) return "dockerfile";
  if (base.startsWith(".env.")) return "ini";
  const ext = path.extname(base).slice(1);
  return ext ? normalizeLangToken(ext) : null;
}

function isWithinLimits(code) {
  if (typeof code !== "string" || !code || code.length > MAX_HIGHLIGHT_CHARS) return false;
  let lines = 1;
  let lineLength = 0;
  for (let i = 0; i < code.length; i += 1) {
    if (code.charCodeAt(i) === 10) {
      lines += 1;
      if (lines > MAX_HIGHLIGHT_LINES) return false;
      lineLength = 0;
    } else {
      lineLength += 1;
      if (lineLength > MAX_LINE_LENGTH) return false;
    }
  }
  return true;
}

function extractStyleMask(style) {
  if (!style || typeof style !== "object") return 0;
  let mask = 0;
  if (style["font-style"] === "italic" || style["--shiki-dark-font-style"] === "italic") mask |= STYLE_ITALIC;
  if (style["font-weight"] === "bold" || style["--shiki-dark-font-weight"] === "bold") mask |= STYLE_BOLD;
  if (String(style["text-decoration"] || "").includes("underline")) mask |= STYLE_UNDERLINE;
  return mask;
}

function compactTokenLines(tokenLines) {
  return tokenLines.map((line) => {
    const out = [];
    for (const token of line) {
      const content = typeof token?.content === "string" ? token.content : "";
      if (!content) continue;
      const style = token.htmlStyle && typeof token.htmlStyle === "object" ? token.htmlStyle : null;
      const rawLight = typeof style?.color === "string" ? style.color : "";
      const rawDark = typeof style?.["--shiki-dark"] === "string" ? style["--shiki-dark"] : "";
      const mask = extractStyleMask(style);
      const isDefaultLight = !rawLight || rawLight.toLowerCase() === DEFAULT_LIGHT_COLOR;
      const isDefaultDark = !rawDark || rawDark.toLowerCase() === DEFAULT_DARK_COLOR;
      if (isDefaultLight && isDefaultDark && !mask) {
        const prev = out[out.length - 1];
        if (prev && prev.length === 1) prev[0] += content;
        else out.push([content]);
      } else {
        const light = isDefaultLight ? "" : rawLight;
        const dark = isDefaultDark ? "" : rawDark;
        out.push(mask ? [content, light, dark, mask] : [content, light, dark]);
      }
    }
    return out;
  });
}

function createSyntaxHighlighter() {
  let highlighterPromise = null;
  const loadedLangs = new Set();
  const loadingLangs = new Map();
  const cache = new Map();

  async function ensureHighlighter() {
    if (!highlighterPromise) {
      highlighterPromise = (async () => {
        const [{ createHighlighterCore }, { createJavaScriptRegexEngine }, lightMod, darkMod] = await Promise.all([
          import("@shikijs/core"),
          import("@shikijs/engine-javascript"),
          import(`@shikijs/themes/${LIGHT_THEME}`),
          import(`@shikijs/themes/${DARK_THEME}`),
        ]);
        return createHighlighterCore({
          themes: [lightMod.default || lightMod, darkMod.default || darkMod],
          langs: [],
          engine: createJavaScriptRegexEngine({ forgiving: true }),
        });
      })().catch((error) => {
        highlighterPromise = null;
        throw error;
      });
    }
    return highlighterPromise;
  }

  async function ensureLang(highlighter, lang) {
    if (loadedLangs.has(lang)) return;
    let pending = loadingLangs.get(lang);
    if (!pending) {
      pending = (async () => {
        const mod = await import(`@shikijs/langs/${lang}`);
        await highlighter.loadLanguage(mod.default || mod);
        loadedLangs.add(lang);
      })().finally(() => {
        loadingLangs.delete(lang);
      });
      loadingLangs.set(lang, pending);
    }
    await pending;
  }

  function cacheGet(key) {
    if (!cache.has(key)) return null;
    const value = cache.get(key);
    cache.delete(key);
    cache.set(key, value);
    return value;
  }

  function cacheSet(key, value) {
    if (cache.has(key)) cache.delete(key);
    cache.set(key, value);
    if (cache.size > MAX_CACHE_ENTRIES) {
      cache.delete(cache.keys().next().value);
    }
  }

  async function highlight({ code, lang = "", path: filePath = "" } = {}) {
    const resolved = resolveSyntaxLang({ lang, path: filePath });
    if (!resolved || !isWithinLimits(code)) {
      return { ok: false, lang: resolved || null };
    }
    const cacheKey = `${resolved}\0${code}`;
    const cached = cacheGet(cacheKey);
    if (cached) return { ok: true, lang: resolved, lines: cached };

    const highlighter = await ensureHighlighter();
    await ensureLang(highlighter, resolved);
    const result = highlighter.codeToTokens(code, {
      lang: resolved,
      themes: { light: LIGHT_THEME, dark: DARK_THEME },
    });
    const lines = compactTokenLines(result.tokens);
    cacheSet(cacheKey, lines);
    return { ok: true, lang: resolved, lines };
  }

  return { highlight, resolveSyntaxLang };
}

const defaultHighlighter = createSyntaxHighlighter();

module.exports = {
  SUPPORTED_LANGS,
  LIGHT_THEME,
  DARK_THEME,
  MAX_HIGHLIGHT_CHARS,
  MAX_HIGHLIGHT_LINES,
  MAX_LINE_LENGTH,
  STYLE_ITALIC,
  STYLE_BOLD,
  STYLE_UNDERLINE,
  resolveSyntaxLang,
  isWithinLimits,
  compactTokenLines,
  createSyntaxHighlighter,
  highlightCode: (input) => defaultHighlighter.highlight(input),
};
