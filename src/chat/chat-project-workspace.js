const { t: uiText } = require("../ui-i18n");
const fs = require("node:fs");
const { worktreeAvailability, createThreadWorktree, removeThreadWorktree } = require("./chat-worktrees");
const { normalizeGeneralSettings } = require("../appearance-settings");

function createChatProjectWorkspace({
  services, publicMeta, options, dialog, workspaceJobs, rooms, ensureStore, sessionsPayload,
  refreshRoomAgents, requireSession, closeWorkspaceTools,
}) {
  function requireWritableStore() {
    if (!ensureStore()) throw new Error(services.storeError || uiText("저장소를 사용할 수 없습니다."));
    if (services.store.readOnly) throw new Error(uiText("읽기 전용 저장소입니다."));
  }

  function requireStableWorkspace(sessionId) {
    if (workspaceJobs.has(sessionId)) throw new Error(uiText("작업 폴더에 변경을 반영하는 중입니다. 잠시 후 다시 시도해 주세요."));
  }

  function isEmptyThread(sessionId) {
    const queue = rooms.get(sessionId)?.turnState();
    return !(queue?.current || queue?.queue.length || queue?.deferred.length || services.store.readMessagesPage(sessionId, { limit: 1 }).messages.length);
  }

  function requireEmptyThread(sessionId) {
    if (!isEmptyThread(sessionId)) {
      throw new Error(uiText("메시지를 보내기 전 빈 스레드에서만 작업 환경을 바꿀 수 있습니다."));
    }
  }

  function updateThreadWorkspace(sessionId, patch, context) {
    if (services.workspaceTools?.sessionId === sessionId) closeWorkspaceTools();
    // Consume the opt-in once, when a new local thread receives its first workspace.
    // Reopening a room or changing the global setting never overwrites an agent's choice.
    const current = services.store.readMeta(sessionId);
    if (context && !context.canEnableAutoApprove && patch.permissionMode === "workspace-write"
        && current.permissionMode !== "workspace-write" && Object.values(current.agents || {}).some(agent => agent?.autoApprove)) {
      throw new Error(uiText("먼저 도구 자동 승인을 꺼 주세요."));
    }
    if (current.pendingToolAutoApprove && (patch.workspace || patch.projectId)) {
      patch = { ...patch, pendingToolAutoApprove: false };
      if (!context && patch.permissionMode === "workspace-write" && generalSettings().defaultToolAutoApprove) {
        patch.defaultToolAutoApprove = true;
        patch.agents = Object.fromEntries(Object.entries(current.agents).map(([id, config]) => [
          id, config.providerId === "local" || Object.hasOwn(config, "autoApprove") ? config : { ...config, autoApprove: true },
        ]));
      }
    }
    const meta = services.store.updateMeta(sessionId, patch);
    refreshRoomAgents(sessionId);
    return { meta: publicMeta(meta), ...sessionsPayload(context) };
  }

  function generalSettings() {
    return normalizeGeneralSettings(options.getGeneralSettings?.());
  }

  function requireProject(projectId) {
    const project = services.store.listProjects().find(({ id }) => id === projectId);
    if (!project) throw new Error(uiText("프로젝트를 찾을 수 없습니다."));
    return project;
  }

  async function useProjectWorktree(sessionId, project, patch = {}, availability, context) {
    const worktree = await createThreadWorktree(services.store.root, sessionId, project.path, availability);
    try {
      requireProject(project.id);
      return updateThreadWorkspace(sessionId, { ...patch, worktree, workspace: worktree.path }, context);
    } catch (error) {
      if (!services.store.readMeta(sessionId)?.worktree) await removeThreadWorktree(services.store.root, sessionId, worktree);
      throw error;
    }
  }

  async function setInitialProjectWorkspace(sessionId, projectId, context) {
    const defaults = generalSettings();
    const patch = { projectId, workspace: null, permissionMode: projectId ? defaults.defaultPermissionMode : "chat" };
    if (!projectId || defaults.defaultWorkspaceMode === "local") return updateThreadWorkspace(sessionId, patch, context);
    const project = requireProject(projectId);
    workspaceJobs.add(sessionId);
    try {
      const availability = await worktreeAvailability(project.path);
      requireProject(projectId);
      if (!availability.isRepo) return updateThreadWorkspace(sessionId, patch, context);
      try {
        return await useProjectWorktree(sessionId, project, patch, availability, context);
      } catch (error) {
        requireProject(projectId);
        return {
          ...updateThreadWorkspace(sessionId, { ...patch, permissionMode: "chat" }, context),
          worktreeNotice: uiText`기본 Worktree를 준비하지 못해 대화만 모드로 열었습니다. ${error.message}`,
        };
      }
    } finally {
      workspaceJobs.delete(sessionId);
    }
  }

  function requireIndependentWorkspace(sessionId) {
    requireWritableStore();
    requireSession(sessionId);
    requireStableWorkspace(sessionId);
    const meta = services.store.readMeta(sessionId);
    if (meta?.readOnly) throw new Error(uiText("읽기 전용 스레드입니다."));
    if (meta?.projectId || meta?.worktree) throw new Error(uiText("이 스레드는 프로젝트나 Worktree 폴더를 사용합니다."));
  }

  function requireStableProject(projectId) {
    for (const id of workspaceJobs) {
      if (services.store.readMeta(id)?.projectId === projectId) requireStableWorkspace(id);
    }
    for (const entry of services.store.listSessions()) {
      if (entry.projectId !== projectId) continue;
      const meta = services.store.readMeta(entry.id);
      if (meta?.worktree) continue;
      if (rooms.get(entry.id)?.turnState().current) {
        throw new Error(uiText("진행 중인 작업을 마친 뒤 프로젝트 폴더를 변경해 주세요."));
      }
      if (services.workspaceTools?.sessionId === entry.id && services.workspaceTools.terminal) {
        throw new Error(uiText("터미널 명령을 중지한 뒤 프로젝트 폴더를 변경해 주세요."));
      }
    }
  }

  async function chooseWorkspaceFolder(title, defaultPath = null) {
    // Workspace paths come from the native folder picker.
    const dialogOptions = { properties: ["openDirectory"], title };
    if (typeof defaultPath === "string" && defaultPath) {
      try {
        if (fs.statSync(defaultPath).isDirectory()) dialogOptions.defaultPath = defaultPath;
      } catch {}
    }
    const result = services.chatWindow && !services.chatWindow.isDestroyed()
      ? await dialog.showOpenDialog(services.chatWindow, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions);
    if (result.canceled || !result.filePaths?.[0]) return null;
    try {
      const workspace = fs.realpathSync(result.filePaths[0]);
      if (fs.statSync(workspace).isDirectory()) return workspace;
    } catch {}
    throw new Error(uiText("선택한 폴더를 확인할 수 없습니다."));
  }

  return {
    requireWritableStore, requireStableWorkspace, isEmptyThread, requireEmptyThread, updateThreadWorkspace,
    generalSettings, requireProject, useProjectWorktree, setInitialProjectWorkspace,
    requireIndependentWorkspace, requireStableProject, chooseWorkspaceFolder,
  };
}

module.exports = { createChatProjectWorkspace };
