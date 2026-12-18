const test = require("node:test");
const { before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

class FakeElement {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.classes = new Set();
    this.style = {};
    this.hidden = false;
    this.disabled = false;
    this.value = "";
    this.scrollTop = 0;
    this.scrollHeight = 0;
    this.clientHeight = 0;
    const classes = this.classes;
    this.classList = {
      add: (...names) => names.forEach((name) => classes.add(name)),
      remove: (...names) => names.forEach((name) => classes.delete(name)),
      toggle: (name, force) => {
        const next = force === undefined ? !classes.has(name) : Boolean(force);
        if (next) classes.add(name);
        else classes.delete(name);
        return next;
      },
      contains: (name) => classes.has(name),
    };
  }
  get className() { return [...this.classes].join(" "); }
  set className(value) { this.classes.clear(); String(value).split(/\s+/).filter(Boolean).forEach((name) => this.classes.add(name)); }
  get textContent() { return this._text !== undefined && !this.children.length ? this._text : this.children.map((child) => child.textContent).join(""); }
  set textContent(value) { this.children = []; this._text = String(value ?? ""); }
  set innerHTML(_value) { this.children = []; }
  get childElementCount() { return this.children.length; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; this._text = undefined; }
  addEventListener(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(handler);
  }
  dispatch(type, extra = {}) {
    const event = { type, target: this, preventDefault() { this.defaultPrevented = true; }, ...extra };
    for (const handler of this.listeners.get(type) || []) handler(event);
    return event;
  }
  click() { if (!this.disabled) this.dispatch("click"); }
  focus() {}
}

function all(root, predicate, found = []) {
  for (const child of root.children || []) {
    if (predicate(child)) found.push(child);
    all(child, predicate, found);
  }
  return found;
}

const byClass = (root, name) => all(root, (node) => node.classes?.has(name));
const buttonsByText = (root, text) => all(root, (node) => node.tagName === "BUTTON" && node.textContent.includes(text));

// One fake document for the whole file. Each mounted view is closed by its own
// test before this is removed, so no poll timer outlives the tests.
before(() => {
  const listeners = new Map();
  globalThis.document = {
    hidden: false,
    createElement: (tag) => new FakeElement(tag),
    addEventListener: (type, handler) => listeners.set(type, handler),
    removeEventListener: (type) => listeners.delete(type),
    listeners,
  };
});
after(() => {
  delete globalThis.document;
});

function loadView() {
  delete require.cache[require.resolve("../src/remote-web/device-room-view")];
  return require("../src/remote-web/device-room-view");
}

function roomState(overrides = {}) {
  return {
    ok: true,
    joined: true,
    mainId: "home:codex",
    devices: [
      {
        id: "home",
        name: "Home",
        online: true,
        joined: true,
        self: true,
        agents: [
          { id: "home:codex", name: "Codex", mention: "Codex-Home", available: true, enabled: true },
          { id: "home:claude", name: "Claude", mention: "Claude-Home", available: true, enabled: false },
        ],
      },
      {
        id: "vm",
        name: "VM",
        online: false,
        joined: true,
        agents: [{ id: "vm:claude", name: "Claude", mention: "Claude-VM", available: true, enabled: true }],
      },
      { id: "old", name: "Old", online: true, joined: false, unsupported: true, agents: [] },
    ],
    messages: [
      { id: "m1", authorName: "Me", text: "@Claude-VM review", ts: 1, status: "stale", requestId: "r1", detail: "Requested 2 hours ago" },
      { id: "m2", authorName: "Codex", text: "Done", ts: 2, status: "done" },
      { id: "m3", authorName: "Me", text: "@Claude-VM again", ts: 3, status: "queued", requestId: "r2", detail: "Home PC is holding it" },
    ],
    approvals: [{ id: "a1", summary: "Run npm test", detail: "npm test", deviceName: "VM" }],
    ...overrides,
  };
}

function mountWith(t, { platform = "desktop", respond = () => roomState() } = {}) {
  const { mount } = loadView();
  const calls = [];
  const root = new FakeElement("section");
  const view = mount({
    root,
    platform,
    request: async (input) => {
      calls.push(input);
      return respond(input, calls);
    },
  });
  t.after(() => view.close());
  return { root, view, calls };
}

test("normalizeState tolerates missing fields and keeps device-qualified mentions", () => {
  const { normalizeState } = loadView();
  const empty = normalizeState(null);
  assert.deepEqual(empty.devices, []);
  assert.equal(empty.joined, false);
  assert.equal(empty.hasWorkspace, false);
  const state = normalizeState({
    devices: [{ id: "pc", unsupported: "1.8.20", agents: [{ id: "pc:a", name: "A", mention: "@A-PC" }, { name: "no id" }] }, { name: "no id" }],
    messages: [{ id: "m" }, { text: "no id" }],
    workspace: "",
  });
  assert.equal(state.devices.length, 1);
  assert.equal(state.devices[0].unsupported, "1.8.20");
  assert.equal(state.devices[0].agents.length, 1);
  assert.equal(state.devices[0].agents[0].mention, "A-PC");
  assert.equal(state.messages.length, 1);
  assert.equal(state.hasWorkspace, true);
});

test("status labels decide which request actions are offered", () => {
  const { statusInfo } = loadView();
  assert.equal(statusInfo("done"), null);
  assert.equal(statusInfo(undefined), null);
  assert.ok(statusInfo("stale").confirm && statusInfo("stale").cancel);
  assert.ok(statusInfo("queued").cancel && !statusInfo("queued").confirm);
  assert.ok(!statusInfo("unknown").cancel && !statusInfo("unknown").confirm);
  assert.equal(statusInfo("custom-state").label(), "custom-state");
});

test("opening loads state and renders devices, approvals, messages and their reasons", async (t) => {
  const { root, view, calls } = mountWith(t);
  await view.open();
  assert.deepEqual(calls[0], { action: "state" });
  const chips = byClass(root, "device-room-chip");
  assert.equal(chips.length, 3);
  assert.ok(chips[1].classes.has("is-off"), "an offline joined PC is shown as off");
  assert.ok(chips[2].classes.has("is-warn"), "an unsupported PC asks for an update");
  assert.equal(byClass(root, "device-room-approval").length, 1);
  const messages = byClass(root, "device-room-message");
  assert.equal(messages.length, 3);
  assert.ok(messages[0].classes.has("needs-confirm"));
  assert.deepEqual(byClass(root, "device-room-message-detail").map((node) => node.textContent), ["Requested 2 hours ago", "Home PC is holding it"]);
  assert.equal(byClass(messages[1], "device-room-tag").length, 0, "finished replies carry no status tag");
});

test("stale requests are confirmed or cancelled by request id, approvals by id", async (t) => {
  const { root, view, calls } = mountWith(t);
  await view.open();
  buttonsByText(root, "지금 실행")[0].click();
  await new Promise(setImmediate);
  assert.deepEqual(calls.at(-1), { action: "confirm", requestId: "r1" });
  buttonsByText(byClass(root, "device-room-message")[2], "요청 취소")[0].click();
  await new Promise(setImmediate);
  assert.deepEqual(calls.at(-1), { action: "cancel", requestId: "r2" });
  buttonsByText(byClass(root, "device-room-approval")[0], "거부")[0].click();
  await new Promise(setImmediate);
  assert.deepEqual(calls.at(-1), { action: "approve", id: "a1", decision: "deny" });
});

test("desktop only manages its own membership while the phone manages every device", async (t) => {
  const desktop = mountWith(t, { platform: "desktop" });
  await desktop.view.open();
  buttonsByText(desktop.root, "참가자 설정")[0].click();
  const desktopGroups = byClass(desktop.root, "device-room-device");
  assert.equal(buttonsByText(desktopGroups[0], "나가기").length, 1);
  assert.equal(buttonsByText(desktopGroups[1], "나가기").length, 0);
  assert.equal(buttonsByText(desktopGroups[2], "참여시키기").length, 0, "unsupported devices cannot join");

  const phone = mountWith(t, { platform: "mobile" });
  await phone.view.open();
  buttonsByText(phone.root, "참가자 설정")[0].click();
  const phoneGroups = byClass(phone.root, "device-room-device");
  buttonsByText(phoneGroups[1], "나가기")[0].click();
  await new Promise(setImmediate);
  assert.deepEqual(phone.calls.at(-1), { action: "leave", deviceId: "vm" });
});

test("participant settings send the full selection and keep the main inside it", async (t) => {
  const { root, view, calls } = mountWith(t);
  await view.open();
  buttonsByText(root, "참가자 설정")[0].click();
  const checks = all(root, (node) => node.tagName === "INPUT" && node.type === "checkbox");
  const homeCodex = checks[0];
  const homeClaude = checks[1];
  homeClaude.checked = true;
  homeClaude.dispatch("change");
  homeCodex.checked = false;
  homeCodex.dispatch("change");
  buttonsByText(root, "저장")[0].click();
  await new Promise(setImmediate);
  const sent = calls.at(-1);
  assert.equal(sent.action, "configure");
  assert.deepEqual(new Set(sent.agentIds), new Set(["vm:claude", "home:claude"]));
  assert.ok(sent.agentIds.includes(sent.mainId));
});

test("mention chips show short name and device badge, and insert the device-qualified handle", async (t) => {
  const { root, view } = mountWith(t);
  await view.open();
  const chips = byClass(root, "device-room-mention");
  assert.deepEqual(chips.map((chip) => chip.getAttribute("data-mention")), ["Codex-Home", "Claude-VM"]);
  assert.deepEqual(byClass(root, "device-room-mention-name").map((node) => node.textContent), ["Codex", "Claude"]);
  assert.ok(chips[0].classes.has("is-main"));
  assert.ok(chips[1].classes.has("is-offline"));
  const input = byClass(root, "device-room-input")[0];
  chips.find((chip) => chip.getAttribute("data-mention") === "Claude-VM").click();
  assert.equal(input.value, "@Claude-VM ");
});

test("overflow participants collapse into a +N popover and keep the toolbar on one line", async (t) => {
  const manyDevices = [
    {
      id: "home",
      name: "Home",
      online: true,
      joined: true,
      self: true,
      agents: [
        { id: "home:codex", name: "Codex", mention: "Codex-Home", available: true, enabled: true },
        { id: "home:claude", name: "Claude", mention: "Claude-Home", available: true, enabled: true },
        { id: "home:agy", name: "Gemini", mention: "Gemini-Home", available: true, enabled: true },
      ],
    },
    {
      id: "vm",
      name: "VM",
      online: true,
      joined: true,
      agents: [
        { id: "vm:claude", name: "Claude", mention: "Claude-VM", available: true, enabled: true },
        { id: "vm:codex", name: "Codex", mention: "Codex-VM", available: true, enabled: true },
        { id: "vm:agy", name: "Gemini", mention: "Gemini-VM", available: true, enabled: true },
      ],
    },
  ];
  const { root, view } = mountWith(t, { respond: () => roomState({ devices: manyDevices }) });
  await view.open();
  const chips = byClass(root, "device-room-mention");
  assert.equal(chips.length, 4);
  const moreBtn = byClass(root, "device-room-more-btn")[0];
  assert.equal(moreBtn.hidden, false);
  assert.equal(moreBtn.textContent, "+2");
  moreBtn.click();
  const rows = byClass(root, "device-room-more-row");
  assert.equal(rows.length, 2);
  rows[0].click();
  assert.equal(byClass(root, "device-room-input")[0].value, "@Codex-VM ");
});

test("subscribe pushes live updates and streaming replies update in place without waiting for polling", async (t) => {
  let listener = null;
  let unsubscribed = false;
  const { mount } = loadView();
  const root = new FakeElement("section");
  const view = mount({
    root,
    platform: "desktop",
    request: async () => roomState(),
    subscribe: (fn) => {
      listener = fn;
      return () => { unsubscribed = true; };
    },
  });
  t.after(() => view.close());
  await view.open();
  assert.equal(typeof listener, "function");
  listener(roomState({
    messages: [
      { id: "stream-1", authorName: "Claude", agentId: "vm:claude", text: "안녕", ts: 10, status: "running", streaming: true },
    ],
  }));
  let messages = byClass(root, "device-room-message");
  assert.equal(messages.length, 1);
  assert.ok(messages[0].classes.has("is-streaming"));
  const originalRow = messages[0];
  assert.equal(byClass(messages[0], "device-room-message-text")[0].textContent, "안녕");

  listener(roomState({
    messages: [
      { id: "stream-1", authorName: "Claude", agentId: "vm:claude", text: "안녕하세요!", ts: 10, status: "done", streaming: false },
    ],
  }));
  messages = byClass(root, "device-room-message");
  assert.equal(messages.length, 1);
  assert.ok(!messages[0].classes.has("is-streaming"));
  assert.equal(messages[0], originalRow);
  assert.equal(byClass(messages[0], "device-room-message-text")[0].textContent, "안녕하세요!");

  view.close();
  assert.equal(unsubscribed, true);
});

test("desktop header omits the mobile back button while mobile keeps it", async (t) => {
  const { mount } = loadView();
  const desktopRoot = new FakeElement("section");
  const desktopView = mount({ root: desktopRoot, platform: "desktop", request: async () => roomState(), onBack: () => {} });
  t.after(() => desktopView.close());
  assert.equal(byClass(desktopRoot, "device-room-back").length, 0);

  const mobileRoot = new FakeElement("section");
  const mobileView = mount({ root: mobileRoot, platform: "mobile", request: async () => roomState(), onBack: () => {} });
  t.after(() => mobileView.close());
  assert.equal(byClass(mobileRoot, "device-room-back").length, 1);
});

test("a failed send stays in the outbox and resends with the same client id", async (t) => {
  let failSend = true;
  const { root, view, calls } = mountWith(t, {
    respond: (input) => (input.action === "send" && failSend ? { ok: false, error: "No PC reachable" } : roomState()),
  });
  await view.open();
  const input = byClass(root, "device-room-input")[0];
  input.value = "@Codex-Home build";
  byClass(root, "device-room-composer")[0].dispatch("submit");
  await new Promise(setImmediate);
  const firstSend = calls.find((call) => call.action === "send");
  assert.equal(firstSend.text, "@Codex-Home build");
  assert.ok(firstSend.clientId);
  assert.equal(input.value, "");
  assert.equal(byClass(root, "device-room-notice")[0].textContent, "No PC reachable");
  assert.equal(buttonsByText(root, "다시 보내기").length, 1);

  failSend = false;
  buttonsByText(root, "다시 보내기")[0].click();
  await new Promise(setImmediate);
  const sends = calls.filter((call) => call.action === "send");
  assert.equal(sends.length, 2);
  assert.equal(sends[1].clientId, firstSend.clientId);
  assert.equal(buttonsByText(root, "다시 보내기").length, 0);
});

test("the composer stays closed until this device joins and an AI is enabled", async (t) => {
  const { root, view, calls } = mountWith(t, { respond: () => roomState({ joined: false }) });
  await view.open();
  assert.equal(byClass(root, "device-room-input")[0].disabled, true);
  const banner = byClass(root, "device-room-banner")[0];
  assert.equal(banner.hidden, false);
  buttonsByText(banner, "참여하기")[0].click();
  await new Promise(setImmediate);
  assert.deepEqual(calls.at(-1), { action: "join", deviceId: "home" });
});

test("the local workspace row only appears when the response carries one", async (t) => {
  const { root, view, calls } = mountWith(t, { respond: () => roomState({ workspace: "C:\\work" }) });
  await view.open();
  buttonsByText(root, "참가자 설정")[0].click();
  assert.equal(byClass(root, "device-room-workspace-path")[0].textContent, "C:\\work");
  buttonsByText(root, "해제")[0].click();
  await new Promise(setImmediate);
  assert.deepEqual(calls.at(-1), { action: "clearWorkspace" });

  const phone = mountWith(t, { platform: "mobile" });
  await phone.view.open();
  buttonsByText(phone.root, "참가자 설정")[0].click();
  assert.equal(byClass(phone.root, "device-room-workspace").length, 0);
});

test("the room polls every three seconds only while open", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { view, calls } = mountWith(t);
  await view.open();
  const before = calls.length;
  t.mock.timers.tick(3000);
  await new Promise(setImmediate);
  assert.equal(calls.length, before + 1);
  view.close();
  t.mock.timers.tick(9000);
  await new Promise(setImmediate);
  assert.equal(calls.length, before + 1);
});

test("desktop and phone pages load the shared room screen", () => {
  const root = path.join(__dirname, "..", "src");
  const chatHtml = fs.readFileSync(path.join(root, "chat.html"), "utf8");
  assert.match(chatHtml, /src="\.\/remote-web\/device-room-view\.js"/);
  assert.match(chatHtml, /href="\.\/remote-web\/device-room\.css"/);
  assert.match(chatHtml, /id="btn-device-room"/);
  const mobileHtml = fs.readFileSync(path.join(root, "remote-web", "index.html"), "utf8");
  const order = ["device-room-client.js", "device-room-view.js", "app.js"].map((file) => mobileHtml.indexOf(`src="./${file}"`));
  assert.ok(order.every((index) => index > 0));
  assert.ok(order[0] < order[2] && order[1] < order[2], "room scripts load before app.js");
  assert.match(mobileHtml, /href="\.\/device-room\.css"/);
});
