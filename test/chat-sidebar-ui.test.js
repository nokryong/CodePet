const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { readChatRenderer } = require("./helpers/chat-renderer");

const chatHtml = fs.readFileSync(path.join(__dirname, "../src/chat.html"), "utf8");
const chatCss = require("./helpers/chat-css").readChatCss();
const chatJs = readChatRenderer();
const sidebarLayoutLib = require("../src/chat-sidebar-layout");

const sidebarSource = [
  chatJs.slice(chatJs.indexOf("async function call("), chatJs.indexOf("// --- 세션 사이드바 ---")),
  chatJs.slice(chatJs.indexOf("function renderSidebarAttention("), chatJs.indexOf("function applyProjectState(")),
  chatJs.slice(chatJs.indexOf("function applyProjectState("), chatJs.indexOf("function sessionRowState(")),
  chatJs.slice(chatJs.indexOf("function sessionRowState("), chatJs.indexOf("function resetSessionSearchState(")),
  chatJs.slice(chatJs.indexOf("function closePopover("), chatJs.indexOf('popoverBackdrop.addEventListener("click"')),
  chatJs.slice(chatJs.indexOf("function makeField("), chatJs.indexOf("function openAgentPopover(")),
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
  focus() { this.focused = true; }
  select() { this.selected = true; }
  contains(node) { return node === this || this.children.some((child) => child.contains(node)); }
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
  const notices = [];
  const popover = new Element("div");
  popover.hidden = true;
  const popoverBackdrop = new Element("div");
  popoverBackdrop.hidden = true;
  win.innerWidth = 1280;
  win.innerHeight = 900;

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

  const storage = new Map();
  const context = vm.createContext({
    uiText: require("../src/ui-i18n").t,
    AbortController,
    CSS: { escape: (value) => value },
    Set,
    Map,
    Math,
    Boolean,
    localStorage: {
      getItem: (key) => storage.has(key) ? storage.get(key) : null,
      setItem: (key, value) => storage.set(key, String(value)),
    },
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
    sessionMeta: null,
    activeSessionEntry: () => null,
    renderEmptyThread: () => {},
    flashNotice: (message) => notices.push(message),
    popover,
    popoverBackdrop,
    agentPopoverTrigger: null,
    projects: [
      { id: "p1", name: "CodePet", path: "/repo/codepet", collapsed: false },
      { id: "p2", name: "Docs", path: "/repo/docs", collapsed: true },
    ],
    sessions: [
      { id: "s1", title: "첫 번째 스레드", projectId: "p1", updatedAt: 1000 },
      { id: "s2", title: "두 번째 스레드", projectId: "p1", updatedAt: 2000 },
      { id: "s3", title: "독립 채팅", updatedAt: 3000 },
    ],
    formatRelativeTime: () => "방금",
    baseName: (value) => value.split("/").pop(),
    selectSession: (id) => selected.push(id),
    startInlineRename: () => {},
    createThread: () => {},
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
    notices,
    popover,
    popoverBackdrop,
  };
}

function openFolderCreation(ui) {
  ui.sessionListEl.querySelector(".project-action").dispatch("click");
  const add = ui.popover.querySelectorAll("button").find((button) => button.textContent === "폴더 추가");
  assert.ok(add, "project management offers Add folder as text");
  add.dispatch("click");
  return {
    form: ui.popover.querySelector("form"),
    input: ui.popover.querySelector("input"),
    create: ui.popover.querySelectorAll("button").find((button) => button.type === "submit"),
    cancel: ui.popover.querySelectorAll("button").find((button) => button.textContent === "취소"),
  };
}

function withFolders(ui) {
  ui.context.projects[0].folders = [
    { id: 'a', name: 'A', collapsed: false }, { id: 'b', name: 'B', collapsed: true },
  ];
  ui.context.sessions[0].folderId = 'a';
  ui.context.sessions[1].folderId = 'b';
  ui.context.renderSessions();
}
const settleUi = () => new Promise(resolve => setImmediate(resolve));

test("committed folder deletion refreshes the sidebar and closes its menu before an index warning", async () => {
  const warning = "폴더를 삭제했지만 인덱스 저장에 실패했습니다. 앱을 다시 열면 자동으로 복구됩니다.";
  for (const indexWarning of [null, warning]) {
    const ui = createFixture();
    withFolders(ui);
    ui.context.codepetDialog = { confirm: async () => true };
    const calls = [];
    ui.win.chatApi.foldersDelete = async (projectId, folderId) => {
      calls.push([projectId, folderId]);
      return { ok: true,
        projects: ui.context.projects.map(project => project.id === projectId
          ? { ...project, folders: project.folders.filter(folder => folder.id !== folderId) } : project),
        sessions: ui.context.sessions.map(entry => entry.folderId === folderId ? { ...entry, folderId: null } : entry),
        ...(indexWarning ? { indexWarning } : {}) };
    };
    ui.context.flashNotice = message => {
      assert.equal(ui.popover.hidden, true);
      assert.equal(ui.context.sessions.find(entry => entry.id === "s1").folderId, null);
      assert.equal(ui.sessionListEl.querySelector(".folder-name").textContent, "📁 B");
      ui.notices.push(message);
    };
    ui.sessionListEl.querySelector(".project-folder").querySelector(".project-action").dispatch("click");
    const remove = ui.popover.querySelectorAll("button").find(button => button.textContent === "폴더 삭제");
    assert.ok(remove);
    remove.dispatch("click");
    await settleUi();
    assert.deepEqual(calls, [["p1", "a"]]);
    assert.equal(ui.popover.hidden, true);
    assert.equal(ui.popoverBackdrop.hidden, true);
    assert.equal(ui.context.projects[0].folders.length, 1);
    assert.equal(ui.context.sessions.find(entry => entry.id === "s1").folderId, null);
    assert.ok(ui.sessionListEl.querySelectorAll(".session-name").some(node => node.textContent === "첫 번째 스레드"));
    assert.deepEqual(ui.notices, indexWarning ? [warning] : []);
  }
});

test("failed folder catalog deletion keeps its menu and folder visible with an error notice", async () => {
  const ui = createFixture();
  withFolders(ui);
  ui.context.codepetDialog = { confirm: async () => true };
  ui.win.chatApi.foldersDelete = async () => ({ ok: false, error: "fixture catalog write failure" });
  ui.sessionListEl.querySelector(".project-folder").querySelector(".project-action").dispatch("click");
  ui.popover.querySelectorAll("button").find(button => button.textContent === "폴더 삭제").dispatch("click");
  await settleUi();
  assert.equal(ui.popover.hidden, false);
  assert.equal(ui.context.projects[0].folders.length, 2);
  assert.equal(ui.context.sessions.find(entry => entry.id === "s1").folderId, "a");
  assert.deepEqual(ui.notices, ["fixture catalog write failure"]);
});

test('saved collapsed and expanded folders survive rerender and selecting a thread inside a collapsed folder', async () => {
  const ui = createFixture(); withFolders(ui);
  const isCollapsed = () => ui.sessionListEl.querySelectorAll('.folder-toggle').map(el => el.attributes['aria-expanded']);
  assert.deepEqual(isCollapsed(), ['true', 'false']);
  vm.runInContext(chatJs.slice(chatJs.indexOf('function queueSessionNavigation('), chatJs.indexOf('// --- 헤더 ---')), ui.context);
  ui.context.narrowLayout = { matches: false };
  ui.context.sessionSelectionPending = false;
  ui.context.sessionSelectionRequest = 0;
  ui.context.pendingSessionNavigations = 0;
  ui.context.sessionNavigationTail = Promise.resolve();
  ui.context.renderHeader = () => {};
  ui.context.applyFullState = result => { ui.context.activeSessionId = result.activeSessionId; ui.context.applyProjectState(result); };
  ui.context.resetSessionSearchState = () => {};
  ui.win.chatApi.sessionsSelect = async id => ({ activeSessionId: id, projects: structuredClone(ui.context.projects) });
  await ui.context.selectSession('s2');
  ui.context.renderSessions();
  assert.deepEqual(isCollapsed(), ['true', 'false'], 'selected folder B stays collapsed');
});

test('rapid cross-folder and same-folder toggles serialize writes and old selection snapshots cannot undo them', async () => {
  const ui = createFixture(); withFolders(ui);
  const saved = structuredClone(ui.context.projects), writes = [], releases = [];
  ui.win.chatApi.foldersSetCollapsed = (projectId, folderId, collapsed) => {
    writes.push([folderId, collapsed]);
    return new Promise(resolve => releases.push(() => {
      saved[0].folders.find(folder => folder.id === folderId).collapsed = collapsed;
      resolve({ projects: structuredClone(saved) });
    }));
  };
  let resolveSelection;
  const oldSnapshot = structuredClone(saved);
  const oldSelection = ui.context.call(new Promise(resolve => { resolveSelection = resolve; }));
  ui.sessionListEl.querySelectorAll('.folder-toggle')[0].dispatch('click');
  ui.sessionListEl.querySelectorAll('.folder-toggle')[1].dispatch('click');
  ui.sessionListEl.querySelectorAll('.folder-toggle')[0].dispatch('click');
  assert.deepEqual(ui.context.projects[0].folders.map(f => f.collapsed), [false, false]);
  await settleUi(); assert.deepEqual(writes, [['a', true]]);
  releases.shift()(); await settleUi();
  assert.deepEqual(ui.context.projects[0].folders.map(f => f.collapsed), [false, false]);
  releases.shift()(); await settleUi(); releases.shift()(); await settleUi();
  assert.deepEqual(writes, [['a', true], ['b', false], ['a', false]]);
  resolveSelection({ projects: oldSnapshot });
  ui.context.applyProjectState(await oldSelection);
  assert.deepEqual(ui.context.projects[0].folders.map(f => f.collapsed), [false, false]);
  assert.deepEqual(saved[0].folders.map(f => f.collapsed), [false, false]);
});

test('a failed collapse write rolls back to the last confirmed value and the queue continues', async () => {
  const ui = createFixture(); withFolders(ui);
  ui.win.chatApi.foldersSetCollapsed = async () => ({ ok: false, error: 'fixture save failure' });
  ui.sessionListEl.querySelectorAll('.folder-toggle')[0].dispatch('click');
  await settleUi(); assert.equal(ui.context.projects[0].folders[0].collapsed, false);
  assert.deepEqual(ui.notices, ['fixture save failure']);
  ui.win.chatApi.foldersSetCollapsed = async () => ({ projects: [{ ...ui.context.projects[0], folders: [
    { id: 'a', name: 'A', collapsed: true }, { id: 'b', name: 'B', collapsed: true },
  ] }, ui.context.projects[1]] });
  ui.sessionListEl.querySelectorAll('.folder-toggle')[0].dispatch('click');
  await settleUi(); assert.equal(ui.context.projects[0].folders[0].collapsed, true);
});

test('archive openness is restored safely even when localStorage is unavailable', () => {
  const ui = createFixture();
  ui.context.setArchiveOpen('p1:a', true);
  assert.equal(ui.context.archiveOpenGroups().has('p1:a'), true);
  ui.context.localStorage.setItem = () => { throw new Error('blocked'); };
  assert.doesNotThrow(() => ui.context.setArchiveOpen('p1:a', false));
  ui.context.localStorage.getItem = () => { throw new Error('blocked'); };
  assert.equal(ui.context.archiveOpenGroups().size, 0);
});

test('remote PC views offer folder actions on supported hosts and preserve older catalogs', () => {
  const ui = createFixture(); withFolders(ui);
  ui.win.chatApi.pcTarget = { remote: true, unsupported: [] }; ui.context.renderSessions();
  assert.ok(ui.sessionListEl.querySelectorAll('.folder-toggle').some(button => !button.disabled));
  ui.win.chatApi.pcTarget.unsupported = ['foldersCreate']; ui.context.renderSessions();
  assert.ok(ui.sessionListEl.querySelectorAll('.folder-toggle').every(button => button.disabled));
  assert.ok(ui.sessionListEl.querySelectorAll('.session-name').some(node => node.textContent === '두 번째 스레드'));
  assert.equal(ui.context.projects[0].folders[1].collapsed, true, 'remote view preserves the saved collapse state');
  ui.context.projects[0].folders = [];
  ui.context.renderSessions();
  assert.equal(ui.sessionListEl.querySelectorAll('.session-name').length, 3, 'older hosts without a catalog still show all threads');
  assert.ok(ui.sessionListEl.querySelectorAll('.session-more-action').every(button => button.disabled));
  ui.context.openNewFolderMenu(new Element('button'), ui.context.projects[0]);
  assert.equal(ui.popover.hidden, true);
});

test("project management creates folders without a header folder icon or browser prompt", async () => {
  const ui = createFixture();
  const actions = ui.sessionListEl.querySelector(".project-actions");
  assert.deepEqual(actions.children.map((button) => button.textContent), ["+", "⋯"]);
  assert.equal(ui.sessionListEl.querySelector(".project-new-folder"), null);
  const { form, input, create } = openFolderCreation(ui);
  assert.equal(input.focused, true);
  assert.equal(input.required, true);
  assert.equal(input.maxLength, 80);
  const calls = [];
  let finish;
  ui.win.chatApi.foldersCreate = (projectId, name) => {
    calls.push({ projectId, name });
    return new Promise((resolve) => { finish = resolve; });
  };
  input.value = "  작업 기록  ";
  form.dispatch("submit");
  form.dispatch("submit");
  assert.equal(create.disabled, true);
  assert.deepEqual(calls, [{ projectId: "p1", name: "작업 기록" }]);
  finish({ projects: [{ ...ui.context.projects[0], folders: [{ id: "f1", name: "작업 기록" }] }] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ui.popover.hidden, true);
  assert.equal(create.disabled, false);
  assert.equal(ui.sessionListEl.querySelector(".folder-name").textContent, "📁 작업 기록");
});

test("folder creation keeps errors editable, validates whitespace and ignores IME Enter", async () => {
  const ui = createFixture();
  const { form, input, create } = openFolderCreation(ui);
  let calls = 0;
  ui.win.chatApi.foldersCreate = async () => {
    calls += 1;
    return { ok: false, error: "같은 이름의 폴더가 이미 있습니다." };
  };
  input.value = "   ";
  form.dispatch("submit");
  assert.equal(calls, 0);
  assert.equal(ui.notices[0], "폴더 이름을 입력해 주세요.");
  assert.equal(form.dispatch("keydown", { key: "Enter", isComposing: true }).defaultPrevented, true);
  input.value = "중복";
  form.dispatch("submit");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ui.popover.hidden, false);
  assert.equal(input.value, "중복");
  assert.equal(create.disabled, false);
  assert.equal(ui.notices[1], "같은 이름의 폴더가 이미 있습니다.");
  ui.win.chatApi.foldersCreate = async () => { throw new Error("IPC unavailable"); };
  form.dispatch("submit");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ui.notices[2], "IPC unavailable");
  assert.equal(create.disabled, false);
  assert.equal(ui.popover.hidden, false);
});

test("cancel and read-only state prevent folder creation", () => {
  const ui = createFixture();
  let calls = 0;
  ui.win.chatApi.foldersCreate = async () => { calls += 1; };
  const { form, input, cancel } = openFolderCreation(ui);
  cancel.dispatch("click");
  assert.equal(ui.popover.hidden, true);
  assert.equal(calls, 0);
  input.value = "차단";
  ui.context.storeReadOnly = true;
  form.dispatch("submit");
  assert.equal(calls, 0);

  const readOnlyUi = createFixture({ readOnly: true });
  assert.equal(readOnlyUi.sessionListEl.querySelector(".project-action").disabled, true);
  readOnlyUi.context.openProjectMenu(new Element("button"), readOnlyUi.context.projects[0]);
  const add = readOnlyUi.popover.querySelectorAll("button").find((button) => button.textContent === "폴더 추가");
  assert.equal(add.disabled, true);
  add.dispatch("click");
  assert.equal(readOnlyUi.popover.querySelector("strong").textContent, "프로젝트 관리");
});

test("completing folder creation does not close another popover opened while saving", async () => {
  const ui = createFixture();
  const { form, input } = openFolderCreation(ui);
  let finish;
  ui.win.chatApi.foldersCreate = () => new Promise((resolve) => { finish = resolve; });
  input.value = "기록";
  form.dispatch("submit");
  ui.context.openProjectMenu(new Element("button"), ui.context.projects[1]);
  finish({ projects: ui.context.projects });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ui.popover.hidden, false);
  assert.equal(ui.popover.querySelector("strong").textContent, "프로젝트 관리");
});

test("archiving a thread inside a folder keeps it visible in that folder's archive section and unarchiving restores it", async () => {
  const ui = createFixture();
  ui.context.projects = [
    { id: "p1", name: "CodePet", path: "/repo/codepet", collapsed: false, folders: [{ id: "f1", name: "작업", collapsed: false }] },
  ];
  ui.context.sessions = [
    { id: "s1", title: "루트 스레드", projectId: "p1", folderId: null, archived: false, updatedAt: 2000 },
    { id: "s2", title: "폴더 안 스레드", projectId: "p1", folderId: "f1", archived: false, updatedAt: 1000 },
  ];
  ui.context.activeSessionId = "s1";
  ui.win.chatApi.sessionsSetArchived = async (id, archived) => {
    ui.context.sessions = ui.context.sessions.map((entry) => entry.id === id ? { ...entry, archived } : entry);
    return { ok: true, projects: ui.context.projects, sessions: ui.context.sessions };
  };
  ui.context.renderSessions();

  const folder = ui.sessionListEl.querySelector(".project-folder");
  assert.ok(folder);
  const folderItem = folder.querySelector(".session-item");
  assert.equal(folderItem.querySelector(".session-name").textContent, "폴더 안 스레드");
  folderItem.querySelector(".session-more-action").dispatch("click");
  const archiveBtn = ui.popover.querySelectorAll("button").find((btn) => btn.textContent === "보관");
  assert.ok(archiveBtn);
  archiveBtn.dispatch("click");
  await new Promise((resolve) => setImmediate(resolve));

  const updatedFolder = ui.sessionListEl.querySelector(".project-folder");
  const folderArchive = updatedFolder.querySelector(".archive-group");
  assert.ok(folderArchive, "archived folder thread stays inside its folder archive section");
  assert.equal(folderArchive.querySelector(".archive-label").textContent, "보관됨 1");
  assert.equal(folderArchive.querySelector(".archive-threads").hidden, false);
  assert.equal(folderArchive.querySelector(".session-name").textContent, "폴더 안 스레드");
  // Project root should not duplicate the folder-archived thread
  const projectGroup = ui.sessionListEl.querySelector(".project-group");
  assert.equal(projectGroup.querySelectorAll(".archive-group").length, 1);

  // Unarchive restores the thread directly back into the same folder
  folderArchive.querySelector(".session-more-action").dispatch("click");
  const unarchiveBtn = ui.popover.querySelectorAll("button").find((btn) => btn.textContent === "보관 해제");
  assert.ok(unarchiveBtn);
  unarchiveBtn.dispatch("click");
  await new Promise((resolve) => setImmediate(resolve));

  const restoredFolder = ui.sessionListEl.querySelector(".project-folder");
  assert.equal(restoredFolder.querySelector(".archive-group"), null);
  assert.equal(restoredFolder.querySelector(".folder-count").textContent, "1");
  assert.equal(restoredFolder.querySelector(".session-name").textContent, "폴더 안 스레드");
});

test("folder-archived active session opens after restart and deleted folder falls back to project archive", async () => {
  const ui = createFixture();
  ui.context.projects = [
    { id: "p1", name: "CodePet", path: "/repo/codepet", collapsed: false, folders: [{ id: "f1", name: "작업", collapsed: false }] },
  ];
  ui.context.sessions = [
    { id: "s1", title: "활성 보관 스레드", projectId: "p1", folderId: "f1", archived: true, updatedAt: 2000 },
    { id: "s2", title: "삭제된 폴더 보관 스레드", projectId: "p1", folderId: "f-deleted", archived: true, updatedAt: 1500 },
    { id: "s3", title: "독립 보관 스레드", projectId: null, folderId: null, archived: true, updatedAt: 1000 },
  ];
  ui.context.activeSessionId = "s1";
  ui.context.renderSessions();

  // Active archived thread inside a folder opens that folder's archive section without prior localStorage state
  const folder = ui.sessionListEl.querySelector(".project-folder");
  assert.equal(folder.classList.contains("is-active"), true);
  assert.equal(folder.querySelector(".folder-count").textContent, "0");
  const folderArchive = folder.querySelector(".archive-group");
  assert.ok(folderArchive);
  assert.equal(folderArchive.querySelector(".archive-threads").hidden, false);
  assert.equal(folderArchive.querySelector(".session-name").textContent, "활성 보관 스레드");

  // Archived thread whose folder was deleted falls back cleanly to project root archive
  const projectGroup = ui.sessionListEl.querySelector(".project-group");
  const projectArchives = projectGroup.querySelectorAll(".archive-group");
  assert.equal(projectArchives.length, 2);
  const projectRootArchive = projectArchives[1];
  assert.equal(projectRootArchive.querySelector(".archive-label").textContent, "보관됨 1");
  projectRootArchive.querySelector(".archive-head").dispatch("click");
  assert.equal(projectRootArchive.querySelector(".session-name").textContent, "삭제된 폴더 보관 스레드");

  // Standalone archived thread appears in standalone archive section
  const allArchives = ui.sessionListEl.querySelectorAll(".archive-group");
  const standaloneArchive = allArchives[allArchives.length - 1];
  assert.equal(standaloneArchive.querySelector(".archive-label").textContent, "보관됨 1");
  standaloneArchive.querySelector(".archive-head").dispatch("click");
  assert.equal(standaloneArchive.querySelector(".session-name").textContent, "독립 보관 스레드");
});

test("chat.html and chat.css define unified sidebar action SVG icons without braille grip styles", () => {
  assert.match(chatHtml, /<template id="session-pin-icon">/);
  assert.match(chatHtml, /<template id="session-rename-icon">/);
  assert.match(chatHtml, /<template id="session-delete-icon">/);
  assert.doesNotMatch(chatCss, /\.sidebar-grip\b/);
  assert.doesNotMatch(chatJs, /⠿/);
  assert.match(chatCss, /body\.is-sidebar-reordering/);
  assert.match(chatCss, /\.sidebar-drag-preview/);
});

test("collapsed project has one text-free activity dot through the last running thread, including pinned threads", () => {
  const ui = createFixture();
  ui.context.projects = [{ id: "p1", name: "Project", path: "/p1", collapsed: true, folders: [{ id: "f1", name: "Folder" }] }];
  ui.context.sessions = [
    { id: "s1", title: "Pinned", projectId: "p1", status: "running" },
    { id: "s2", title: "Nested", projectId: "p1", folderId: "f1", status: "running" },
    { id: "s3", title: "Other", projectId: null, status: "running" },
  ];
  ui.context.sidebarLayout.pinned = ["s1"];
  const dots = () => {
    ui.context.renderSessions();
    return ui.sessionListEl.querySelectorAll(".project-running-dot");
  };
  assert.equal(dots().length, 1);
  assert.equal(dots()[0].textContent, "");
  ui.context.sessions[1].status = "idle";
  assert.equal(dots().length, 1);
  ui.context.sessions[0].status = "idle";
  assert.equal(dots().length, 0);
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
  assert.equal(actions.length, 4);
  assert.deepEqual(
    actions.map((btn) => btn.title),
    ["대화 고정", "이름 바꾸기", "폴더로 이동 / 보관", "휴지통으로 이동 (30일 후 정리)"]
  );
  assert.deepEqual(
    actions.map((btn) => btn.children[0]?.dataset?.templateId),
    ["session-pin-icon", "session-rename-icon", undefined, "session-delete-icon"]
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
