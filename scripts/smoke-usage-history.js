// Run with electron scripts/smoke-usage-history.js. All history, cache and IPC data
// belong to this synthetic profile. No provider process or real popup is started.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once, EventEmitter } = require("node:events");
const { zstdCompressSync } = require("node:zlib");
const electron = require("electron");
const { createUsageWindows } = require("../src/usage-windows");

const home = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-usage-test-"));
electron.app.setPath("userData", path.join(home, "profile"));
electron.app.disableHardwareAcceleration();

async function main() {
  electron.ipcMain.on("ui:get-locale", event => { event.returnValue = "ko"; });
  const root = path.join(home, "store");
  const dir = path.join(home, ".codex", "sessions");
  fs.mkdirSync(dir, { recursive: true });
  const now = new Date(2026, 1, 2, 12).getTime();
  const record = { type: "event_msg", timestamp: new Date(now).toISOString(), payload: {
    type: "token_count", info: { last_token_usage: { input_tokens: 160, cached_input_tokens: 62, output_tokens: 40 } },
  } };
  fs.writeFileSync(path.join(dir, "rollout-test.jsonl.zst"), zstdCompressSync(JSON.stringify(record)));
  let popup;
  class HiddenWindow extends electron.BrowserWindow {
    constructor(options) {
      super({ ...options, show: false, alwaysOnTop: false,
        webPreferences: { ...options.webPreferences, backgroundThrottling: false } });
      popup = this;
    }
    show() {}
    focus() {}
  }
  const monitor = new EventEmitter();
  monitor.snapshot = () => ({ providers: [], intervalMs: 60000 });
  monitor.start = monitor.stop = monitor.refresh = monitor.invalidate = () => {};
  const feature = createUsageWindows({
    electron: { BrowserWindow: HiddenWindow, ipcMain: electron.ipcMain, screen: electron.screen, powerMonitor: electron.powerMonitor },
    monitor, taskbarEnabled: false, readSettings: () => ({}),
    historyOptions: { cacheFile: path.join(home, "counts.sqlite"), workerOptions: { env: {}, home, root, now } },
  });
  try {
    feature.togglePopup();
    await once(popup.webContents, "did-finish-load");
    const report = await popup.webContents.executeJavaScript(
      "usageApi.history().then(s => codepetUsageHistory.summarize(s, { period: '7d' }))");
    assert.equal(popup.isVisible(), false);
    assert.equal(report.totals.total, 200);
    assert.equal(report.totals.input, 98);
    assert.equal(report.heatmap[0][12], 200);
    assert.equal(report.daily.length, 7);
    assert.equal(report.skipped, 0);
    console.log("PASS usage history: sandboxed popup, IPC, worker, local zstd data, report");
  } finally { feature.dispose(); }
}

const timeout = setTimeout(() => { console.error("Usage history smoke timed out"); electron.app.exit(1); }, 20000);
electron.app.whenReady().then(main).then(() => electron.app.exit(0), error => {
  console.error(error);
  electron.app.exit(1);
}).finally(() => clearTimeout(timeout));
