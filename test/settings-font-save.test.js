const test = require("node:test");
const assert = require("node:assert/strict");
const { registerPreferencesIpc } = require("../src/main/preferences-ipc");
const { characterNames } = require("../src/chat-artwork");

function settingsHandler(saved, extras = {}) {
  let handler;
  registerPreferencesIpc({
    desktop: extras,
    ipcMain: { handle(_name, callback) { handler = callback; } },
    readSettings: () => ({ ...saved }), writeSettings: patch => Object.assign(saved, patch),
    getSettingsData: async () => saved,
    ACTIVITY_BUBBLE_MODES: {},
    sendAppearanceToWindows() {}, refreshTrayMenu() {},
    ...extras,
  });
  return handler;
}

test("settings save accepts a visible signed-in main CLI or automatic selection only", async () => {
  const saved = { chatMainAgent: "claude" };
  const handler = settingsHandler(saved, {
    chatFeature: { canSelectMainAgent: id => id !== "agy" }, uiText: text => text,
  });
  for (const id of ["local-1", "agy", null]) {
    assert.equal((await handler(null, { chatMainAgent: id })).ok, false);
    assert.equal(saved.chatMainAgent, "claude");
  }
  for (const id of ["codex", ""]) {
    assert.equal((await handler(null, { chatMainAgent: id })).ok, true);
    assert.equal(saved.chatMainAgent, id);
  }
});

test("settings save validates and deduplicates additional CLIs without changing the main agent", async () => {
  const saved = { chatMainAgent: "codex", chatAdditionalAgents: ["claude"] };
  let allowed = new Set(["codex", "claude", "agy"]);
  const handler = settingsHandler(saved, { chatFeature: { canSelectMainAgent: id => allowed.has(id) }, uiText: text => text });
  for (const bad of [null, "agy", ["local-1"], ["__proto__"], [null]]) {
    assert.equal((await handler(null, { chatAdditionalAgents: bad })).ok, false);
    assert.deepEqual(saved.chatAdditionalAgents, ["claude"]);
  }
  assert.equal((await handler(null, { chatAdditionalAgents: ["claude", "agy", "claude"] })).ok, true);
  assert.deepEqual(saved.chatAdditionalAgents, ["claude", "agy"]);
  allowed = new Set(["codex"]);
  assert.equal((await handler(null, { chatAdditionalAgents: ["claude", "codex"] })).ok, true);
  assert.deepEqual(saved.chatAdditionalAgents, ["claude", "codex"]);
  assert.equal((await handler(null, { chatAdditionalAgents: ["agy"] })).ok, false);
  assert.equal((await handler(null, { chatAdditionalAgents: [] })).ok, true);
  assert.deepEqual(saved.chatAdditionalAgents, []);
  assert.equal(saved.chatMainAgent, "codex");
});

test("settings save waits for font discovery only when selecting a different font", async () => {
  let reads = 0;
  const saved = { fontFamily: "Saved Font", fontSize: 14 };
  const handler = settingsHandler(saved, {
    getInstalledFonts: async () => { reads++; return ["New Font"]; },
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
  const saved = { busyMessageMode: { codex: "steer", claude: "queue", agy: "steer" } };
  const handler = settingsHandler(saved);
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

test("settings save persists hideDesktopPet independently of workMode", async () => {
  const saved = {};
  const calls = [];
  let petHiddenToTray = false;
  const handler = settingsHandler(saved, {
    get petHiddenToTray() { return petHiddenToTray; },
    hidePetWindowToTray(options) { petHiddenToTray = true; calls.push(["hide", { ...options }]); },
    showPetWindowFromTray(options) { petHiddenToTray = false; calls.push(["show", { ...options }]); },
  });

  await handler(null, { hideDesktopPet: true });
  assert.equal(saved.hideDesktopPet, true);
  assert.equal(Boolean(saved.workMode), false);
  assert.deepEqual(calls.at(-1), ["hide", { persist: false }]);

  // 회사 모드를 켰다가 꺼도 바탕화면 펫만 숨기기가 켜져 있으면 펫은 계속 숨겨진다
  await handler(null, { workMode: true });
  assert.equal(saved.workModeRestorePet, false);
  await handler(null, { workMode: false });
  assert.equal(petHiddenToTray, true);
  assert.equal(calls.some(([kind]) => kind === "show"), false);

  // 회사 모드 중에 바탕화면 펫만 숨기기를 끄면 회사 모드가 끝날 때 펫이 다시 나타난다
  await handler(null, { workMode: true });
  await handler(null, { hideDesktopPet: false });
  assert.equal(saved.hideDesktopPet, false);
  assert.equal(saved.workModeRestorePet, true);
  assert.equal(petHiddenToTray, true);

  await handler(null, { workMode: false });
  assert.equal(petHiddenToTray, false);
  assert.deepEqual(calls.at(-1), ["show", { persist: false }]);
});

test("saving taskbar display switches neither hides the desktop pet nor changes the other switch", async () => {
  const saved = { workMode: true, hideDesktopPet: false, taskbarUsageVisible: true };
  const updates = [];
  const handler = settingsHandler(saved, { usageWindows: { refreshTaskbarPreferences() { updates.push({ ...saved }); } } });
  for (const patch of [{ taskbarHideIcon: true }, { taskbarHideUnavailable: true }, { taskbarHideIcon: false }]) {
    assert.equal((await handler(null, patch)).ok, true);
  }
  assert.deepEqual(updates.map(s => [s.taskbarHideIcon, s.taskbarHideUnavailable]), [[true, undefined], [true, true], [false, true]]);
  await handler(null, { taskbarHideUnavailable: "false" });
  assert.equal(updates.length, 3);
  assert.deepEqual(saved, { workMode: true, hideDesktopPet: false, taskbarUsageVisible: true, taskbarHideIcon: false, taskbarHideUnavailable: true });
});

test("embedding settings require explicit remote consent and stop previous workers on changes", async () => {
  const saved = {};
  let resets = 0;
  const handler = settingsHandler(saved, {
    chatFeature: { resetMemoryEmbeddings() { resets++; } },
    uiText: text => text,
  });
  const server = { mode: "server", model: "demo", url: "https://embedding.example" };
  assert.equal((await handler(null, { memoryEmbeddings: server })).ok, false);
  assert.equal(saved.memoryEmbeddings, undefined);
  await handler(null, { memoryEmbeddings: { ...server, remote: true } });
  assert.equal(saved.memoryEmbeddings.url, "https://embedding.example/v1/embeddings");
  await handler(null, { memoryEmbeddings: { mode: "off" } });
  assert.equal(saved.memoryEmbeddings.mode, "off");
  assert.equal(resets, 2);
});
