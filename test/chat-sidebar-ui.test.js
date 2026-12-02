const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const chatHtml = fs.readFileSync(path.join(__dirname, "../src/chat.html"), "utf8");
const chatCss = fs.readFileSync(path.join(__dirname, "../src/chat.css"), "utf8");
const chatJs = fs.readFileSync(path.join(__dirname, "../src/chat.js"), "utf8");
const sidebarLayoutLib = require("../src/chat-sidebar-layout");

const sidebarSource = [
  chatJs.slice(chatJs.indexOf("function renderSessions("), chatJs.indexOf("function applyProjectState(")),
  chatJs.slice(chatJs.indexOf("function makeSessionItem("), chatJs.indexOf("function resetSessionSearchState(")),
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
    this.textContent = "";
    this.parent = null;
    this.isConnected = true;
    this.scrollTop = 0;
    this.rect = { left: 0, top: 0, right: 220, bottom: 40, width: 220, height: 40 };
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
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  removeAttribute(name) {
    delete this.attributes[name];
    if (name === "data-sidebar-drop") delete this.dataset.sidebarDrop;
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
      if (s === "[data-sidebar-drop-id]") return Boolean(this.dataset.sidebarDropId);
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
  let pointTarget = null;
  let selectionCleared = 0;

  win.chatApi = {
    updateSidebar: async (action) => {
      calls.push({ ...action });
      return {
        sidebarLayout: sidebarLayoutLib.updateLayout(context.sidebarLayout, action, context.sessions, context.projects),
      };
    },
  };
  win.getSelection = () => ({ removeAllRanges: () => { selectionCleared += 1; } });

  const templates = {
    "session-pin-icon": makeTemplate("session-pin-icon"),
    "session-rename-icon": makeTemplate("session-rename-icon"),
    "session-delete-icon": makeTemplate("session-delete-icon"),
  };

  const deferredTimers = [];
  const context = vm.createContext({
    AbortController,
    Set,
    Map,
    Math,
    Boolean,
    setTimeout: (fn) => { deferredTimers.push(fn); return deferredTimers.length; },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    window: win,
    document: {
      body,
      createElement: (tag) => new Element(tag),
      createDocumentFragment: () => new Element("#fragment"),
      getElementById: (id) => templates[id] || null,
      elementFromPoint: () => pointTarget,
    },
    sessionListEl,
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
    setPointTarget: (el) => { pointTarget = el; },
    getSelectionCleared: () => selectionCleared,
    flushTimers: () => { while (deferredTimers.length) deferredTimers.shift()(); },
  };
}

test("chat.html and chat.css define unified sidebar action SVG icons without braille grip styles", () => {
  assert.match(chatHtml, /<template id="session-pin-icon">/);
  assert.match(chatHtml, /<template id="session-rename-icon">/);
  assert.match(chatHtml, /<template id="session-delete-icon">/);
  assert.doesNotMatch(chatCss, /\.sidebar-grip\b/);
  assert.doesNotMatch(chatJs, /⠿/);
  assert.match(chatCss, /body\.is-sidebar-reordering/);
  assert.match(chatCss, /\[data-sidebar-drop="before"\]::after/);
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

  // Short click (< 5px) must not activate drag or replace the DOM row
  const main = firstItem.querySelector(".session-select");
  firstItem.dispatch("pointerdown", { button: 0, pointerId: 1, clientX: 20, clientY: 20, target: main });
  ui.win.dispatch("pointermove", { pointerId: 1, buttons: 1, clientX: 22, clientY: 22 });
  assert.equal(ui.body.classList.contains("is-sidebar-reordering"), false);
  ui.win.dispatch("pointerup", { button: 0, pointerId: 1, clientX: 22, clientY: 22 });
  assert.equal(ui.calls.length, 0);
  assert.equal(ui.sessionListEl.querySelectorAll(".session-item")[0], firstItem);

  // Pointerdown on an action button must not start drag
  const pinBtn = firstItem.querySelector(".session-pin-action");
  firstItem.dispatch("pointerdown", { button: 0, pointerId: 2, clientX: 200, clientY: 10, target: pinBtn });
  assert.equal(ui.context.sidebarDrag, null);

  // Real drag (>= 5px) activates reordering, sets drop marker, and dispatches updateSidebar on drop
  ui.setPointTarget(secondItem);
  firstItem.dispatch("pointerdown", { button: 0, pointerId: 3, clientX: 20, clientY: 20, target: main });
  ui.win.dispatch("pointermove", { pointerId: 3, buttons: 1, clientX: 20, clientY: 92 });
  assert.equal(ui.body.classList.contains("is-sidebar-reordering"), true);
  assert.equal(firstItem.classList.contains("is-sidebar-dragging"), true);
  assert.equal(secondItem.dataset.sidebarDrop, "after");
  assert.equal(ui.getSelectionCleared(), 1);

  // Background render during active drag is deferred
  ui.context.renderSessions();
  assert.equal(ui.context.sidebarRenderPending, true);

  ui.win.dispatch("pointerup", { button: 0, pointerId: 3, clientX: 20, clientY: 92 });
  assert.equal(ui.body.classList.contains("is-sidebar-reordering"), false);
  assert.equal(firstItem.classList.contains("is-sidebar-dragging"), false);
  assert.equal(secondItem.dataset.sidebarDrop, undefined);
  const trailingClick = ui.win.dispatch("click", { target: main });
  assert.equal(trailingClick.defaultPrevented, true);
  assert.equal(trailingClick.propagationStopped, true);
  ui.flushTimers();
  await Promise.resolve();
  assert.deepEqual(ui.calls, [{ type: "threads", id: "s1", targetId: "s2", before: false }]);
});

test("project headers reorder by dragging the row while ignoring toggle and action buttons", async () => {
  const ui = createFixture();
  const [firstHead, secondHead] = ui.sessionListEl.querySelectorAll(".project-head");
  secondHead.rect = { left: 0, top: 80, right: 220, bottom: 110, width: 220, height: 30 };

  // Toggle and action buttons should not start a drag
  firstHead.dispatch("pointerdown", { button: 0, pointerId: 10, clientX: 10, clientY: 10, target: firstHead.querySelector(".project-toggle") });
  assert.equal(ui.context.sidebarDrag, null);
  firstHead.dispatch("pointerdown", { button: 0, pointerId: 11, clientX: 200, clientY: 10, target: firstHead.querySelector(".project-action") });
  assert.equal(ui.context.sidebarDrag, null);

  // Dragging from the project name reorders projects
  ui.setPointTarget(secondHead);
  firstHead.dispatch("pointerdown", { button: 0, pointerId: 12, clientX: 40, clientY: 15, target: firstHead.querySelector(".project-name") });
  ui.win.dispatch("pointermove", { pointerId: 12, buttons: 1, clientX: 40, clientY: 85 });
  assert.equal(ui.body.classList.contains("is-sidebar-reordering"), true);
  assert.equal(secondHead.dataset.sidebarDrop, "before");
  ui.win.dispatch("pointerup", { button: 0, pointerId: 12, clientX: 40, clientY: 85 });
  ui.flushTimers();
  await Promise.resolve();
  assert.deepEqual(ui.calls, [{ type: "projects", id: "p1", targetId: "p2", before: true }]);
});

test("Escape cancels an active sidebar drag and read-only mode disables drag attributes", () => {
  const ui = createFixture();
  const [firstItem, secondItem] = ui.sessionListEl.querySelectorAll(".session-item");
  secondItem.rect = { left: 0, top: 60, right: 220, bottom: 100, width: 220, height: 40 };
  ui.setPointTarget(secondItem);

  firstItem.dispatch("pointerdown", { button: 0, pointerId: 5, clientX: 20, clientY: 20, target: firstItem.querySelector(".session-select") });
  ui.win.dispatch("pointermove", { pointerId: 5, buttons: 1, clientX: 20, clientY: 70 });
  assert.equal(ui.body.classList.contains("is-sidebar-reordering"), true);

  const keyEvent = ui.win.dispatch("keydown", { key: "Escape" });
  assert.equal(keyEvent.defaultPrevented, true);
  assert.equal(ui.body.classList.contains("is-sidebar-reordering"), false);
  assert.equal(ui.calls.length, 0);

  const readOnlyUi = createFixture({ readOnly: true });
  const roItem = readOnlyUi.sessionListEl.querySelector(".session-item");
  assert.equal(roItem.dataset.sidebarOrderId, undefined);
  assert.equal(roItem.dataset.sidebarDropId, undefined);
});
