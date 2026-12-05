const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const chatHtml = fs.readFileSync(path.join(__dirname, "../src/chat.html"), "utf8");
const chatCss = require("./helpers/chat-css").readChatCss();
const chatJs = fs.readFileSync(path.join(__dirname, "../src/chat.js"), "utf8");
const sidebarLayoutLib = require("../src/chat-sidebar-layout");

const sidebarSource = [
  chatJs.slice(chatJs.indexOf("function renderSidebarAttention("), chatJs.indexOf("function applyProjectState(")),
  chatJs.slice(chatJs.indexOf("function sessionRowState("), chatJs.indexOf("function resetSessionSearchState(")),
].join("\n");

class ClassList {
  constructor() {
    this.set = new Set();
  }
  add(...names) { names.forEach((n) => this.set.add(n)); }
  remove(...names) { names.forEach((n) => this.set.delete(n)); }
  toggle(name, force) {
    if (force === undefined) {
      if (this.set.has(name)) { this.set.delete(name); return false; }
      this.set.add(name); return true;
    }
    if (force) this.set.add(name);
    else this.set.delete(name);
    return Boolean(force);
  }
  contains(name) { return this.set.has(name); }
}

class Element {
  constructor(tag) {
    this.tagName = tag.toLowerCase();
    this.children = [];
    this.dataset = {};
    this.attributes = {};
    this.classList = new ClassList();
    this.listeners = [];
    this.className = "";
    this._textContent = "";
    this.parent = null;
    this.isConnected = true;
    this._scrollTop = 0;
    this.rect = { left: 0, top: 0, right: 220, bottom: 40, width: 220, height: 40 };
    const style = new Map();
    this.style = {
      setProperty: (name, value) => style.set(name, value),
      getPropertyValue: (name) => style.get(name),
      removeProperty: (name) => style.delete(name),
    };
  }
  get scrollTop() { return this._scrollTop; }
  set scrollTop(value) { this._scrollTop = Math.max(0, Number(value) || 0); }
  get textContent() { return this._textContent; }
  set textContent(value) {
    this._textContent = String(value);
    this.children = [];
  }
  append(...nodes) {
    for (const node of nodes) {
      if (node && node.tagName === "#fragment") {
        this.append(...node.children);
        continue;
      }
      node.parent = this;
      this.children.push(node);
    }
  }
  replaceChildren(...nodes) {
    this.children = [];
    this.append(...nodes);
  }
  cloneNode(deep) {
    const clone = new Element(this.tagName);
    clone.className = this.className;
    clone.dataset = { ...this.dataset };
    if (deep) clone.append(...this.children.map((child) => child.cloneNode(true)));
    return clone;
  }
  remove() {
    this.parent.children = this.parent.children.filter((node) => node !== this);
    this.parent = null;
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  removeAttribute(name) {
    delete this.attributes[name];
  }
  addEventListener(type, fn, options = {}) {
    const entry = { type, fn, capture: Boolean(options?.capture), once: Boolean(options?.once) };
    this.listeners.push(entry);
    if (options?.signal) {
      options.signal.addEventListener("abort", () => {
        this.listeners = this.listeners.filter((item) => item !== entry);
      });
    }
  }
  removeEventListener(type, fn, options = {}) {
    const capture = Boolean(options?.capture);
    this.listeners = this.listeners.filter((item) => !(item.type === type && item.fn === fn && item.capture === capture));
  }
  dispatch(type, event = {}) {
    const payload = {
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.propagationStopped = true; },
      stopImmediatePropagation() { this.stopPropagation(); },
      target: this,
      ...event,
    };
    for (const entry of [...this.listeners]) {
      if (entry.type !== type) continue;
      if (entry.once) this.listeners = this.listeners.filter((item) => item !== entry);
      entry.fn(payload);
    }
    return payload;
  }
  matchesSelector(selector) {
    return selector.split(",").some((part) => {
      const s = part.trim();
      if (!s) return false;
      const group = s.match(/^\[data-sidebar-order-group="([^"]+)"\]$/);
      if (group) return this.dataset.sidebarOrderGroup === group[1];
      if (s.startsWith(".")) {
        const cls = s.slice(1);
        return this.className.split(/\s+/).includes(cls) || this.classList.contains(cls);
      }
      return this.tagName === s.toLowerCase();
    });
  }
  closest(selector) {
    let cur = this;
    while (cur) {
      if (cur.matchesSelector(selector)) return cur;
      cur = cur.parent;
    }
    return null;
  }
  querySelectorAll(selector) {
    const found = [];
    for (const child of this.children) {
      if (child.matchesSelector(selector)) found.push(child);
      found.push(...child.querySelectorAll(selector));
    }
    return found;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
  getBoundingClientRect() { return this.rect; }
  getAnimations() { return []; }
}

function makeTemplate(id) {
  return {
    content: {
      cloneNode() {
        const svg = new Element("svg");
        svg.className = "ui-icon";
        svg.dataset.templateId = id;
        return svg;
      },
    },
  };
}

function createFixture({ readOnly = false } = {}) {
  const sessionListEl = new Element("ul");
  sessionListEl.rect = { left: 0, top: 0, right: 240, bottom: 400, width: 240, height: 400 };
  const body = new Element("body");
  const win = new Element("window");
  const calls = [];
  const selected = [];

  win.chatApi = {
    updateSidebar: async (action) => {
      calls.push({ ...action });
      return {
        sidebarLayout: sidebarLayoutLib.updateLayout(context.sidebarLayout, action, context.sessions, context.projects),
      };
    },
  };

  const templates = {
    "session-pin-icon": makeTemplate("session-pin-icon"),
    "session-rename-icon": makeTemplate("session-rename-icon"),
    "session-delete-icon": makeTemplate("session-delete-icon"),
  };

  const context = vm.createContext({
    uiText: require("../src/ui-i18n").t,
    AbortController,
    CSS: { escape: (value) => value },
    Set,
    Map,
    Math,
    Boolean,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    window: win,
    document: {
      body,
      hasFocus: () => true,
      documentElement: { dataset: { reducedMotion: "on" } },
      createElement: (tag) => new Element(tag),
      createDocumentFragment: () => new Element("#fragment"),
      getElementById: (id) => templates[id] || null,
    },
    sessionListEl,
    sidebarToggle: new Element("button"),
    appEl: new Element("main"),
    sessionSearchQuery: "",
    sidebarOrdering: sidebarLayoutLib,
    sidebarLayout: sidebarLayoutLib.normalizeLayout(),
    sidebarDrag: null,
    sidebarRenderPending: false,
    storeReadOnly: readOnly,
    activeSessionId: "s1",
    projects: [
      { id: "p1", name: "CodePet", path: "/repo/codepet", collapsed: false },
      { id: "p2", name: "Docs", path: "/repo/docs", collapsed: true },
    ],
    sessions: [
      { id: "s1", title: "첫 번째 스레드", projectId: "p1", updatedAt: 1000 },
      { id: "s2", title: "두 번째 스레드", projectId: "p1", updatedAt: 2000 },
      { id: "s3", title: "독립 채팅", updatedAt: 3000 },
    ],
    call: (promise) => promise,
    formatRelativeTime: () => "방금",
    baseName: (value) => value.split("/").pop(),
    selectSession: (id) => selected.push(id),
    startInlineRename: () => {},
    createThread: () => {},
    openProjectMenu: () => {},
    renderSessionSearchResults: () => {},
  });

  vm.runInContext(sidebarSource, context);
  context.renderSessions();

  return {
    context,
    sessionListEl,
    body,
    win,
    calls,
    selected,
  };
}

test("chat.html and chat.css define unified sidebar action SVG icons without braille grip styles", () => {
  assert.match(chatHtml, /<template id="session-pin-icon">/);
  assert.match(chatHtml, /<template id="session-rename-icon">/);
  assert.match(chatHtml, /<template id="session-delete-icon">/);
  assert.doesNotMatch(chatCss, /\.sidebar-grip\b/);
  assert.doesNotMatch(chatJs, /⠿/);
  assert.match(chatCss, /body\.is-sidebar-reordering/);
  assert.match(chatCss, /\.sidebar-drag-preview/);
});

test("sidebar rows omit braille grips and render unified SVG icons for pin, rename, and delete", () => {
  const ui = createFixture();
  assert.equal(ui.sessionListEl.querySelector(".sidebar-grip"), null);

  const heads = ui.sessionListEl.querySelectorAll(".project-head");
  assert.equal(heads.length, 2);
  assert.deepEqual(
    heads[0].children.map((child) => child.className),
    ["project-toggle", "project-name", "project-actions"]
  );

  const items = ui.sessionListEl.querySelectorAll(".session-item");
  assert.equal(items.length, 3);
  assert.deepEqual(
    items[0].children.map((child) => child.className),
    ["session-select", "session-actions"]
  );

  const actions = items[0].querySelectorAll(".session-action");
  assert.equal(actions.length, 3);
  assert.deepEqual(
    actions.map((btn) => btn.title),
    ["대화 고정", "이름 바꾸기", "휴지통으로 이동 (30일 후 정리)"]
  );
  assert.deepEqual(
    actions.map((btn) => btn.children[0]?.dataset?.templateId),
    ["session-pin-icon", "session-rename-icon", "session-delete-icon"]
  );
});

test("direct row drag reorders items without breaking short clicks or button interactions", async () => {
  const ui = createFixture();
  const [firstItem, secondItem] = ui.sessionListEl.querySelectorAll(".session-item");
  secondItem.rect = { left: 0, top: 60, right: 220, bottom: 100, width: 220, height: 40 };

  // A little vertical movement during a click must keep the original target.
  const main = firstItem.querySelector(".session-select");
  firstItem.dispatch("pointerdown", { button: 0, pointerId: 1, clientX: 20, clientY: 20, target: main });
  ui.win.dispatch("pointermove", { pointerId: 1, buttons: 1, clientX: 22, clientY: 22 });
  assert.equal(ui.body.classList.contains("is-sidebar-reordering"), false);
  ui.win.dispatch("pointerup", { button: 0, pointerId: 1, clientX: 22, clientY: 22 });
  assert.equal(ui.calls.length, 0);
  assert.equal(ui.sessionListEl.querySelectorAll(".session-item")[0], firstItem);
  main.dispatch("click");
  assert.deepEqual(ui.selected, ["s1"]);

  // Pointerdown on an action button must not start drag
  for (const button of firstItem.querySelectorAll(".session-action")) {
    firstItem.dispatch("pointerdown", { button: 0, pointerId: 2, clientX: 200, clientY: 10, target: button });
    assert.equal(ui.context.sidebarDrag, null);
  }

  // The preview follows the pointer and shifts other rows before dropping.
  firstItem.dispatch("pointerdown", { button: 0, pointerId: 3, clientX: 20, clientY: 20, target: main });
  ui.win.dispatch("pointermove", { pointerId: 3, buttons: 1, clientX: 20, clientY: 92 });
  assert.equal(ui.body.classList.contains("is-sidebar-reordering"), true);
  assert.equal(firstItem.classList.contains("is-sidebar-dragging"), true);
  assert.equal(ui.body.querySelector(".sidebar-drag-preview").style.transform, "translate3d(0px, 72px, 0)");
  assert.equal(secondItem.style.getPropertyValue("--sidebar-preview-offset"), "-60px");
  assert.equal(ui.calls.length, 0);

  // Background render during active drag is deferred
  ui.context.renderSessions();
  assert.equal(ui.context.sidebarRenderPending, true);

  ui.win.dispatch("pointerup", { button: 0, pointerId: 3, clientX: 20, clientY: 92 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ui.body.classList.contains("is-sidebar-reordering"), false);
  assert.equal(firstItem.classList.contains("is-sidebar-dragging"), false);
  assert.equal(secondItem.style.getPropertyValue("--sidebar-preview-offset"), undefined);
  const trailingClick = ui.win.dispatch("click", { detail: 1, target: main });
  assert.equal(trailingClick.defaultPrevented, true);
  assert.equal(trailingClick.propagationStopped, true);
  assert.deepEqual(ui.calls, [{ type: "threads", id: "s1", targetId: "s2", before: false }]);
});

test("a row starts dragging only after clear vertical movement", () => {
  const ui = createFixture();
  const row = ui.sessionListEl.querySelector(".session-item");
  const name = row.querySelector(".session-name");
  row.dispatch("pointerdown", { button:0, pointerId:1, clientX:32, clientY:15, target:name });

  ui.win.dispatch("pointermove", { pointerId:1, buttons:1, clientX:35, clientY:26 });
  assert.equal(ui.body.querySelector(".sidebar-drag-preview"), null);
  ui.win.dispatch("pointermove", { pointerId:1, buttons:1, clientX:50, clientY:28 });
  assert.equal(ui.body.querySelector(".sidebar-drag-preview"), null);

  ui.win.dispatch("pointermove", { pointerId:1, buttons:1, clientX:35, clientY:27 });
  assert.ok(ui.body.querySelector(".sidebar-drag-preview"));
  ui.win.dispatch("keydown", { key:"Escape" });
  assert.equal(ui.calls.length, 0);
});

test("project headers reorder by dragging the row while ignoring toggle and action buttons", async () => {
  const ui = createFixture();
  const [firstHead, secondHead] = ui.sessionListEl.querySelectorAll(".project-head");
  firstHead.parent.rect = { left: 0, top: 0, right: 220, bottom: 76, width: 220, height: 76 };
  firstHead.rect = { left: 0, top: 0, right: 220, bottom: 30, width: 220, height: 30 };
  secondHead.parent.rect = { left: 0, top: 80, right: 220, bottom: 110, width: 220, height: 30 };
  secondHead.rect = { left: 0, top: 80, right: 220, bottom: 110, width: 220, height: 30 };

  // Toggle and action buttons should not start a drag
  firstHead.dispatch("pointerdown", { button: 0, pointerId: 10, clientX: 10, clientY: 10, target: firstHead.querySelector(".project-toggle") });
  assert.equal(ui.context.sidebarDrag, null);
  firstHead.dispatch("pointerdown", { button: 0, pointerId: 11, clientX: 200, clientY: 10, target: firstHead.querySelector(".project-action") });
  assert.equal(ui.context.sidebarDrag, null);

  // Dragging from the project name reorders projects
  firstHead.dispatch("pointerdown", { button: 0, pointerId: 12, clientX: 40, clientY: 15, target: firstHead.querySelector(".project-name") });
  ui.win.dispatch("pointermove", { pointerId: 12, buttons: 1, clientX: 40, clientY: 100 });
  assert.equal(ui.body.classList.contains("is-sidebar-reordering"), true);
  assert.equal(secondHead.parent.style.getPropertyValue("--sidebar-preview-offset"), "-80px");
  ui.win.dispatch("pointerup", { button: 0, pointerId: 12, clientX: 40, clientY: 100 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(ui.calls, [{ type: "projects", id: "p1", targetId: "p2", before: false }]);
});

test("expanded project drop threshold follows its header row rather than full group height", async () => {
  const ui = createFixture();
  const [firstHead, secondHead] = ui.sessionListEl.querySelectorAll(".project-head");
  const firstGroup = firstHead.parent;
  const secondGroup = secondHead.parent;

  // Second project is expanded with many threads: header [120..150] (mid 135), group [120..420] (mid 270)
  firstGroup.rect = { left: 0, top: 0, right: 220, bottom: 116, width: 220, height: 116 };
  firstHead.rect = { left: 0, top: 0, right: 220, bottom: 30, width: 220, height: 30 };
  secondGroup.rect = { left: 0, top: 120, right: 220, bottom: 420, width: 220, height: 300 };
  secondHead.rect = { left: 0, top: 120, right: 220, bottom: 150, width: 220, height: 30 };
  ui.sessionListEl.rect = { left: 0, top: 0, right: 240, bottom: 500, width: 240, height: 500 };

  // Upper half of second project's header (y=130 < 135) keeps original order
  firstHead.dispatch("pointerdown", { button: 0, pointerId: 20, clientX: 40, clientY: 15, target: firstHead.querySelector(".project-name") });
  ui.win.dispatch("pointermove", { pointerId: 20, buttons: 1, clientX: 40, clientY: 130 });
  assert.equal(secondGroup.style.getPropertyValue("--sidebar-preview-offset"), "0px");
  assert.equal(ui.context.sidebarDrag.placement, null);

  // Lower half of second project's header (y=144 > 135, well above group mid 270) previews & drops after second project
  ui.win.dispatch("pointermove", { pointerId: 20, buttons: 1, clientX: 40, clientY: 144 });
  assert.equal(secondGroup.style.getPropertyValue("--sidebar-preview-offset"), "-120px");
  assert.equal(firstGroup.style.getPropertyValue("--sidebar-preview-offset"), "304px");
  assert.deepEqual({ ...ui.context.sidebarDrag.placement }, { targetId: "p2", before: false });
  ui.win.dispatch("pointerup", { button: 0, pointerId: 20, clientX: 40, clientY: 144 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(ui.calls, [{ type: "projects", id: "p1", targetId: "p2", before: false }]);

  // Re-rendered order is now [p2, p1]; dragging lower project (p1) up onto p2's header
  const [topHead, bottomHead] = ui.sessionListEl.querySelectorAll(".project-head");
  const topGroup = topHead.parent;
  const bottomGroup = bottomHead.parent;
  topGroup.rect = { left: 0, top: 0, right: 220, bottom: 300, width: 220, height: 300 };
  topHead.rect = { left: 0, top: 0, right: 220, bottom: 30, width: 220, height: 30 };
  bottomGroup.rect = { left: 0, top: 304, right: 220, bottom: 420, width: 220, height: 116 };
  bottomHead.rect = { left: 0, top: 304, right: 220, bottom: 334, width: 220, height: 30 };

  bottomHead.dispatch("pointerdown", { button: 0, pointerId: 21, clientX: 40, clientY: 318, target: bottomHead.querySelector(".project-name") });
  // Lower half of top project's header (y=22 > 15) stays after top project
  ui.win.dispatch("pointermove", { pointerId: 21, buttons: 1, clientX: 40, clientY: 22 });
  assert.equal(topGroup.style.getPropertyValue("--sidebar-preview-offset"), "0px");
  assert.equal(ui.context.sidebarDrag.placement, null);

  // Upper half of top project's header (y=10 < 15) previews & drops before top project
  ui.win.dispatch("pointermove", { pointerId: 21, buttons: 1, clientX: 40, clientY: 10 });
  assert.equal(topGroup.style.getPropertyValue("--sidebar-preview-offset"), "120px");
  assert.equal(bottomGroup.style.getPropertyValue("--sidebar-preview-offset"), "-304px");
  assert.deepEqual({ ...ui.context.sidebarDrag.placement }, { targetId: "p2", before: true });
  ui.win.dispatch("pointerup", { button: 0, pointerId: 21, clientX: 40, clientY: 10 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(ui.calls[1], { type: "projects", id: "p1", targetId: "p2", before: true });
});

test("Escape cancels an active sidebar drag and read-only mode disables drag attributes", () => {
  const ui = createFixture();
  const [firstItem, secondItem] = ui.sessionListEl.querySelectorAll(".session-item");
  secondItem.rect = { left: 0, top: 60, right: 220, bottom: 100, width: 220, height: 40 };

  firstItem.dispatch("pointerdown", { button: 0, pointerId: 5, clientX: 20, clientY: 20, target: firstItem.querySelector(".session-select") });
  ui.win.dispatch("pointermove", { pointerId: 5, buttons: 1, clientX: 20, clientY: 70 });
  assert.equal(ui.body.classList.contains("is-sidebar-reordering"), true);

  const keyEvent = ui.win.dispatch("keydown", { key: "Escape" });
  assert.equal(keyEvent.defaultPrevented, true);
  assert.equal(ui.body.classList.contains("is-sidebar-reordering"), false);
  assert.equal(ui.calls.length, 0);
  assert.equal(ui.body.querySelector(".sidebar-drag-preview"), null);

  const readOnlyUi = createFixture({ readOnly: true });
  const roItem = readOnlyUi.sessionListEl.querySelector(".session-item");
  assert.equal(roItem.dataset.sidebarOrderId, undefined);
  assert.equal(roItem.getAttribute("data-sidebar-drag-zone"), null);
});
