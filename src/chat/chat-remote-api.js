const { normalizeGeneralSettings } = require("../appearance-settings");
const { roomApproval } = require("./tool-approval");
const { t: uiText } = require("../ui-i18n");
const { methods: desktopChatMethods } = require("../remote/desktop-chat-contract");
const { toPublicProviders } = require("../providers/provider-capabilities");
const { agentMention } = require("./chat-agent-identity");
const { characterFor } = require("../chat-artwork");
const { PERMISSION_MODES } = require("./chat-argv");
const { publicSkill, resolveMessageSkills } = require("./chat-skills");

function createChatRemoteApi({
  services, publicAttachment, options, createThread, roomMeta, participantProviders, desktopHandlers, rooms,
  ensureStore, refreshProvidersInBackground, broadcast, sessionsPayload, pendingFor, attachmentImageSource,
  sessionSkills, buildRoomAgents, getRoom, refreshRoomAgents, publicMessagePage, requireSession,
  publicProjectMemory, configuredAgents, checkFastMode, prepareRoomSettings, requireWritableStore,
  requireStableWorkspace, setInitialProjectWorkspace, importPastedImages,
}) {
  // 폰 원격 창구가 쓰는 채팅 기능입니다. 데스크톱 IPC와 같은 검사를 거칩니다.
  function remoteApi() {
    const defaultToolApproval = () => normalizeGeneralSettings(options.getGeneralSettings?.()).defaultToolApproval;
    const agentName = (sessionId, agentId) =>
      rooms.get(sessionId)?.findAgent(agentId)?.name || services.store?.readMeta(sessionId)?.agents?.[agentId]?.name || null;
    const roomAgents = (sessionId, meta) => {
      const live = rooms.get(sessionId)?.publicAgents();
      const agents = live || (meta ? buildRoomAgents(meta) : []);
      const localDefault = agents.some(agent => agent.providerId === "local") ? options.getAppearance?.()?.localCharacter : undefined;
      return agents.filter(agent => !agent.hidden).map(agent => ({
        id: agent.id, name: agent.name, mention: agentMention(agent), providerId: agent.providerId || agent.id, isMain: !!agent.isMain,
        ...(meta?.agents?.[agent.id]?.profileKey ? { profileKey: meta.agents[agent.id].profileKey } : {}),
        ...(meta?.agents?.[agent.id]?.presetId ? { presetId: meta.agents[agent.id].presetId } : {}),
        characterOverride: meta?.agents?.[agent.id]?.character || "",
        character: characterFor(agent.providerId || agent.id, localDefault, agent.character),
        enabled: agent.enabled !== false, available: Boolean(agent.available),
        includeInGroup: agent.includeInGroup !== false,
        model: agent.model || "default", effort: agent.effort || "default",
        defaultModel: agent.defaultModel || "default", defaultEffort: agent.defaultEffort || "default",
        modelOverride: meta?.agents?.[agent.id]?.model || "", effortOverride: meta?.agents?.[agent.id]?.effort || "",
        fastModeSupported: Boolean(agent.fastModeSupported), fastMode: Boolean(agent.fastMode),
        autoApprove: Boolean(agent.autoApprove),
        ...(agent.toolApprovalChoice && { toolApprovalChoice: agent.toolApprovalChoice,
          defaultToolApproval: agent.defaultToolApproval, toolApproval: agent.toolApproval }),
      }));
    };
    const roomView = (session, projects, { withAgents = true } = {}) => {
      const meta = withAgents ? roomMeta(session.id) : null;
      return {
        id: session.id,
        title: session.title,
        projectId: session.projectId ?? null,
        projectName: projects.get(session.projectId) || null,
        permissionMode: session.permissionMode || "chat",
        updatedAt: session.updatedAt,
        archived: session.archived === true,
        busy: session.status === "running",
        unread: Boolean(session.attention),
        ...(withAgents ? { agents: roomAgents(session.id, meta) } : {}),
      };
    };
    const projectNames = () => new Map(services.store.listProjects().map(project => [project.id, project.name]));
    const notifySessions = () => broadcast("chat:sessions-changed", sessionsPayload());
    const memoryScope = (scope, projectId) => {
      if (scope === "user") return "user";
      if (typeof projectId !== "string" || !services.store.listProjects().some(project => project.id === projectId)) {
        throw new Error(uiText("프로젝트를 찾을 수 없습니다."));
      }
      return projectId;
    };
    return {
      desktopInvoke: (method, args, context) => {
        const [channel] = desktopChatMethods[method] || [];
        const handler = desktopHandlers.get(channel);
        if (!handler) return { ok: false, error: uiText("원격에서는 아직 지원하지 않아요.") };
        return handler(undefined, args, context);
      },
      hasRoom: (sessionId) => Boolean(ensureStore() && typeof sessionId === "string" && services.store.hasSession(sessionId)),
      defaultToolApproval,
      approvalOnWrite: sessionId => {
        const meta = services.store.readMeta(sessionId);
        return meta?.permissionMode === "workspace-write" ? "manual" : roomApproval(meta, defaultToolApproval());
      },
      activeAgents: () => [...rooms].flatMap(([sessionId, room]) => {
        const { typing } = room.state();
        return typing.length ? [{ sessionId, agents: typing }] : [];
      }),
      listRooms: () => {
        if (!ensureStore()) return [];
        const projects = projectNames();
        return services.store.listSessions().map(session => roomView(session, projects));
      },
      prepareRoomSettings,
      getRoom: (sessionId) => {
        requireSession(sessionId);
        const session = services.store.listSessions().find(entry => entry.id === sessionId);
        if (!session) return null;
        const view = roomView(session, projectNames());
        const providers = toPublicProviders(participantProviders(services.store.readMeta(sessionId))).map(provider => {
          const model = view.agents.find(agent => agent.id === provider.id)?.model;
          const modelOptions = provider.modelOptions || [];
          // Older phone clients read only this top-level array.
          const efforts = modelOptions.find(option => option.id === model)?.efforts || [];
          return { id: provider.id, available: provider.available, modelOptions, efforts, allowCustomModel: Boolean(provider.allowCustomModel) };
        });
        return { ...view, providers };
      },
      listProjects: () => (ensureStore() ? services.store.listProjects().map(project => ({ id: project.id, name: project.name, workspace: project.path || null })) : []),
      createRoom: async ({ projectId = null, title } = {}, context) => {
        requireWritableStore();
        if (projectId != null && !services.store.listProjects().some(project => project.id === projectId)) throw new Error(uiText("프로젝트를 찾을 수 없습니다."));
        const meta = createThread({ projectId, title: typeof title === "string" ? title : undefined }, context);
        if (projectId != null) await setInitialProjectWorkspace(meta.id, projectId, context);
        refreshProvidersInBackground();
        notifySessions();
        const session = services.store.listSessions().find(entry => entry.id === meta.id);
        return roomView(session, projectNames());
      },
      updateRoom: (sessionId, patch = {}) => {
        requireSession(sessionId);
        requireWritableStore();
        const meta = roomMeta(sessionId);
        if (meta?.readOnly) throw new Error(uiText("읽기 전용 스레드입니다."));
        const changes = {};
        if (patch.permissionMode !== undefined) {
          if (!PERMISSION_MODES.includes(patch.permissionMode)) throw new Error(uiText("알 수 없는 권한 모드입니다."));
          if (patch.permissionMode !== "chat" && !meta.workspace) throw new Error(uiText("먼저 워크스페이스 폴더를 선택해 주세요."));
          changes.permissionMode = patch.permissionMode;
        }
        if (typeof patch.agentId === "string") {
          changes.agents = configuredAgents(meta, patch.agentId, {
            enabled: patch.enabled, includeInGroup: patch.includeInGroup, model: patch.model, autoApprove: patch.autoApprove,
            toolApproval: patch.toolApproval, confirmToolApproval: patch.confirmToolApproval,
            effort: patch.effort ?? (patch.model !== undefined ? "" : undefined),
          });
        }
        if (patch.fastMode !== undefined) {
          checkFastMode({ ...meta, ...changes }, patch.fastMode);
          changes.fastMode = patch.fastMode;
        }
        if (typeof patch.title === "string") services.store.renameSession(sessionId, patch.title);
        if (Object.keys(changes).length) {
          services.store.updateMeta(sessionId, changes);
          refreshRoomAgents(sessionId);
        }
        notifySessions();
        const session = services.store.listSessions().find(entry => entry.id === sessionId);
        return roomView(session, projectNames());
      },
      agentName,
      // 데스크톱과 같은 경로로 첨부 내부 정보를 지우고, 예전 답변의 이미지도 검사해 등록합니다.
      readMessages: (sessionId, { before = null, limit = 50 } = {}) => {
        requireSession(sessionId);
        return publicMessagePage(sessionId, services.store.readMessagesPage(sessionId, { before, limit }));
      },
      addImage: (sessionId, { name, data, textFile = false }, context) => {
        requireSession(sessionId);
        requireWritableStore();
        if (services.store.readMeta(sessionId)?.readOnly) throw new Error(uiText("읽기 전용 스레드입니다."));
        const result = importPastedImages(sessionId, [{ name, data }], context, !textFile);
        if (!result.attachments.length) throw new Error(result.errors[0]?.error || uiText("첨부 데이터를 읽을 수 없습니다."));
        return result.attachments[0];
      },
      readImage: (sessionId, attachmentId, context) => {
        requireSession(sessionId);
        const preview = attachmentImageSource(sessionId, attachmentId, context).read(true);
        if (!preview.ok) throw new Error(preview.error || uiText("첨부를 찾을 수 없습니다."));
        return { bytes: preview.bytes, mime: preview.mime };
      },
      send: (sessionId, text, { attachmentIds = [], replyTo = null, skillIds = [] } = {}, context) => {
        requireSession(sessionId);
        requireStableWorkspace(sessionId);
        requireWritableStore();
        if (services.store.readMeta(sessionId)?.readOnly) throw new Error(uiText("읽기 전용 스레드입니다."));
        const pending = pendingFor(sessionId, context);
        const attachments = [];
        for (const id of Array.isArray(attachmentIds) ? attachmentIds.slice(0, 10) : []) {
          const record = pending.get(id);
          if (record) { attachments.push(record); pending.delete(id); }
        }
        const skills = /\$[\p{L}\p{N}_]/u.test(text) || skillIds.length
          ? resolveMessageSkills(text, sessionSkills(sessionId, { fresh: true }), skillIds).map(publicSkill) : [];
        const entry = getRoom(sessionId).sendUserMessage({ text, attachments, replyTo, skills });
        if (!entry) throw new Error(uiText("보낼 내용이 없습니다."));
        return entry.attachments ? { ...entry, attachments: entry.attachments.map(publicAttachment) } : entry;
      },
      stop: (sessionId) => {
        requireSession(sessionId);
        getRoom(sessionId)?.stopAll();
      },
      respondApproval: (sessionId, approvalId, decision) =>
        Boolean(ensureStore() && services.store.hasSession(sessionId) && rooms.get(sessionId)?.resolveApproval(approvalId, decision)),
      usage: () => services.usageMini,
      turns: (sessionId) => {
        requireSession(sessionId);
        return getRoom(sessionId).turnState();
      },
      cancelTurn: (sessionId, turnId) => {
        requireSession(sessionId);
        if (!getRoom(sessionId).cancelTurn(String(turnId || ""))) throw new Error(uiText("이미 시작되었거나 존재하지 않는 턴입니다."));
        return { ok: true };
      },
      interject: (sessionId) => {
        requireSession(sessionId);
        return getRoom(sessionId).interject();
      },
      startDiscussion: async (sessionId, agentIds) => {
        requireSession(sessionId);
        requireStableWorkspace(sessionId);
        const started = getRoom(sessionId).startDiscussion({ agentIds });
        const result = await Promise.race([started, new Promise(resolve => setImmediate(() => resolve({ ok: true, pending: true })))]);
        started.catch(() => {});
        if (result && result.ok === false) throw new Error(result.error);
        return { ok: true };
      },
      listTraces: async (sessionId, offset = 0) => {
        requireSession(sessionId);
        return { traces: await services.traceStore?.list(sessionId, offset) || [] };
      },
      readTrace: async (sessionId, request) => {
        requireSession(sessionId);
        return await services.traceStore?.read(sessionId, request) || { error: "unavailable" };
      },
      search: async (query) => {
        if (!ensureStore()) return [];
        const projects = projectNames();
        const sessions = new Map(services.store.listSessions().map(session => [session.id, session]));
        return (await services.store.searchSessionsAsync(query)).map(hit => ({
          ...hit, projectName: projects.get(sessions.get(hit.sessionId)?.projectId) || null,
        }));
      },
      skills: (sessionId) => {
        requireSession(sessionId);
        return sessionSkills(sessionId, { fresh: true }).map(publicSkill);
      },
      listMemories: ({ scope, projectId, query } = {}) => {
        if (!ensureStore()) return { memories: [], readOnly: true };
        const key = memoryScope(scope, projectId);
        const text = typeof query === "string" ? query.trim().slice(0, 300) : "";
        const results = text ? services.memoryStore.search(key, text, { limit: 100 }).results : services.memoryStore.list(key);
        return { memories: results.map(memory => publicProjectMemory(key, memory)), readOnly: Boolean(services.store.readOnly || !services.memoryStore.canWrite(key)) };
      },
      forgetMemory: ({ scope, projectId, id, rev } = {}) => {
        requireWritableStore();
        const key = memoryScope(scope, projectId);
        const memory = services.memoryStore.get(key, id);
        const result = memory?.status === "active" && services.memoryStore.forget(key, id, { baseRev: Number.isSafeInteger(rev) ? rev : memory.rev });
        if (!result?.ok) throw new Error(uiText("기억이 바뀌었거나 이미 삭제됐어요. 목록을 새로고침해 주세요."));
        broadcast("chat:memory:changed", scope === "user" ? {} : { projectId: key });
        services.memorySync?.schedule();
        return { ok: true };
      },
    };
  }

  return {
    remoteApi,
  };
}

module.exports = { createChatRemoteApi };
