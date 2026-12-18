const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

// Exercise the actual handlers without touching the user's startup entries.
const source = fs.readFileSync(require.resolve("../src/main.js"), "utf8");
const handlers = source.slice(source.indexOf("function getLoginItemOptions("), source.indexOf("function buildPetSelectionSubmenu("));
const portable = "C:\\Apps and Tools\\CodePet.exe";
function fixture({ enabled = false, registered = true, ignoreWrite = false, platform = "win32", other = [] } = {}) {
  const writes = [], errors = [];
  const context = {
    process: { platform, env: { PORTABLE_EXECUTABLE_FILE: portable }, execPath: "C:\\Temp\\app\\CodePet.exe" },
    app: {
      isPackaged: true,
      getLoginItemSettings(options) {
        assert.equal(options.path, portable);
        if (platform === "darwin") return { openAtLogin: registered };
        const mine = { name: "electron.app.CodePet", scope: "user", path: portable, args: [], enabled };
        const launchItems = [...(registered ? [mine] : []), ...other];
        return { openAtLogin: registered, executableWillLaunchAtLogin: launchItems.some(i => i.enabled), launchItems };
      },
      setLoginItemSettings(options) {
        writes.push(options);
        if (ignoreWrite) return;
        registered = options.openAtLogin;
        enabled = options.enabled;
      },
    },
    uiText: text => text, dialog: { showErrorBox: (...args) => errors.push(args) }, refreshTrayMenu() {},
  };
  vm.runInNewContext(handlers, context);
  return { context, writes, errors };
}

test("Windows Startup Apps can disable a registered portable launcher", () => {
  const { context, writes } = fixture();
  assert.equal(context.isAutoLaunchEnabled(), false);
  assert.equal(writes.length, 0);
  context.toggleAutoLaunch();
  assert.equal(writes[0].openAtLogin, true);
  assert.equal(writes[0].enabled, true);
  assert.equal(writes[0].path, portable);
  assert.equal(context.isAutoLaunchEnabled(), true);
  context.toggleAutoLaunch();
  assert.equal(context.isAutoLaunchEnabled(), false);
});

test("a machine entry or a different command line cannot mask a disabled user entry", () => {
  const other = [{ scope: "machine", args: [], enabled: true }, { scope: "user", args: ["--chat"], enabled: true }];
  assert.equal(fixture({ other }).context.isAutoLaunchEnabled(), false);
  assert.equal(fixture({ other, registered: false }).context.isAutoLaunchEnabled(), false);
  assert.equal(fixture({ other, enabled: true }).context.isAutoLaunchEnabled(), true);
});

test("Windows saves are checked, including policies that silently ignore a change", () => {
  const { context, writes, errors } = fixture({ registered: false, ignoreWrite: true });
  context.toggleAutoLaunch();
  assert.equal(writes.length, 1);
  assert.equal(errors.length, 1);
  assert.equal(context.isAutoLaunchEnabled(), false);
  assert.equal(fixture({ enabled: true, ignoreWrite: true }).context.setAutoLaunchEnabled(false), false);
});

test("macOS continues to use openAtLogin without Windows approval data", () => {
  const { context, writes } = fixture({ platform: "darwin" });
  assert.equal(context.isAutoLaunchEnabled(), true);
  context.toggleAutoLaunch();
  assert.equal(writes[0].openAtLogin, false);
  assert.equal(Object.hasOwn(writes[0], "enabled"), false);
});

test("settings show the Windows block and remove the hint after a successful save", () => {
  const renderer = fs.readFileSync(require.resolve("../src/settings.js"), "utf8");
  const control = renderer.slice(renderer.indexOf("function syncAutoStartControl("), renderer.indexOf("function syncBatchControls("));
  const input = {}, hint = {};
  const state = { autoStart: false, autoStartBlocked: true };
  const context = { state, uiText: text => text, $: id => ({ "#autostart": input, "#autostart-hint": hint })[id] };
  vm.runInNewContext(control, context);
  context.syncAutoStartControl();
  assert.equal(input.checked, false);
  assert.match(hint.textContent, /Windows/);
  Object.assign(state, { autoStart: true, autoStartBlocked: false });
  context.syncAutoStartControl();
  assert.equal(input.checked, true);
  assert.doesNotMatch(hint.textContent, /Windows/);
});
