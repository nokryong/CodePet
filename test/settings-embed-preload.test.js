const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SRC = path.join(__dirname, "..", "src");

test("채팅 창에서 설정을 열 때 preload API 이름이 겹치지 않는다", async () => {
  const exposed = new Map();
  const electron = {
    contextBridge: {
      exposeInMainWorld(name, api) {
        // Electron과 같이 이미 있는 이름에는 다시 바인딩하지 못합니다.
        if (exposed.has(name)) throw new Error(`Cannot bind an API on top of an existing property: ${name}`);
        exposed.set(name, api);
      },
    },
    ipcRenderer: { sendSync: () => "ko", send() {}, invoke: async () => ({}), on() {}, removeListener() {} },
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
  assert.ok(exposed.has("settingsApi"));
  // 다시 열어도 실패하지 않아야 합니다.
  await chatApi.settingsMarkup();
});
