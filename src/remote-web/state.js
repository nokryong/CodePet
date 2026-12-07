(function attachRemoteState(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.codepetRemoteState = api;
})(globalThis, () => {
  function sortRooms(rooms) {
    return [...rooms].sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
  }

  function initialState() {
    return {
      connection: "disconnected", // disconnected | connecting | connected | reconnecting
      pcName: "",
      pcId: "",
      deviceId: "",
      projects: [],
      projectFilter: "all", // "all" | "none" | <projectId>
      rooms: [],
      activeRoomId: null,
      messagesByRoom: {},
      hasMoreByRoom: {},
      turnsByRoom: {}, // { [sessionId]: { [agent]: state } }
      turnLabelsByRoom: {}, // { [sessionId]: { [agent]: string } }
      stepsByRoom: {}, // { [sessionId]: { [agent]: Step[] } }
      replyToByRoom: {}, // { [sessionId]: { messageId, author, authorType, authorName, excerpt } | null }
      pendingAttachmentsByRoom: {}, // { [sessionId]: [{ id, name, mime, isImage, url, previewUrl }] }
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
      } else if (event === "step.updated" && data?.sessionId && data?.agent && data?.step?.id) {
        const roomSteps = { ...(state.stepsByRoom[data.sessionId] || {}) };
        const agentSteps = [...(roomSteps[data.agent] || [])];
        const idx = agentSteps.findIndex((item) => item.id === data.step.id);
        if (idx !== -1) {
          agentSteps[idx] = { ...agentSteps[idx], ...data.step };
        } else {
          agentSteps.push({ ...data.step });
        }
        roomSteps[data.agent] = agentSteps;
        state = {
          ...state,
          stepsByRoom: { ...state.stepsByRoom, [data.sessionId]: roomSteps },
        };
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
      applyEvent,
      reset: () => {
        state = initialState();
        emit();
      },
    };
  }

  return { createRemoteState };
});
