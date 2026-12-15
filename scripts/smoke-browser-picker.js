// Run with: electron scripts/smoke-browser-picker.js
// Hidden window and a local page with a strict CSP. Mouse and key events are
// dispatched inside the page, so the real keyboard, mouse and focus stay untouched.
const assert = require("node:assert/strict");
const http = require("node:http");
const { app, BrowserWindow, WebContentsView } = require("electron");
const { createWorkspaceBrowser } = require("../src/chat/chat-workspace-browser");

app.disableHardwareAcceleration();
const pause = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms));

const page = `<!doctype html><meta charset="utf-8"><title>Picker fixture</title>
<link rel="stylesheet" href="/style.css">
<header><button id="save">저장</button></header>
<ul class="menu"><li>하나</li><li>둘</li><li class="item">셋 항목</li></ul>
<section><div data-testid="hero-card" class="card">카드 본문</div></section>
<div class="row"><span>a</span><span class="x">b</span></div><div class="row"><span>c</span><span class="x">타깃</span></div>
<script src="/page.js"></script>`;
const style = "body{margin:0;font:16px sans-serif} li,span,button,.card{display:inline-block;padding:10px;margin:4px;background:#eee}";
const script = "window.clicks = 0; document.addEventListener('click', () => { window.clicks += 1; });";

async function run() {
  const server = http.createServer((req, res) => {
    const headers = { "Content-Security-Policy": "default-src 'self'; style-src 'self'; script-src 'self'" };
    if (req.url === "/style.css") res.writeHead(200, { ...headers, "Content-Type": "text/css" }).end(style);
    else if (req.url === "/page.js") res.writeHead(200, { ...headers, "Content-Type": "text/javascript" }).end(script);
    else res.writeHead(200, { ...headers, "Content-Type": "text/html; charset=utf-8" }).end(page);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const win = new BrowserWindow({ show: false, width: 900, height: 700, webPreferences: { sandbox: true } });
  await win.loadURL("about:blank");
  let view;
  // A never-shown window has no display surface, so render the page offscreen to capture it.
  const browser = createWorkspaceBrowser(win, () => {}, class extends WebContentsView {
    constructor(options) {
      super({ ...options, webPreferences: { ...options.webPreferences, offscreen: true } });
      view = this;
    }
  });
  const contents = view.webContents;
  try {
    await browser.navigate(url);
    browser.bounds({ x: 0, y: 0, width: 800, height: 600 });
    await pause(200);
    const center = (selector) => contents.executeJavaScript(`(() => {
      const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), width: r.width, height: r.height };
    })()`);
    const clickAt = ({ x, y }) => contents.executeJavaScript(`(() => {
      const target = document.elementFromPoint(${x}, ${y});
      const init = { clientX: ${x}, clientY: ${y}, bubbles: true, cancelable: true, view: window };
      for (const type of ["mousemove", "mousedown", "mouseup", "click"]) target.dispatchEvent(new MouseEvent(type, init));
    })()`);
    const pressEscape = () => contents.executeJavaScript(
      "window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
    const pickAt = async (selector) => {
      const point = await center(selector);
      const result = browser.pick();
      await pause(150);
      await clickAt(point);
      return { result: await result, point };
    };

    for (const [selector, expected] of [
      ["#save", "#save"],
      ["[data-testid=hero-card]", 'div[data-testid="hero-card"]'],
    ]) {
      const { result, point } = await pickAt(selector);
      assert.equal(result.pick.selector, expected);
      assert.equal(result.image.type, "image/png");
      assert.ok(result.image.data.length > 100);
      assert.ok(Math.abs(result.image.width - (point.width + 16)) <= 4, `capture width ${result.image.width}`);
    }
    const { result: nested } = await pickAt(".row:nth-of-type(2) .x");
    assert.equal(await contents.executeJavaScript(`document.querySelectorAll(${JSON.stringify(nested.pick.selector)}).length`), 1);
    assert.equal(await contents.executeJavaScript(`document.querySelector(${JSON.stringify(nested.pick.selector)}).textContent`), "타깃");
    assert.equal(nested.pick.text, "타깃");
    assert.equal(nested.pick.url, url);
    assert.equal(await contents.executeJavaScript("window.clicks"), 0, "page click handlers must not run while picking");
    assert.equal(await contents.executeJavaScript("document.querySelectorAll('[data-codepet-picker]').length"), 0);

    // Esc, a second press of the button and navigation all cancel the pick.
    let pending = browser.pick();
    await pause(150);
    await pressEscape();
    assert.deepEqual(await pending, { cancelled: true });
    pending = browser.pick();
    await pause(150);
    assert.deepEqual(await browser.pick(), { cancelled: true });
    assert.deepEqual(await pending, { cancelled: true });
    pending = browser.pick();
    await pause(150);
    void browser.navigate(url);
    assert.deepEqual(await pending, { cancelled: true });
    await pause(300);
    assert.equal(await contents.executeJavaScript("document.querySelectorAll('[data-codepet-picker]').length"), 0);
    console.log("Browser picker smoke passed");
  } finally {
    browser.close();
    server.close();
  }
}

app.whenReady().then(run).then(() => app.exit(0), (error) => {
  console.error(error);
  app.exit(1);
});
