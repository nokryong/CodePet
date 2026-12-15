// Run with: electron scripts/smoke-diff-split.js
// Verifies unified/split diff toggle, Shiki syntax highlighting in both modes,
// line comments, hunk stage action, and dark/light color switching in a hidden window.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { app, BrowserWindow, ipcMain } = require("electron");
const { highlightCode } = require("../src/chat-syntax");

const profile = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-diff-split-smoke-"));
app.setPath("userData", path.join(profile, "electron"));
app.disableHardwareAcceleration();
const pause = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms));

const SAMPLE_DIFF = [
  "diff --git a/src/demo.js b/src/demo.js",
  "index 1111111..2222222 100644",
  "--- a/src/demo.js",
  "+++ b/src/demo.js",
  "@@ -1,3 +1,4 @@",
  " const title = 'CodePet';",
  "-const mode = 'old';",
  "+const mode = 'split';",
  "+const safe = '<img src=x onerror=alert(1)>';",
  " export { title, mode };",
].join("\n");

async function run() {
  const commentCalls = [];
  const hunkCalls = [];
  ipcMain.handle("chat:syntax:highlight", (_, input) => highlightCode(input));
  ipcMain.handle("fixture:comment", (_, payload) => {
    commentCalls.push(payload);
    return {
      ok: true,
      comment: {
        id: `c-${commentCalls.length}`,
        scope: payload.scope,
        row: payload.row,
        token: payload.token,
        oldLine: payload.row === 6 ? 2 : null,
        newLine: payload.row === 6 ? null : 3,
        line: payload.row === 6 ? "-const mode = 'old';" : "+const safe = '<img src=x onerror=alert(1)>';",
        text: payload.text,
      },
    };
  });
  ipcMain.handle("fixture:hunk", (_, payload) => {
    hunkCalls.push(payload);
    return { ok: true, changed: false };
  });

  const preload = path.join(profile, "preload.js");
  fs.writeFileSync(preload, `const { contextBridge, ipcRenderer } = require("electron");
    contextBridge.exposeInMainWorld("syntaxHighlight", (input) => ipcRenderer.invoke("chat:syntax:highlight", input));
    contextBridge.exposeInMainWorld("fixtureComment", (payload) => ipcRenderer.invoke("fixture:comment", payload));
    contextBridge.exposeInMainWorld("fixtureHunk", (payload) => ipcRenderer.invoke("fixture:hunk", payload));`);

  const win = new BrowserWindow({
    show: false, width: 720, height: 640,
    webPreferences: { backgroundThrottling: false, contextIsolation: true, sandbox: false, preload },
  });
  const src = path.resolve(__dirname, "../src");
  const diffPayload = JSON.stringify({
    ok: true,
    kind: "working",
    diff: SAMPLE_DIFF,
    truncated: false,
    commentTokens: { working: "tok-1" },
    review: { token: "rev-1", positions: [4] },
    comments: [],
  });
  const html = fs.readFileSync(path.join(src, "chat.html"), "utf8")
    .replace("<head>", `<head><base href="${require("node:url").pathToFileURL(src + path.sep).href}">`)
    .replace(/<script src="\.\/chat\.js"><\/script>/, `<script>
      const real = {
        workspaceDiff: async () => (${diffPayload}),
        commentWorkspaceDiff: (_s, _p, input) => fixtureComment(input),
        applyWorkspaceHunk: (_s, _p, token, hunk, action) => fixtureHunk({ token, hunk, action }),
        highlightCode: (input) => syntaxHighlight(input),
      };
      window.chatApi = new Proxy(real, { get: (target, key) => target[key]
        || (String(key).startsWith("on") ? () => () => {} : async () => ({ ok: false })) });
    </script><script src="./chat.js"></script>`);
  const fixturePath = path.join(profile, "chat.html");
  fs.writeFileSync(fixturePath, html);
  const consoleErrors = [];
  win.webContents.on("console-message", (event) => {
    if (event.level === "error" || event.level === 3) consoleErrors.push(event.message);
  });
  await win.loadFile(fixturePath);
  const js = (code) => win.webContents.executeJavaScript(code);
  const until = async (code) => {
    for (let i = 0; i < 120; i += 1) { if (await js(code)) return; await pause(); }
    throw new Error(`UI condition timed out: ${code}`);
  };

  await js(`(() => {
    localStorage.removeItem("codepet.chat.diffViewMode");
    window.detail = document.createElement("div");
    detail.className = "changes-detail";
    detail.style.cssText = "display:flex;flex-direction:column;gap:6px;height:540px;width:680px";
    document.body.replaceChildren(detail);
    void showFileDiff("s1", "src/demo.js", detail);
  })()`);

  // 1. Unified view renders with Shiki tokens and no XSS image elements.
  await until("detail.querySelectorAll('.diff-view .shiki-token').length > 0");
  assert.equal(await js("detail.querySelector('.diff-view').classList.contains('is-split')"), false);
  assert.equal(await js("detail.querySelectorAll('.diff-view img').length"), 0);

  // 2. Switch to split view and confirm paired cells, empty placeholder, and Shiki tokens.
  await js("detail.querySelector('[data-diff-mode=\"split\"]').click()");
  await until("detail.querySelector('.diff-view.is-split') && detail.querySelectorAll('.diff-split-cell .shiki-token').length > 0");
  assert.equal(await js("localStorage.getItem('codepet.chat.diffViewMode')"), "split");
  assert.equal(await js("detail.querySelectorAll('.diff-split-cell.is-del').length"), 1);
  assert.equal(await js("detail.querySelectorAll('.diff-split-cell.is-add').length"), 2);
  assert.equal(await js("detail.querySelectorAll('.diff-split-cell.is-empty').length"), 1);

  // 3. Dark/light mode updates Shiki token color in split view.
  const lightColor = await js("getComputedStyle(detail.querySelector('.diff-split-cell .shiki-token')).color");
  await js("document.documentElement.dataset.colorMode = 'dark'");
  const darkColor = await js("getComputedStyle(detail.querySelector('.diff-split-cell .shiki-token')).color");
  assert.notEqual(lightColor, darkColor);
  await js("delete document.documentElement.dataset.colorMode");

  // 4. Add a line comment on the deleted left-side cell in split view and keep it when toggling back.
  await js("detail.querySelector('.diff-split-cell.is-del .diff-comment-trigger').click()");
  await until("detail.querySelector('.diff-comment-form textarea')");
  await js(`(() => {
    const input = detail.querySelector('.diff-comment-form textarea');
    input.value = '이전 모드 확인';
    detail.querySelector('.diff-comment-form button[type="submit"]').click();
  })()`);
  await until("detail.querySelector('.diff-comment .diff-comment-text')");
  assert.equal(commentCalls.length, 1);
  assert.equal(commentCalls[0].row, 6);
  assert.equal(await js("detail.querySelector('.diff-comment .diff-comment-text').textContent"), "이전 모드 확인");

  // 5. Hunk stage button works in split view too.
  await js("detail.querySelector('[data-hunk-action=\"stage\"]').click()");
  await until("detail.getAttribute('aria-busy') !== 'true'");
  assert.equal(hunkCalls.length, 1);
  assert.deepEqual(hunkCalls[0], { token: "rev-1", hunk: 0, action: "stage" });

  // 6. Switching back to unified keeps the saved comment.
  await js("detail.querySelector('[data-diff-mode=\"unified\"]').click()");
  await until("detail.querySelector('.diff-comment .diff-comment-text')");
  assert.equal(await js("detail.querySelector('.diff-comment .diff-comment-text').textContent"), "이전 모드 확인");
  assert.deepEqual(consoleErrors, [], `unexpected renderer errors: ${consoleErrors.join("; ")}`);

  console.log("PASS split diff smoke: unified/split toggle, Shiki tokens, comments, hunk actions, theme switch");
}

app.whenReady().then(run).then(() => app.exit(0), (error) => {
  console.error(error);
  app.exit(1);
}).finally(() => { try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 }); } catch {} });
