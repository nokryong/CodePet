// Run with: node scripts/smoke-browser-chat.js
// A hidden chat window and a fixture page selection. No provider or real session.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { pathToFileURL } = require("node:url");
// Windows keeps the Chromium profile locked until Electron has fully exited.
if (!process.versions.electron) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-browser-chat-"));
  const env = { ...process.env, CODEPET_BROWSER_TEST_PROFILE: profile };
  delete env.ELECTRON_RUN_AS_NODE;
  try {
    const child = require("node:child_process").spawnSync(require("electron"), [__filename], {
      env, windowsHide: true, stdio: "inherit", timeout: 30000,
    });
    if (child.error) throw child.error;
    process.exitCode = child.status ?? 1;
  } finally {
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
  process.exit(process.exitCode);
}
const { app, BrowserWindow, ipcMain, nativeImage } = require("electron");
const { importAttachmentBuffer } = require("../src/chat/chat-attachments");
const { parseMentions } = require("../src/chat/chat-mention");
const profile = process.env.CODEPET_BROWSER_TEST_PROFILE;
assert.ok(profile, "Launch with node scripts/smoke-browser-chat.js");
app.setPath("userData", path.join(profile, "electron"));
app.disableHardwareAcceleration();
app.on("window-all-closed", () => {});

async function run() {
  const src = path.join(__dirname, "../src");
  const png = nativeImage.createFromBitmap(Buffer.from([0, 128, 192, 255]), { width: 1, height: 1 }).toPNG();
  let uploads = 0;
  ipcMain.handle("fixture-image", (_, sessionId, images) => {
    uploads++;
    assert.equal(sessionId, "fixture");
    assert.equal(images.length, 1);
    const { name, data } = images[0];
    assert.deepEqual(Buffer.from(data), png);
    const result = importAttachmentBuffer({ name, data, attachmentsDir: path.join(profile, "uploads"), requireImage: true });
    assert.equal(result.ok, true);
    return { ok: true, attachments: [result.attachment], pendingAttachments: [result.attachment] };
  });
  const preload = path.join(profile, "preload.js");
  fs.writeFileSync(preload, 'const { contextBridge, ipcRenderer } = require("electron");\n' +
    'contextBridge.exposeInMainWorld("upload", (...args) => ipcRenderer.invoke("fixture-image", ...args));');
  const win = new BrowserWindow({
    show: false, width: 1120, height: 740,
    webPreferences: { preload, sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  const html = fs.readFileSync(path.join(src, "chat.html"), "utf8")
    .replace("<head>", '<head><base href="' + pathToFileURL(src + path.sep).href + '">')
    .replace('<script src="./chat-state.js"></script>', `<script>
      window.sent = 0;
      window.fixturePick = {
        selector: "#save", tag: "button", text: "page-text", html: "<input value='private'>",
        url: "https://example.org/?token=secret", rect: { width: 110, height: 30 }
      };
      window.shot = { name: "element-1.png", type: "image/png", data: new Uint8Array(${JSON.stringify([...png])}) };
      const api = {
        workspaceBrowser: async (_, action) => action === "pick" ? { ok: true, pick: fixturePick, image: shot } : { ok: true },
        attachmentsAddPasted: upload,
        send: async () => { sent++; return { ok: true }; },
      };
      window.chatApi = new Proxy(api, { get: (target, key) => target[key] ||
        (String(key).startsWith("on") ? () => () => {} : async () => ({ ok: false })) });
    </script><script src="./chat-state.js"></script>`);
  const file = path.join(profile, "fixture.html");
  fs.writeFileSync(file, html);
  const errors = [];
  win.webContents.on("console-message", (event) => {
    if (event.level === "error" || event.level === 3) errors.push(event.message);
  });
  try {
    await win.loadFile(file);
    const js = (code) => win.webContents.executeJavaScript(code);
    const until = async (code) => {
      for (let i = 0; i < 80; i++) {
        if (await js(code)) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error(code + " timed out " + errors.join("\n"));
    };
    await js(`
      activeSessionId = "fixture";
      sessionMeta = { id: activeSessionId };
      window.panel = document.querySelector("#side-tab-browser");
      panel.hidden = false;
      window.browserFixture = mountWorkspaceBrowser(panel, activeSessionId);
      browserFixture.update({ url: fixturePick.url });
      window.pickNow = () => panel.querySelector(".browser-pick-btn").click();
      window.add = () => panel.querySelector(".browser-pick-add");
      composerInput.value = "기존 초안";
      pickNow();
    `);
    await until("add() && panel.querySelector('.browser-pick-image')?.naturalWidth === 1");
    assert.equal(uploads, 0);
    assert.equal(await js("composerInput.value"), "기존 초안");
    await js("add().click(); add()?.click()");
    await until("pendingAttachments.length === 1 && !add()");
    assert.equal(uploads, 1);
    assert.equal(await js("attachmentRow.querySelector('.attachment-name').textContent"), "element-1.png");
    const draft = await js("composerInput.value");
    assert.match(draft, /^기존 초안\n\nCSS .*#save.*110 × 30/);
    assert.doesNotMatch(draft, /private|secret|page-text|example\.org/);
    await js("api.attachmentsAddPasted = async () => ({ ok: true, errors: [{ name:'test',error:'fixture-limit' }] }); pickNow()");
    await until("add()");
    await js("add().click()");
    await until("storeWarning.textContent.includes('fixture-limit') && !add().disabled");
    assert.equal(await js("composerInput.value"), draft);
    await js("api.attachmentsAddPasted = () => new Promise(resolve => { window.finishUpload = resolve }); add().click()");
    await js("activeSessionId = 'other'; composerInput.value = 'other draft'; pendingAttachments = []; finishUpload({ok:true, attachments:[{}],pendingAttachments:[{}]})");
    assert.equal(await js("composerInput.value"), "other draft");
    assert.equal(await js("pendingAttachments.length"), 0);
    await js("activeSessionId = 'fixture'; composerInput.value = ''; shot = null; fixturePick.selector = 'button[aria-label=\"\\x60 @test-agent\\x60\"]'; pickNow()");
    await until("add() && !panel.querySelector('.browser-pick-image')");
    await js("add().click()");
    const plain = await js("composerInput.value");
    assert.match(plain, /aria-label/);
    assert.deepEqual(parseMentions(plain, [{ id: "test", aliases: ["test-agent"] }]), []);
    assert.equal(uploads, 1);
    assert.equal(await js("sent"), 0);
    await js("browserFixture.dispose()");
    assert.deepEqual(errors, []);
    console.log("Browser to composer smoke passed");
  } finally {
    win.destroy();
  }
}

app.whenReady().then(run).catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => app.exit(process.exitCode || 0));
