const { t: uiText } = require("../ui-i18n");
const os = require("node:os");
const path = require("node:path");
const { toPublicProviders } = require("../providers/provider-capabilities");
const { approvalChoice, resolveApproval, runApproval } = require("./tool-approval");
const { roomAgentsFromCapabilities } = require("./chat-agents");
const { aliasKey, modelMention } = require("./chat-agent-identity");
const { ChatRoom } = require("./chat-room");
const { supportsLiveInput } = require("./chat-argv");
const { DEFAULT_MAX_MESSAGES } = require("./chat-prompt");

function createChatRoomManager({
  services, publicAttachment, options, retrievals, activeInvocations, activeQuotaAccounts,
  activeQuotaBalances, savedQuota, quotaAccount, prepareSavedQuotas, accountService, participantRecord,
  roomMeta, participantProviders, rooms, activity, ensureStore, prepareMemory, readProjectMemory,
  memoryScopeMatches, recordProjectMemoryUse, writeProjectMemory, ensureCapabilityService,
  sessionDiagnostics, broadcast, refreshVisibleQuotas, sessionsPayload, getActiveSessionId, activeAccountKey,
  notifyChat, markAttention, clearAttention, makeRunAgent, generalSettings, getWindow,
}) {
// How long a room must stay idle after a reply before the thread counts as finished.
const TURN_SETTLE_MS = 300;

  // Reserve the built-in aliases even after a CLI leaves. A message explicitly
  // addressed to it must not fall back to the main agent.
  function excludedClis(meta, defaults = options.getDefaultIdentities?.()) {
    return ensureCapabilityService().defs.filter(({ id }) => !Object.hasOwn(meta?.agents || {}, id))
      .map(({ id, aliases }) => ({ id, available: false, aliases: [id, ...(aliases || []), defaults?.[id]?.mention].filter(Boolean) }));
  }

  function buildRoomAgents(meta) {
    const discovered = participantProviders(meta);
    const defaults = options.getDefaultIdentities?.() || {};
    const participants = roomAgentsFromCapabilities(
      discovered, meta?.agents || {}, meta?.permissionMode || "chat", defaults,
      options.getModelDefaults?.() || {}, meta?.fastMode
    );
    const main = meta?.competitionEntry?.agentId || meta?.mainAgentId;
    const occupied = new Set([...participants, ...excludedClis(meta, defaults)].flatMap(agent => agent.aliases.map(aliasKey)));
    for (const agent of participants) {
      if (agent.providerId !== "local" || meta?.agents?.[agent.id]?.mention) continue;
      agent.mention = modelMention(agent.name, occupied);
      agent.aliases.push(agent.mention);
    }
    const defaultMode = generalSettings().defaultToolApproval;
    for (const agent of participants) {
      agent.isMain = agent.id === main;
      if (agent.providerId === "local") continue;
      const config = meta?.agents?.[agent.id];
      agent.defaultToolApproval = defaultMode;
      agent.toolApprovalChoice = approvalChoice(config);
      agent.toolApproval = meta?.permissionMode === "workspace-write" ? resolveApproval(config, defaultMode) : "manual";
      agent.autoApprove = agent.toolApproval === "auto";
    }
    return meta?.competitionEntry ? participants.filter(agent => agent.id === main) : participants;
  }

  function getRoom(sessionId) {
    if (rooms.has(sessionId)) {
      const existing = rooms.get(sessionId);
      existing.setMeta({ workMode: Boolean(options.getAppearance?.().workMode) });
      return existing;
    }
    if (!ensureStore()) return null;
    const meta = roomMeta(sessionId);
    if (!meta) return null;

    const room = new ChatRoom({
      sessionId,
      agents: buildRoomAgents(meta),
      getLocalCharacter: () => options.getAppearance?.()?.localCharacter,
      initialMessages: services.store.readMessagesPage(sessionId).messages,
      maxStoredMessages: 100,
      // 화면의 페이지와 모델의 최근 대화 문맥은 독립적으로 유지합니다.
      loadPromptMessages: () => services.store.readMessagesPage(sessionId, {
        limit: DEFAULT_MAX_MESSAGES,
        maxBytes: Infinity,
        filter: (message) => message.authorType !== "system" && !message.error,
      }).messages,
      runAgent: makeRunAgent(sessionId),
      readMemory: (query, review, origin) => {
        const snapshot = readProjectMemory(sessionId, query, review, origin);
        // Unselected drafts must not publish competing changes to shared memory.
        if (snapshot && meta.competitionEntry) snapshot.writable = false;
        if (snapshot) retrievals.set(snapshot, { query, previousReview: review });
        return snapshot;
      },
      prepareMemory: (snapshot, handoff) => prepareMemory(sessionId, snapshot, handoff),
      recordMemoryUse: (snapshot, entries) => recordProjectMemoryUse(sessionId, snapshot, entries),
      validateMemory: (memory) => memoryScopeMatches(services.store.readMeta(sessionId), memory),
      writeMemory: (input) => writeProjectMemory(sessionId, input),
      busyMessageMode: id => generalSettings().busyMessageMode[room.findAgent(id)?.providerId || id] || "queue",
      canSteerAgent: id => {
        const agent = room.findAgent(id);
        const providerId = agent?.providerId || id;
        return providerId === "codex" || supportsLiveInput({ id: providerId, version: agent?.version });
      },
      delegation: () => meta.competitionEntry ? null : options.getAutoDelegate?.() || null,
      prepareQuota: (agents) => prepareSavedQuotas(sessionId, agents),
      quotaIdentity: (agent) => quotaAccount(sessionId, agent).key,
      invocationAccount: (agent) => {
        const provider = agent.providerId || agent.id;
        const config = services.store.readMeta(sessionId)?.agents?.[agent.id] || {};
        const switcher = provider === "codex" ? options.getCodexAccountSwitcher?.() : options.getAccountSwitcher?.(provider);
        const profiles = switcher?.listProfiles?.() || [];
        const key = activeAccountKey(provider, config, profiles);
        const profile = profiles.find((entry) => entry.key === key);
        return { key: `${provider}:${key || "live"}`, label: agent.accountLabel || profile?.label || "" };
      },
      quotaRemaining: (agent) => {
        const { provider, profile, key } = quotaAccount(sessionId, agent);
        if (profile && profile !== activeQuotaAccounts.get(provider)) {
          const entry = savedQuota.get(key);
          return entry && Date.now() - entry.updated < 90_000 ? entry.remaining : null;
        }
        return activeQuotaBalances.get(provider) ?? null;
      },
      prepareAgent: async (payload) => {
        const latestMeta = services.store?.readMeta(sessionId);
        const providerId = payload?.agent?.providerId || payload?.agent?.id;
        const participant = latestMeta?.agents?.[payload?.agent?.id];
        if (providerId === "codex" && runApproval(latestMeta, payload.agent, generalSettings().defaultToolApproval) !== "full") {
          const account = participant?.profileKey ? accountService("codex")?.prepare(participant.profileKey) : null;
          const env = account?.env || options.env || process.env;
          const sourceHome = env.CODEX_HOME || path.join(os.homedir(), ".codex");
          await services.codexRuntime.prepareSandbox({ sourceHome, identity: activeAccountKey(providerId, participant || {}),
            sandboxSource: options.getCodexAccountSwitcher?.()?.codexHome || sourceHome,
            record: participantRecord(latestMeta, payload.agent.id), permissionMode: latestMeta.permissionMode, env,
            cwd: latestMeta.permissionMode === "chat" ? services.store.runtimeChatDir() : latestMeta.workspace || services.store.runtimeChatDir() });
        }
        if (typeof options.prepareAgent === "function") await options.prepareAgent(payload);
      },
      meta: { permissionMode: meta.permissionMode || "chat", workMode: Boolean(options.getAppearance?.().workMode),
        mainAgentId: meta.mainAgentId, excludedClis: excludedClis(meta),
        competitionEntry: Boolean(meta.competitionEntry) },
    });

    // A room goes idle before its last reply is appended, and a reply can hand off to the next agent.
    // So the mark waits a moment and is set only when the room is still idle with a reply in hand.
    let turnOutcome = null;
    let settleTimer = null;
    const persistRoomState = (operation) => {
      // A derived status/attention failure must not interrupt an in-memory turn
      // or suppress events after the transcript was written.
      try { return operation(); }
      catch (error) {
        console.warn("[chat-room] Metadata update failed.", error?.code || error?.name);
        return false;
      }
    };
    const settleTurn = () => {
      clearTimeout(settleTimer);
      settleTimer = setTimeout(() => {
        settleTimer = null;
        if (!turnOutcome || room.activeRuns > 0 || services.shuttingDown) return;
        const outcome = turnOutcome;
        turnOutcome = null;
        if (persistRoomState(() => markAttention(sessionId, outcome.failed ? "failed" : "done", outcome.agentId, outcome.text))) {
          broadcast("chat:sessions-changed", sessionsPayload());
        }
      }, TURN_SETTLE_MS);
      settleTimer.unref?.();
    };
    room.on("message", (message) => {
      services.store.appendEvent(sessionId, { kind: "message", message });
      // renderer로는 첨부 내부 레코드(fileName/sha256)를 제거한 사본만 보냅니다.
      const outbound = message.attachments
        ? { ...message, attachments: message.attachments.map(publicAttachment) }
        : message;
      broadcast("chat:message", { sessionId, message: outbound });
      broadcast("chat:sessions-changed", sessionsPayload());
      if (message.authorType === "agent" && message.phase !== "commentary") {
        notifyChat(sessionId, message.author, message.error ? "failed" : "completed", message.text);
        turnOutcome = { agentId: message.author, failed: Boolean(turnOutcome?.failed || message.error), text: message.text };
        settleTurn();
      }
    });
    room.on("invocation", (event) => {
      if (event.action === "start") activeInvocations.add(event.invocation.id);
      else activeInvocations.delete(event.id);
      services.store.appendEvent(sessionId, { kind: "invocation", ...event });
    });
    room.on("typing", (payload) => {
      activity.typing(sessionId, payload);
      notifyChat(sessionId, payload.agentId, payload.busy ? "working" : "cancelled");
      broadcast("chat:typing", { sessionId, ...payload });
    });
    room.on("turn-state", (payload) => broadcast("chat:turn-state", { sessionId, ...payload }));
    room.on("reset", () => broadcast("chat:reset", { sessionId }));
    room.on("run-event", (payload) => {
      activity.event(sessionId, payload);
      if (payload.kind === "status") notifyChat(sessionId, payload.agentId, "progress", payload.label);
      broadcast("chat:run-event", { sessionId, ...payload });
    });
    room.on("agents", (agents) => {
      const meta = services.store.readMeta(sessionId);
      const agentSettings = Object.fromEntries(agents.map(({ id, autoApprove, toolApprovalChoice }) => {
        const { model = "", effort = "", character = "", profileKey, presetId, providerId, includeInGroup } = meta?.agents?.[id] || {};
        return [id, { model, effort, autoApprove, toolApproval: toolApprovalChoice, character, includeInGroup: includeInGroup !== false,
          ...(profileKey ? { profileKey, providerId } : {}), ...(presetId ? { presetId, providerId } : {}) }];
      }));
      broadcast("chat:agents", { sessionId, agents, agentSettings, permissionMode: meta?.permissionMode });
    });
    room.on("approval-request", (payload) => {
      const label = uiText("작업 승인을 기다리고 있습니다.");
      notifyChat(sessionId, payload.agentId, "waiting", label);
      if (persistRoomState(() => markAttention(sessionId, "approval", payload.agentId, label))) broadcast("chat:sessions-changed", sessionsPayload());
      broadcast("chat:approval-request", { sessionId, ...payload });
    });
    room.on("approval-resolved", (payload) => {
      if (!room.pendingApprovals.size && services.store.readMeta(sessionId)?.attention === "approval" && persistRoomState(() => clearAttention(sessionId))) {
        broadcast("chat:sessions-changed", sessionsPayload());
      }
      broadcast("chat:approval-resolved", { sessionId, ...payload });
    });
    room.on("busy", (busy) => {
      if (services.shuttingDown) return;
      persistRoomState(() => services.store.setSessionStatus(sessionId, busy ? "running" : "idle"));
      if (!busy && !room.pendingApprovals.size && services.store.readMeta(sessionId)?.attention === "approval") persistRoomState(() => clearAttention(sessionId));
      if (busy) clearTimeout(settleTimer);
      else if (turnOutcome) settleTurn();
      broadcast("chat:sessions-changed", sessionsPayload());
    });

    rooms.set(sessionId, room);
    return room;
  }

  function refreshRoomAgents(sessionId) {
    const room = rooms.get(sessionId);
    if (!room || !services.store) return;
    const meta = roomMeta(sessionId);
    room.setAgents(buildRoomAgents(meta));
    if (meta) room.setMeta({ permissionMode: meta.permissionMode || "chat",
      mainAgentId: meta.mainAgentId, excludedClis: excludedClis(meta) });
  }

  function refreshAgents() {
    refreshVisibleQuotas();
    for (const sessionId of rooms.keys()) refreshRoomAgents(sessionId);
    if (getWindow()) {
      const sessionId = getActiveSessionId();
      broadcast("chat:providers-changed", {
        sessionId,
        providers: toPublicProviders(participantProviders(services.store?.readMeta(sessionId))),
        diagnostics: sessionDiagnostics(sessionId),
      });
    }
  }

  return {
    excludedClis, buildRoomAgents, getRoom, refreshRoomAgents, refreshAgents,
  };
}

module.exports = { createChatRoomManager };
