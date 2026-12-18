// node scripts/smoke-device-room.js — real renderer, synthetic IPC, no personal data.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const electron = require("electron");

if (!process.versions.electron) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-room-ui-"));
  try {
    const run = require("node:child_process").spawnSync(electron, [__filename, profile], {
      stdio: "inherit", windowsHide: true, timeout: 45000,
    });
    if (run.error) throw run.error;
    process.exitCode = run.status ?? 1;
  } finally {
    fs.rmSync(profile, { recursive: true, maxRetries: 8, retryDelay: 150 });
  }
} else {
  const { app, BrowserWindow, ipcMain } = electron;
  app.setPath("userData", process.argv[2]);
  app.disableHardwareAcceleration();
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const agents = ["codex", "claude", "agy"].map((id, index) => ({
    id, providerId: id, name: ["지피티", "클로드", "제미나이"][index], aliases: [id], mention: id,
    available: true, enabled: true, model: "default", effort: "default",
  }));
  const devices = ["workstation-office", "laptop-home"].map((name, index) => ({
    id: name, name, joined: true, online: true, self: !index,
    agents: agents.map(a => ({ ...a, id: name + ":" + a.id, mention: name + "-" + a.mention })),
  }));
  const room = { ok: true, joined: true, devices, mainId: devices[0].agents[0].id,
    workspace: "", messages: [], approvals: [] };
  const session = { meta: { id: "fixture" }, messages: [], agents, history: {}, typing: [] };
  ipcMain.handle("chat:state", () => ({ ok: true, activeSessionId: "fixture", session,
    sessions: [{ id: "fixture", title: "일반 대화", updatedAt: Date.now() }], providers: [], providersLoading: true }));
  ipcMain.handle("chat:providers:refresh", () => ({ ok: true, providers: [] }));
  ipcMain.handle("chat:remote:pcs:list", () => ({ ok: true, pcs: [] }));
  ipcMain.handle("chat:device-room", () => room);
  ipcMain.on("ui:get-locale", event => { event.returnValue = "ko"; });

  async function run() {
    const src = path.join(__dirname, "..", "src");
    const win = new BrowserWindow({ show: false, frame: false, width: 1024, height: 720,
      webPreferences: { preload: path.join(src, "chat-preload.js"), offscreen: true,
        backgroundThrottling: false, contextIsolation: true, nodeIntegration: false } });
    const errors = [];
    win.webContents.on("console-message", e => { if (e.level === "error") errors.push(e.message); });
    const js = code => win.webContents.executeJavaScript(code);
    async function until(condition) {
      for (let i = 0; i < 100; i++) {
        if (await js(condition)) return;
        await pause(30);
      }
      throw new Error(JSON.stringify({ condition, errors }));
    }
    await win.loadFile(path.join(src, "chat.html"));
    await until("!!document.querySelector('.session-select')");
    await js("document.getElementById('btn-device-room').click()");
    await until("!!document.querySelector('.device-room-mention')");
    const reply = { id: "m-answer", ts: Date.now(), agentId: devices[1].agents[0].id,
      authorName: "laptop-home-codex", mine: false, streaming: true, text: "안녕" };
    room.messages.push({ id: "m-user", ts: Date.now(), text: "안녕", mine: true }, reply);
    win.webContents.send("chat:device-room:changed", room);
    await until("!!document.querySelector('.device-room-message.is-streaming')");
    reply.streaming = false;
    reply.text = "안녕하세요. **기기간 대화**를 시작할게요.";
    reply.contentParts = [{ type: "text", text: reply.text },
      { type: "emoticon", key: "좋은데", file: "좋은데.webp", folder: "gpt" }];
    win.webContents.send("chat:device-room:changed", room);
    await until("!document.querySelector('.device-room-message.is-streaming') && document.querySelectorAll('.device-room-message').length === 2");
    await until("document.querySelector('.device-room-message .message-emoticon')?.naturalWidth > 0 && !!document.querySelector('.device-room-message strong')");
    for (const [width, mode, font] of [[1024, "light", 13], [560, "dark", 16], [420, "light", 16]]) {
      win.setContentSize(width, 720);
      await js(`window.codepetTheme.applyThemeToDocument(document.documentElement, {
        colorMode: "${mode}", accentColor: "#3167ba", accentPreset: "custom", uiFontSize: ${font}, fontSize: ${font}
      }); true`);
      await pause(280);
      const metrics = await js(`(() => {
        const page = document.querySelector("#device-room-page");
        const box = page.querySelector(".device-room-composer-box");
        const row = page.querySelector(".device-room-mentions");
        const more = page.querySelector(".device-room-more-btn");
        const send = page.querySelector(".device-room-send");
        const selected = document.querySelector(".session-item.is-active");
        const badges = [...row.querySelectorAll(".device-room-device-badge")];
        return { width: innerWidth, overflow: document.documentElement.scrollWidth - innerWidth,
          badges: badges.map(b => b.textContent).join(""),
          doubleSelection: !!selected && getComputedStyle(selected).backgroundColor !== "rgba(0, 0, 0, 0)",
          clipped: row.scrollWidth - row.clientWidth, inline: row.children.length,
          extra: more.hidden ? 0 : Number(more.textContent.slice(1)), bottom: box.getBoundingClientRect().bottom,
          send: send.getBoundingClientRect().right, mode: document.documentElement.dataset.colorMode,
          accent: getComputedStyle(document.documentElement).getPropertyValue("--accent") };
      })()`);
      console.log(JSON.stringify(metrics));
      if (process.env.CODEPET_ROOM_CAPTURE === "1") {
        const image = await win.webContents.capturePage(undefined, { stayHidden: true });
        console.log("SCREEN " + image.toPNG().toString("base64"));
      }
      if (metrics.doubleSelection || metrics.badges !== "111222".slice(0, metrics.inline) ||
          metrics.clipped > 1 || metrics.overflow > 1 || metrics.inline + metrics.extra !== 6 ||
          metrics.bottom > 721 || metrics.send > width + 1 || metrics.send < 1 || metrics.mode !== mode) {
        errors.push(metrics);
      }
    }
    for (let i = 0; i < 2; i++) {
      const id = "tablet-" + i;
      devices.push({ id, name: id, joined: true, online: true,
        agents: agents.map(a => ({ ...a, id: id + ":" + a.id, mention: id + "-" + a.mention })) });
    }
    win.webContents.send("chat:device-room:changed", room);
    await until("!document.querySelector('.device-room-more-btn').hidden");
    assert.ok(await js(`(() => {
      const row = document.querySelector('.device-room-mentions');
      const extra = Number(document.querySelector('.device-room-more-btn').textContent.slice(1));
      return row.scrollWidth <= row.clientWidth + 1 && row.children.length + extra === 12;
    })()`));
    await js("document.querySelector('.device-room-more-btn').click()");
    await until("!!document.querySelector('.device-room-more-row')");
    await js("document.querySelector('.device-room-more-row').click()");
    assert.match(await js("document.querySelector('.device-room-input').value"), /@(workstation-office|laptop-home|tablet-\d)-/);
    win.destroy();
    assert.deepEqual(errors, []);
  }
  app.whenReady().then(run).then(() => app.quit(), error => { console.error(error); app.exit(1); });
}
