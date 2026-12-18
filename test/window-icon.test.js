const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path").win32;
const { windowIcon, registerWindowIcons, repairStartMenuShortcut } = require("../src/window-icon");

const APPDATA = "C:\\Users\\me\\AppData\\Roaming";
const TEMP = "C:\\Users\\me\\AppData\\Local\\Temp";
const LINK = path.join(APPDATA, "Microsoft", "Windows", "Start Menu", "Programs", "CodePet.lnk");
const LAUNCHER = "C:\\Users\\me\\Desktop\\CodePet.exe";

test("portable taskbar icons and relaunch commands use the launcher even without a shortcut", () => {
  const app = new (require("node:events").EventEmitter)();
  app.isPackaged = true;
  const launcher = path.join(APPDATA, "CodePet Portable.exe");
  const icons = [], details = [];
  registerWindowIcons(app, { platform: "win32", env: { PORTABLE_EXECUTABLE_FILE: launcher },
    exists: file => file === launcher || file.endsWith("icon.ico") });
  for (let i = 0; i < 2; i++) app.emit("browser-window-created", {}, {
    setIcon: value => icons.push(value), setAppDetails: value => details.push(value),
  });
  assert.equal(icons.length, 2);
  assert.equal(details.length, 2);
  for (const item of details) {
    assert.equal(item.appId, require("../package.json").build.appId);
    assert.equal(item.appIconPath, launcher);
    assert.equal(item.relaunchCommand, `"${launcher}" --chat`);
  }
});

function fakeShell(link) {
  const writes = [];
  return {
    writes,
    readShortcutLink: () => ({ ...link }),
    writeShortcutLink: (file, operation, options) => { writes.push({ file, operation, options }); return true; },
  };
}

function repair(link, { files = [LINK, LAUNCHER], env = {}, execPath = path.join(TEMP, "ns1.tmp", "app", "CodePet.exe") } = {}) {
  const shell = fakeShell(link);
  const result = repairStartMenuShortcut({
    shell, packaged: true, platform: "win32", tempDir: TEMP, execPath,
    env: { APPDATA, PORTABLE_EXECUTABLE_FILE: LAUNCHER, ...env },
    exists: (file) => files.includes(file),
  });
  return { result, writes: shell.writes };
}

test("a CodePet shortcut left pointing at a deleted portable Temp folder is pointed at the launcher", () => {
  const { result, writes } = repair({ target: path.join(TEMP, "old.tmp", "app", "CodePet.exe"), icon: "", appUserModelId: "electron.app.CodePet" });
  assert.equal(result, "repaired");
  assert.deepEqual(writes, [{ file: LINK, operation: "update", options: {
    target: LAUNCHER, cwd: path.dirname(LAUNCHER), icon: LAUNCHER, iconIndex: 0, appUserModelId: "electron.app.CodePet" } }]);
});

test("an installed CodePet shortcut and other apps' shortcuts are left alone", () => {
  const installed = "C:\\Users\\me\\AppData\\Local\\Programs\\CodePet\\CodePet.exe";
  assert.equal(repair({ target: installed, icon: installed, appUserModelId: "app.codepet.desktop" },
    { files: [LINK, LAUNCHER, installed] }).result, "ok");
  assert.equal(repair({ target: "C:\\gone\\Other.exe", appUserModelId: "com.other.app" }).result, "foreign");
});

test("nothing happens outside packaged Windows builds or without a shortcut", () => {
  assert.equal(repairStartMenuShortcut({ shell: fakeShell({}), packaged: false, platform: "win32" }), "skipped");
  assert.equal(repairStartMenuShortcut({ shell: fakeShell({}), packaged: true, platform: "darwin" }), "skipped");
  assert.equal(repair({}, { files: [] }).result, "missing");
});

test("windows get the multi-size ICO on Windows only", () => {
  const resourcesPath = "C:\\app\\resources";
  assert.equal(windowIcon({ platform: "win32", resourcesPath, exists: (file) => file === path.join(resourcesPath, "icon.ico") }),
    path.join(resourcesPath, "icon.ico"));
  assert.equal(windowIcon({ platform: "darwin", resourcesPath }), undefined);
});
