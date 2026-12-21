const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { createChatFeature } = require("../src/chat/chat-ipc");
const { readChatRenderer } = require("./helpers/chat-renderer");

function source(relativePath) {
  return fs.readFileSync(path.join(__dirname, "..", relativePath), "utf8");
}

test("채팅의 설정, 계정, 한도 버튼이 안전한 preload API에 연결된다", () => {
  const html = source("src/chat.html");
  const preload = source("src/chat-preload.js");
  const renderer = readChatRenderer();
  const mirror = source("src/remote/remote-chat-api.js");

  assert.match(html, /id="btn-settings"[^>]*aria-label="설정 열기"[^>]*title="설정"/);
  assert.match(preload, /openSettings: \(\) => ipcRenderer\.send\("chat:open-settings"\)/);
  assert.match(preload, /openAccountSettings: \(\) => ipcRenderer\.send\("chat:open-settings", "accounts"\)/);
  assert.match(preload, /openUsage: \(\) => ipcRenderer\.send\("chat:open-settings", "usage"\)/);
  assert.match(
    renderer,
    /getElementById\("btn-settings"\)\.addEventListener\("click", \(\) => window\.chatApi\.openSettings\?\.\(\)\)/
  );
  assert.match(mirror, /api\.openSettings = \(\) => localSettings\("general"\)/);
  assert.match(mirror, /api\.openAccountSettings = \(\) => localSettings\("accounts"\)/);
  assert.match(mirror, /api\.openUsage = \(\) => localSettings\("usage"\)/);
});

test("채팅의 설정 IPC는 메인 창의 설정, 계정, 한도 경로만 전달한다", () => {
  const listeners = new Map();
  const opened = [];
  const feature = createChatFeature({
    electron: {
      ipcMain: {
        handle() {},
        on(channel, handler) {
          listeners.set(channel, handler);
        },
      },
      dialog: {},
      BrowserWindow: class {},
      shell: {},
    },
    openSettings: (section) => opened.push(section),
  });

  feature.registerIpcHandlers();
  assert.equal(typeof listeners.get("chat:open-settings"), "function");
  const open = listeners.get("chat:open-settings");
  for (const section of [undefined, "accounts", "usage", "invalid"]) open({}, section);
  assert.deepEqual(opened, [undefined, "accounts", "usage", undefined]);
  assert.match(source("src/main.js"), /openSettings: openSettingsWindow/);
  assert.match(source("src/main.js"), /contents\.send\("chat:open-page", page\)/);
});
