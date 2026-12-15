// Run with: electron scripts/smoke-usage-stats-ui.js
// Verifies the real sandboxed usage popup window (with CSP), tab switching,
// lazy history load, filters, daily/weekly chart, heatmap, and zero console errors.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once, EventEmitter } = require("node:events");
const { zstdCompressSync } = require("node:zlib");
const electron = require("electron");
const { createUsageWindows } = require("../src/usage-windows");

const home = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-usage-stats-smoke-"));
electron.app.setPath("userData", path.join(home, "profile"));
electron.app.disableHardwareAcceleration();
const pause = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  electron.ipcMain.on("ui:get-locale", (event) => { event.returnValue = "ko"; });
  const root = path.join(home, "store");
  const dir = path.join(home, ".codex", "sessions");
  fs.mkdirSync(dir, { recursive: true });
  const now = new Date(2026, 2, 15, 14).getTime();
  const prevMonth = new Date(2026, 1, 10, 10).getTime();
  const recNow = {
    type: "event_msg",
    timestamp: new Date(now).toISOString(),
    payload: { type: "token_count", info: { last_token_usage: { input_tokens: 1600, cached_input_tokens: 600, output_tokens: 400 } } },
  };
  const recPrev = {
    type: "event_msg",
    timestamp: new Date(prevMonth).toISOString(),
    payload: { type: "token_count", info: { last_token_usage: { input_tokens: 800, cached_input_tokens: 200, output_tokens: 200 } } },
  };
  fs.writeFileSync(path.join(dir, "rollout-now.jsonl.zst"), zstdCompressSync(JSON.stringify(recNow)));
  fs.writeFileSync(path.join(dir, "rollout-prev.jsonl"), `${JSON.stringify(recPrev)}\n{"token_count": broken}\n`);

  let popup;
  const consoleErrors = [];
  class HiddenWindow extends electron.BrowserWindow {
    constructor(options) {
      super({
        ...options,
        show: false,
        alwaysOnTop: false,
        webPreferences: { ...options.webPreferences, backgroundThrottling: false },
      });
      popup = this;
      this.webContents.on("console-message", (event) => {
        if (event.level === "error" || event.level === 3) consoleErrors.push(event.message);
      });
    }
    show() {}
    focus() {}
  }

  const monitor = new EventEmitter();
  monitor.snapshot = () => ({ providers: [], intervalMs: 60000 });
  monitor.start = monitor.stop = monitor.refresh = monitor.invalidate = () => {};
  const feature = createUsageWindows({
    electron: { BrowserWindow: HiddenWindow, ipcMain: electron.ipcMain, screen: electron.screen, powerMonitor: electron.powerMonitor },
    monitor,
    taskbarEnabled: false,
    readSettings: () => ({}),
    historyOptions: { cacheFile: path.join(home, "counts.sqlite"), workerOptions: { env: {}, home, root, now } },
  });

  try {
    feature.togglePopup();
    await once(popup.webContents, "did-finish-load");
    const js = (code) => popup.webContents.executeJavaScript(code);
    const until = async (code) => {
      for (let i = 0; i < 160; i += 1) {
        if (await js(code)) return;
        await pause();
      }
      throw new Error(`UI condition timed out: ${code}`);
    };

    // Limits tab is active initially and stats panel stays hidden.
    assert.equal(await js("document.getElementById('panel-stats').hidden"), true);
    assert.equal(await js("document.getElementById('tab-limits').getAttribute('aria-selected')"), "true");

    // Clicking stats tab triggers lazy load and renders full dashboard.
    await js("document.getElementById('tab-stats').click()");
    await until("document.querySelectorAll('#stats-root .heatmap-cell').length === 168");
    assert.equal(await js("document.getElementById('panel-limits').hidden"), true);
    assert.equal(await js("document.getElementById('panel-stats').hidden"), false);
    assert.ok((await js("document.querySelector('#stats-root .stats-notice.is-warning')?.textContent || ''")).includes("1건"));
    assert.ok(await js("Boolean(document.querySelector('#stats-root svg.stats-chart'))"));
    assert.equal(await js("document.querySelectorAll('#stats-root [style]').length"), 0, "no inline styles under strict CSP");

    // Toggle to weekly trend and verify no horizontal overflow in 380px popup.
    await js("[...document.querySelectorAll('#stats-root .stats-seg-btn')].find(b => b.textContent === '주별').click()");
    assert.equal(await js("document.querySelector('#stats-root svg.stats-chart').getAttribute('aria-label')"), "주별 사용량 추이");
    assert.equal(await js("document.getElementById('stats-root').scrollWidth <= document.getElementById('stats-root').clientWidth"), true);

    // Clicking a heatmap cell updates detail line and switching back restores limits tab.
    await js("document.querySelector('#stats-root .heatmap-cell.level-4').click()");
    assert.ok((await js("document.querySelectorAll('#stats-root .stats-detail-line')[1]?.textContent || ''")).includes("14시"));
    await js("document.getElementById('tab-limits').click()");
    assert.equal(await js("document.getElementById('panel-limits').hidden"), false);
    assert.deepEqual(consoleErrors, [], `unexpected renderer errors: ${consoleErrors.join("; ")}`);

    console.log("PASS usage stats UI smoke: tabs, lazy load, charts, heatmap, CSP, 380px layout");
  } finally {
    feature.dispose();
  }
}

const timeout = setTimeout(() => { console.error("Usage stats UI smoke timed out"); electron.app.exit(1); }, 25000);
electron.app.whenReady().then(main).then(() => electron.app.exit(0), (error) => {
  console.error(error);
  electron.app.exit(1);
}).finally(() => {
  clearTimeout(timeout);
  try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 }); } catch {}
});
