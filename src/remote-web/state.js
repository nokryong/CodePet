(function attachRemoteState(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.codepetRemoteState = api;
})(globalThis, () => {
  function sortRooms(rooms) {
    return [...rooms].sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
  }

  function createRemoteState() {
    const listeners = new Set();
    let state = {
      connection: "disconnected", // disconnected | connecting | connected | reconnecting
      pcName: "",
      pcId: "",
      deviceId: "",
      rooms: [],
      activeRoomId: null,
      messagesByRoom: {},
      hasMoreByRoom: {},
      turnsByRoom: {}, // { [sessionId]: { [agent]: state } }
      approvals: [], // [{ approvalId, sessionId, agent, summary, detail }]
      lastEventSeq: null,
    };

    function emit() {
      for (const listener of listeners) listener(state);
    }

    function upsertRoom(room) {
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

    function applyEvent({ id, event, data }) {
      if (id !== null && id !== undefined && id !== "") {
        state = { ...state, lastEventSeq: String(id) };
      }
      if (event === "room.updated" && data?.room) {
        upsertRoom(data.room);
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
        if (data.streamId && data.streamId !== data.message.id) {
          const roomId = data.message.sessionId;
          const existing = state.messagesByRoom[roomId] || [];
          if (existing.some((item) => item.id === data.streamId)) {
            state = {
              ...state,
              messagesByRoom: { ...state.messagesByRoom, [roomId]: existing.filter((item) => item.id !== data.streamId) },
            };
          }
        }
        upsertMessage(data.message);
      } else if (event === "turn.status" && data?.sessionId && data?.agent) {
        const roomTurns = { ...(state.turnsByRoom[data.sessionId] || {}) };
        if (data.state === "done" || data.state === "error") delete roomTurns[data.agent];
        else roomTurns[data.agent] = data.state;
        state = {
          ...state,
          turnsByRoom: { ...state.turnsByRoom, [data.sessionId]: roomTurns },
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
      setRooms: (rooms) => {
        state = { ...state, rooms: sortRooms(Array.isArray(rooms) ? rooms : []) };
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
      removeApproval: (approvalId) => {
        state = {
          ...state,
          approvals: state.approvals.filter((entry) => entry.approvalId !== approvalId),
        };
        emit();
      },
      applyEvent,
      reset: () => {
        state = {
          connection: "disconnected",
          pcName: "",
          pcId: "",
          deviceId: "",
          rooms: [],
          activeRoomId: null,
          messagesByRoom: {},
          hasMoreByRoom: {},
          turnsByRoom: {},
          approvals: [],
          lastEventSeq: null,
        };
        emit();
      },
    };
  }

  return { createRemoteState };
});
