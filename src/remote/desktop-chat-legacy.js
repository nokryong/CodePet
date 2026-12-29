(function expose(root, factory) {
  const adapter = factory();
  if (typeof module === "object" && module.exports) module.exports = adapter;
  else root.codepetDesktopChatLegacy = adapter;
})(globalThis, () => {
  function asMessage(message) {
    const { images, attachments, ...content } = message;
    return {
      ...content,
      authorType: message.author === "user" ? "user" : message.author === "system" ? "system" : "agent",
      error: message.status === "error",
      attachments: [
        ...(attachments || []).map(item => ({ ...item, kind: item.isImage ? "image" : "file" })),
        ...(images || []).map(item => ({ ...item, kind: "image" })),
      ],
    };
  }

  function asSession(room, projects) {
    return {
      ...room,
      agents: Object.fromEntries((room.agents || []).map(agent => [agent.id, agent])),
      workspace: projects.find(project => project.id === room.projectId)?.path || null,
      status: room.busy ? "running" : "idle",
      attention: room.unread ? "done" : null,
    };
  }

  function pageOf(result) {
    const messages = (result.messages || []).map(asMessage);
    return { messages, before: result.hasMore ? messages[0]?.id || null : null, hasMore: Boolean(result.hasMore && messages.length) };
  }

  function createLegacyDesktopChat(client, { emit, connectionRestored, requestImage, unavailable, localize }) {
    let activeSessionId = null;
    let rooms = [];
    let projects = [];
    let layout = {};
    const pending = new Map();
    const live = new Set();
    const typing = new Map();
    const attachments = new Map();
    let stream = null;
    let initialStream = true;
    let refreshing = null;

    function updateRoomsAndProjects() {
      refreshing ||= Promise.all([
        client.listRooms(),
        client.listProjects().catch(error => {
          if (error.status === 404) return { projects: [] };
          throw error;
        }),
      ]).then(([roomList, projectList]) => {
        rooms = roomList.rooms || [];
        projects = (projectList.projects || []).map(project => ({
          id: project.id, name: project.name, path: project.workspace || null,
        }));
      }).finally(() => { refreshing = null; });
      return refreshing;
    }

    function sidebar() {
      return { sessions: rooms.map(room => asSession(room, projects)), projects: projects.map(project => ({
        ...project, collapsed: layout.collapsed?.[project.id] || false,
      })), activeSessionId };
    }

    function rememberImages(sessionId, entries) {
      for (const entry of entries || []) {
        if (entry.kind === "image" || entry.isImage) attachments.set(`${sessionId}:${entry.id}`, entry);
      }
    }

    async function messagesHistory({ sessionId, before }) {
      const page = pageOf(await client.listMessages(sessionId, { before }));
      for (const message of page.messages) rememberImages(sessionId, message.attachments);
      return { ok: true, ...page };
    }

    async function select(sessionId) {
      if (!sessionId) {
        activeSessionId = null;
        return { ok: true, ...sidebar(), session: null };
      }
      // Only select a room after all its read requests succeed.
      const [{ room }, page, turns] = await Promise.all([
        client.getRoom(sessionId), messagesHistory({ sessionId }),
        client.getTurns(sessionId).catch(error => {
          if (error.status === 404) return {};
          throw error;
        }),
      ]);
      activeSessionId = sessionId;
      return { ok: true, ...sidebar(), session: {
        meta: asSession(room, projects),
        agents: room.agents || [],
        providers: (room.providers || []).map(provider => ({
          ...provider,
          available: provider.available ?? Boolean(provider.modelOptions?.length),
          modelOptions: (provider.modelOptions || []).map(option => ({
            efforts: provider.efforts || [],
            ...(typeof option === "string" ? { id: option } : option),
          })),
        })),
        messages: page.messages,
        history: { before: page.before, hasMore: page.hasMore },
        turnState: turns.turns,
        typing: [...(typing.get(sessionId) || [])],
        pendingAttachments: pending.get(sessionId) || [],
      } };
    }

    async function notifySidebar() {
      await updateRoomsAndProjects();
      emit("chat:sessions-changed", sidebar());
    }

    function onEvent({ event, data }) {
      const { sessionId, agent } = data || {};
      switch (event) {
        case "room.updated":
        case "rooms.changed":
          void notifySidebar().catch(() => {});
          break;
        case "message.added":
        case "message.done": {
          if (!data?.message) break;
          if (data.streamId) live.delete(data.streamId);
          const message = { ...asMessage(data.message), ...(data.streamId ? { runId: data.streamId } : {}) };
          rememberImages(message.sessionId, message.attachments);
          emit("chat:message", { sessionId: message.sessionId, message });
          break;
        }
        case "message.delta": {
          const runId = data.messageId;
          if (!runId || !agent || !sessionId) break;
          if (!live.has(runId)) {
            live.add(runId);
            emit("chat:run-event", { sessionId, agentId: agent, runId, kind: "run-start" });
          }
          emit("chat:run-event", { sessionId, agentId: agent, runId, kind: "delta", text: data.text });
          break;
        }
        case "turns.updated":
          emit("chat:turn-state", { sessionId, ...data.turns });
          break;
        case "turns.snapshot":
          typing.clear();
          for (const { sessionId: id, agents } of data.rooms || []) {
            typing.set(id, new Set(agents || []));
            for (const agentId of agents || []) emit("chat:typing", { sessionId: id, agentId, busy: true });
          }
          break;
        case "turn.status": {
          if (!sessionId || !agent) break;
          const running = data.state === "running" || data.state === "thinking";
          let participants = typing.get(sessionId);
          if (!participants) typing.set(sessionId, participants = new Set());
          if (running) participants.add(agent);
          else participants.delete(agent);
          emit("chat:typing", { sessionId, agentId: agent, busy: running });
          break;
        }
        case "approval.requested":
          emit("chat:approval-request", { ...data, agentId: agent });
          break;
        case "approval.resolved":
          emit("chat:approval-resolved", data);
          break;
        case "usage.updated":
          emit("chat:usage-mini", data.providers || []);
          break;
        default:
      }
    }

    const handlers = {
      state: async () => {
        await updateRoomsAndProjects();
        const id = rooms.some(room => room.id === activeSessionId) ? activeSessionId : rooms[0]?.id;
        const state = await select(id);
        const usage = await client.getUsage().catch(() => null);
        return { ...state, usageMini: usage?.providers || [] };
      },
      sessionsSelect: ({ sessionId }) => select(sessionId),
      sessionsCreate: async ({ projectId, inheritProject }) => {
        const project = inheritProject ? rooms.find(room => room.id === activeSessionId)?.projectId : projectId;
        const { room } = await client.createRoom({ projectId: project ?? null });
        await updateRoomsAndProjects();
        return select(room.id);
      },
      sessionsRename: async ({ sessionId, title }) => {
        const { room } = await client.updateRoom(sessionId, { title });
        await updateRoomsAndProjects();
        return { ok: true, ...sidebar(), meta: asSession(room, projects) };
      },
      sessionsSearch: ({ query }) => client.searchMessages(query),
      projectsSetCollapsed: ({ projectId, collapsed }) => {
        layout = { ...layout, collapsed: { ...layout.collapsed, [projectId]: Boolean(collapsed) } };
        return { project: sidebar().projects.find(project => project.id === projectId) };
      },
      messagesHistory,
      send: async ({ sessionId, text, attachmentIds, replyTo, skillIds }) => {
        await client.sendMessage(sessionId, { text, attachmentIds, replyTo, skillIds });
        pending.delete(sessionId);
        return {};
      },
      listSkills: ({ sessionId }) => client.listSkills(sessionId),
      stop: ({ sessionId }) => client.cancelRoom(sessionId),
      turnInterject: ({ sessionId }) => client.interjectRoom(sessionId),
      turnCancel: ({ sessionId, turnId }) => client.cancelTurn(sessionId, turnId),
      discussionStart: ({ sessionId, agentIds }) => client.startDiscussion(sessionId, agentIds),
      approvalRespond: ({ approvalId, decision }) => client.respondApproval(approvalId, decision),
      permissionSet: async ({ sessionId, mode }) => {
        const { room } = await client.updateRoom(sessionId, { permissionMode: mode });
        return { meta: asSession(room, projects) };
      },
      agentConfigure: async ({ sessionId, agentId, patch = {} }) => {
        if (patch.autoApprove !== undefined || patch.toolApproval !== undefined) return unavailable();
        const { enabled, model, effort } = patch;
        if ([enabled, model, effort].every(item => item === undefined)) return unavailable();
        const { room } = await client.updateRoom(sessionId, { agentId, enabled, model, effort });
        return { meta: asSession(room, projects) };
      },
      activateWorkspaceTool: ({ tab }) => tab === null || tab === "memory" || tab === "room" ? {} : unavailable(),
      memoriesList: ({ scope, projectId, query }) => client.listMemories({ scope, projectId, query }),
      memoriesDelete: ({ id, scope, projectId, rev }) => client.deleteMemory(id, { scope, projectId, rev }),
      attachmentsAddPasted: async ({ sessionId, images, files }) => {
        const attachment = (images || files)?.[0];
        if (!attachment || !["image/png","image/jpeg","image/webp","image/gif"].includes(attachment.mime)) {
          return { ok: false, error: localize("PNG, JPEG, WebP, GIF 이미지만 첨부할 수 있어요.") };
        }
        const { attachment: item } = await client.uploadAttachment(sessionId, {
          name: attachment.name, mime: attachment.mime, dataBase64: attachment.base64,
        });
        if (!item) return unavailable();
        rememberImages(sessionId, [item]);
        const result = [...(pending.get(sessionId) || []), { ...item, kind: "image" }];
        pending.set(sessionId, result);
        return { attachments: [item], pendingAttachments: result };
      },
      attachmentsRemove: ({ sessionId, attachmentId }) => {
        const result = (pending.get(sessionId) || []).filter(item => item.id !== attachmentId);
        pending.set(sessionId, result);
        return { pendingAttachments: result };
      },
      attachmentsPreview: ({ sessionId, attachmentId }) => requestImage(sessionId, attachmentId, attachments.get(`${sessionId}:${attachmentId}`)),
    };

    return {
      methods: new Set(Object.keys(handlers)),
      async invoke(method, args) {
        if (!Object.hasOwn(handlers, method)) return unavailable();
        return { ok: true, ...(await handlers[method](args)) };
      },
      listen() {
        if (stream) return;
        stream = client.connectEvents({
          onEvent,
          onStateChange: state => {
            if (state === "connected" && !initialStream) connectionRestored();
            if (state === "connected") initialStream = false;
          },
          onResync: () => {
            live.clear();
            typing.clear();
            connectionRestored();
          },
        });
      },
      close() { stream?.close(); stream = null; },
    };
  }

  return { createLegacyDesktopChat };
});
