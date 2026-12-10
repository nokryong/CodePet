const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");
const vm = require("node:vm");
const { createChatFeature } = require("../src/chat/chat-ipc");
const { createDesktopPcDirectory, createDesktopPcView } = require("../src/remote/desktop-pcs");
const { createDesktopRemoteSession } = require("../src/remote/desktop-window");

const home = "codepet-1234abcd.mesh.ts.net";
const office = "codepet-ab123456.mesh.ts.net";

test("desktop PC directory reports changes, keeps offline names and omits private metadata", async t => {
  let online = true;
  let ready = true;
  const calls = [];
  const events = [];
  const directory = createDesktopPcDirectory({
    getRemote: () => ({
      status: () => ({ pcId: "local-id", pcName: "Local", pairing: { code: "private" }, tailnet: { login: "private" } }),
      hasDesktopClient: () => ready,
      async requestDesktop(route, options) {
        calls.push(route);
        assert.ok(options.signal);
        return Response.json(route === "/peers" ? { peers: [
          { host: home, online, token: "private" }, { host: office, online: false }, { host: "example.org", online: true },
        ] } : { pcName: "Home", ignored: "private" });
      },
    }),
    onChange: value => events.push(value),
  });
  t.after(() => directory.close());
  const first = await directory.list();
  assert.deepEqual(first, { self: { pcId: "local-id", pcName: "Local" },
    peers: [{ host: home, online: true, name: "Home" }, { host: office, online: false, name: office }] });
  assert.deepEqual(calls, ["/peers", `/pc/${home}/v1/health`]);
  assert.equal(await directory.list(), first);
  assert.equal(events.length, 1);

  online = false;
  assert.deepEqual((await directory.refresh()).peers[0], { host: home, online: false, name: "Home" });
  assert.equal(events.length, 2);
  ready = false;
  assert.equal((await directory.refresh()).peers.length, 2);
  assert.equal(events.length, 2);
});

test("remote window and embedded view can reuse one persistent session and protocol", async () => {
  const handlers = new Map();
  const session = {
    protocol: { handle: (scheme, fn) => { assert.equal(handlers.has(scheme), false); handlers.set(scheme, fn); } },
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
  };
  const getRemoteSession = createDesktopRemoteSession({ fromPartition: key => {
    assert.equal(key, "persist:codepet-desktop-remote");
    return session;
  } });
  const remote = { status: () => ({ pcName: "Local", enabled: true }), hasDesktopClient: () => false };
  assert.equal(getRemoteSession(remote), session);
  assert.equal(getRemoteSession(remote), session);
  assert.equal(handlers.size, 1);
  const load = handlers.get("codepet-remote");
  const response = await load(new Request("codepet-remote://desktop/local/status"));
  assert.equal((await response.json()).pcName, "Local");
});

test("embedded remote view keeps bounds and host on return, and restores local on a renderer exit", async () => {
  const win = new EventEmitter();
  let focused = 0;
  win.webContents = { getZoomFactor: () => 1.25, focus() { focused++; } };
  win.isDestroyed = () => false;
  win.getContentBounds = () => ({ width: 900, height: 700 });
  let child;
  let currentUrl = "";
  const requests = [];
  const frame = {};
  win.contentView = {
    addChildView: view => { child = view; },
    removeChildView: view => { assert.equal(child, view); child = null; },
  };
  class WebContentsView {
    constructor({ webPreferences }) {
      assert.equal(webPreferences.sandbox, true);
      assert.equal(webPreferences.nodeIntegration, false);
      this.webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler() {},
        mainFrame: frame,
        getURL: () => currentUrl,
        loadURL: url => new Promise((resolve, reject) => requests.push({
          url: new URL(url), reject, resolve: () => { currentUrl = url; resolve(); },
        })),
        isDestroyed: () => Boolean(this.closed),
        close: () => { this.closed = true; },
      });
    }
    setVisible(value) { this.visible = value; }
    setBounds(value) { this.bounds = value; }
  }
  let crashes = 0;
  const view = createDesktopPcView(win, { WebContentsView, getRemoteSession: () => ({}), onCrash: () => { crashes++; } });
  await assert.rejects(view.show({}, "example.org"));
  assert.equal(child, undefined);
  view.setBounds({ x: -50, y: 80, width: 900, height: 1000 });
  const initial = view.show({}, home);
  assert.equal(child.visible, false);
  assert.equal(requests[0].url.searchParams.get("embed"), "1");
  assert.equal(requests[0].url.searchParams.get("pc"), home);
  const switched = view.show({}, office);
  requests[0].reject(new Error("ERR_ABORTED"));
  await initial;
  assert.equal(child.visible, false);
  requests[1].resolve();
  await switched;
  assert.deepEqual(child.bounds, { x: 0, y: 100, width: 900, height: 600 });
  assert.equal(child.visible, true);
  const sender = child.webContents;
  assert.equal(view.ownsVisibleFrame({ sender, senderFrame: frame }), true);
  assert.equal(view.ownsVisibleFrame({ sender, senderFrame: {} }), false);
  assert.equal(view.ownsVisibleFrame({ sender: {}, senderFrame: frame }), false);
  view.showLocal();
  assert.equal(child.visible, false);
  assert.equal(view.ownsVisibleFrame({ sender, senderFrame: frame }), false);
  await view.show({}, office);
  assert.equal(requests.length, 2);
  assert.equal(child.visible, true);
  currentUrl = "codepet-remote://desktop/?embed=1&pc=" + office;
  view.showLocal();
  const restored = view.show({}, office);
  assert.equal(requests[2]?.url.pathname, "/chat/");
  assert.equal(child.visible, false);
  requests[2].resolve();
  await restored;
  assert.equal(child.visible, true);
  const crashed = child;
  crashed.webContents.emit("render-process-gone", {}, { reason: "crashed" });
  assert.equal(crashed.closed, true);
  assert.equal(child, null);
  assert.equal(crashes, 1);
  assert.equal(focused, 1);
  crashed.webContents.emit("render-process-gone");
  assert.equal(crashes, 1);
  const reopened = view.show({}, office);
  assert.equal(requests[3].url.searchParams.get("pc"), office);
  requests[3].resolve();
  await reopened;
  assert.notEqual(child, crashed);
  assert.equal(child.visible, true);
  view.setBounds({ x: Infinity, y: 0, width: 10, height: 10 });
  assert.equal(child.visible, false);
  const closing = child;
  view.close();
  assert.equal(closing.closed, true);
  assert.equal(child, null);
});

test("PC switch IPC permits only the chat main frame and releases the view on close", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-desktop-pcs-"));
  const handlers = new Map();
  const events = [];
  const calls = [];
  let onCrash;
  class BrowserWindow extends EventEmitter {
    constructor() {
      super();
      this.webContents = Object.assign(new EventEmitter(), { mainFrame: {}, send: (...args) => events.push(args) });
    }
    isDestroyed() { return false; }
    setMenuBarVisibility() {}
    loadFile(file) { this.webContents.mainFrame.url = pathToFileURL(file).href; }
  }
  const feature = createChatFeature({
    storeRoot: root,
    electron: { BrowserWindow, ipcMain: { handle: (name, handler) => handlers.set(name, handler), on() {} } },
    createDesktopPcView: (_win, notify) => {
      onCrash = notify;
      return { show: (_remote, host) => calls.push(["show", host]), showLocal: () => calls.push(["local"]),
        setBounds: rect => calls.push(["bounds", rect]), close: () => calls.push(["close"]) };
    },
  });
  t.after(async () => {
    await feature.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  });
  feature.registerIpcHandlers();
  const win = feature.openWindow();
  const frame = { sender: win.webContents, senderFrame: win.webContents.mainFrame };
  const invoke = (name, args, event = frame) => handlers.get(`chat:remote:pcs:${name}`)(event, args);
  assert.equal((await invoke("show", { host: home }, { ...frame, senderFrame: {} })).ok, false);
  assert.equal((await invoke("list", {}, { ...frame, sender: {} })).ok, false);
  const snapshot = await invoke("list");
  assert.deepEqual(Object.keys(snapshot).sort(), ["ok", "peers", "self"]);
  assert.equal(snapshot.ok, true);
  assert.equal(events.some(([name]) => name === "chat:remote:pcs:changed"), true);
  const rect = { x: 0, y: 30, width: 900, height: 700 };
  await invoke("setBounds", rect);
  await invoke("show", { host: home });
  onCrash();
  assert.deepEqual(events.at(-1), ["chat:remote:pcs:changed", { activeHost: null, crashed: true }]);
  await invoke("showLocal");
  win.emit("closed");
  assert.deepEqual(calls, [["bounds", rect], ["show", home], ["local"], ["close"]]);
});

test("preload keeps the floating PC switcher above the native view on narrow windows", async () => {
  const exposures = {};
  const calls = [];
  const electron = {
    contextBridge: { exposeInMainWorld: (key, value) => { exposures[key] = value; } },
    ipcRenderer: { sendSync: () => "ko", invoke: (...args) => calls.push(args) },
  };
  const document = { getElementById: (id) => id === "sidebar-pc-switcher"
    ? { getBoundingClientRect: () => ({ bottom: 78 }) } : null };
  const script = fs.readFileSync(path.join(__dirname, "../src/chat-preload.js"), "utf8");
  vm.runInNewContext(script, { require: () => electron, document });
  await exposures.chatApi.remotePcs.setBounds({ x: 0, y: 38, width: 620, height: 482 });
  await exposures.chatApi.remotePcs.setBounds({ x: 0, y: 92, width: 620, height: 428 });
  assert.equal(JSON.stringify(calls), JSON.stringify([
    ["chat:remote:pcs:setBounds", { x: 0, y: 78, width: 620, height: 442 }],
    ["chat:remote:pcs:setBounds", { x: 0, y: 92, width: 620, height: 428 }],
  ]));
});
