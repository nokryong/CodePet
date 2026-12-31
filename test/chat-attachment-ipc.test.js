const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const { ChatStore } = require("../src/chat/chat-store");
const { createChatFeature } = require("../src/chat/chat-ipc");
const { importAttachmentBuffer } = require("../src/chat/chat-attachments");
const { setLocale } = require("../src/ui-i18n");

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

function createDroppedAttachmentHarness(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-drop-ipc-"));
  const storeRoot = path.join(root, "store");
  const sourceDir = path.join(root, "source");
  fs.mkdirSync(sourceDir, { recursive: true });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const store = new ChatStore({ root: storeRoot }).init();
  const sessionId = store.createSession({}).id;
  const handlers = new Map();
  const ipcMain = {
    handle(channel, handler) {
      handlers.set(channel, handler);
    },
    on() {},
  };
  const feature = createChatFeature({
    store, storeRoot,
    electron: {
      ipcMain,
      dialog: {},
      BrowserWindow: class {},
      shell: {},
    },
  });
  feature.registerIpcHandlers();

  const handler = handlers.get("chat:attachments:add-dropped");
  assert.equal(typeof handler, "function");
  return {
    sourceDir,
    sessionId,
    invoke(paths) {
      return handler({}, { sessionId, paths });
    },
  };
}

function writeSource(sourceDir, name, data) {
  const filePath = path.join(sourceDir, name);
  fs.writeFileSync(filePath, data);
  return filePath;
}

test("드롭 IPC는 정상 경로 여러 개를 첨부로 등록한다", async (t) => {
  const harness = createDroppedAttachmentHarness(t);
  const note = writeSource(harness.sourceDir, "note.txt", "hello");
  const image = writeSource(harness.sourceDir, "screen.png", PNG_BYTES);

  const result = await harness.invoke([note, image]);

  assert.equal(result.ok, true);
  assert.deepEqual(result.attachments.map((entry) => entry.name), ["note.txt", "screen.png"]);
  assert.equal(result.errors.length, 0);
  assert.equal(result.pendingAttachments.length, 2);
});

test("드롭 IPC는 경로를 최대 10개까지만 처리한다", async (t) => {
  const harness = createDroppedAttachmentHarness(t);
  const paths = Array.from({ length: 12 }, (_, index) =>
    writeSource(harness.sourceDir, `file-${index + 1}.txt`, `content-${index + 1}`)
  );

  const result = await harness.invoke(paths);

  assert.equal(result.ok, true);
  assert.equal(result.attachments.length, 10);
  assert.deepEqual(
    result.attachments.map((entry) => entry.name),
    paths.slice(0, 10).map((filePath) => path.basename(filePath))
  );
  assert.equal(result.pendingAttachments.length, 10);
});

test("드롭 IPC는 문자열이 아닌 항목과 빈 경로를 걸러낸다", async (t) => {
  const harness = createDroppedAttachmentHarness(t);
  const first = writeSource(harness.sourceDir, "first.txt", "first");
  const second = writeSource(harness.sourceDir, "second.txt", "second");

  const result = await harness.invoke([null, first, "", "   ", 42, {}, second]);

  assert.equal(result.ok, true);
  assert.deepEqual(result.attachments.map((entry) => entry.name), ["first.txt", "second.txt"]);
  assert.equal(result.errors.length, 0);
});

test("드롭 IPC는 차단 파일을 errors로 돌리고 나머지는 계속 처리한다", async (t) => {
  const harness = createDroppedAttachmentHarness(t);
  const before = writeSource(harness.sourceDir, "before.txt", "before");
  const blocked = writeSource(harness.sourceDir, "blocked.exe", "MZ fake binary");
  const after = writeSource(harness.sourceDir, "after.txt", "after");

  const result = await harness.invoke([before, blocked, after]);

  assert.equal(result.ok, true);
  assert.deepEqual(result.attachments.map((entry) => entry.name), ["before.txt", "after.txt"]);
  assert.equal(result.errors.length, 1);
  assert.equal(result.errors[0].name, "blocked.exe");
  assert.match(result.errors[0].error, /실행 파일/);
  assert.equal(result.pendingAttachments.length, 2);
});

test("이미지 메뉴는 선택한 응답 이미지만 복사, 표시, 저장하거나 초안에 추가한다", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-image-menu-"));
  const store = new ChatStore({ root: path.join(root, "store") }).init();
  const sessionId = store.createSession({}).id;
  const otherSessionId = store.createSession({}).id;
  const sources = ["첫 그림.png", "두 번째 그림.png"].map((name, index) => {
    const bytes = Buffer.concat([PNG_BYTES, Buffer.from([index])]);
    const result = importAttachmentBuffer({
      name, data: bytes, attachmentsDir: store.attachmentsDir(sessionId), requireImage: true,
    });
    assert.equal(result.ok, true);
    return { bytes, ...result.attachment };
  });
  store.appendEvent(sessionId, {
    kind: "message",
    message: { id: "image-response", authorType: "agent", author: "codex", attachments: sources.map(({ bytes, ...entry }) => entry) },
  });
  const handlers = new Map();
  const copies = [];
  const reveals = [];
  const savePath = path.join(root, "copy.png");
  let saveCanceled = false;
  let saveOptions;
  let menu;
  let selection;
  class BrowserWindow {
    constructor() {
      this.webContents = { mainFrame: {}, copyImageAt: (...point) => copies.push(point) };
    }
    on() {}
    once() {}
    isDestroyed() { return false; }
    setMenuBarVisibility() {}
    getContentSize() { return [960, 720]; }
    loadFile(file) { this.webContents.mainFrame.url = pathToFileURL(file).href; }
  }
  const feature = createChatFeature({
    store,
    electron: {
      ipcMain: { handle: (name, handler) => handlers.set(name, handler), on() {} },
      BrowserWindow,
      Menu: {
        buildFromTemplate(items) {
          menu = items;
          return { popup({ callback }) {
            callback();
            if (selection != null && menu[selection].enabled !== false) menu[selection].click();
          } };
        },
      },
      shell: { showItemInFolder: (file) => reveals.push(file) },
      dialog: {
        async showSaveDialog(_window, options) {
          saveOptions = options;
          return { canceled: saveCanceled, filePath: savePath };
        },
      },
    },
  });
  t.after(async () => {
    await feature.shutdown();
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  feature.registerIpcHandlers();
  const { webContents } = feature.openWindow(sessionId);
  const event = { sender: webContents, senderFrame: webContents.mainFrame };
  const [first, second] = sources;
  const args = { sessionId, attachmentId: second.id, x: 125, y: 180 };
  const invoke = handlers.get("chat:attachments:image-menu");
  function choose(index) {
    selection = index;
    return invoke(event, args);
  }

  assert.deepEqual(await choose(null), { ok: true });
  assert.equal(menu.length, 4);
  assert.equal(menu[0].label, "채팅에 추가");
  assert.equal(menu[1].label, "이미지 복사");
  assert.match(menu[2].label, /에서 보기$/);
  assert.equal(menu[3].label, "다른 이름으로 저장…");
  assert.deepEqual(await choose(1), { ok: true });
  assert.deepEqual(copies, [[125, 180]]);
  assert.deepEqual(await choose(2), { ok: true });
  const sourcePath = path.join(store.attachmentsDir(sessionId), second.fileName);
  assert.deepEqual(reveals, [sourcePath]);

  saveCanceled = true;
  assert.deepEqual(await choose(3), { ok: true });
  assert.equal(fs.existsSync(savePath), false);
  saveCanceled = false;
  assert.deepEqual(await choose(3), { ok: true });
  assert.equal(saveOptions.defaultPath, second.name);
  assert.deepEqual(fs.readFileSync(savePath), second.bytes);

  const result = await choose(0);
  assert.equal(result.ok, true);
  assert.deepEqual(result.pendingAttachments.map(({ id, name }) => [id, name]), [[second.id, second.name]]);
  assert.equal((await choose(0)).pendingAttachments.length, 1);
  assert.equal(store.readMessagesPage(sessionId).messages.length, 1);
  assert.match((await invoke({ ...event, sender: {} }, args)).error, /채팅창에서만/);
  assert.match((await invoke(event, { ...args, x: -1 })).error, /위치/);
  assert.deepEqual(await invoke(event, { ...args, sessionId: otherSessionId }), { ok: true });
  store.patchConfig({ activeSessionId: otherSessionId });
  assert.match((await invoke(event, { ...args, sessionId: otherSessionId })).error, /첨부를 찾을 수 없습니다/);
  store.patchConfig({ activeSessionId: sessionId });

  fs.unlinkSync(path.join(store.attachmentsDir(sessionId), first.fileName));
  selection = 2;
  assert.equal((await invoke(event, { ...args, attachmentId: first.id })).ok, false);
  assert.deepEqual(reveals, [sourcePath]);

  setLocale(["en-US"]);
  try {
    store.readOnly = true;
    assert.deepEqual(await choose(0), { ok: true });
    assert.equal(menu[0].enabled, false);
    assert.equal(menu[0].label, "Add to chat");
    assert.equal(menu[1].label, "Copy image");
    assert.equal(menu[3].label, "Save as…");
  } finally {
    store.readOnly = false;
    setLocale(["ko"]);
  }
});

test("raw image preview returns original bytes for a user attachment, not another session or removed draft", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-original-image-"));
  const store = new ChatStore({ root: path.join(root, "store") }).init();
  const sessionId = store.createSession({}).id;
  const otherSessionId = store.createSession({}).id;
  const handlers = new Map();
  class BrowserWindow {
    constructor() { this.webContents = { mainFrame: {} }; }
    on() {}
    once() {}
    isDestroyed() { return false; }
    setMenuBarVisibility() {}
    loadFile(file) { this.webContents.mainFrame.url = pathToFileURL(file).href; }
  }
  const feature = createChatFeature({
    store, electron: { ipcMain: { handle: (name, fn) => handlers.set(name, fn), on() {} },
      BrowserWindow, shell: {}, dialog: {} },
  });
  t.after(async () => {
    await feature.shutdown();
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  feature.registerIpcHandlers();
  const { webContents } = feature.openWindow(sessionId);
  const event = { sender: webContents, senderFrame: webContents.mainFrame };
  const original = Buffer.concat([PNG_BYTES, Buffer.alloc(5 * 1024 * 1024, 0x42)]);
  const paste = handlers.get("chat:attachments:add-pasted");
  const preview = handlers.get("chat:attachments:preview");
  const remove = handlers.get("chat:attachments:remove");
  const pasted = await paste(event, { sessionId, images: [{ name: "original.png", data: original }] });
  const attachmentId = pasted.attachments[0].id;
  const args = { sessionId, attachmentId, raw: true };
  assert.equal((await preview(event, { ...args, raw: false })).ok, false, "thumbnail retains its existing size cap");
  assert.deepEqual(Buffer.from((await preview(event, args)).bytes), original);
  assert.equal((await preview(event, { ...args, sessionId: otherSessionId })).ok, false);
  assert.equal((await preview(event, { ...args, attachmentId: "../original.png" })).ok, false);
  assert.equal((await preview({}, args)).ok, false, "raw access requires the actual chat window");
  await remove(event, { sessionId, attachmentId });
  assert.equal((await preview(event, args)).ok, false, "removed unsent image is not accessible by its ID");
  const imported = importAttachmentBuffer({ name: "original.png", data: original, attachmentsDir: store.attachmentsDir(sessionId) });
  store.appendEvent(sessionId, { kind: "message", message: { id: "sent", authorType: "user", author: "user", attachments: [imported.attachment] } });
  assert.deepEqual(Buffer.from((await preview(event, args)).bytes), original);
  fs.unlinkSync(path.join(store.attachmentsDir(sessionId), imported.attachment.fileName));
  assert.equal((await preview(event, args)).ok, false);
});
