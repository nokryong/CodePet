// Run with: node scripts/smoke-remote-confirm.js
// A zero-height scroll container can hide both buttons even when their own rects look valid.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

// Runs in the offscreen renderer with the shipped settings UI and confirmation dialog.
async function checkToolApproval(access) {
  const store = codepetRemoteState.createRemoteState();
  const room = { id: "test", title: "Mobile", permissionMode: "workspace-write",
    agents: [{ id: "codex", name: "Codex", available: true, toolApprovalChoice: "manual",
      toolApproval: "manual", defaultToolApproval: "full" }] };
  const byId = id => document.getElementById(id);
  const dom = {
    sheetRoomSettings: byId("sheet-room-settings"), roomRenameForm: byId("room-rename-form"),
    settingsRoomTitle: byId("settings-room-title"), settingsPermissionGroup: byId("settings-permission-group"),
    settingsAgentList: byId("settings-agent-list"), roomSettingsError: byId("room-settings-error"),
    settingsRoomManage: byId("settings-room-manage"), roomChangesBtn: byId("btn-room-changes"),
    roomArchiveBtn: byId("btn-room-archive"),
  };
  const saved = [];
  const client = {
    getRoom: async () => ({ room, agentSettings: access }),
    updateRoom: async (id, patch) => {
      if (id !== room.id || patch.agentId !== "codex") throw Error("Wrong room or agent");
      saved.push([patch.toolApproval, patch.confirmToolApproval]);
      room.agents[0].toolApprovalChoice = patch.toolApproval;
      room.agents[0].toolApproval = patch.toolApproval === "default" ? "full" : patch.toolApproval;
      return { room };
    },
  };
  store.setConnection("connected");
  store.setRooms([room]);
  store.setActiveRoom(room.id);
  const ctx = { dom, store, state: { connectEpoch: 1, client }, uiText: globalThis.uiText,
    ui: { createAvatarElement: () => document.createElement("span") },
    remoteConfirm: (message, opts) => codepetRemoteDialog.confirm({ ...opts, message }) };
  const editor = codepetRemoteRoomSettings.createRemoteRoomSettings(ctx);
  const tick = () => new Promise(resolve => setTimeout(resolve, 20));
  const select = () => dom.settingsAgentList.querySelector(".agent-approval select");
  editor.openRoomSettingsSheet();
  await tick();
  for (const [choice, accept] of [["full", false], ["full", true], ["default", true]]) {
    const field = select();
    if (!field || field.closest("details") || field.disabled || !field.offsetHeight ||
        field.querySelector('option[value="' + choice + '"]')?.disabled !== false) throw Error("Approval selector unavailable");
    field.scrollIntoView({ block: "center" });
    const rect = field.getBoundingClientRect();
    if (rect.left < 0 || rect.right > innerWidth ||
        document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) !== field) throw Error("Clipped approval selector");
    field.value = choice;
    field.dispatchEvent(new Event("change", { bubbles: true }));
    if (byId("sheet-confirm").hidden) throw Error("Expected confirmation");
    byId(accept ? "btn-confirm-ok" : "btn-confirm-cancel").click();
    await tick();
    if (select().value !== (accept ? choice : "manual")) throw Error("Incorrect choice after confirmation");
  }
  dom.sheetRoomSettings.hidden = true;
  editor.openRoomSettingsSheet();
  await tick();
  if (select().value !== "default") throw Error("Choice lost on reopen");
  return saved;
}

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
    const { RemoteAuth } = require("../src/remote/remote-auth");
    const auth = new RemoteAuth({ dir: path.join(profile, "pairing") });
    const phone = auth.pair(auth.startPairing().code, "Test phone");
    const access = { ...auth.authenticate(phone.token), toolApprovalModes: true };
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
      assert.deepEqual(await js(`(${checkToolApproval})(${JSON.stringify(access)})`),
        [["full", "full"], ["default", "full"]]);
      win.destroy();
    }
    console.log("Mobile confirmation, direct full access, cancel, inheritance and reopen passed");
  }).then(() => app.exit(0), error => { console.error(error); app.exit(1); });
}
