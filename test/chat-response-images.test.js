const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { captureResponseImages } = require("../src/chat/chat-response-images");
const { readImagePreview } = require("../src/chat/chat-attachments");

test("response imports only verified image references within the current workspace", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-response-images-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspace = path.join(root, "work");
  const attachmentsDir = path.join(root, "attachments");
  fs.mkdirSync(workspace);
  const png = fs.readFileSync(path.join(__dirname, "..", "build", "icon.png"));
  fs.writeFileSync(path.join(workspace, "차트 (1).png"), png);
  fs.writeFileSync(path.join(workspace, "second.png"), Buffer.concat([png, Buffer.from([1])]));
  fs.writeFileSync(path.join(workspace, "imitation.png"), "not an image");
  fs.writeFileSync(path.join(root, "outside.png"), png);
  try { fs.symlinkSync(root, path.join(workspace, "linked"), process.platform === "win32" ? "junction" : "dir"); } catch {}
  const text = [
    "Two results: ![첫 차트](<차트 (1).png>) and ![Second](second.png)",
    "`![inline code](second.png)`",
    "```md", "![fenced](second.png)", "```",
    "![outside](../outside.png) ![linked](linked/outside.png) ![remote](https://example.test/p.png)",
    "![invalid](imitation.png)",
  ].join("\r\n");
  const output = captureResponseImages({ text, workspace, attachmentsDir, sessionBytes: 0, nativeImages: new Set() });
  assert.deepEqual(output.attachments.map(image => image.alt), ["첫 차트", "Second"]);
  assert.equal(output.skipped, 1);
  assert.doesNotMatch(output.text, /\[첫 차트\]|\[Second\]/);
  for (const label of ["inline code", "fenced", "outside", "linked", "remote", "invalid"]) assert.ok(output.text.includes(`[${label}]`));
  const preview = readImagePreview({ attachmentsDir, fileName: output.attachments[0].fileName, raw: true });
  assert.equal(preview.mime, "image/png");
  assert.deepEqual(Buffer.from(preview.bytes), png);
});

test("legacy generated image links resolve only files owned by the current conversation (single, multi, deleted, and foreign)", async t => {
  const { ChatStore } = require("../src/chat/chat-store");
  const { createChatFeature } = require("../src/chat/chat-ipc");
  const { extractLegacyGeneratedImages } = require("../src/chat/chat-response-images");

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-legacy-images-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const storeRoot = path.join(root, "store");
  const runtimeRoot = path.join(storeRoot, "runtime", "codex");
  const homeHash = "a".repeat(64);
  const myThreadId = "01a2348c-e69f-7851-9678-7be2886fff1f";
  const otherThreadId = "99a2348c-e69f-7851-9678-7be2886fff99";
  const myDir = path.join(runtimeRoot, homeHash, "generated_images", myThreadId);
  const otherDir = path.join(runtimeRoot, homeHash, "generated_images", otherThreadId);
  const workspace = path.join(root, "workspace");
  fs.mkdirSync(myDir, { recursive: true });
  fs.mkdirSync(otherDir, { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });

  const png = fs.readFileSync(path.join(__dirname, "..", "build", "icon.png"));
  const png2 = Buffer.concat([png, Buffer.from([2])]);
  const img1 = path.join(myDir, "exec-one.png");
  const img2 = path.join(myDir, "exec-two.png");
  const imgLaterDeleted = path.join(myDir, "exec-temp.png");
  const imgAlreadyDeleted = path.join(myDir, "exec-deleted.png");
  const otherImg = path.join(otherDir, "exec-secret.png");
  const fakeImg = path.join(myDir, "exec-fake.png");
  const workImg = path.join(workspace, "plain-link.png");
  fs.writeFileSync(img1, png);
  fs.writeFileSync(img2, png2);
  fs.writeFileSync(imgLaterDeleted, png);
  fs.writeFileSync(otherImg, png);
  fs.writeFileSync(fakeImg, "not a png");
  fs.writeFileSync(workImg, png);

  const toForward = (p) => p.replace(/\\/g, "/");

  // Unit check: foreign thread, fake image, plain workspace link, and fenced code are rejected
  const direct = extractLegacyGeneratedImages({
    text: [
      `[첫 이미지](${toForward(img1)})`,
      `[다른 방](${toForward(otherImg)})`,
      `[가짜](${toForward(fakeImg)})`,
      `[워크스페이스 일반 링크](${toForward(workImg)})`,
      "```",
      toForward(img2),
      "```",
    ].join("\n"),
    workspace,
    codexRuntimeRoot: runtimeRoot,
    nativeSessionIds: new Set([myThreadId]),
  });
  assert.equal(direct.length, 1);
  // /var on macOS and shortened Windows temp paths can alias the trusted root.
  const alias = path.join(root, "runtime-alias");
  fs.symlinkSync(runtimeRoot, alias, process.platform === "win32" ? "junction" : "dir");
  const aliased = path.join(alias, path.relative(runtimeRoot, img1));
  const throughAlias = extractLegacyGeneratedImages({ text: `[원본](${toForward(aliased)})`,
    codexRuntimeRoot: alias, nativeSessionIds: new Set([myThreadId]) });
  assert.equal(throughAlias.length, 1);
  assert.equal(throughAlias[0].filePath, fs.realpathSync.native(img1));
  assert.equal(direct[0].status, "ready");
  assert.equal(direct[0].name, "exec-one.png");

  // Full IPC integration: single, multiple, deleted before load, deleted after load, foreign ignored
  const store = new ChatStore({ root: storeRoot }).init();
  const session = store.createSession({ workspace });
  fs.writeFileSync(
    path.join(store.sessionDir(session.id), "native-sessions.json"),
    JSON.stringify({ codex: { scope: "new-model", token: "t", cliSessionId: crypto.randomUUID(), lastMessageId: null } })
  );
  store.appendEvent(session.id, { kind: "cli-session", providerId: "codex", agentId: "codex", cliSessionId: myThreadId });

  // Message 1: single legacy generated image link
  store.appendEvent(session.id, {
    kind: "message",
    message: {
      id: "m-single",
      author: "codex",
      authorType: "agent",
      text: `이미지를 생성했어요. [생성된 원본 PNG](${toForward(img1)})`,
      ts: 1,
    },
  });
  // Message 2: multiple legacy images (deduplicated) + foreign thread link (must be ignored)
  store.appendEvent(session.id, {
    kind: "message",
    message: {
      id: "m-multi",
      author: "codex",
      authorType: "agent",
      text: `두 장입니다: [첫째](${toForward(img1)}) ${toForward(img1)} [둘째](${toForward(img2)}) [남의 것](${toForward(otherImg)})`,
      ts: 2,
    },
  });
  // Message 3: already-deleted original + later-deleted original
  store.appendEvent(session.id, {
    kind: "message",
    message: {
      id: "m-deleted",
      author: "codex",
      authorType: "agent",
      text: `[삭제됨](${toForward(imgAlreadyDeleted)}) [곧 삭제됨](${toForward(imgLaterDeleted)})`,
      ts: 3,
    },
  });
  // Message 4: user message linking generated image must NOT render as agent gallery
  store.appendEvent(session.id, {
    kind: "message",
    message: {
      id: "m-user",
      author: "user",
      authorType: "user",
      text: `[유저 링크](${toForward(img1)})`,
      ts: 4,
    },
  });

  const handlers = new Map();
  const feature = createChatFeature({
    store,
    capabilityService: { discover: async () => [], list: () => [], getRecord: () => null },
    electron: {
      ipcMain: { handle: (channel, handler) => handlers.set(channel, handler), on() {} },
      dialog: {},
      BrowserWindow: class {},
      shell: {},
    },
  });
  t.after(() => feature.shutdown());
  feature.registerIpcHandlers();

  const stateRes = await handlers.get("chat:sessions:select")({}, { sessionId: session.id });
  assert.equal(stateRes.ok, true);
  const byId = new Map(stateRes.session.messages.map((m) => [m.id, m]));

  // Single image
  const singleImages = byId.get("m-single").attachments;
  assert.equal(singleImages.length, 1);
  assert.equal(singleImages[0].kind, "image");
  assert.equal(singleImages[0].alt, "생성된 원본 PNG");
  assert.equal(singleImages[0].missing, undefined);

  // Multiple images (deduplicated, foreign excluded)
  const multiImages = byId.get("m-multi").attachments;
  assert.equal(multiImages.length, 2);
  assert.deepEqual(multiImages.map((i) => i.name), ["exec-one.png", "exec-two.png"]);

  // Deleted original (already deleted = missing:true) + still-present temp image
  const deletedImages = byId.get("m-deleted").attachments;
  assert.equal(deletedImages.length, 2);
  assert.equal(deletedImages[0].name, "exec-deleted.png");
  assert.equal(deletedImages[0].missing, true);
  assert.equal(deletedImages[1].name, "exec-temp.png");
  assert.equal(deletedImages[1].missing, undefined);

  // User message untouched
  assert.equal(byId.get("m-user").attachments.length, 0);

  // Preview IPC succeeds for verified existing legacy image
  const previewOk = await handlers.get("chat:attachments:preview")({}, {
    sessionId: session.id,
    attachmentId: singleImages[0].id,
  });
  assert.equal(previewOk.ok, true);
  assert.match(previewOk.dataUrl, /^data:image\/png;base64,/);

  // Preview IPC rejects gracefully when original is deleted AFTER session load
  fs.unlinkSync(imgLaterDeleted);
  const previewDeleted = await handlers.get("chat:attachments:preview")({}, {
    sessionId: session.id,
    attachmentId: deletedImages[1].id,
  });
  assert.equal(previewDeleted.ok, false);
  assert.equal(previewDeleted.missing, true);
  assert.match(previewDeleted.error, /삭제/);

  // Preview IPC rejects unregistered/foreign legacy ID
  const previewForeign = await handlers.get("chat:attachments:preview")({}, {
    sessionId: session.id,
    attachmentId: "legacy-img:0000000000000000",
  });
  assert.equal(previewForeign.ok, false);
});
