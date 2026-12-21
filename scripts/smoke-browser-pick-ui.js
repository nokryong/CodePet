// Run with: electron scripts/smoke-browser-pick-ui.js
// Hidden chat window with a fake browser API; checks the pick button, result card and event.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { app, BrowserWindow } = require("electron");

const profile = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-pick-ui-"));
app.setPath("userData", path.join(profile, "electron"));
app.disableHardwareAcceleration();
const pause = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms));

async function run() {
  const win = new BrowserWindow({
    show: false, width: 420, height: 720,
    webPreferences: { backgroundThrottling: false, contextIsolation: true, sandbox: true },
  });
  const src = path.resolve(__dirname, "../src");
  const html = fs.readFileSync(path.join(src, "chat.html"), "utf8")
    .replace("<head>", `<head><base href="${pathToFileURL(src + path.sep).href}">`)
    .replace(/<script src="\.\/chat-state\.js"><\/script>/, `<script>
      // 1x1 PNG
      const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
      window.browserCalls = [];
      let finishPick;
      const real = {
        workspaceBrowser: async (_, action) => {
          browserCalls.push(action);
          if (action === "pick") return new Promise((resolve) => { finishPick = resolve; });
          if (action === "pick-cancel") finishPick?.({ ok: true, cancelled: true });
          return { ok: true };
        },
      };
      window.resolvePick = () => finishPick({ ok: true, pick: { selector: "main > button.save", tag: "button", text: "저장하기",
        rect: { x: 1, y: 2, width: 3, height: 4 }, url: "http://localhost/" },
        image: { name: "element.png", type: "image/png", data: png, width: 1, height: 1 } });
      window.chatApi = new Proxy(real, { get: (target, key) => target[key]
        || (String(key).startsWith("on") ? () => () => {} : async () => ({ ok: false })) });
    </script><script src="./chat-state.js"></script>`);
  const fixturePath = path.join(profile, "chat.html");
  fs.writeFileSync(fixturePath, html);
  await win.loadFile(fixturePath);
  const js = (code) => win.webContents.executeJavaScript(code);
  const until = async (code) => {
    for (let i = 0; i < 100; i++) { if (await js(code)) return; await pause(); }
    throw new Error(`UI condition timed out: ${code}`);
  };

  await js(`(() => {
    window.panel = document.createElement("section");
    panel.style.cssText = "display:flex;flex-direction:column;gap:6px;height:640px;width:380px";
    document.body.replaceChildren(panel);
    window.view = mountWorkspaceBrowser(panel, "fixture");
    window.button = panel.querySelector(".browser-pick-btn");
    window.events = [];
    window.addEventListener("codepet:browser-pick", (event) => events.push(event.detail));
  })()`);
  assert.equal(await js("button.disabled"), true);
  await js("view.update({ url: 'http://localhost/', back: false, forward: false, loading: false, error: '' })");
  assert.equal(await js("button.disabled"), false);

  // Pressing again while picking cancels without showing a card.
  await js("button.click()");
  await until("button.getAttribute('aria-pressed') === 'true'");
  assert.match(await js("panel.querySelector('.browser-status').textContent"), /Esc/);
  await js("view.update({ url: 'http://localhost/', back: false, forward: false, loading: true, error: '' })");
  assert.match(await js("panel.querySelector('.browser-status').textContent"), /Esc/, "loading text must not hide the hint");
  await js("button.click()");
  await until("button.getAttribute('aria-pressed') === 'false'");
  assert.deepEqual(await js("browserCalls.filter((a) => a.startsWith('pick'))"), ["pick", "pick-cancel"]);
  assert.equal(await js("panel.querySelector('.browser-pick').hidden"), true);
  assert.equal(await js("panel.querySelector('.browser-status').textContent"), "");

  await js("button.click()");
  await until("button.getAttribute('aria-pressed') === 'true'");
  await js("resolvePick()");
  await until("!panel.querySelector('.browser-pick').hidden");
  assert.equal(await js("panel.querySelector('.browser-pick-selector').textContent"), "main > button.save");
  assert.equal(await js("panel.querySelector('.browser-pick-text').textContent"), "저장하기");
  await until("panel.querySelector('.browser-pick-image')?.naturalWidth === 1");
  assert.match(await js("panel.querySelector('.browser-pick-image').src"), /^blob:/);
  assert.deepEqual(await js("events.map((e) => [e.sessionId, e.pick.selector, e.image.type, e.image.data.length > 0])"),
    [["fixture", "main > button.save", "image/png", true]]);
  assert.equal(await js("panel.scrollWidth <= panel.clientWidth"), true);
  await js("panel.querySelector('.browser-pick-action[aria-label]').click()");
  assert.equal(await js("panel.querySelector('.browser-pick').hidden && !panel.querySelector('.browser-pick-image')"), true);
  await js("view.dispose()");
  console.log("Browser pick UI smoke passed");
}

app.whenReady().then(run).then(() => app.exit(0), (error) => {
  console.error(error);
  app.exit(1);
}).finally(() => { try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 }); } catch {} });
