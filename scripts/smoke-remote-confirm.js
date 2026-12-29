// Run with: node scripts/smoke-remote-confirm.js
// A zero-height scroll container can hide both buttons even when their own rects look valid.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

if (!process.versions.electron) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-confirm-"));
  try {
    require("node:child_process").execFileSync(require("electron"), [__filename, profile], {
      stdio: "inherit", windowsHide: true, timeout: 30000,
    });
  } finally {
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
} else {
  const { app, BrowserWindow } = require("electron");
  const profile = process.argv[2];
  app.setPath("userData", profile);
  app.disableHardwareAcceleration();
  app.on("window-all-closed", () => {}); // The next viewport uses a fresh window.
  app.whenReady().then(async () => {
    const src = path.resolve(__dirname, "../src/remote-web");
    const html = fs.readFileSync(path.join(src, "index.html"), "utf8")
      .replace("<head>", `<head><base href="${pathToFileURL(src + path.sep).href}">`)
      .replaceAll('src="/ui-', 'src="../ui-')
      .replace('src="/tool-approval-select.js"', 'src="../tool-approval-select.js"');
    const file = path.join(profile, "index.html");
    fs.writeFileSync(file, html);
    for (const [width, height, mode] of [[480, 668, "light"], [320, 568, "dark"], [640, 320, "dark"]]) {
      const win = new BrowserWindow({
        width, height, frame: false, show: false, useContentSize: true,
        webPreferences: { offscreen: true, backgroundThrottling: false },
      });
      await win.loadFile(file);
      const js = code => win.webContents.executeJavaScript(code);
      for (const accept of [false, true]) {
        const result = await js(`(async () => {
          document.documentElement.dataset.colorMode = "${mode}";
          document.querySelector("#sheet-room-settings").hidden = false;
          const answer = codepetRemoteDialog.confirm({
            title: "도구 자동 승인", confirmLabel: "켜기", danger: true,
            message: "PC · Remote\\n\\n짚의 도구 자동 승인을 켤까요?" + "\\n명령 실행과 파일 변경".repeat(innerHeight < 400 ? 24 : 1),
          });
          const body = document.querySelector("#sheet-confirm .sheet-body");
          if (!body.clientHeight || body.scrollWidth > body.clientWidth) throw Error("Clipped confirmation body");
          const button = document.querySelector("#btn-confirm-${accept ? "ok" : "cancel"}");
          const { x, y, width, height } = button.getBoundingClientRect();
          const hit = document.elementFromPoint(x + width / 2, y + height / 2);
          if (hit !== button) throw Error("Unreachable " + button.id);
          hit.click();
          return answer;
        })()`);
        assert.equal(result, accept);
      }
      win.destroy();
    }
    console.log("Mobile confirmation sheet smoke passed");
  }).then(() => app.exit(0), error => { console.error(error); app.exit(1); });
}
