// Run with: electron scripts/smoke-files-text-search.js
// Hidden window with a temporary Git folder; no providers, credentials or user settings.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { app, BrowserWindow, ipcMain } = require("electron");
const { createWorkspaceFiles } = require("../src/chat/chat-workspace-tools");

const profile = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-files-search-"));
app.setPath("userData", path.join(profile, "electron"));
app.disableHardwareAcceleration();
const pause = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms));

async function run() {
  const workspace = path.join(profile, "workspace");
  fs.mkdirSync(path.join(workspace, "src"), { recursive: true });
  fs.mkdirSync(path.join(workspace, "dist"));
  execFileSync("git", ["init", "-q"], { cwd: workspace, windowsHide: true });
  fs.writeFileSync(path.join(workspace, ".gitignore"), "dist/\n");
  const lines = Array.from({ length: 400 }, (_, index) => `const line${index + 1} = ${index + 1};`);
  lines[319] = "// 에이전트룸 진입점";
  fs.writeFileSync(path.join(workspace, "src", "room.js"), `${lines.join("\n")}\n`);
  fs.writeFileSync(path.join(workspace, "dist", "room.js"), "// 에이전트룸 번들\n");
  const files = createWorkspaceFiles(workspace);
  ipcMain.handle("fixture", (_, method, ...args) => files[method](...args)
    .then((result) => ({ ok: true, ...result }), (error) => ({ ok: false, error: error.message })));

  const preload = path.join(profile, "preload.js");
  fs.writeFileSync(preload, `const { contextBridge, ipcRenderer } = require("electron");
    contextBridge.exposeInMainWorld("fixture", (method, ...args) => ipcRenderer.invoke("fixture", method, ...args));`);
  const win = new BrowserWindow({
    show: false, width: 420, height: 720,
    webPreferences: { backgroundThrottling: false, contextIsolation: true, sandbox: false, preload },
  });
  const src = path.resolve(__dirname, "../src");
  const html = fs.readFileSync(path.join(src, "chat.html"), "utf8")
    .replace("<head>", `<head><base href="${require("node:url").pathToFileURL(src + path.sep).href}">`)
    .replace(/<script src="\.\/chat-state\.js"><\/script>/, `<script>
      const real = {
        searchWorkspaceText: (_, query) => fixture("searchText", query),
        searchWorkspaceFiles: (_, query) => fixture("search", query),
        workspaceFiles: (_, id) => fixture("list", id),
        workspaceFilePreview: (_, id) => fixture("preview", id),
      };
      window.chatApi = new Proxy(real, { get: (target, key) => target[key]
        || (String(key).startsWith("on") ? () => () => {} : async () => ({ ok: false })) });
    </script><script src="./chat-state.js"></script>`);
  const fixturePath = path.join(profile, "chat.html");
  fs.writeFileSync(fixturePath, html);
  win.webContents.on("console-message", (event) => { if (event.level === "error" || event.level === 3) console.error("[renderer]", event.message); });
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
    mountWorkspaceFiles(panel, "fixture");
    window.input = panel.querySelector(".file-search-input");
    window.mode = panel.querySelector(".file-search-mode");
    window.query = (text) => { input.value = text; input.dispatchEvent(new Event("input")); };
  })()`);
  assert.equal(await js("mode.hidden"), false);
  assert.equal(await js("mode.click(); mode.getAttribute('aria-pressed')"), "true");
  assert.equal(await js("input.placeholder"), "파일 내용 검색");
  await js("query('에이전트룸')");
  await until("panel.querySelectorAll('.file-match-btn').length > 0");
  assert.deepEqual(await js("[...panel.querySelectorAll('.file-match-path')].map((node) => node.textContent)"), ["src/room.js:320"]);
  assert.equal(await js("panel.querySelector('.file-match-hit').textContent"), "에이전트룸");
  await js("panel.querySelector('.file-match-btn').click()");
  await until("panel.querySelector('.file-preview-line')");
  assert.equal(await js("panel.querySelector('.file-preview-line').textContent"), "// 에이전트룸 진입점");
  assert.equal(await js(`(() => {
    const code = panel.querySelector(".file-preview-code");
    const mark = panel.querySelector(".file-preview-line").getBoundingClientRect();
    const box = code.getBoundingClientRect();
    return code.scrollTop > 0 && mark.top >= box.top && mark.bottom <= box.bottom;
  })()`), true);
  assert.equal(await js("panel.querySelector('.file-match-btn').getAttribute('aria-pressed')"), "true");
  assert.equal(await js("panel.scrollWidth <= panel.clientWidth"), true);

  // Switching back searches names again with the same query.
  await js("mode.click()");
  assert.equal(await js("input.placeholder"), "파일 이름 또는 경로 검색");
  await js("query('room')");
  await until("panel.querySelectorAll('.file-search-results .file-tree-name').length > 0");
  assert.equal(await js("panel.querySelectorAll('.file-match-btn').length"), 0);
  console.log("Files text search smoke passed");
}

app.whenReady().then(run).then(() => app.exit(0), (error) => {
  console.error(error);
  app.exit(1);
}).finally(() => { try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 }); } catch {} });
