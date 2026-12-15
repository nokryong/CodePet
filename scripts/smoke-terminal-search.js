// Run with electron scripts/smoke-terminal-search.js. No real shell or chat session.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { app, BrowserWindow } = require("electron");

const profile = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-terminal-search-"));
app.setPath("userData", profile);
app.disableHardwareAcceleration();

async function run() {
  const win = new BrowserWindow({
    show: false, width: 340, height: 480,
    webPreferences: { backgroundThrottling: false, contextIsolation: true, sandbox: true },
  });
  const fixture = path.join(profile, "terminal.html");
  const base = pathToFileURL(path.resolve(__dirname, "../src") + path.sep).href;
  fs.writeFileSync(fixture, `<!doctype html><meta charset="utf-8"><base href="${base}">
    <link rel="stylesheet" href="chat.css"><link rel="stylesheet" href="chat-side-panel.css">
    <link rel="stylesheet" href="app-theme.css"><section class="side-tab-panel" id="side-tab-terminal"></section>
    <script src="ui-messages.js"></script><script src="ui-i18n.js"></script>
    <script src="chat-terminal.js"></script>`);
  await win.loadFile(fixture);
  const js = code => win.webContents.executeJavaScript(code);
  await js(`(async () => {
    window.uiText = codepetI18n.t;
    window.writes = [];
    let ack;
    const ready = new Promise(resolve => { ack = resolve; });
    window.chatApi = { workspacePty: async (_, id, action, data) => {
      if (action === "open") window.ptyId = id;
      if (action === "write") writes.push(data.text);
      if (action === "ack") ack();
      return { ok: true };
    }};
    window.panel = document.querySelector("#side-tab-terminal");
    window.view = workspaceTerminal.mount(panel, "fixture", () => { window.failed = true; });
    const frame = panel.querySelector("iframe");
    await new Promise(resolve => frame.addEventListener("load", resolve, { once: true }));
    const realm = frame.contentWindow;
    realm.Terminal = class extends realm.Terminal {
      open(host) { super.open(host); window.term = this; }
    };
    await view.start();
    if (window.failed || !window.ptyId) throw new Error("Unable to mount xterm");
    view.update({ id: ptyId, sequence: 1, text: "첫 번째 검색\\r\\n" + "other\\r\\n".repeat(50) + "두 번째 검색" });
    await ready;
    window.input = panel.querySelector("input");
    window.key = (el, key, options) => el.dispatchEvent(new KeyboardEvent("keydown", {
      key, bubbles: true, cancelable: true, ...options
    }));
    window.query = text => { input.value = text; input.dispatchEvent(new Event("input")); };
    view.focus();
  })()`);
  assert.equal(await js("key(term.textarea, 'f', { ctrlKey: true, keyCode: 70 })"), false);
  assert.equal(await js("document.activeElement === input"), true);
  assert.equal(await js("query('검색'); term.getSelection()"), "검색");
  assert.equal(await js("term.getSelectionPosition().start.y"), 0);
  assert.equal(await js("key(input, 'Enter', { isComposing: true }); term.getSelectionPosition().start.y"), 0);
  assert.equal(await js("key(input, 'Enter'); term.getSelectionPosition().start.y"), 51);
  assert.equal(await js("key(input, 'Enter', { shiftKey: true }); term.getSelectionPosition().start.y"), 0);
  assert.equal(await js("query('.*'); !!panel.querySelector('.terminal-search-result').textContent"), true);
  assert.equal(await js("panel.scrollWidth <= panel.clientWidth"), true);
  assert.equal(await js("key(input, 'Escape'); term.textarea.ownerDocument.activeElement === term.textarea"), true);
  assert.equal(await js("input.closest('.terminal-search-actions').hidden"), true);
  assert.equal(await js("key(term.textarea, 'f', { metaKey: true }); document.activeElement === input"), true);
  assert.equal(await js("query('other'); query(''); term.hasSelection()"), false);
  assert.equal(await js("query('검색'); key(input, 'Escape'); panel.querySelector('.terminal-search-open').click(); term.getSelection()"), "검색");
  assert.equal(await js(`(async () => {
    const oldId = ptyId;
    view.update({ id: oldId, done: true, code: 0 });
    await view.start(true);
    return oldId !== ptyId && !input.value && input.closest(".terminal-search-actions").hidden && !term.hasSelection();
  })()`), true);
  assert.deepEqual(await js("writes"), []);
  assert.equal(await js("view.dispose(); !panel.querySelector('iframe, .terminal-search')"), true);
  console.log("Terminal search smoke passed");
}

const timeout = setTimeout(() => { console.error("Terminal search smoke timed out"); app.exit(1); }, 15000);
app.whenReady().then(run).then(() => app.exit(0), error => {
  console.error(error);
  app.exit(1);
}).finally(() => clearTimeout(timeout));
