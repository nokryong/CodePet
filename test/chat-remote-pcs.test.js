const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  normalizeRemotePcState,
  formatBounds,
  mountRemotePcSwitcher,
} = require("../src/chat-remote-pcs");

class FakeClassList {
  constructor(el) {
    this.el = el;
    this.set = new Set();
  }
  add(...names) {
    for (const name of names) if (name) this.set.add(name);
    this.el._className = [...this.set].join(" ");
  }
  remove(...names) {
    for (const name of names) this.set.delete(name);
    this.el._className = [...this.set].join(" ");
  }
  toggle(name, force) {
    const next = force === undefined ? !this.set.has(name) : Boolean(force);
    if (next) this.set.add(name);
    else this.set.delete(name);
    this.el._className = [...this.set].join(" ");
    return next;
  }
  contains(name) {
    return this.set.has(name);
  }
  setFromString(value) {
    this.set = new Set(String(value || "").split(/\s+/).filter(Boolean));
  }
}

class FakeElement {
  constructor(tag, ownerDocument) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.children = [];
    this.attributes = new Map();
    this.dataset = {};
    this.listeners = new Map();
    this._className = "";
    this.classList = new FakeClassList(this);
    this.hidden = false;
    this.disabled = false;
    this.tabIndex = 0;
    this.title = "";
    this.focused = false;
    this._rect = { left: 0, top: 74, width: 1200, height: 760 };
  }
  get className() {
    return this._className;
  }
  set className(value) {
    this._className = String(value || "");
    this.classList.setFromString(this._className);
  }
  get textContent() {
    if (this._text !== undefined && this.children.length === 0) return this._text;
    return this.children.map((child) => child.textContent).join("");
  }
  set textContent(value) {
    this.children = [];
    this._text = String(value ?? "");
  }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }
  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }
  append(...nodes) {
    for (const node of nodes) this.children.push(node);
  }
  replaceChildren(...nodes) {
    this.children = [];
    this._text = "";
    this.append(...nodes);
  }
  addEventListener(type, listener) {
    const list = this.listeners.get(type) || [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  removeEventListener(type, listener) {
    const list = this.listeners.get(type) || [];
    this.listeners.set(type, list.filter((fn) => fn !== listener));
  }
  dispatchEvent(type, event = {}) {
    const payload = { type, target: this, preventDefault() {}, ...event };
    for (const listener of this.listeners.get(type) || []) listener(payload);
  }
  focus() {
    this.focused = true;
  }
  getBoundingClientRect() {
    return { ...this._rect };
  }
  querySelector(selector) {
    const cls = selector.startsWith(".") ? selector.slice(1) : null;
    if (!cls) return null;
    for (const child of this.children) {
      if (child.classList?.contains(cls)) return child;
      const nested = child.querySelector?.(selector);
      if (nested) return nested;
    }
    return null;
  }
  querySelectorAll(selector) {
    const cls = selector.startsWith(".") ? selector.slice(1) : null;
    if (!cls) return [];
    const out = [];
    const walk = (el) => {
      for (const child of el.children) {
        if (child.classList?.contains(cls)) out.push(child);
        if (child.children?.length) walk(child);
      }
    };
    walk(this);
    return out;
  }
}

function createDoc() {
  const doc = { createElement: (tag) => new FakeElement(tag, doc) };
  return doc;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test("원격 PC 상태 정규화와 bounds 포맷팅은 중복·잘못된 값을 걸러낸다", () => {
  const state = normalizeRemotePcState({
    ok: true,
    self: { pcId: "pc-1", pcName: "회사 VM" },
    peers: [
      { host: "soon-desktop", name: "집 PC", online: true },
      { host: "soon-desktop", name: "중복", online: false },
      { host: "lab-pc", name: "", online: false },
      { host: "", name: "invalid", online: true },
    ],
  });
  assert.deepEqual(state.self, { pcId: "pc-1", pcName: "회사 VM" });
  assert.deepEqual(state.peers, [
    { host: "soon-desktop", name: "집 PC", online: true },
    { host: "lab-pc", name: "lab-pc", online: false },
  ]);
  assert.deepEqual(formatBounds({ left: 0.4, top: 73.6, width: 1199.7, height: 700.2 }), {
    x: 0,
    y: 74,
    width: 1200,
    height: 700,
  });
  assert.equal(formatBounds({ left: 0, top: 0, width: 0, height: 400 }), null);
});

test("사이드바 PC 전환기는 켜진/꺼진 상태·원격 배지·bounds 갱신·키보드 탐색을 처리한다", async () => {
  const doc = createDoc();
  const switcherEl = doc.createElement("div");
  const listEl = doc.createElement("div");
  const badgeEl = doc.createElement("div");
  const badgeDot = doc.createElement("span");
  badgeDot.className = "pc-status-dot is-online";
  const badgeTextEl = doc.createElement("span");
  badgeEl.append(badgeDot, badgeTextEl);
  const workspaceEl = doc.createElement("div");
  const stageEl = doc.createElement("div");
  const stageLabelEl = doc.createElement("span");

  const shown = [];
  const boundsLog = [];
  let showLocalCount = 0;
  let onChangeHandler = null;
  let resizeCallback = null;
  const winListeners = new Map();

  class FakeResizeObserver {
    constructor(cb) {
      resizeCallback = cb;
    }
    observe() {}
    disconnect() {}
  }

  const win = {
    addEventListener: (type, fn) => winListeners.set(type, fn),
    removeEventListener: (type) => winListeners.delete(type),
  };

  const controller = mountRemotePcSwitcher({
    switcherEl,
    listEl,
    badgeEl,
    badgeTextEl,
    workspaceEl,
    stageEl,
    stageLabelEl,
    win,
    ResizeObserverCtor: FakeResizeObserver,
    api: {
      list: async () => ({
        ok: true,
        self: { pcId: "vm-1", pcName: "회사 VM" },
        peers: [
          { host: "home-pc", name: "집 PC", online: true },
          { host: "old-pc", name: "서브 PC", online: false },
        ],
      }),
      show: async ({ host }) => {
        shown.push(host);
        return { ok: true };
      },
      showLocal: async () => {
        showLocalCount += 1;
        return { ok: true };
      },
      setBounds: async (rect) => {
        boundsLog.push(rect);
        return { ok: true };
      },
      onChange: (handler) => {
        onChangeHandler = handler;
        return () => {};
      },
    },
  });

  await flush();

  assert.equal(switcherEl.hidden, false);
  assert.equal(badgeEl.hidden, true);
  assert.equal(workspaceEl.classList.contains("is-remote-pc"), false);

  const buttons = listEl.querySelectorAll(".pc-switch-btn");
  assert.equal(buttons.length, 3);
  assert.equal(buttons[0].dataset.pcLocal, "true");
  assert.equal(buttons[0].getAttribute("aria-selected"), "true");
  assert.equal(buttons[1].dataset.pcHost, "home-pc");
  assert.equal(buttons[1].disabled, false);
  assert.ok(buttons[1].querySelector(".is-online"));
  assert.equal(buttons[2].dataset.pcHost, "old-pc");
  assert.equal(buttons[2].disabled, true);
  assert.match(buttons[2].textContent, /꺼져 있어요/);

  // 키보드 ArrowRight는 꺼진 PC를 건너뛰고 켜진 PC에 포커스 이동 후 Enter로 전환
  listEl.dispatchEvent("keydown", { key: "ArrowRight", target: buttons[0] });
  assert.equal(buttons[1].focused, true);
  listEl.dispatchEvent("keydown", { key: "Enter", target: buttons[1] });
  await flush();

  assert.deepEqual(shown, ["home-pc"]);
  assert.equal(workspaceEl.classList.contains("is-remote-pc"), true);
  assert.equal(stageEl.hidden, false);
  assert.equal(badgeEl.hidden, false);
  assert.equal(badgeTextEl.textContent, "원격 · 집 PC");
  assert.deepEqual(boundsLog.at(-1), { x: 0, y: 74, width: 1200, height: 760 });

  // 창 크기 변경 시 새 bounds 전송
  stageEl._rect = { left: 0, top: 74, width: 1440, height: 900 };
  resizeCallback();
  assert.deepEqual(boundsLog.at(-1), { x: 0, y: 74, width: 1440, height: 900 });

  // Escape로 이 PC 복귀
  const activeButtons = listEl.querySelectorAll(".pc-switch-btn");
  listEl.dispatchEvent("keydown", { key: "Escape", target: activeButtons[1] });
  await flush();
  assert.equal(showLocalCount, 1);
  assert.equal(workspaceEl.classList.contains("is-remote-pc"), false);
  assert.equal(badgeEl.hidden, true);
  assert.equal(stageEl.hidden, true);

  // onChange로 피어 목록이 비면 전환 줄 숨김
  onChangeHandler({ self: { pcId: "vm-1", pcName: "회사 VM" }, peers: [] });
  assert.equal(switcherEl.hidden, true);

  controller.dispose();
});

test("chat.html·CSS·chat.js·remote-web/styles.css에 PC 전환기와 embed 모드가 연결되어 있다", () => {
  const root = path.join(__dirname, "..");
  const html = fs.readFileSync(path.join(root, "src", "chat.html"), "utf8");
  const sidebarCss = fs.readFileSync(path.join(root, "src", "chat-sidebar.css"), "utf8");
  const responsiveCss = fs.readFileSync(path.join(root, "src", "chat-responsive.css"), "utf8");
  const chatJs = fs.readFileSync(path.join(root, "src", "chat.js"), "utf8");
  const remoteCss = fs.readFileSync(path.join(root, "src", "remote-web", "styles.css"), "utf8");

  assert.match(html, /id="sidebar-pc-switcher"/);
  assert.match(html, /id="pc-remote-badge"/);
  assert.match(html, /id="remote-pc-stage"/);
  assert.match(html, /src="\.\/chat-remote-pcs\.js"/);
  assert.match(sidebarCss, /\.sidebar-pc-switcher\s*\{/);
  assert.match(sidebarCss, /\.app\.is-remote-pc\s*\{/);
  assert.match(responsiveCss, /\.app\.is-remote-pc\.is-narrow\s+\.sidebar[\s\S]*?position:\s*static;[\s\S]*?box-shadow:\s*none;/);
  assert.match(responsiveCss, /\.app\.is-remote-pc:has\(#side-panel:not\(\[hidden\]\)\)\s+\.sidebar[\s\S]*?max-width:\s*none;/);
  assert.match(chatJs, /window\.chatRemotePcs\?\.mountRemotePcSwitcher/);
  assert.match(remoteCss, /body\.remote-embedded\b/);
  assert.match(remoteCss, /\.pc-switcher-bar/);
});
