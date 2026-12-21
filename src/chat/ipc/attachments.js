const { t: uiText } = require("../../ui-i18n");

function registerAttachmentsIpc({
  services, publicAttachment, ipcMain, dialog, pendingFor, attachmentImageSource, showAttachmentImageMenu,
  requireSession, requireWritableStore, wrap, requireLocalLinkWindow, importPaths, importPastedImages,
  register,
}) {
  ipcMain.handle(
    "chat:attachments:add",
    wrap(async ({ sessionId }) => {
      requireSession(sessionId);
      const result = await dialog.showOpenDialog(services.chatWindow || undefined, {
        properties: ["openFile", "multiSelections"],
        title: uiText("첨부할 파일 선택"),
      });
      if (result.canceled) return { attachments: [], errors: [] };
      return importPaths(sessionId, result.filePaths || []);
    })
  );

  ipcMain.handle(
    "chat:attachments:add-dropped",
    wrap(async ({ sessionId, paths }) => {
      requireSession(sessionId);
      const cleanPaths = (Array.isArray(paths) ? paths : [])
        .filter((entry) => typeof entry === "string" && entry.trim())
        .slice(0, 10);
      return importPaths(sessionId, cleanPaths);
    })
  );

  register(
    "chat:attachments:add-pasted",
    wrap(async ({ sessionId, images, files }, _event, context) => {
      requireSession(sessionId);
      if (context) {
        requireWritableStore();
        if (services.store.readMeta(sessionId)?.readOnly) throw new Error(uiText("읽기 전용 스레드입니다."));
      }
      const records = context && files ? files : images;
      return importPastedImages(sessionId, Array.isArray(records) ? records.slice(0, 10) : [], context, !(context && files));
    })
  );

  register(
    "chat:attachments:remove",
    wrap(async ({ sessionId, attachmentId }, _event, context) => {
      requireSession(sessionId);
      const pending = pendingFor(sessionId, context);
      pending.delete(String(attachmentId || ""));
      return { pendingAttachments: [...pending.values()].map(publicAttachment) };
    })
  );

  register(
    "chat:attachments:preview",
    wrap(async ({ sessionId, attachmentId, raw }, event, context) => {
      if (raw === true && !context) requireLocalLinkWindow(event);
      requireSession(sessionId);
      const preview = attachmentImageSource(sessionId, attachmentId, context).read(raw === true);
      if (!preview.ok) return preview;
      if (raw === true && context) return { base64: Buffer.from(preview.bytes).toString("base64"), mime: preview.mime };
      return raw === true ? { bytes: preview.bytes, mime: preview.mime } : { dataUrl: preview.dataUrl };
    })
  );
  ipcMain.handle("chat:attachments:image-menu", wrap(showAttachmentImageMenu));
}

module.exports = { registerAttachmentsIpc };
