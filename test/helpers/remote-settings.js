const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const capabilities = require("../../src/providers/provider-capabilities");
const { ChatStore } = require("../../src/chat/chat-store");

// Real HTTP, IPC, storage and pairing. Never discover or invoke the developer's CLIs.
async function remoteSettingsFixture(t, { participants = false, general = {}, presets = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-remote-config-"));
  const store = new ChatStore({ root }).init();
  const local = store.createSession({ title: "Desktop" }).id;
  const sessionId = store.createSession({ title: "Remote", agents: { codex: { enabled: true } } }).id;
  store.updateMeta(sessionId, { workspace: root, permissionMode: "workspace-write" });
  store.patchConfig({ activeSessionId: local });
  const records = [
    { id: "codex", name: "짚", status: "cli", catalogStatus: "ready", commandPath: "never-execute",
      modelOptions: [{ id: "reason", label: "Reason", efforts: ["low", "high"], serviceTiers: ["fast"] },
        { id: "simple", label: "Simple", efforts: [] }, { id: "other", label: "Other", efforts: ["medium"] }] },
    { id: "local-test", providerId: "local", name: "Local", status: "cli", catalogStatus: "ready",
      modelOptions: [{ id: "local-test" }], models: ["local-test"] },
  ];
  if (participants) {
    records[0].authStatus = "authenticated";
    records.push({ ...records[0], id: "claude", name: "Claude", aliases: ["claude"] });
    store.updateMeta(sessionId, { mainAgentId: "codex", agents: { codex: {} } });
  }
  t.mock.method(capabilities, "createCapabilityService", () => ({
    defs: records, getRecord: id => records.find(record => record.id === id), discover: async () => records,
  }));
  const modulePath = require.resolve("../../src/chat/chat-ipc");
  const prior = require.cache[modulePath];
  delete require.cache[modulePath];
  const { createChatFeature } = require(modulePath);
  if (prior) require.cache[modulePath] = prior;
  else delete require.cache[modulePath];
  const handlers = new Map();
  const events = [];
  class BrowserWindow {
    constructor() { this.webContents = { mainFrame: {}, send: (...args) => events.push(args) }; }
    on() {}
    once() {}
    isDestroyed() { return false; }
    setMenuBarVisibility() {}
    loadFile(file) { this.webContents.mainFrame.url = pathToFileURL(file).href; }
  }
  const feature = createChatFeature({
    getGeneralSettings: () => general,
    getAgentPresets: () => presets,
    getLocalModels: () => participants ? ["api", "local"].map(kind => ({
      kind, key: "profile-" + kind, label: kind, model: "test", apiKey: "must-not-leak",
    })) : [],
    store, getModelDefaults: () => ({ codex: { model: "reason", effort: "high" } }),
    electron: { BrowserWindow, dialog: {}, shell: {}, ipcMain: {
      handle: (name, handler) => handlers.set(name, handler), on() {},
    } },
  });
  t.after(async () => {
    await feature.shutdown();
    store.close();
    await fs.promises.rm(root, { recursive: true, force: true });
  });
  feature.registerIpcHandlers();
  const { webContents } = feature.openWindow();
  const event = { sender: webContents, senderFrame: webContents.mainFrame };
  const ipc = (name, args, sender = event) => handlers.get("chat:" + name)(sender, args);
  const { bridgePort } = await ipc("remote:enable");
  const baseUrl = "http://127.0.0.1:" + bridgePort;
  async function pair(deviceName) {
    const { pairing } = await ipc("remote:startPairing");
    const response = await fetch(baseUrl + "/v1/pair", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: pairing.code, deviceName }),
    });
    assert.equal(response.status, 200);
    const paired = await response.json();
    async function request(route, method, body) {
      const result = await fetch(baseUrl + route, {
        method, headers: { Authorization: "Bearer " + paired.token, "Content-Type": "application/json" },
        body: body && JSON.stringify(body),
      });
      return { status: result.status, ...await result.json() };
    }
    return {
      ...paired, baseUrl,
      room: () => request("/v1/rooms/" + sessionId, "GET"),
      send: (text, options = {}, target = sessionId) => request("/v1/rooms/" + target + "/messages", "POST", { text, ...options }),
      patch: body => request("/v1/rooms/" + sessionId, "PATCH", body),
      invoke: (method, args) => request("/v4/invoke", "POST", { method, args }),
      grant: enabled => ipc("remote:setAutoApproveAccess", { deviceId: paired.deviceId, enabled }),
    };
  }
  return { store, local, sessionId, pair, ipc, events, root };
}

module.exports = { remoteSettingsFixture };
