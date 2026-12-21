const { t: uiText } = require("../../ui-i18n");
const fs = require("node:fs");
const path = require("node:path");
const { formatSessionMarkdown, safeExportFileName } = require("../chat-export");
const { removeThreadWorktree } = require("../chat-worktrees");

function registerSessionsIpc({
  services, publicMeta, dialog, workspaceJobs, legacyGeneratedImages, createThread, rooms,
  pendingAttachments, ensureStore, refreshProvidersInBackground, sessionsPayload, getActiveSessionId,
  setActiveSessionId, clearAttention, refreshRoomAgents, sessionState, requireSession, prepareRoomSettings,
  requireStableWorkspace, wrap, closeWorkspaceTools, register,
}) {
  register(
    "chat:sessions:select",
    wrap(async ({ sessionId }, _event, context) => {
      requireSession(sessionId);
      setActiveSessionId(sessionId, context);
      clearAttention(sessionId);
      if (context) {
        await prepareRoomSettings(sessionId);
        if (sessionId !== getActiveSessionId(context)) throw new Error(uiText("현재 스레드를 변경할 수 없습니다."));
      } else {
        refreshProvidersInBackground();
        refreshRoomAgents(sessionId);
      }
      return { ...sessionsPayload(context), providersLoading: !context && Boolean(services.providerRefresh), session: sessionState(sessionId, context) };
    })
  );

  register(
    "chat:sessions:search",
    wrap(async ({ query }) => {
      if (!ensureStore()) return { results: [] };
      const cleanQuery = typeof query === "string" ? query.trim() : "";
      return { results: cleanQuery ? await services.store.searchSessionsAsync(cleanQuery) : [] };
    })
  );

  register(
    "chat:sessions:rename",
    wrap(async ({ sessionId, title }) => {
      requireSession(sessionId);
      services.store.renameSession(sessionId, title);
      return { ...sessionsPayload(), meta: publicMeta(services.store.readMeta(sessionId)) };
    })
  );

  register(
    "chat:sessions:delete",
    wrap(async ({ sessionId }, _event, context) => {
      requireSession(sessionId);
      requireStableWorkspace(sessionId);
      const meta = services.store.readMeta(sessionId);
      if (services.store.readOnly || meta?.readOnly) throw new Error(uiText("읽기 전용 저장소입니다."));
      const room = rooms.get(sessionId);
      const tools = services.workspaceTools?.sessionId === sessionId ? services.workspaceTools : null;
      const wasInUse = Boolean(room?.turnState().current || tools?.terminal);
      if (room) {
        room.stopAllSilently();
        rooms.delete(sessionId);
      }
      pendingAttachments.delete(sessionId);
      context?.pendingAttachments.delete(sessionId);
      legacyGeneratedImages.delete(sessionId);
      if (tools) closeWorkspaceTools();
      let worktreeNotice;
      workspaceJobs.add(sessionId);
      try {
        if (meta?.worktree) {
          if (!wasInUse && await removeThreadWorktree(services.store.root, sessionId, meta.worktree)) {
            services.store.updateMeta(sessionId, { worktree: null, workspace: null });
          } else {
            worktreeNotice = uiText`변경이 남아 있거나 사용 중인 Worktree를 보존했습니다. ${meta.worktree.path}`;
          }
        }
        services.store.deleteSession(sessionId);
      } finally {
        workspaceJobs.delete(sessionId);
      }
      await services.traceStore?.discard(sessionId).catch(() => {});
      let nextId = getActiveSessionId(context);
      if (!nextId && !services.store.readOnly) {
        nextId = createThread({}, { local: !context }).id;
      }
      if (nextId) setActiveSessionId(nextId, context);
      return { ...sessionsPayload(context), session: nextId ? sessionState(nextId, context) : null, worktreeNotice };
    })
  );

  register(
    "chat:session:export",
    wrap(async ({ sessionId }, _event, context) => {
      requireSession(sessionId);
      const meta = services.store.readMeta(sessionId);
      if (context) {
        const session = services.store.getSession(sessionId);
        if (!session) throw new Error(uiText("스레드를 찾을 수 없습니다."));
        return { fileName: safeExportFileName(meta?.title), markdown: formatSessionMarkdown(session.meta, session.messages) };
      }
      const saveOptions = {
        title: uiText("채팅 스레드 내보내기"),
        defaultPath: safeExportFileName(meta?.title),
        buttonLabel: uiText("내보내기"),
        filters: [{ name: "Markdown", extensions: ["md"] }],
        properties: ["createDirectory", "showOverwriteConfirmation"],
      };
      const owner = services.chatWindow && !services.chatWindow.isDestroyed() ? services.chatWindow : null;
      const result = owner
        ? await dialog.showSaveDialog(owner, saveOptions)
        : await dialog.showSaveDialog(saveOptions);
      if (result.canceled || !result.filePath) return { canceled: true };

      const session = services.store.getSession(sessionId);
      if (!session) throw new Error(uiText("스레드를 찾을 수 없습니다."));
      const markdown = formatSessionMarkdown(session.meta, session.messages);
      await fs.promises.writeFile(result.filePath, markdown, "utf8");
      return { canceled: false, fileName: path.basename(result.filePath) };
    })
  );
}

module.exports = { registerSessionsIpc };
