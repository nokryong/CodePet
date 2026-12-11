(function attachRemoteState(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.codepetRemoteState = api;
})(globalThis, () => {
  const STORAGE_KEY_V1 = "codepet.remote.session.v1";
  const STORAGE_KEY_V2 = "codepet.remote.sessions.v2";

  function pcKeyFor(entry) {
    if (!entry || typeof entry !== "object") return "";
    if (typeof entry.key === "string" && entry.key.trim()) return entry.key.trim();
    if (typeof entry.pcId === "string" && entry.pcId.trim()) return entry.pcId.trim();
    if (typeof entry.host === "string" && entry.host.trim()) return entry.host.trim().toLowerCase();
    if (typeof entry.baseUrl === "string" && entry.baseUrl.trim()) return entry.baseUrl.trim().replace(/\/+$/u, "");
    return "";
  }

  function normalizePcRecord(entry) {
    if (!entry || typeof entry !== "object" || !entry.token) return null;
    const key = pcKeyFor(entry);
    if (!key) return null;
    return {
      key,
      pcId: typeof entry.pcId === "string" ? entry.pcId : "",
      pcName: typeof entry.pcName === "string" && entry.pcName.trim() ? entry.pcName.trim() : (entry.host || "CodePet PC"),
      host: typeof entry.host === "string" && entry.host.trim() ? entry.host.trim() : null,
      port: Number.isInteger(entry.port) && entry.port > 0 ? entry.port : 7420,
      baseUrl: typeof entry.baseUrl === "string" ? entry.baseUrl : "",
      token: String(entry.token || "").trim(),
      deviceId: typeof entry.deviceId === "string" ? entry.deviceId : "",
      addedAt: Number.isFinite(entry.addedAt) ? entry.addedAt : Date.now(),
    };
  }

  function savePcRegistry(storage, registry) {
    if (!storage) return;
    try {
      const pcs = Array.isArray(registry?.pcs) ? registry.pcs.map(normalizePcRecord).filter(Boolean) : [];
      if (!pcs.length) {
        storage.removeItem(STORAGE_KEY_V2);
        storage.removeItem(STORAGE_KEY_V1);
        return;
      }
      const activeKey = pcs.some((p) => p.key === registry?.activeKey) ? registry.activeKey : pcs[0].key;
      storage.setItem(STORAGE_KEY_V2, JSON.stringify({ activeKey, pcs }));
      const active = pcs.find((p) => p.key === activeKey) || pcs[0];
      storage.setItem(STORAGE_KEY_V1, JSON.stringify(active));
    } catch {}
  }

  function loadPcRegistry(storage) {
    const empty = { activeKey: null, pcs: [] };
    if (!storage) return empty;
    try {
      const rawV2 = storage.getItem(STORAGE_KEY_V2);
      if (rawV2) {
        const parsed = JSON.parse(rawV2);
        const pcs = Array.isArray(parsed?.pcs) ? parsed.pcs.map(normalizePcRecord).filter(Boolean) : [];
        if (pcs.length > 0) {
          const activeKey = pcs.some((p) => p.key === parsed.activeKey) ? parsed.activeKey : pcs[0].key;
          return { activeKey, pcs };
        }
      }
      const rawV1 = storage.getItem(STORAGE_KEY_V1);
      if (rawV1) {
        const migrated = normalizePcRecord(JSON.parse(rawV1));
        if (migrated) {
          const next = { activeKey: migrated.key, pcs: [migrated] };
          savePcRegistry(storage, next);
          return next;
        }
      }
    } catch {}
    return empty;
  }

  function upsertPcRecord(registry, session) {
    const normalized = normalizePcRecord(session);
    if (!normalized) return registry || { activeKey: null, pcs: [] };
    const existing = Array.isArray(registry?.pcs) ? registry.pcs.map(normalizePcRecord).filter(Boolean) : [];
    const idx = existing.findIndex(
      (entry) =>
        entry.key === normalized.key ||
        (normalized.pcId && entry.pcId && entry.pcId === normalized.pcId) ||
        (normalized.host && entry.host && entry.host.toLowerCase() === normalized.host.toLowerCase())
    );
    let nextPcs;
    if (idx !== -1) {
      nextPcs = existing.slice();
      nextPcs[idx] = { ...existing[idx], ...normalized, key: existing[idx].key, addedAt: existing[idx].addedAt };
      return { activeKey: nextPcs[idx].key, pcs: nextPcs };
    }
    nextPcs = [...existing, normalized];
    return { activeKey: normalized.key, pcs: nextPcs };
  }

  function removePcRecord(registry, key) {
    const existing = Array.isArray(registry?.pcs) ? registry.pcs.map(normalizePcRecord).filter(Boolean) : [];
    const nextPcs = existing.filter((entry) => entry.key !== key);
    const activeKey = nextPcs.some((entry) => entry.key === registry?.activeKey)
      ? registry.activeKey
      : (nextPcs[0]?.key || null);
    return { activeKey, pcs: nextPcs };
  }

  function getPairingKey(storage, pcId, crypto = globalThis.crypto) {
    if (typeof pcId !== "string" || !pcId || pcId.length > 128) return "";
    const key = "codepet.remote.pairing.v1:" + pcId;
    try {
      const saved = storage.getItem(key);
      if (typeof saved === "string" && /^[0-9a-f]{64}$/u.test(saved)) return saved;
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      const value = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
      storage.setItem(key, value);
      return value;
    } catch {
      return "";
    }
  }

  function sortRooms(rooms) {
    return [...rooms].sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
  }

  function initialState() {
    return {
      connection: "disconnected", // disconnected | connecting | connected | reconnecting | offline | unauthorized
      pcName: "",
      pcId: "",
      deviceId: "",
      pcs: [],
      activePcKey: null,
      pcStatusByKey: {}, // { [key]: "online" | "offline" | "connecting" | "unauthorized" }
      tailnetPeers: {}, // { [hostLower]: boolean }
      projects: [],
      projectFilter: "all", // "all" | "none" | <projectId>
      rooms: [],
      activeRoomId: null,
      messagesByRoom: {},
      hasMoreByRoom: {},
      turnsByRoom: {}, // { [sessionId]: { [agent]: state } }
      turnLabelsByRoom: {}, // { [sessionId]: { [agent]: string } }
      turnStateByRoom: {}, // { [sessionId]: TurnState }
      stepsByRoom: {}, // { [sessionId]: { [agent]: Step[] } }
      replyToByRoom: {}, // { [sessionId]: { messageId, author, authorType, authorName, excerpt } | null }
      pendingAttachmentsByRoom: {}, // { [sessionId]: [{ id, name, mime, isImage, url, previewUrl }] }
      roomProvidersByRoom: {}, // { [sessionId]: Provider[] }
      skillsByRoom: {}, // { [sessionId]: Skill[] }
      selectedSkillIdsByRoom: {}, // { [sessionId]: string[] }
      usageProviders: [], // [{ id, label, remaining, stale }]
      approvals: [], // [{ approvalId, sessionId, agent, agentName, summary, detail }]
      lastEventSeq: null,
    };
  }

  function createRemoteState() {
    const listeners = new Set();
    let state = initialState();

    function emit() {
      for (const listener of listeners) listener(state);
    }

    function upsertRoomInternal(room) {
      if (!room || !room.id) return;
      const filtered = state.rooms.filter((entry) => entry.id !== room.id);
      state = { ...state, rooms: sortRooms([room, ...filtered]) };
    }

    function upsertMessage(message) {
      if (!message || !message.id || !message.sessionId) return;
      const roomId = message.sessionId;
      const existing = state.messagesByRoom[roomId] || [];
      const index = existing.findIndex((item) => item.id === message.id);
      let next;
      if (index !== -1) {
        next = existing.slice();
        next[index] = { ...existing[index], ...message };
      } else {
        next = [...existing, message].sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0));
      }
      state = {
        ...state,
        messagesByRoom: { ...state.messagesByRoom, [roomId]: next },
      };
    }

    function clearAgentSteps(sessionId, agent) {
      const roomSteps = state.stepsByRoom[sessionId];
      if (!roomSteps || !roomSteps[agent]) return null;
      const taken = roomSteps[agent];
      const nextRoomSteps = { ...roomSteps };
      delete nextRoomSteps[agent];
      state = {
        ...state,
        stepsByRoom: { ...state.stepsByRoom, [sessionId]: nextRoomSteps },
      };
      return taken;
    }

    function applyEvent({ id, event, data }) {
      if (id !== null && id !== undefined && id !== "") {
        state = { ...state, lastEventSeq: String(id) };
      }
      if (event === "room.updated" && data?.room) {
        upsertRoomInternal(data.room);
      } else if (event === "message.added" && data?.message) {
        upsertMessage(data.message);
      } else if (event === "message.delta" && data?.sessionId && data?.messageId) {
        const roomId = data.sessionId;
        const existing = state.messagesByRoom[roomId] || [];
        const index = existing.findIndex((item) => item.id === data.messageId);
        const delta = String(data.text || "");
        if (index !== -1) {
          const current = existing[index];
          const next = existing.slice();
          next[index] = { ...current, text: `${current.text || ""}${delta}`, status: "streaming" };
          state = { ...state, messagesByRoom: { ...state.messagesByRoom, [roomId]: next } };
        } else {
          upsertMessage({
            id: data.messageId,
            sessionId: roomId,
            author: data.author || "system",
            authorName: data.authorName || "",
            text: delta,
            ts: Date.now(),
            status: "streaming",
          });
        }
      } else if (event === "message.done" && data?.message) {
        // 스트리밍 중 임시 말풍선을 최종 메시지로 바꿉니다.
        const roomId = data.message.sessionId;
        if (data.streamId && data.streamId !== data.message.id) {
          const existing = state.messagesByRoom[roomId] || [];
          if (existing.some((item) => item.id === data.streamId)) {
            state = {
              ...state,
              messagesByRoom: { ...state.messagesByRoom, [roomId]: existing.filter((item) => item.id !== data.streamId) },
            };
          }
        }
        const liveSteps = data.message.author ? clearAgentSteps(roomId, data.message.author) : null;
        const finalMessage =
          !Array.isArray(data.message.steps) && Array.isArray(liveSteps) && liveSteps.length > 0
            ? { ...data.message, steps: liveSteps }
            : data.message;
        upsertMessage(finalMessage);
      } else if ((event === "run.step" || event === "step.updated") && data?.sessionId && (data?.agent || data?.agentId) && data?.step?.id) {
        const agentKey = data.agent || data.agentId;
        const roomSteps = { ...(state.stepsByRoom[data.sessionId] || {}) };
        const agentSteps = [...(roomSteps[agentKey] || [])];
        const idx = agentSteps.findIndex((item) => item.id === data.step.id);
        if (idx !== -1) {
          const prev = agentSteps[idx];
          agentSteps[idx] = {
            ...prev,
            ...data.step,
            target: data.step.target || prev.target,
            tool: data.step.tool || prev.tool,
            at: prev.at ?? data.step.at,
          };
        } else {
          agentSteps.push({ ...data.step });
          if (agentSteps.length > 400) agentSteps.splice(0, agentSteps.length - 400);
        }
        roomSteps[agentKey] = agentSteps;
        state = {
          ...state,
          stepsByRoom: { ...state.stepsByRoom, [data.sessionId]: roomSteps },
        };
      } else if ((event === "turns.snapshot" || event === "resync") && Array.isArray(data?.rooms)) {
        const turnsByRoom = Object.fromEntries(data.rooms.map(({ sessionId, agents }) =>
          [sessionId, Object.fromEntries(agents.map(agent => [agent, "running"]))]));
        state = { ...state, turnsByRoom, turnLabelsByRoom: {}, stepsByRoom: {} };
      } else if (event === "turn.status" && data?.sessionId && data?.agent) {
        const roomTurns = { ...(state.turnsByRoom[data.sessionId] || {}) };
        const roomLabels = { ...(state.turnLabelsByRoom[data.sessionId] || {}) };
        if (data.state === "done" || data.state === "error") {
          delete roomTurns[data.agent];
          delete roomLabels[data.agent];
          clearAgentSteps(data.sessionId, data.agent);
        } else {
          roomTurns[data.agent] = data.state;
          if (typeof data.label === "string" && data.label.trim()) {
            roomLabels[data.agent] = data.label.trim();
          }
        }
        state = {
          ...state,
          turnsByRoom: { ...state.turnsByRoom, [data.sessionId]: roomTurns },
          turnLabelsByRoom: { ...state.turnLabelsByRoom, [data.sessionId]: roomLabels },
        };
      } else if (event === "approval.requested" && data?.approvalId) {
        const filtered = state.approvals.filter((entry) => entry.approvalId !== data.approvalId);
        state = { ...state, approvals: [...filtered, data] };
      } else if (event === "approval.resolved" && data?.approvalId) {
        state = {
          ...state,
          approvals: state.approvals.filter((entry) => entry.approvalId !== data.approvalId),
        };
      } else if (event === "turns.updated" && data?.sessionId && data?.turns) {
        state = {
          ...state,
          turnStateByRoom: { ...state.turnStateByRoom, [data.sessionId]: data.turns },
        };
      } else if (event === "usage.updated" && Array.isArray(data?.providers)) {
        state = {
          ...state,
          usageProviders: data.providers,
        };
      }
      emit();
    }

    return {
      getState: () => state,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      setConnection: (connection) => {
        state = { ...state, connection };
        emit();
      },
      setIdentity: ({ pcName, pcId, deviceId } = {}) => {
        state = {
          ...state,
          pcName: pcName ?? state.pcName,
          pcId: pcId ?? state.pcId,
          deviceId: deviceId ?? state.deviceId,
        };
        emit();
      },
      setProjects: (projects) => {
        state = { ...state, projects: Array.isArray(projects) ? [...projects] : [] };
        emit();
      },
      setProjectFilter: (projectFilter) => {
        state = { ...state, projectFilter: projectFilter || "all" };
        emit();
      },
      setRooms: (rooms) => {
        state = { ...state, rooms: sortRooms(Array.isArray(rooms) ? rooms : []) };
        emit();
      },
      upsertRoom: (room) => {
        upsertRoomInternal(room);
        emit();
      },
      setActiveRoom: (roomId) => {
        const rooms = roomId
          ? state.rooms.map((room) => (room.id === roomId ? { ...room, unread: 0 } : room))
          : state.rooms;
        state = { ...state, activeRoomId: roomId || null, rooms };
        emit();
      },
      setRoomMessages: (roomId, messages, { prepend = false, hasMore = false } = {}) => {
        const incoming = Array.isArray(messages) ? messages : [];
        const existing = state.messagesByRoom[roomId] || [];
        const mergedMap = new Map();
        const ordered = prepend ? [...incoming, ...existing] : incoming;
        for (const msg of ordered) {
          if (msg?.id) mergedMap.set(msg.id, msg);
        }
        const merged = [...mergedMap.values()].sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0));
        state = {
          ...state,
          messagesByRoom: { ...state.messagesByRoom, [roomId]: merged },
          hasMoreByRoom: { ...state.hasMoreByRoom, [roomId]: Boolean(hasMore) },
        };
        emit();
      },
      addOrUpdateMessage: (message) => {
        upsertMessage(message);
        emit();
      },
      setReplyTo: (roomId, replyTo) => {
        if (!roomId) return;
        const next = { ...state.replyToByRoom };
        if (replyTo) next[roomId] = replyTo;
        else delete next[roomId];
        state = { ...state, replyToByRoom: next };
        emit();
      },
      addPendingAttachment: (roomId, attachment) => {
        if (!roomId || !attachment?.id) return;
        const existing = state.pendingAttachmentsByRoom[roomId] || [];
        const filtered = existing.filter((item) => item.id !== attachment.id);
        state = {
          ...state,
          pendingAttachmentsByRoom: {
            ...state.pendingAttachmentsByRoom,
            [roomId]: [...filtered, attachment],
          },
        };
        emit();
      },
      removePendingAttachment: (roomId, attachmentId) => {
        if (!roomId) return;
        const existing = state.pendingAttachmentsByRoom[roomId] || [];
        state = {
          ...state,
          pendingAttachmentsByRoom: {
            ...state.pendingAttachmentsByRoom,
            [roomId]: existing.filter((item) => item.id !== attachmentId),
          },
        };
        emit();
      },
      clearPendingAttachments: (roomId) => {
        if (!roomId) return;
        const next = { ...state.pendingAttachmentsByRoom };
        delete next[roomId];
        state = { ...state, pendingAttachmentsByRoom: next };
        emit();
      },
      removeApproval: (approvalId) => {
        state = {
          ...state,
          approvals: state.approvals.filter((entry) => entry.approvalId !== approvalId),
        };
        emit();
      },
      setPcs: (pcs, activePcKey = state.activePcKey) => {
        state = {
          ...state,
          pcs: Array.isArray(pcs) ? [...pcs] : [],
          activePcKey: activePcKey ?? state.activePcKey,
        };
        emit();
      },
      setPcStatus: (key, status) => {
        if (!key) return;
        state = {
          ...state,
          pcStatusByKey: { ...state.pcStatusByKey, [key]: status },
        };
        emit();
      },
      setTailnetPeers: (peers) => {
        const next = {};
        if (Array.isArray(peers)) {
          for (const peer of peers) {
            if (peer && typeof peer.host === "string" && peer.host.trim()) {
              next[peer.host.trim().toLowerCase()] = Boolean(peer.online);
            }
          }
        }
        state = { ...state, tailnetPeers: next };
        emit();
      },
      setUsageProviders: (providers) => {
        state = { ...state, usageProviders: Array.isArray(providers) ? [...providers] : [] };
        emit();
      },
      setRoomTurnState: (roomId, turnState) => {
        if (!roomId) return;
        state = { ...state, turnStateByRoom: { ...state.turnStateByRoom, [roomId]: turnState || null } };
        emit();
      },
      setRoomProviders: (roomId, providers) => {
        if (!roomId) return;
        state = {
          ...state,
          roomProvidersByRoom: { ...state.roomProvidersByRoom, [roomId]: Array.isArray(providers) ? providers : [] },
        };
        emit();
      },
      setRoomSkills: (roomId, skills) => {
        if (!roomId) return;
        state = {
          ...state,
          skillsByRoom: { ...state.skillsByRoom, [roomId]: Array.isArray(skills) ? skills : [] },
        };
        emit();
      },
      toggleSelectedSkill: (roomId, skillId) => {
        if (!roomId || !skillId) return;
        const current = state.selectedSkillIdsByRoom[roomId] || [];
        const next = current.includes(skillId)
          ? current.filter((id) => id !== skillId)
          : [...current, skillId];
        state = {
          ...state,
          selectedSkillIdsByRoom: { ...state.selectedSkillIdsByRoom, [roomId]: next },
        };
        emit();
      },
      clearSelectedSkills: (roomId) => {
        if (!roomId) return;
        const next = { ...state.selectedSkillIdsByRoom };
        delete next[roomId];
        state = { ...state, selectedSkillIdsByRoom: next };
        emit();
      },
      clearRoomState: () => {
        state = {
          ...state,
          projects: [],
          projectFilter: "all",
          rooms: [],
          activeRoomId: null,
          messagesByRoom: {},
          hasMoreByRoom: {},
          turnsByRoom: {},
          turnLabelsByRoom: {},
          turnStateByRoom: {},
          stepsByRoom: {},
          replyToByRoom: {},
          pendingAttachmentsByRoom: {},
          roomProvidersByRoom: {},
          skillsByRoom: {},
          selectedSkillIdsByRoom: {},
          usageProviders: [],
          approvals: [],
          lastEventSeq: null,
        };
        emit();
      },
      applyEvent,
      reset: () => {
        state = initialState();
        emit();
      },
    };
  }

  return {
    getPairingKey,
    createRemoteState,
    STORAGE_KEY_V1,
    STORAGE_KEY_V2,
    pcKeyFor,
    loadPcRegistry,
    savePcRegistry,
    upsertPcRecord,
    removePcRecord,
  };
});
