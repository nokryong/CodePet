const { t: uiText } = require("../ui-i18n");
const fs = require("node:fs");
const path = require("node:path");
const { importAttachment, importAttachmentBuffer, readImagePreview } = require("./chat-attachments");
const { readVerifiedImageFile } = require("./chat-response-images");

function createChatAttachmentService({
  services, publicAttachment, dialog, shell, Menu, legacyGeneratedImages, pendingAttachments, ensureStore,
  getActiveSessionId, requireSession, requireWritableStore, requireLocalLinkWindow,
}) {
  function pendingFor(sessionId, context) {
    const all = context?.pendingAttachments || pendingAttachments;
    if (!all.has(sessionId)) all.set(sessionId, new Map());
    return all.get(sessionId);
  }

  // 세션 대화에 이미 저장된 첨부에서 id로 내부 레코드를 찾습니다(미리보기용).
  function findAttachmentRecord(sessionId, attachmentId, context) {
    const pending = pendingFor(sessionId, context).get(attachmentId);
    if (pending) return pending;
    if (!ensureStore()) return null;
    let before = null;
    do {
      const page = services.store.readMessagesPage(sessionId, { before });
      for (const message of page.messages) {
        for (const attachment of message.attachments || []) {
          if (attachment.id === attachmentId) return attachment;
        }
      }
      if (!page.hasMore) break;
      before = page.before;
    } while (before !== null);
    return null;
  }

  function attachmentImageSource(sessionId, attachmentId, context) {
    const id = String(attachmentId || "");
    if (id.startsWith("legacy-img:")) {
      const entry = legacyGeneratedImages.get(sessionId)?.get(id);
      if (!entry) throw new Error(uiText("원본 이미지가 삭제되었어요."));
      return {
        name: path.basename(entry.filePath), filePath: entry.filePath,
        read: (raw) => readVerifiedImageFile(entry.filePath, { raw }),
      };
    }
    const record = findAttachmentRecord(sessionId, id, context);
    if (!record?.fileName) throw new Error(uiText("첨부를 찾을 수 없습니다."));
    const attachmentsDir = services.store.attachmentsDir(sessionId);
    return {
      name: record.name || record.fileName, filePath: path.join(attachmentsDir, record.fileName),
      read: (raw) => readImagePreview({ attachmentsDir, fileName: record.fileName, raw }),
    };
  }

  async function showAttachmentImageMenu({ sessionId, attachmentId, x, y }, event) {
    const win = requireLocalLinkWindow(event);
    requireSession(sessionId);
    if (sessionId !== getActiveSessionId()) return {};
    const [width, height] = win.getContentSize();
    if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || x < 0 || y < 0 || x >= width || y >= height) {
      throw new Error(uiText("이미지 위치를 확인할 수 없어요."));
    }
    const source = attachmentImageSource(sessionId, attachmentId);
    const reveal = process.platform === "win32" ? uiText("탐색기에서 보기")
      : process.platform === "darwin" ? uiText("Finder에서 보기") : uiText("파일 관리자에서 보기");
    const action = await new Promise((resolve) => {
      const choose = (value) => () => resolve(value);
      Menu.buildFromTemplate([
        { label: uiText("채팅에 추가"), enabled: !services.store.readOnly && !services.store.readMeta(sessionId)?.readOnly, click: choose("attach") },
        { label: uiText("이미지 복사"), click: choose("copy") },
        { label: reveal, click: choose("reveal") },
        { label: uiText("다른 이름으로 저장…"), click: choose("save") },
      ]).popup({ window: win, callback: () => setImmediate(() => resolve(null)) });
    });
    if (!action || win.isDestroyed() || sessionId !== getActiveSessionId()) return {};
    if (action === "copy") {
      win.webContents.copyImageAt(x, y);
      return {};
    }

    requireSession(sessionId);
    const { ok, bytes, error } = source.read(true);
    if (!ok) throw new Error(error);
    if (action === "attach") {
      requireWritableStore();
      if (services.store.readMeta(sessionId)?.readOnly) throw new Error(uiText("읽기 전용 스레드입니다."));
      const result = importPastedImages(sessionId, [{ name: source.name, data: bytes }]);
      if (result.errors.length) throw new Error(result.errors[0].error);
      return result;
    }
    if (action === "reveal") {
      shell.showItemInFolder(source.filePath);
      return {};
    }

    const filename = path.win32.basename(source.name) || path.basename(source.filePath);
    const save = await dialog.showSaveDialog(win, { title: uiText("이미지 사본 저장"), defaultPath: filename });
    if (!save.canceled && save.filePath) {
      try { await fs.promises.writeFile(save.filePath, bytes); }
      catch { throw new Error(uiText("이미지 사본을 저장하지 못했어요.")); }
    }
    return {};
  }

  function importPaths(sessionId, filePaths) {
    const pending = pendingFor(sessionId);
    const attachments = [];
    const errors = [];
    let sessionBytes = services.store.sessionAttachmentsSize(sessionId);
    for (const filePath of filePaths.slice(0, 10)) {
      const result = importAttachment({
        sourcePath: filePath,
        attachmentsDir: services.store.attachmentsDir(sessionId),
        currentSessionBytes: sessionBytes,
      });
      if (result.ok) {
        sessionBytes += result.addedBytes;
        pending.set(result.attachment.id, result.attachment);
        attachments.push(publicAttachment(result.attachment));
      } else {
        errors.push({ name: path.basename(String(filePath)), error: result.error });
      }
    }
    return {
      attachments,
      errors,
      pendingAttachments: [...pending.values()].map(publicAttachment),
    };
  }

  function importPastedImages(sessionId, images, context, requireImage = true) {
    const pending = pendingFor(sessionId, context);
    const attachments = [];
    const errors = [];
    let sessionBytes = services.store.sessionAttachmentsSize(sessionId);
    for (const [index, image] of images.entries()) {
      const name = typeof image?.name === "string" && image.name.trim()
        ? image.name.slice(0, 160)
        : `붙여넣은-이미지-${index + 1}.png`;
      const result = importAttachmentBuffer({
        name,
        data: image?.data,
        attachmentsDir: services.store.attachmentsDir(sessionId),
        currentSessionBytes: sessionBytes,
        requireImage,
      });
      if (result.ok) {
        sessionBytes += result.addedBytes;
        pending.set(result.attachment.id, result.attachment);
        attachments.push(publicAttachment(result.attachment));
      } else {
        errors.push({ name: path.basename(name), error: result.error });
      }
    }
    return {
      attachments,
      errors,
      pendingAttachments: [...pending.values()].map(publicAttachment),
    };
  }

  return {
    pendingFor, attachmentImageSource, showAttachmentImageMenu, importPaths, importPastedImages,
  };
}

module.exports = { createChatAttachmentService };
