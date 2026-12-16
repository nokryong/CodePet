const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { normalizeFontFamily, normalizeFontSize } = require("../src/appearance-settings");

const { characterNames, isCharacter } = require("../src/chat-artwork");

function settingsHandler(saved, extras = {}) {
  const source = fs.readFileSync(require.resolve("../src/main.js"), "utf8");
  const start = source.indexOf('  ipcMain.handle("settings:save"');
  const end = source.indexOf('  ipcMain.handle("settings:account"', start);
  let handler;
  vm.runInNewContext(source.slice(start, end), {
    ipcMain: { handle(_name, callback) { handler = callback; } },
    readSettings: () => ({ ...saved }), writeSettings: patch => Object.assign(saved, patch),
    getSettingsData: async () => saved,
    isCharacter, ACTIVITY_BUBBLE_MODES: {},
    sendAppearanceToWindows() {}, refreshTrayMenu() {},
    ...extras,
  });
  return handler;
}

test("settings save waits for font discovery only when selecting a different font", async () => {
  let reads = 0;
  const saved = { fontFamily: "Saved Font", fontSize: 14 };
  const handler = settingsHandler(saved, {
    getInstalledFonts: async () => { reads++; return ["New Font"]; },
    normalizeFontFamily, normalizeFontSize,
  });
  await handler(null, { fontFamily: "Saved Font", fontSize: 16 });
  assert.equal(reads, 0);
  assert.equal(saved.fontFamily, "Saved Font");
  assert.equal(saved.fontSize, 16);
  await handler(null, { fontFamily: "New Font" });
  assert.equal(reads, 1);
  assert.equal(saved.fontFamily, "New Font");
  await handler(null, { fontFamily: "Not Installed" });
  assert.equal(reads, 2);
  assert.equal(saved.fontFamily, null);
  await handler(null, { fontFamily: "New Font" });
  await handler(null, { fontFamily: null });
  assert.equal(reads, 3);
  assert.equal(saved.fontFamily, null);
});

test("settings save keeps other CLIs when one busy message mode changes", async () => {
  const { normalizeGeneralSettings } = require("../src/appearance-settings");
  const saved = { busyMessageMode: { codex: "steer", claude: "queue", agy: "steer" } };
  const handler = settingsHandler(saved, { normalizeGeneralSettings });
  await handler(null, { busyMessageMode: { claude: "steer" } });
  assert.deepEqual({ ...saved.busyMessageMode }, { codex: "steer", claude: "steer", agy: "steer" });
  await handler(null, { busyMessageMode: { codex: "queue" } });
  assert.deepEqual({ ...saved.busyMessageMode }, { codex: "queue", claude: "steer", agy: "steer" });
});

test("settings save accepts every built-in character and keeps the last valid choice", async () => {
  const saved = {};
  const handler = settingsHandler(saved);
  for (const localCharacter of Object.keys(characterNames)) {
    assert.equal((await handler(null, { localCharacter })).ok, true);
    assert.equal(saved.localCharacter, localCharacter);
  }
  const last = saved.localCharacter;
  await handler(null, { localCharacter: "unknown" });
  assert.equal(saved.localCharacter, last);
});
