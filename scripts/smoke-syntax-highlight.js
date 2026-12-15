// Run with: electron scripts/smoke-syntax-highlight.js
// Hidden window verifying Shiki syntax highlighting in markdown code blocks and
// file previews (including search-result line jump + dark/light theme colors).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { app, BrowserWindow, ipcMain } = require("electron");
const { createWorkspaceFiles } = require("../src/chat/chat-workspace-tools");
const { highlightCode } = require("../src/chat-syntax");

const profile = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-syntax-smoke-"));
app.setPath("userData", path.join(profile, "electron"));
app.disableHardwareAcceleration();
const pause = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms));

async function run() {
  const workspace = path.join(profile, "workspace");
  fs.mkdirSync(path.join(workspace, "src"), { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: workspace, windowsHide: true });
  const lines = Array.from({ length: 400 }, (_, index) => `const line${index + 1} = ${index + 1};`);
  lines[319] = "// 에이전트룸 진입점 <script>alert(1)</script>";
  fs.writeFileSync(path.join(workspace, "src", "room.js"), `${lines.join("\n")}\n`);
  const files = createWorkspaceFiles(workspace);

  ipcMain.handle("fixture", (_, method, ...args) => files[method](...args)
    .then((result) => ({ ok: true, ...result }), (error) => ({ ok: false, error: error.message })));
  ipcMain.handle("chat:syntax:highlight", (_, input) => highlightCode(input));

  const preload = path.join(profile, "preload.js");
  fs.writeFileSync(preload, `const { contextBridge, ipcRenderer } = require("electron");
    contextBridge.exposeInMainWorld("fixture", (method, ...args) => ipcRenderer.invoke("fixture", method, ...args));
    contextBridge.exposeInMainWorld("syntaxHighlight", (input) => ipcRenderer.invoke("chat:syntax:highlight", input));`);

  const win = new BrowserWindow({
    show: false, width: 520, height: 720,
    webPreferences: { backgroundThrottling: false, contextIsolation: true, sandbox: false, preload },
  });
  const src = path.resolve(__dirname, "../src");
  const html = fs.readFileSync(path.join(src, "chat.html"), "utf8")
    .replace("<head>", `<head><base href="${require("node:url").pathToFileURL(src + path.sep).href}">`)
    .replace(/<script src="\.\/chat\.js"><\/script>/, `<script>
      const real = {
        searchWorkspaceText: (_, query) => fixture("searchText", query),
        searchWorkspaceFiles: (_, query) => fixture("search", query),
        workspaceFiles: (_, id) => fixture("list", id),
        workspaceFilePreview: (_, id) => fixture("preview", id),
        highlightCode: (input) => syntaxHighlight(input),
      };
      window.chatApi = new Proxy(real, { get: (target, key) => target[key]
        || (String(key).startsWith("on") ? () => () => {} : async () => ({ ok: false })) });
    </script><script src="./chat.js"></script>`);
  const fixturePath = path.join(profile, "chat.html");
  fs.writeFileSync(fixturePath, html);
  win.webContents.on("console-message", (event) => {
    if (event.level === "error" || event.level === 3) console.error("[renderer]", event.message);
  });
  await win.loadFile(fixturePath);
  const js = (code) => win.webContents.executeJavaScript(code);
  const until = async (code) => {
    for (let i = 0; i < 120; i++) { if (await js(code)) return; await pause(); }
    throw new Error(`UI condition timed out: ${code}`);
  };

  // 1. Markdown code block syntax highlighting + XSS safety + light/dark color switch
  await js(`(() => {
    const root = document.createElement("div");
    root.id = "md-test-root";
    document.body.prepend(root);
    renderRichText(root, "\`\`\`js\\nconst ok = true;\\n// <img src=x onerror=alert(1)>\\n\`\`\`");
  })()`);
  await until("document.querySelectorAll('#md-test-root .code-block code .shiki-token').length > 0");
  assert.equal(await js("document.querySelector('#md-test-root .code-block code').textContent"),
    "const ok = true;\n// <img src=x onerror=alert(1)>");
  assert.equal(await js("document.querySelectorAll('#md-test-root img').length"), 0);
  const lightColor = await js("getComputedStyle(document.querySelector('#md-test-root .shiki-token')).color");
  await js("document.documentElement.dataset.colorMode = 'dark'");
  const darkColor = await js("getComputedStyle(document.querySelector('#md-test-root .shiki-token')).color");
  assert.notEqual(lightColor, darkColor, "token color must switch between light and dark mode");
  await js("delete document.documentElement.dataset.colorMode");

  // 2. Files tab preview highlighting + search result jump to line 320
  await js(`(() => {
    window.panel = document.createElement("section");
    panel.style.cssText = "display:flex;flex-direction:column;gap:6px;height:640px;width:420px";
    document.body.replaceChildren(panel);
    mountWorkspaceFiles(panel, "fixture");
    window.input = panel.querySelector(".file-search-input");
    window.mode = panel.querySelector(".file-search-mode");
    mode.click();
    input.value = "에이전트룸";
    input.dispatchEvent(new Event("input"));
  })()`);
  await until("panel.querySelectorAll('.file-match-btn').length > 0");
  await js("panel.querySelector('.file-match-btn').click()");
  await until("panel.querySelector('.file-preview-code .shiki-token') && panel.querySelector('.file-preview-line')");
  assert.equal(
    await js("panel.querySelector('.file-preview-line').textContent"),
    "// 에이전트룸 진입점 <script>alert(1)</script>"
  );
  assert.equal(await js("panel.querySelectorAll('.file-preview-code script').length"), 0);
  assert.equal(await js(`(() => {
    const code = panel.querySelector(".file-preview-code");
    const mark = panel.querySelector(".file-preview-line").getBoundingClientRect();
    const box = code.getBoundingClientRect();
    return code.scrollTop > 0 && mark.top >= box.top && mark.bottom <= box.bottom;
  })()`), true);

  console.log("Syntax highlight smoke passed");
}

app.whenReady().then(run).then(() => app.exit(0), (error) => {
  console.error(error);
  app.exit(1);
}).finally(() => { try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 }); } catch {} });
