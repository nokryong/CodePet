const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { parseLocalLinkTarget } = require("../src/chat-local-path");
const { createLocalLinkActions, localPathForPlatform, isViewableFile } = require("../src/chat/chat-local-links");
const { createChatFeature } = require("../src/chat/chat-ipc");

test("unsafe Windows path forms cannot be used for filesystem access", () => {
  for (const value of [
    String.raw`\\host\share\picture.png`, "//host/share/picture.png", "C:relative.png",
    String.raw`\\?\C:\picture.png`, String.raw`\\.\C:\picture.png`,
    "C:/tmp/bad.exe:stream.png", "C:/tmp/CON.txt", "C:/tmp/COM¹.png", "C:/tmp/space. /picture.png",
    "file://host/share/picture.png", "file:///%2fhost/share/picture.png", "file:///C:/null%00.png",
    "file:///C:/file%ZZ.png",
  ]) {
    assert.equal(parseLocalLinkTarget(value), null, value);
    assert.throws(() => localPathForPlatform(value, "win32"), /지원하지 않는/, value);
  }
  assert.throws(() => localPathForPlatform("/tmp/photo.png", "win32"), /지원하지 않는/);
  assert.throws(() => localPathForPlatform("C:/tmp/photo.png", "linux"), /지원하지 않는/);
  assert.equal(localPathForPlatform("c:/tmp/../test//photo %20.png", "win32"), String.raw`C:\test\photo %20.png`);
});

test("native paths keep literal percent sequences and file URIs decode exactly once", () => {
  assert.equal(parseLocalLinkTarget("/tmp/100%20real.txt#L2"), "/tmp/100%20real.txt");
  assert.equal(parseLocalLinkTarget("file:///tmp/100%20real.txt#L2"), "/tmp/100 real.txt");
  assert.equal(parseLocalLinkTarget("file:///tmp/100%2520real.txt#L2"), "/tmp/100%20real.txt");
});

test("extension allowlist checks both the requested path and its resolved target", () => {
  const regular = { isFile: () => true, mode: 0o644 };
  for (const ext of [".PNG", ".html", ".pdf", ".mov", ".svg", ".txt"]) {
    assert.equal(isViewableFile("C:/sample" + ext, "C:/sample" + ext, regular, "win32"), true);
  }
  for (const ext of [".exe", ".msi", ".bat", ".cmd", ".ps1", ".vbs", ".js", ".mjs", ".cjs", ".sh",
    ".scr", ".lnk", ".reg", ".dll", ".url", ".zip", ""]) {
    const unsafe = "C:/sample" + ext;
    assert.equal(isViewableFile(unsafe, unsafe, regular, "win32"), false);
    assert.equal(isViewableFile("C:/sample.png", unsafe, regular, "win32"), false);
    assert.equal(isViewableFile(unsafe, "C:/sample.png", regular, "win32"), false);
  }
  const executable = { ...regular, mode: 0o755 };
  assert.equal(isViewableFile("/tmp/sample.html", "/tmp/sample.html", executable, "linux"), false);
  assert.equal(isViewableFile("/tmp/sample.html", "/tmp/sample.html", regular, "darwin"), true);
});

test("only safe files and folders open; blocked and missing links expose safe menu actions", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "codepet-local-links-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const resolve = (name) => path.join(root, name);
  const fixtures = ["한글 이미지 (1).png", "report.html", "shortcut.lnk", "unsafe.bat", "unsafe.exe"];
  for (const name of fixtures) await fs.writeFile(resolve(name), "fixture", { mode: 0o644 });

  const handled = [];
  let menu;
  const actions = createLocalLinkActions({
    shell: {
      openPath: async (file) => { handled.push(["open", file]); return ""; },
      showItemInFolder: (file) => handled.push(["reveal", file]),
    },
    Menu: { buildFromTemplate: (template) => ({ popup: () => { menu = template; } }) },
    clipboard: { writeText: (data) => handled.push(["copy", data]) },
    reportError: (_win, error) => handled.push(["error", error]),
  });
  const win = { isDestroyed: () => false };
  const enabled = () => menu.filter(({ type }) => type !== "separator").map((item) => item.enabled !== false);

  for (const file of [resolve(fixtures[0]), resolve(fixtures[1]), root]) {
    await actions.open(file, win);
    assert.deepEqual(handled.at(-1), ["open", localPathForPlatform(await fs.realpath(file), process.platform)]);
  }
  await actions.showMenu(resolve(fixtures[0]), win);
  const canChooseApplication = ["win32", "darwin"].includes(process.platform);
  assert.deepEqual(enabled(), [true, canChooseApplication, true, true]);
  if (!canChooseApplication) {
    assert.match(menu[1].label, /지원하지 않음/);
    await menu[1].click();
    assert.equal(handled.at(-1)[0], "error");
  }
  await menu[2].click();
  assert.deepEqual(handled.at(-1), ["reveal", localPathForPlatform(resolve(fixtures[0]), process.platform)]);
  menu.at(-1).click();
  assert.deepEqual(handled.at(-1), ["copy", localPathForPlatform(resolve(fixtures[0]), process.platform)]);
  await actions.showMenu(root, win);
  assert.deepEqual(enabled(), [true, false, true, true]);

  for (const name of fixtures.slice(2)) {
    const file = resolve(name);
    await assert.rejects(actions.open(file, win), /직접 열 수 없습니다/);
    await actions.showMenu(file, win);
    assert.deepEqual(enabled(), [false, false, true, true]);
    await menu[2].click();
    assert.deepEqual(handled.at(-1), ["reveal", localPathForPlatform(file, process.platform)]);
  }

  const missing = resolve("없는 그림.png");
  await assert.rejects(actions.open(missing, win), /찾을 수 없습니다/);
  await actions.showMenu(missing, win);
  assert.deepEqual(enabled(), [false, false, false, true]);
  menu.at(-1).click();
  assert.deepEqual(handled.at(-1), ["copy", localPathForPlatform(missing, process.platform)]);

  await actions.showMenu(resolve(fixtures[0]), win);
  await fs.unlink(resolve(fixtures[0]));
  await menu[0].click();
  assert.match(handled.at(-1)[1], /찾을 수 없습니다/);
  assert.equal(handled.filter(([action]) => action === "open").length, 3);
});

test("link IPC accepts only the real chat main frame and sends allowed web URLs to the browser", async (t) => {
  const handlers = new Map();
  const opened = [];
  const storeRoot = await fs.mkdtemp(path.join(os.tmpdir(), "codepet-chat-link-ipc-"));
  class BrowserWindow {
    constructor() { this.webContents = { mainFrame: {}, send() {} }; }
    on() {}
    once() {}
    isDestroyed() { return false; }
    setMenuBarVisibility() {}
    loadFile(file) { this.webContents.mainFrame.url = pathToFileURL(file).href; }
  }
  const feature = createChatFeature({
    storeRoot,
    electron: { ipcMain: { handle: (name, handler) => handlers.set(name, handler), on() {} },
      BrowserWindow, dialog: {}, shell: { openExternal: async (url) => opened.push(url) } },
  });
  t.after(async () => {
    await feature.shutdown();
    await fs.rm(storeRoot, { recursive: true, force: true });
  });
  feature.registerIpcHandlers();
  const { webContents } = feature.openWindow();
  const args = { path: path.join(os.tmpdir(), "codepet-missing-" + process.pid + ".png") };
  const invoke = handlers.get("chat:local-link:open");
  assert.match((await invoke({ sender: {}, senderFrame: webContents.mainFrame }, args)).error, /채팅창에서만/);
  assert.match((await invoke({ sender: webContents, senderFrame: { ...webContents.mainFrame } }, args)).error, /채팅창에서만/);
  const valid = { sender: webContents, senderFrame: webContents.mainFrame };
  assert.match((await invoke(valid, args)).error, /찾을 수 없습니다/);
  const openWeb = handlers.get("chat:web-link:open");
  for (const url of ["https://example.com/report?q=one%20two#intro", "localhost:8080/docs"]) {
    assert.deepEqual(await openWeb(valid, { url }), { ok: true });
  }
  for (const url of ["file:///C:/test.png", "javascript:alert(1)", "ms-settings:display", "//example.com/",
    "https:example.com", "https:///example.com", "https://user@example.com/", "https://exa\nmple.com/", "https://", null]) {
    assert.match((await openWeb(valid, { url })).error, /외부 주소/);
  }
  assert.match((await openWeb({ sender: {}, senderFrame: webContents.mainFrame }, { url: "https://example.com" })).error, /채팅창에서만/);
  assert.match((await openWeb({ sender: webContents, senderFrame: { ...webContents.mainFrame } }, { url: "https://example.com" })).error, /채팅창에서만/);
  webContents.mainFrame.url = "file:///different.html";
  assert.match((await invoke(valid, args)).error, /채팅창에서만/);
  assert.match((await openWeb(valid, { url: "https://example.com" })).error, /채팅창에서만/);
  assert.deepEqual(opened, ["https://example.com/report?q=one%20two#intro", "http://localhost:8080/docs"]);
});
