// Every window and remote screen must draw from the shared design tokens in app-theme.css
// (or the token block of its own stylesheet), so theme, accent, dark mode and font size
// settings reach every surface. This test fails when a screen hard-codes colors or font
// sizes, references a CSS variable nothing defines, styles controls inline from JS, or
// falls back to the browser's native confirm/alert/prompt dialogs.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const SRC = path.join(ROOT, "src");
const rel = (file) => path.relative(SRC, file).split(path.sep).join("/");
const read = (file) => fs.readFileSync(path.join(SRC, file), "utf8");

// Intentional fixed colors. Each entry needs a reason; anything else must use tokens.
const COLOR_EXCEPTIONS = [
  { file: "app-theme.css", selector: /\.btn-close:hover/, reason: "Windows caption close button red" },
  { file: "settings.css", selector: /mode-thumb|thumb-|swatch|color-pill/, reason: "light/dark/accent pickers preview each choice's own colors" },
  { file: "settings.css", selector: /remote-qr-wrap/, reason: "QR codes need a white quiet zone to scan" },
  { file: "live.css", selector: /\.orb|\.character/, reason: "Live voice orb artwork" },
  { file: "chat-agent-room.css", selector: /^\.room-stage|^\.room-speech/, reason: "pixel-art room scene drawn to match its canvas sprites" },
  { file: "chat-agent-room.css", selector: /^\.room-controls (?:\[data-character="\w+"\] )?strong::before$/, reason: "each agent's fixed identity color" },
];

const COLOR_LITERAL = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\(/;
// Pure black/white with alpha is a shadow or scrim, not a palette color.
const NEUTRAL_ALPHA = /^(?:rgba?\(\s*(?:0\s*,\s*0\s*,\s*0|255\s*,\s*255\s*,\s*255)\s*,|rgba?\(\s*(?:0 0 0|255 255 255)\s*\/)/;

function stylesheets() {
  const out = [];
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (!/vendor|node_modules/.test(entry.name)) walk(full); }
      else if (entry.name.endsWith(".css")) out.push(rel(full));
    }
  })(SRC);
  return out;
}

// Yields { selector, prop, value, line } for every declaration, skipping comments.
function declarations(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));
  const out = [];
  const stack = [];
  let buffer = "";
  let line = 1;
  let startLine = 1;
  for (const ch of text) {
    if (ch === "{") { stack.push(buffer.trim()); buffer = ""; startLine = line; continue; }
    if (ch === ";" || ch === "}") {
      const decl = buffer.trim();
      const colon = decl.indexOf(":");
      if (colon > 0 && stack.length) {
        out.push({ selector: stack.filter((s) => !s.startsWith("@")).join(" ") || stack.join(" "),
          prop: decl.slice(0, colon).trim(), value: decl.slice(colon + 1).trim(), line: startLine });
      }
      buffer = "";
      startLine = line;
      if (ch === "}") stack.pop();
      continue;
    }
    if (ch === "\n") { line++; if (!buffer.trim()) startLine = line; }
    buffer += ch;
  }
  return out;
}

// Removes var() fallbacks: `var(--x, #fff)` is fine, the token wins.
function withoutFallbacks(value) {
  let result = "";
  let depth = 0;
  for (let i = 0; i < value.length; i++) {
    if (depth === 0 && value.startsWith("var(", i)) {
      let level = 0;
      let j = i;
      for (; j < value.length; j++) {
        if (value[j] === "(") level++;
        else if (value[j] === ")" && --level === 0) break;
      }
      result += value.slice(i, j + 1).replace(/,[\s\S]*\)$/, ")");
      i = j;
      continue;
    }
    result += value[i];
  }
  return result;
}

function colorLiterals(value) {
  const plain = withoutFallbacks(value);
  const hits = [];
  const re = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\([^)]*\)/g;
  for (const match of plain.matchAll(re)) {
    if (!NEUTRAL_ALPHA.test(match[0])) hits.push(match[0]);
  }
  return hits;
}

function cssViolations(file) {
  const found = [];
  const exceptions = COLOR_EXCEPTIONS.filter((entry) => entry.file === file);
  for (const { selector, prop, value, line } of declarations(read(file))) {
    if (prop.startsWith("--")) continue;
    if (prop === "mask-image" || prop === "-webkit-mask-image") continue;
    if (COLOR_LITERAL.test(value)) {
      const hits = colorLiterals(value);
      if (hits.length && !exceptions.some((entry) => entry.selector.test(selector))) {
        found.push(`${file}:${line} ${selector} { ${prop}: ${value} } uses ${hits.join(", ")} instead of a theme token`);
      }
    }
    if (prop === "font-size" && /^-?[0-9.]+px\b/.test(value)) {
      found.push(`${file}:${line} ${selector} { font-size: ${value} } should use --text-xs/sm/lg/xl, --ui-font-size or em`);
    }
  }
  return found;
}

// Variables a page can rely on: its stylesheets plus anything a script sets.
function scriptDefinedVariables() {
  const names = new Set();
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (!/vendor|node_modules/.test(entry.name)) walk(full); }
      else if (/\.(js|html)$/.test(entry.name)) {
        for (const match of fs.readFileSync(full, "utf8").matchAll(/["'`]?(--[a-zA-Z][\w-]*)["'`]?\s*[,:]/g)) names.add(match[1]);
      }
    }
  })(SRC);
  return names;
}

function definedVariables(cssFiles) {
  const names = new Set();
  for (const file of cssFiles) {
    for (const { prop } of declarations(read(file))) if (prop.startsWith("--")) names.add(prop);
  }
  return names;
}

function pages() {
  const list = [];
  for (const file of fs.readdirSync(SRC, { recursive: true })) {
    const html = file.split(path.sep).join("/");
    if (!html.endsWith(".html") || /(?:^|\/)(?:vendor|node_modules)\//.test(html)) continue;
    const dir = path.posix.dirname(html);
    const css = [...read(html).matchAll(/<link[^>]+href="([^"]+\.css)"/g)]
      .map((match) => path.posix.normalize(path.posix.join(dir, match[1].replace(/^\.\//, ""))));
    list.push({ html, css });
  }
  return list;
}

function undefinedVariableViolations() {
  const fromScripts = scriptDefinedVariables();
  const found = [];
  for (const { html, css } of pages()) {
    const defined = definedVariables(css);
    for (const file of css) {
      for (const { selector, prop, value, line } of declarations(read(file))) {
        // A fallback does not make an undefined token acceptable: the fallback is then a hard-coded value.
        for (const match of value.matchAll(/var\(\s*(--[\w-]+)\s*([,)])/g)) {
          if (defined.has(match[1]) || fromScripts.has(match[1])) continue;
          found.push(`${file}:${line} (${html}) ${selector} { ${prop} } uses ${match[1]}, which nothing defines on this page`);
        }
      }
    }
  }
  return found;
}

function rendererScripts() {
  const files = new Set();
  for (const { html } of pages()) {
    const dir = path.posix.dirname(html);
    for (const match of read(html).matchAll(/<script[^>]+src="([^"]+\.js)"/g)) {
      files.add(path.posix.normalize(path.posix.join(dir, match[1].replace(/^\.\//, ""))));
    }
  }
  for (const file of fs.readdirSync(path.join(SRC, "remote-web"))) if (file.endsWith(".js")) files.add(`remote-web/${file}`);
  return [...files].filter((file) => fs.existsSync(path.join(SRC, file)) && file !== "remote-web/mock-server.js");
}

function scriptViolations(file) {
  const found = [];
  read(file).split("\n").forEach((text, index) => {
    const code = text.replace(/\/\/.*$/, "").replace(/\bfunction\s+(?:confirm|alert|prompt)\s*\(/, "");
    if (/(?:^|[^.\w$])(?:(?:window|globalThis|self)\.)?(?:confirm|alert|prompt)\s*\(/.test(code)) {
      found.push(`${file}:${index + 1} uses a native browser dialog; use the app's own dialog`);
    }
    if (/\.style\.(?:color|background\w*|border\w*|font\w*|boxShadow|outline\w*)\s*=|\.style\.cssText\s*=|Object\.assign\([^)]*\.style\s*,/.test(code)) {
      found.push(`${file}:${index + 1} styles an element inline; use a class from the stylesheet`);
    }
  });
  return found;
}

// Picker overlays drawn into third-party pages and live previews of the user's own choice.
const SCRIPT_EXCEPTIONS = [
  { file: "chat/chat-browser-picker.js", line: /style\.cssText = style|Object\.assign\((?:box|label)\.style/, reason: "highlight overlay injected into a web page the app does not style" },
  { file: "settings.js", line: /option\.style\.fontFamily|swatch\.style\.background/, reason: "font and accent previews show the user's selection" },
];

function enforce(name, violations) {
  test(name, () => assert.deepEqual(violations, []));
}

enforce("stylesheets use theme tokens for colors and font sizes", stylesheets().flatMap(cssViolations));
enforce("every CSS variable a page uses is defined for that page", undefinedVariableViolations());
enforce("renderer scripts use app dialogs and stylesheet classes", rendererScripts()
  .flatMap(scriptViolations)
  .filter((entry) => !SCRIPT_EXCEPTIONS.some((ex) => entry.startsWith(ex.file + ":")
    && (!ex.line || ex.line.test(read(ex.file).split("\n")[Number.parseInt(entry.split(":")[1], 10) - 1])))));

test("every app window loads the shared theme", () => {
  for (const html of ["chat.html", "settings.html", "live.html", "usage.html"]) {
    const source = read(html);
    assert.match(source, /href="(?:\.\/)?app-theme\.css"/, `${html} must load app-theme.css`);
    assert.match(source, /src="(?:\.\/)?appearance-settings\.js"/, `${html} must load appearance-settings.js`);
  }
});

test("the guard rejects violations on remote screens as well as desktop", () => {
  const scripts = rendererScripts();
  assert.ok(scripts.includes("remote-web/device-room-view.js"));
  assert.ok(scripts.includes("remote-web/host-tools.js"));
  assert.ok(scripts.includes("chat.js"));
  assert.ok(pages().some(page => page.css.includes("remote-web/styles.css")));
  assert.ok(pages().some(page => page.css.includes("remote-web/device-room.css")));
});
