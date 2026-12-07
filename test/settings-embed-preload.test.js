const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");
const { pathToFileURL } = require("node:url");
const { createChatFeature } = require("../src/chat/chat-ipc");

const SRC = path.join(__dirname, "..", "src");

test("채팅 창 안의 설정은 preload 충돌 없이 GitHub 기기 로그인 페이지를 연다", async (t) => {
  const exposed = new Map();
  const handlers = new Map();
  const opened = [];
  class Window extends EventEmitter {
    webContents = { mainFrame: { url: pathToFileURL(path.join(SRC, "chat.html")).href } };
    loadFile() {}
    setMenuBarVisibility() {}
    isDestroyed() { return false; }
  }
  const feature = createChatFeature({ electron: {
    BrowserWindow: Window,
    dialog: {},
    ipcMain: { handle: (name, handler) => handlers.set(name, handler), on() {} },
    shell: { openExternal: async (url) => opened.push(url) },
  } });
  t.after(() => feature.shutdown());
  feature.registerIpcHandlers();
  const sender = feature.openWindow().webContents;
  const event = { sender, senderFrame: sender.mainFrame };
  const electron = {
    contextBridge: {
      exposeInMainWorld(name, api) {
        // Electron과 같이 이미 있는 이름에는 다시 바인딩하지 못합니다.
        if (exposed.has(name)) throw new Error(`Cannot bind an API on top of an existing property: ${name}`);
        exposed.set(name, api);
      },
    },
    ipcRenderer: {
      sendSync: () => "ko", send() {}, invoke: (name) => handlers.get(name)(event), on() {}, removeListener() {},
    },
    webUtils: {},
  };
  const loaded = new Set();
  const load = (file) => {
    if (loaded.has(file)) return;
    loaded.add(file);
    vm.runInNewContext(fs.readFileSync(path.join(SRC, file), "utf8"), {
      require: (id) => {
        if (id === "electron") return electron;
        if (id === "./settings-preload") return load("settings-preload.js");
        return require(id);
      },
      process: { argv: [] },
      __dirname: SRC,
    });
  };
  load("chat-preload.js");
  const chatApi = exposed.get("chatApi");
  assert.match(await chatApi.settingsMarkup(), /class="app-shell"/);
  const login = exposed.get("settingsApi").memorySync.openLogin;
  assert.deepEqual(await login(), { ok: true });
  assert.deepEqual(opened, ["https://github.com/login/device"]);

  const openLogin = handlers.get("chat:memory-sync:openLogin");
  const blocked = await openLogin({ sender, senderFrame: { url: sender.mainFrame.url } });
  assert.equal(blocked.ok, false);
  assert.equal(opened.length, 1);
  // 다시 열어도 실패하지 않아야 합니다.
  await chatApi.settingsMarkup();
});
