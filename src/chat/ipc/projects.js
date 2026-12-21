const { t: uiText } = require("../../ui-i18n");
const { worktreeAvailability, removeThreadWorktree } = require("../chat-worktrees");
const { createCompetition } = require("../chat-competition");

function registerProjectsIpc({
  services, publicMeta, workspaceJobs, discoverParticipants, createThread, rooms,
  refreshProvidersInBackground, broadcast, sessionsPayload, getActiveSessionId, setActiveSessionId, getRoom,
  refreshRoomAgents, sessionState, requireSession, activeWorkspace, checkFastMode, prepareRoomSettings,
  requireWritableStore, requireStableWorkspace, isEmptyThread, requireEmptyThread, updateThreadWorkspace,
  generalSettings, requireProject, useProjectWorktree, setInitialProjectWorkspace,
  requireIndependentWorkspace, requireStableProject, chooseWorkspaceFolder, wrap, requireLocalLinkWindow,
  closeWorkspaceTools, register,
}) {
  register(
    "chat:sessions:create",
    wrap(async ({ projectId = null, inheritProject = false, folderId = null }, _event, context) => {
      requireWritableStore();
      const activeId = inheritProject === true ? getActiveSessionId(context) : null;
      const targetProject = inheritProject === true ? (activeId && services.store.readMeta(activeId)?.projectId) || null : projectId;
      if (folderId != null) services.store.requireFolder(targetProject, folderId);
      if (targetProject != null) services.store.updateProject(targetProject, { collapsed: false });
      const meta = createThread({ projectId: targetProject }, { local: !context });
      if (folderId != null && targetProject != null) services.store.setSessionFolder(meta.id, folderId);
      const initial = targetProject ? await setInitialProjectWorkspace(meta.id, targetProject, context) : null;
      setActiveSessionId(meta.id, context);
      if (context) await prepareRoomSettings(meta.id);
      else refreshProvidersInBackground();
      return {
        ...sessionsPayload(context), providersLoading: !context && Boolean(services.providerRefresh), session: sessionState(meta.id, context),
        worktreeNotice: initial?.worktreeNotice,
      };
    })
  );

  register(
    "chat:sessions:fork",
    wrap(async ({ sessionId, untilMessageId = null }, _event, context) => {
      requireWritableStore();
      requireSession(sessionId);
      requireStableWorkspace(sessionId);
      const source = services.store.readMeta(sessionId);
      if (source?.projectId != null) services.store.updateProject(source.projectId, { collapsed: false });
      const targetMessageId = typeof untilMessageId === "string" && untilMessageId.trim() ? untilMessageId.trim() : null;
      const meta = services.store.forkSession(sessionId, { untilMessageId: targetMessageId });
      setActiveSessionId(meta.id, context);
      if (context) await prepareRoomSettings(meta.id);
      else {
        await discoverParticipants(meta);
        refreshProvidersInBackground();
        refreshRoomAgents(meta.id);
      }
      return { ...sessionsPayload(context), providersLoading: !context && Boolean(services.providerRefresh), session: sessionState(meta.id, context) };
    })
  );

  register("chat:sessions:set-project", wrap(({ sessionId, projectId = null }, _event, context) => {
    requireWritableStore();
    requireSession(sessionId);
    requireStableWorkspace(sessionId);
    const meta = services.store.readMeta(sessionId);
    if (!meta || meta.readOnly || sessionId !== getActiveSessionId(context)) throw new Error(uiText("현재 스레드를 변경할 수 없습니다."));
    if (meta.projectId === projectId) return { meta: publicMeta(meta), ...sessionsPayload(context) };
    requireEmptyThread(sessionId);
    if (meta.worktree) throw new Error(uiText("작업 환경을 로컬로 바꾼 뒤 프로젝트를 선택해 주세요."));
    if (projectId !== null) services.store.updateProject(projectId, { collapsed: false });
    if (projectId && !meta.workspace) return setInitialProjectWorkspace(sessionId, projectId, context);
    return updateThreadWorkspace(sessionId, { projectId, workspace: null, permissionMode: "chat" }, context);
  }));

  register("chat:competition", wrap(async ({ sessionId, action, input }, event, context) => {
    if (!context) requireLocalLinkWindow(event);
    activeWorkspace(sessionId, context);
    if (action === "start" || action === "apply") requireWritableStore();
    const compete = createCompetition({
      store: services.store, getRoom, locked: workspaceJobs,
      busy(id) {
        const room = rooms.get(id);
        const turns = room?.turnState();
        return Boolean(room?.activeRuns || turns?.current || turns?.queue.length || turns?.deferred.length || room?.pendingApprovals.size);
      },
      assertActive(id) {
        if (!context) requireLocalLinkWindow(event);
        activeWorkspace(id, context);
        if (services.shuttingDown) throw new Error(uiText("스레드를 찾을 수 없습니다."));
      },
      workDetails: (id, traceId) => services.traceStore?.workDetails(id, traceId),
      notify(id, kind, detail) {
        getRoom(id).appendSystem(kind === "start"
          ? uiText`경쟁 모드로 ${detail.members.length}명이 각자 작업을 시작했어요.`
          : uiText`${detail.name}의 변경사항을 작업 폴더에 적용했어요.`);
      },
    });
    try { return await compete(sessionId, action, input); }
    catch (error) {
      // Never pass Git output or absolute checkout paths to the renderer.
      const code = error.competitionCode || error.code;
      return { ok: false, competitionError: typeof code === "string" ? code : "invalid" };
    }
  }));

  register("chat:worktree:availability", wrap(async ({ sessionId }, event, context) => {
    if (!context) requireLocalLinkWindow(event);
    activeWorkspace(sessionId, context);
    const meta = services.store.readMeta(sessionId);
    const project = services.store.listProjects().find(({ id }) => id === meta.projectId);
    const { isRepo, canCreate } = await worktreeAvailability(project?.path);
    return { isRepo, canCreate };
  }));

  register("chat:worktree:set", wrap(async ({ sessionId, mode }, event, context) => {
    if (!context) requireLocalLinkWindow(event);
    requireWritableStore();
    activeWorkspace(sessionId, context);
    requireStableWorkspace(sessionId);
    requireEmptyThread(sessionId);
    const meta = services.store.readMeta(sessionId);
    if (meta.readOnly || !["local", "worktree"].includes(mode)) throw new Error(uiText("작업 환경을 바꿀 수 없습니다."));
    if (Boolean(meta.worktree) === (mode === "worktree")) return { meta: publicMeta(meta), ...sessionsPayload(context) };
    if (services.workspaceTools?.sessionId === sessionId && services.workspaceTools.terminal) throw new Error(uiText("터미널 명령을 중지한 뒤 작업 환경을 바꿔 주세요."));
    workspaceJobs.add(sessionId);
    try {
      if (mode === "local") {
        if (!await removeThreadWorktree(services.store.root, sessionId, meta.worktree)) {
          throw new Error(uiText("Worktree에 저장하지 않은 변경이 있거나 폴더를 확인할 수 없습니다. 기존 Worktree를 유지했습니다."));
        }
        return updateThreadWorkspace(sessionId, { worktree: null, workspace: null }, context);
      }
      const project = services.store.listProjects().find(({ id }) => id === meta.projectId);
      if (!project) throw new Error(uiText("Git 프로젝트를 먼저 선택해 주세요."));
      return await useProjectWorktree(sessionId, project, {}, undefined, context);
    } finally {
      workspaceJobs.delete(sessionId);
    }
  }));

  register("chat:sessions:fast-mode", wrap(({ sessionId, enabled }, _event, context) => {
    requireWritableStore();
    requireSession(sessionId);
    const meta = services.store.readMeta(sessionId);
    if (sessionId !== getActiveSessionId(context)) {
      throw new Error(uiText("현재 스레드의 고속 모드를 바꿀 수 없습니다."));
    }
    checkFastMode(meta, enabled);
    services.store.updateMeta(sessionId, { fastMode: enabled });
    refreshRoomAgents(sessionId);
    broadcast("chat:sessions-changed", sessionsPayload());
    return { agents: getRoom(sessionId).publicAgents() };
  }));

  register("chat:projects:create", wrap(async ({ folder }, _event, context) => {
    requireWritableStore();
    const workspace = context ? require("../../remote/host-tools").selectedFolder(context, folder) : await chooseWorkspaceFolder(uiText("프로젝트 폴더 선택"));
    if (!workspace) return { canceled: true };
    const project = services.store.createProject(workspace);
    return { ...sessionsPayload(context), project };
  }));

  register("chat:projects:rename", wrap(({ projectId, name }, _event, context) => {
    requireWritableStore();
    const project = services.store.updateProject(projectId, { name });
    return { ...sessionsPayload(context), project };
  }));

  register("chat:projects:choose-folder", wrap(async ({ projectId, folder }, _event, context) => {
    requireWritableStore();
    const current = requireProject(projectId);
    requireStableProject(projectId);
    const workspace = context ? require("../../remote/host-tools").selectedFolder(context, folder) : await chooseWorkspaceFolder(uiText("프로젝트 폴더 변경"), current.path);
    if (!workspace) return { canceled: true };
    requireWritableStore();
    const latest = requireProject(projectId);
    requireStableProject(projectId);
    const project = services.store.updateProject(projectId, { path: workspace });
    if (project.path !== latest.path) {
      for (const entry of services.store.listSessions()) {
        if (entry.projectId !== projectId) continue;
        const meta = services.store.readMeta(entry.id);
        if (meta?.worktree) continue;
        if (services.workspaceTools?.sessionId === entry.id) closeWorkspaceTools();
        if (services.changeListing?.sessionId === entry.id) services.changeListing = null;
        if (rooms.has(entry.id)) refreshRoomAgents(entry.id);
      }
    }
    const activeId = getActiveSessionId(context);
    const activeMeta = activeId ? services.store.readMeta(activeId) : null;
    return {
      ...sessionsPayload(context),
      project,
      ...(activeMeta ? { meta: publicMeta(activeMeta) } : {}),
    };
  }));

  register("chat:projects:set-collapsed", wrap(({ projectId, collapsed }) => {
    requireWritableStore();
    if (typeof collapsed !== "boolean") throw new Error(uiText("프로젝트 접기 상태가 올바르지 않습니다."));
    const project = services.store.updateProject(projectId, { collapsed });
    return { project };
  }));

  register("chat:projects:delete", wrap(({ projectId }) => {
    requireWritableStore();
    for (const id of workspaceJobs) {
      if (services.store.readMeta(id)?.projectId === projectId) requireStableWorkspace(id);
    }
    services.store.deleteProject(projectId);
    return sessionsPayload();
  }));

  register("chat:folders:create", wrap(({ projectId, name }, _event, context) => {
    requireWritableStore();
    requireProject(projectId);
    services.store.updateProject(projectId, { collapsed: false });
    const folder = services.store.createFolder(projectId, name);
    return { ...sessionsPayload(context), folder };
  }));

  register("chat:folders:rename", wrap(({ projectId, folderId, name }, _event, context) => {
    requireWritableStore();
    services.store.renameFolder(projectId, folderId, name);
    return sessionsPayload(context);
  }));

  register("chat:folders:set-collapsed", wrap(({ projectId, folderId, collapsed }, _event, context) => {
    requireWritableStore();
    if (typeof collapsed !== "boolean") throw new Error(uiText("폴더 접기 상태가 올바르지 않습니다."));
    services.store.setFolderCollapsed(projectId, folderId, collapsed);
    return sessionsPayload(context);
  }));

  register("chat:folders:delete", wrap(({ projectId, folderId }, _event, context) => {
    requireWritableStore();
    const { indexWarning } = services.store.deleteFolder(projectId, folderId);
    const payload = sessionsPayload(context);
    return indexWarning ? { ...payload, indexWarning } : payload;
  }));

  register("chat:sessions:set-folder", wrap(({ sessionId, folderId = null }, _event, context) => {
    requireWritableStore();
    requireSession(sessionId);
    const meta = services.store.setSessionFolder(sessionId, folderId);
    if (meta.projectId && folderId) services.store.updateProject(meta.projectId, { collapsed: false });
    return sessionsPayload(context);
  }));

  register("chat:sessions:set-archived", wrap(({ sessionId, archived }, _event, context) => {
    requireWritableStore();
    requireSession(sessionId);
    services.store.setSessionArchived(sessionId, archived);
    return sessionsPayload(context);
  }));

  register("chat:sidebar:update", wrap((action) => {
    requireWritableStore();
    return { sidebarLayout: services.store.updateSidebarLayout(action) };
  }));

  register(
    "chat:workspace:choose",
    wrap(async ({ sessionId, folder }, _event, context) => {
      requireIndependentWorkspace(sessionId);
      const workspace = context ? require("../../remote/host-tools").selectedFolder(context, folder) : await chooseWorkspaceFolder(uiText("스레드 워크스페이스 선택"));
      if (!workspace) return { canceled: true };
      requireIndependentWorkspace(sessionId);
      const firstWorkspace = !services.store.readMeta(sessionId).workspace && isEmptyThread(sessionId);
      return updateThreadWorkspace(sessionId, {
        workspace,
        ...(firstWorkspace && !context ? { permissionMode: generalSettings().defaultPermissionMode } : {}),
      }, context);
    })
  );

  register(
    "chat:workspace:clear",
    wrap(async ({ sessionId }, _event, context) => {
      requireIndependentWorkspace(sessionId);
      if (services.workspaceTools?.sessionId === sessionId) closeWorkspaceTools();
      // 워크스페이스가 없으면 workspace 권한 모드도 의미가 없어 chat으로 되돌립니다.
      services.store.updateMeta(sessionId, { workspace: null, permissionMode: "chat" });
      refreshRoomAgents(sessionId);
      return { meta: publicMeta(services.store.readMeta(sessionId)), ...sessionsPayload(context) };
    })
  );
}

module.exports = { registerProjectsIpc };
