const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "src", "remote-web");

test("host-tools.js uses shared sheet classes with zero native dialogs, inline styles, or hardcoded colors", () => {
  const src = fs.readFileSync(path.join(root, "host-tools.js"), "utf8");
  assert.doesNotMatch(src, /createElement\(\s*["']dialog["']\s*\)/);
  assert.doesNotMatch(src, /Object\.assign\([^)]*\.style\b/);
  assert.doesNotMatch(src, /\.style\.[a-zA-Z]+\s*=/);
  assert.doesNotMatch(src, /(?<![.\w])(?:confirm|alert|prompt)\s*\(/);
  assert.doesNotMatch(src, /var\(--panel\b/);
  assert.doesNotMatch(src, /#[0-9a-fA-F]{3,8}\b/);
  assert.match(src, /sheet-backdrop/);
  assert.match(src, /sheet-card/);
  assert.match(src, /segmented host-tools-tabs/);
  assert.match(src, /aria-selected/);
});

test("device-room.css uses only theme CSS tokens without hardcoded colors, pixel font sizes, or undefined --ok-soft", () => {
  const css = fs.readFileSync(path.join(root, "device-room.css"), "utf8");
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(css, /rgba?\s*\(/);
  assert.doesNotMatch(css, /font-size\s*:\s*[0-9]+(?:\.[0-9]+)?px/);
  assert.doesNotMatch(css, /var\(--ok-soft\b/);
});

test("remote-web app.js replaces native confirm and alert dialogs with the shared confirmation sheet", () => {
  const appSrc = fs.readFileSync(path.join(root, "app.js"), "utf8");
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  assert.doesNotMatch(appSrc, /(?:window|globalThis)\.confirm\s*\(/);
  assert.doesNotMatch(appSrc, /(?:window|globalThis)\.alert\s*\??\.\(/);
  assert.match(html, /id="sheet-confirm"/);
  assert.match(appSrc, /codepetRemoteDialog/);
  assert.match(appSrc, /request\.subscribe/);
});
