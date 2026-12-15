const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  SUPPORTED_LANGS,
  LIGHT_THEME,
  DARK_THEME,
  MAX_HIGHLIGHT_CHARS,
  resolveSyntaxLang,
  createSyntaxHighlighter,
} = require("../src/chat-syntax");
const { renderTokenLines, highlightElement } = require("../src/chat-code-highlight");

function createMockDocument() {
  class Node {
    constructor(tag) {
      this.tagName = tag;
      this.className = "";
      this.children = [];
      this.textContent = "";
      this.isConnected = true;
      this.ownerDocument = doc;
      this._classes = new Set();
      this._styles = new Map();
      this.classList = {
        add: (...names) => {
          for (const name of names) this._classes.add(name);
          this.className = [...this._classes].join(" ");
        },
        contains: (name) => this._classes.has(name),
      };
      this.style = {
        setProperty: (key, value) => this._styles.set(key, value),
        getPropertyValue: (key) => this._styles.get(key) || "",
      };
    }
    append(...nodes) {
      for (const node of nodes) {
        if (node?.isFragment) this.children.push(...node.children);
        else this.children.push(node);
      }
    }
    replaceChildren(...nodes) {
      this.children = [];
      this.append(...nodes);
    }
  }
  const doc = {
    createElement: (tag) => new Node(tag),
    createTextNode: (data) => ({ isText: true, data }),
    createDocumentFragment: () => ({
      isFragment: true,
      children: [],
      append(...nodes) {
        for (const node of nodes) {
          if (node?.isFragment) this.children.push(...node.children);
          else this.children.push(node);
        }
      },
    }),
  };
  return { doc, Node };
}

function flattenText(node) {
  if (!node) return "";
  if (node.isText) return node.data;
  if (node.children?.length) return node.children.map(flattenText).join("");
  return node.textContent || "";
}

function collectByTag(node, tag, acc = []) {
  if (!node) return acc;
  if (node.tagName === tag) acc.push(node);
  for (const child of node.children || []) collectByTag(child, tag, acc);
  return acc;
}

test("resolveSyntaxLang maps aliases, filenames, and extensions while ignoring unknown languages", () => {
  assert.equal(resolveSyntaxLang({ lang: "js" }), "javascript");
  assert.equal(resolveSyntaxLang({ lang: "TSX title='App.tsx'" }), "tsx");
  assert.equal(resolveSyntaxLang({ lang: "bash" }), "shellscript");
  assert.equal(resolveSyntaxLang({ lang: "pwsh" }), "powershell");
  assert.equal(resolveSyntaxLang({ path: "src/chat/chat-room.js" }), "javascript");
  assert.equal(resolveSyntaxLang({ path: "Dockerfile.prod" }), "dockerfile");
  assert.equal(resolveSyntaxLang({ path: "tsconfig.json" }), "jsonc");
  assert.equal(resolveSyntaxLang({ path: ".env.local" }), "ini");
  assert.equal(resolveSyntaxLang({ lang: "plaintext" }), null);
  assert.equal(resolveSyntaxLang({ path: "notes.unknownext" }), null);
});

test("Shiki JS engine highlights code into dual-theme token tuples without HTML strings", async () => {
  const highlighter = createSyntaxHighlighter();
  const sample = 'const greeting = "<script>alert(1)</script>";\n// 주석입니다\nexport function run() { return greeting; }';
  const result = await highlighter.highlight({ code: sample, lang: "js" });
  assert.equal(result.ok, true);
  assert.equal(result.lang, "javascript");
  assert.equal(result.lines.length, 3);
  const reconstructed = result.lines.map((line) => line.map((token) => token[0]).join("")).join("\n");
  assert.equal(reconstructed, sample);
  const styledTokens = result.lines.flat().filter((token) => token.length >= 3 && (token[1] || token[2]));
  assert.ok(styledTokens.length >= 4, "expected highlighted syntax tokens");

  // Cached hit returns identical data and oversized input safely skips highlighting.
  const cached = await highlighter.highlight({ code: sample, lang: "javascript" });
  assert.deepEqual(cached, result);
  const oversized = await highlighter.highlight({ code: "a\n".repeat(MAX_HIGHLIGHT_CHARS), lang: "js" });
  assert.equal(oversized.ok, false);
});

test("all bundled supported languages load with the JS engine and match package.json build.files", async () => {
  const langsDir = path.resolve(__dirname, "../node_modules/@shikijs/langs/dist");
  const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../package.json"), "utf8"));
  const buildFiles = pkg.build.files;

  const langWhitelist = buildFiles.find((entry) => entry.startsWith("node_modules/@shikijs/langs/dist/{"));
  const themeWhitelist = buildFiles.find((entry) => entry.startsWith("node_modules/@shikijs/themes/dist/{"));
  assert.ok(langWhitelist, "package.json build.files must whitelist only needed Shiki languages");
  assert.ok(themeWhitelist, "package.json build.files must whitelist only needed Shiki themes");

  const packagedLangs = new Set(langWhitelist.match(/\{([^}]+)\}/)[1].split(","));
  const packagedThemes = new Set(themeWhitelist.match(/\{([^}]+)\}/)[1].split(","));
  assert.ok(packagedThemes.has(LIGHT_THEME) && packagedThemes.has(DARK_THEME));

  // Verify every supported language and its transitive grammar imports are packaged.
  const required = new Set();
  const queue = [...SUPPORTED_LANGS];
  while (queue.length) {
    const name = queue.shift();
    if (required.has(name)) continue;
    required.add(name);
    const src = fs.readFileSync(path.join(langsDir, `${name}.mjs`), "utf8");
    for (const match of src.matchAll(/from\s+["']\.\/([^"']+)\.mjs["']/g)) {
      if (!required.has(match[1])) queue.push(match[1]);
    }
  }
  for (const name of required) {
    assert.ok(packagedLangs.has(name), `missing grammar in build.files whitelist: ${name}`);
  }

  // Spot-check every supported language actually tokenizes under the pure-JS engine.
  const highlighter = createSyntaxHighlighter();
  for (const lang of SUPPORTED_LANGS) {
    const res = await highlighter.highlight({ code: "x = 1", lang });
    assert.equal(res.ok, true, `failed to highlight language: ${lang}`);
  }
});

test("renderTokenLines builds DOM via textContent only and preserves file-preview-line mark and truncation", async () => {
  const highlighter = createSyntaxHighlighter();
  const code = "const a = 1;\n// <img src=x onerror=alert(1)> 에이전트룸\n\nreturn a;";
  const { lines } = await highlighter.highlight({ code, lang: "javascript" });

  const { doc } = createMockDocument();
  const pre = doc.createElement("pre");
  const { mark } = renderTokenLines(doc, pre, lines, {
    highlightLine: 2,
    truncatedSuffix: "\n\n[미리보기 한도에 도달했습니다.]",
  });

  assert.ok(mark);
  assert.equal(mark.tagName, "mark");
  assert.equal(mark.className, "file-preview-line");
  assert.equal(flattenText(mark), "// <img src=x onerror=alert(1)> 에이전트룸");
  assert.equal(flattenText(pre), `${code}\n\n[미리보기 한도에 도달했습니다.]`);
  // XSS payload stays plain text inside span/text nodes; no <img> element is created.
  assert.equal(collectByTag(pre, "img").length, 0);
  const spans = collectByTag(pre, "span");
  assert.ok(spans.length > 0);
  assert.ok(spans.some((span) => span.style.getPropertyValue("--shiki-light") && span.style.getPropertyValue("--shiki-dark")));

  // Empty highlighted line preserves a single space like revealPreviewLine.
  const emptyMarkResult = renderTokenLines(doc, pre, lines, { highlightLine: 3 });
  assert.equal(flattenText(emptyMarkResult.mark), " ");
});

test("highlightElement ignores stale async completions and preserves plain fallback on failure", async () => {
  const { doc } = createMockDocument();
  const el = doc.createElement("code");
  el.textContent = "const x = 1;";
  let current = true;
  let resolveRequest;
  const pending = highlightElement(el, {
    code: "const x = 1;",
    lang: "js",
    request: () => new Promise((resolve) => { resolveRequest = resolve; }),
    isCurrent: () => current,
  });
  current = false;
  resolveRequest({ ok: true, lines: [[["const", "#D73A49", "#F97583"]]] });
  assert.equal(await pending, false);
  assert.equal(el.children.length, 0);
  assert.equal(el.textContent, "const x = 1;");
});
