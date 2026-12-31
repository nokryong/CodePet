const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = file => fs.readFileSync(path.join(__dirname, "../src", file), "utf8");

class Element {
  constructor(tag, text = "") {
    this.tagName = tag;
    this.childNodes = [];
    this.dataset = {};
    this.style = {};
    this.listeners = new Map();
    this._text = text;
  }
  get children() { return this.childNodes.filter(child => child.tagName !== "#text"); }
  get lastChild() { return this.childNodes.at(-1); }
  get textContent() { return this._text + this.childNodes.map(child => child.textContent).join(""); }
  set textContent(value) { this._text = String(value); this.childNodes = []; }
  set data(value) { this._text = value; }
  appendData(value) { this._text += value; }
  append(...nodes) {
    for (const node of nodes) {
      if (node.parent) node.remove();
      node.parent = this;
      this.childNodes.push(node);
    }
  }
  remove() {
    if (!this.parent) return;
    this.parent.childNodes = this.parent.childNodes.filter(node => node !== this);
    this.parent = null;
  }
  contains(node) { return Boolean(node) && (node === this || this.childNodes.some(child => child.contains(node))); }
  setAttribute(name, value) { this[name] = value; }
  addEventListener(name, handler) { this.listeners.set(name, handler); }
  querySelector(selector) {
    return walk(this).find(node => selector.startsWith(".")
      ? String(node.className || "").split(" ").includes(selector.slice(1))
      : node.tagName === selector) || null;
  }
}

function walk(node) { return node.childNodes.flatMap(child => [child, ...walk(child)]); }

function fixture() {
  const timers = [];
  const frames = [];
  let selection = null;
  let stick = true;
  let scrolls = 0;
  let highlights = 0;
  const finalMessages = [];
  const listeners = new Map();
  const document = {
    createElement: tag => new Element(tag),
    createTextNode: text => new Element("#text", text),
    addEventListener: (name, fn) => listeners.set(name, fn),
    getSelection: () => selection,
  };
  const context = vm.createContext({
    document, URL, addEventListener() {}, window: {
      chatApi: {},
      chatCodeHighlight: { highlightElement: () => { highlights += 1; } },
    },
    setTimeout: fn => (timers.push(fn), timers.length),
    clearTimeout: () => {},
    requestAnimationFrame: fn => (frames.push(fn), frames.length),
    cancelAnimationFrame: () => {},
    uiText: value => value,
    activeSessionId: "session",
    agentById: id => ({ id, name: id }),
    makeAgentAvatar: () => new Element("div"),
    messageLabelData: new WeakMap(),
    roomState: { run() {}, message() {} },
    renderMessageLabel() {},
    renderMentionDeliveryStatuses() {},
    updateWorkTimes() {},
    recordPeerInvocation() {},
    emptyThreadHome: { hidden: true },
    displayedMessageIds: new Set(),
    liveRuns: new Map(),
    liveFrame: null,
    liveTimer: null,
    messageList: new Element("ul"),
    isNearBottom: () => stick,
    scrollToBottom: () => { scrolls += 1; },
    renderMessage(message) {
      finalMessages.push(message);
      const item = new Element("li");
      context.renderRichText(item, message.text);
      return item;
    },
  });
  Object.assign(context, context.window);
  context.window = context;
  for (const file of ["chat-local-path.js", "chat-web-url.js", "chat-markdown.js"]) {
    vm.runInContext(read(file), context);
  }
  context.chatMarkdown = context.window.chatMarkdown;
  vm.runInContext(read("chat-rich-text.js"), context);
  const messages = read("chat-messages.js");
  vm.runInContext(messages.slice(messages.indexOf("function appendMessage(message)"), messages.indexOf("function renderAllMessages(")), context);
  vm.runInContext(messages.slice(messages.indexOf("function cancelLiveUpdate()")), context);
  vm.runInContext(read("chat-stream.js"), context);
  const run = (kind, extra = {}) => context.handleRunEvent({ sessionId: "session", runId: "run", agentId: "a", kind, ...extra });
  const flush = () => {
    for (const fn of timers.splice(0)) fn();
    for (const fn of frames.splice(0)) fn();
  };
  run("run-start");
  const live = context.liveRuns.get("run");
  return {
    context, run, flush, live,
    delta: text => run("delta", { text }),
    tag: tag => live.textEl.querySelector(tag),
    finalMessages, highlights: () => highlights, scrolls: () => scrolls,
    stick: value => { stick = value; },
    select: node => {
      selection = node ? { isCollapsed: false, anchorNode: node, focusNode: node } : null;
      listeners.get("selectionchange")?.();
    },
  };
}

test("completed Markdown blocks appear during a long response, preserving the stable prefix", () => {
  const ui = fixture();
  const start = "# Heading\n- one\n- two\n\n" + "~~~js\nconst a = 1;\n~~~\n\n";
  ui.delta(start);
  // The original 100 ms / animation-frame throttle is still the only render path.
  assert.equal(ui.tag("h1"), null);
  ui.flush();
  const heading = ui.tag("h1");
  assert.equal(heading.textContent, "Heading");
  assert.equal(ui.tag("ul").children.length, 2);
  assert.equal(ui.tag("code").textContent, "const a = 1;");
  ui.delta("More explanation");
  ui.flush();
  assert.equal(ui.tag("h1"), heading);
  assert.equal(ui.tag("p").textContent, "More explanation");
  assert.equal(ui.context.liveRuns.has("run"), true);
  assert.equal(ui.highlights(), 0);
  ui.run("run-end", { ok: true });
  const text = start + "More explanation";
  ui.context.appendMessage({ id: "final", authorType: "agent", runId: "run", text });
  assert.equal(ui.finalMessages[0].text, text);
  assert.equal(ui.context.liveRuns.has("run"), false);
  assert.equal(ui.context.messageList.children.length, 1);
  assert.equal(ui.highlights(), 1);
  assert.equal(ui.context.messageList.querySelector("code").textContent, "const a = 1;");
});

test("partial inline text, table and fenced code update when later deltas finish their syntax", () => {
  const ui = fixture();
  ui.delta("**bo");
  ui.flush();
  assert.equal(ui.tag("strong"), null);
  assert.equal(ui.tag("p").textContent, "**bo");
  ui.delta("ld**\n\n| A | B |\n");
  ui.flush();
  assert.equal(ui.tag("strong").textContent, "bold");
  assert.equal(ui.tag("table"), null);
  ui.delta("| --- | --- |\n| 1 | 2 |\n\n~~~js\ncon");
  ui.flush();
  assert.equal(ui.tag("table").querySelector("td").textContent, "1");
  assert.equal(ui.tag("code").textContent, "con");
  ui.delta("st x = 2;\n~~~\n\nExplanation");
  ui.flush();
  assert.equal(ui.tag("code").textContent, "const x = 2;");
  assert.equal(walk(ui.live.textEl).find(node => node.tagName === "p" && node.textContent === "Explanation").textContent, "Explanation");
});

test("preview cannot mount widgets, activate links, parse HTML or request code highlighting", () => {
  const ui = fixture();
  ui.delta("<img src=x onerror=alert(1)>\n[local](/tmp/test.txt) [web](https://example.com) [bad](javascript:alert(1))\n\n~~~widget\n<script>throw new Error('must not run')</script>\n~~~");
  ui.flush();
  assert.equal(ui.tag("img"), null);
  assert.equal(ui.tag("script"), null);
  assert.equal(ui.tag("iframe"), null);
  assert.equal(ui.tag("a"), null);
  assert.equal(ui.tag("button"), null);
  assert.match(ui.live.textEl.textContent, /<img src=x onerror=alert\(1\)>/);
  assert.equal(ui.tag("code").textContent, "<script>throw new Error('must not run')</script>");
  assert.equal(ui.highlights(), 0);
  const final = new Element("div");
  ui.context.renderRichText(final, "[web](https://example.com)");
  assert.equal(final.querySelector("a").href, "https://example.com/");
});

test("text selection stays intact, resuming on selectionchange without a new delta", () => {
  const ui = fixture();
  ui.delta("# Heading\n\nshort");
  ui.flush();
  const paragraph = ui.tag("p");
  ui.stick(false);
  ui.select(paragraph);
  const before = ui.scrolls();
  ui.delta(" continuation");
  ui.flush();
  assert.equal(ui.tag("p"), paragraph);
  assert.equal(paragraph.textContent, "short");
  assert.equal(ui.scrolls(), before);
  ui.select(null);
  ui.flush();
  assert.equal(ui.tag("p").textContent, "short continuation");
  assert.equal(ui.scrolls(), before);
  ui.stick(true);
  ui.delta(" end");
  ui.flush();
  assert.equal(ui.scrolls(), before + 1);
});

test("preview remains bounded and becomes literal when clipped; final content stays complete", () => {
  const ui = fixture();
  const text = "~~~widget\n" + "x".repeat(64 * 1024) + "\n~~~\n# Heading\n";
  ui.delta(text);
  ui.flush();
  assert.equal(ui.live.text.length, 60 * 1024 + 2);
  assert.equal(ui.live.textEl.textContent, ui.live.text);
  assert.equal(ui.tag("h1"), null);
  assert.equal(ui.tag("iframe"), null);
  ui.delta("continued");
  ui.flush();
  assert.equal(ui.live.textEl.textContent, ui.live.text);
  const finalText = "# Final\n" + "x".repeat(65 * 1024);
  ui.context.appendMessage({ id: "final", authorType: "agent", runId: "run", text: finalText });
  assert.equal(ui.finalMessages[0].text, finalText);
});

test("unusually long unfinished inline markup stays literal without repeatedly scanning it", () => {
  const ui = fixture();
  const long = "[".repeat(60000);
  ui.delta("# Heading\n\n" + long);
  ui.flush();
  assert.equal(ui.tag("h1").textContent, "Heading");
  assert.equal(ui.tag("p").textContent, long);
  assert.equal(ui.tag("a"), null);
});

test("desktop final renderer retains bold formatting and clicks both CodePet links", () => {
  const ui = fixture();
  const final = new Element("div");
  const url = "https://github.com/nokryong/CodePet";
  ui.context.renderRichText(final, "**[CodePet](" + url + ")**\n\n[CodePet](" + url + ")");
  const anchors = walk(final).filter(node => node.tagName === "a");
  assert.equal(anchors.length, 2);
  const strong = final.querySelector("strong");
  assert.equal(strong.textContent, "CodePet");
  assert.equal(strong.querySelector("a"), anchors[0]);
  assert.deepEqual(anchors.map(node => [node.textContent, node.href]), [["CodePet", url], ["CodePet", url]]);
  const opened = [];
  ui.context.call = value => value;
  ui.context.chatApi.openWebLink = href => opened.push(href);
  for (const anchor of anchors) anchor.listeners.get("click")({ preventDefault() {} });
  assert.deepEqual(opened, [url, url]);
});

test("formatted links and formatted labels use the existing safe web and local click handlers", () => {
  const ui = fixture();
  const final = new Element("div");
  const url = "https://example.com/doc_(v2)?q=one%20two#part";
  ui.context.renderRichText(final, "**_[Doc](" + url + ")_**\n\n~~**[local](C:/tmp/report.txt)**~~\n\n[**Label**](" + url + ")");
  const links = walk(final).filter(node => node.tagName === "a");
  assert.equal(links.length, 3);
  assert.equal(final.querySelector("strong").querySelector("em").querySelector("a"), links[0]);
  assert.equal(links[0].href, url);
  assert.equal(links[0].textContent, "Doc");
  assert.equal(final.querySelector("del").querySelector("strong").querySelector("a"), links[1]);
  assert.equal(links[1].title, "C:/tmp/report.txt".replaceAll("/", String.fromCharCode(92)));
  assert.equal(links[2].querySelector("strong").textContent, "Label");
  const opened = [];
  ui.context.call = value => value;
  ui.context.chatApi.openWebLink = href => opened.push(["web", href]);
  ui.context.chatApi.openLocalLink = path => opened.push(["local", path]);
  for (const link of links) link.listeners.get("click")({ preventDefault() {} });
  assert.deepEqual(opened, [["web", url], ["local", links[1].title], ["web", url]]);
});

test("nested markup cannot turn code, unsafe destinations, escaped syntax or truncated named links into anchors", () => {
  const ui = fixture();
  const tick = String.fromCharCode(96);
  const slash = String.fromCharCode(92);
  const sources = [
    "**" + tick + "[link](https://example.com)" + tick + "**",
    "**[bad](javascript:alert(1))**",
    "~~_[bad](file://server/share/file.png)_~~",
    "**[bad](https://user@example.com/)**",
    "**[bad](ms-settings:display)**",
    "**[bad](data:text/html,hello)**",
    "**" + slash + "[link](https://example.com)**",
    slash + "**[link](https://example.com)**",
    "**[link](https://example.com)" + slash + "**",
    "**[link](https://example.com/**",
    "**[bad](javascript:<https://example.com/>)**",
    "**[bad](data:text/html,<https://example.com/>)**",
    "**<img src=x onerror=alert(1)> <script>alert(2)</script>**",
  ];
  for (const text of sources) {
    const final = new Element("div");
    ui.context.renderRichText(final, text);
    assert.equal(final.querySelector("a"), null, text);
    assert.equal(final.querySelector("img"), null, text);
    assert.equal(final.querySelector("script"), null, text);
  }
  const final = new Element("div");
  ui.context.renderRichText(final, "[**https://label.example**](https://example.com/destination)");
  assert.equal(walk(final).filter(n => n.tagName === "a").length, 1);
  assert.equal(final.querySelector("a").href, "https://example.com/destination");
  assert.equal(final.querySelector("a").querySelector("strong").textContent, "https://label.example");
  const wildcard = new Element("div");
  ui.context.renderRichText(wildcard, "**[link](https://example.com/*)**");
  assert.equal(wildcard.querySelector("strong").querySelector("a").href, "https://example.com/*");
  const code = new Element("div");
  ui.context.renderRichText(code, "**" + tick + "*[example](https://example.com)*" + tick + "**");
  assert.equal(code.querySelector("a"), null);
  assert.equal(code.querySelector("strong").querySelector("code").textContent, "*[example](https://example.com)*");
});

test("partially streamed bold links stay inert until the validated final message", () => {
  const ui = fixture();
  const url = "https://github.com/nokryong/CodePet";
  ui.delta("**[CodePet](https://github.com/");
  ui.flush();
  assert.equal(ui.tag("a"), null);
  ui.delta("nokryong/CodePet)**");
  ui.flush();
  assert.equal(ui.tag("a"), null);
  assert.equal(ui.tag("strong").textContent, "CodePet");
  ui.delta("\n\nMore text");
  ui.flush();
  assert.equal(ui.tag("a"), null);
  const text = "**[CodePet](" + url + ")**\n\nMore text";
  ui.run("run-end", { ok: true });
  ui.context.appendMessage({ id: "final", authorType: "agent", runId: "run", text });
  assert.equal(ui.finalMessages[0].text, text);
  const final = ui.context.messageList.querySelector("strong");
  assert.equal(final.querySelector("a").href, url);
});
