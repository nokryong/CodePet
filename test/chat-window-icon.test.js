const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createChatWindow } = require("../src/chat/chat-window");

class WindowStub extends EventEmitter {
  constructor(options) {
    super();
    this.options = options;
    this.webContents = new EventEmitter();
  }
  setMenuBarVisibility() {}
  loadFile(file) { this.file = file; }
}

function openChat(platform, resourcesPath) {
  const win = createChatWindow({ BrowserWindow: WindowStub, platform, resourcesPath });
  assert.equal(path.basename(win.file), "chat.html");
  win.emit("closed");
  return win.options;
}
const sourceIcon = path.resolve(__dirname, "../build/icon.ico");

test("Windows chat window uses the multi-size CodePet ICO shipped in extraResources", (t) => {
  const resources = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-chat-icon-"));
  t.after(() => fs.rmSync(resources, { recursive: true, force: true }));
  const { build } = require("../package.json");
  const extra = build.extraResources.find(({ from }) => from === "build/icon.ico");
  const packagedIcon = path.join(resources, extra.to);
  fs.copyFileSync(sourceIcon, packagedIcon);
  assert.equal(openChat("win32", resources).icon, packagedIcon);
});

test("Windows development chat falls back to the repository icon", () => {
  assert.equal(openChat("win32", null).icon, sourceIcon);
  assert.equal(openChat("win32", __dirname).icon, sourceIcon);
});

test("a missing ICO does not prevent Windows chat from opening", (t) => {
  const exists = fs.existsSync;
  t.mock.method(fs, "existsSync", (candidate) => candidate === sourceIcon ? false : exists(candidate));
  assert.ok(!Object.hasOwn(openChat("win32", null), "icon"));
});

test("other platforms leave the chat window icon to Electron", () => {
  for (const platform of ["linux", "darwin"]) assert.ok(!Object.hasOwn(openChat(platform, null), "icon"));
});
