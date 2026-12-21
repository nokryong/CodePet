const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { toPublicProviders } = require("../providers/provider-capabilities");
const { PERMISSION_MODES } = require("./chat-argv");
const { extractLegacyGeneratedImages } = require("./chat-response-images");

function createChatState({
  services, publicMeta, publicAttachment, options, codexRooms, legacyGeneratedImages, discoverParticipants,
  createThread, participantProviders, ensureStore, ensureCapabilityService, providerRecords,
  sessionDiagnostics, refreshProvidersInBackground, refreshVisibleQuotas, getUsageWarningThreshold,
  sessionsPayload, getActiveSessionId, setActiveSessionId, indexCodexRoom, pendingFor, getRoom,
  refreshRoomAgents,
}) {
  function sessionState(sessionId, context) {
    const room = getRoom(sessionId);
    const meta = services.store?.readMeta(sessionId);
    if (!room || !meta) return null;
    const page = publicMessagePage(sessionId, services.store.readMessagesPage(sessionId), meta);
    return {
      meta: publicMeta(meta),
      providers: toPublicProviders(participantProviders(meta)),
      agents: room.publicAgents(),
      messages: page.messages,
      history: { before: page.before, hasMore: page.hasMore },
      typing: room.state().typing,
      turnState: room.turnState(),
      contextUsage: Object.fromEntries(room.contextUsage),
      pendingAttachments: [...pendingFor(sessionId, context).values()].map(publicAttachment),
    };
  }

  function legacyImagesFor(sessionId) {
    if (!legacyGeneratedImages.has(sessionId)) legacyGeneratedImages.set(sessionId, new Map());
    return legacyGeneratedImages.get(sessionId);
  }

  function readSessionNativeIds(sessionId) {
    const ids = new Set();
    if (!services.store) return ids;
    indexCodexRoom(sessionId);
    for (const [id, owner] of codexRooms) if (owner === sessionId) ids.add(id);
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(services.store.sessionDir(sessionId), "native-sessions.json"), "utf8"));
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return ids;
      for (const [agentId, entry] of Object.entries(raw)) {
        if (!/^codex(?:-\d+)?$/.test(agentId)) continue;
        if (typeof entry?.cliSessionId === "string" && entry.cliSessionId.trim()) {
          ids.add(entry.cliSessionId.trim().toLowerCase());
        }
      }
    } catch {}
    return ids;
  }

  function legacyCodexHomes() {
    const homes = [];
    const switcher = options.getCodexAccountSwitcher?.();
    if (switcher?.codexHome) homes.push(switcher.codexHome);
    homes.push(path.join(os.homedir(), ".codex"));
    return homes;
  }

  function publicMessagePage(sessionId, page, meta = services.store?.readMeta(sessionId)) {
    let nativeSessionIds;
    const codexRuntimeRoot = services.codexRuntime?.root || null;
    const extraHomes = legacyCodexHomes();
    const workspace = meta?.workspace || null;
    const registry = legacyImagesFor(sessionId);

    return {
      ...page,
      messages: page.messages.map((message) => {
        const attachments = (message.attachments || []).map(publicAttachment);
        const hasImages = attachments.some((item) => item.kind === "image");
        if (
          message.author !== "user" &&
          message.authorType !== "user" &&
          message.authorType !== "system" &&
          !hasImages &&
          typeof message.text === "string" &&
          message.text
        ) {
          if (!nativeSessionIds && /generated_images|%[a-f0-9]{2}/i.test(message.text)) nativeSessionIds = readSessionNativeIds(sessionId);
          const legacyItems = extractLegacyGeneratedImages({
            text: message.text,
            workspace,
            codexRuntimeRoot,
            legacyCodexHomes: extraHomes,
            nativeSessionIds,
          });
          for (const item of legacyItems) {
            const id = `legacy-img:${createHash("sha256").update(`${sessionId}\0${item.key}`).digest("hex").slice(0, 16)}`;
            if (item.status === "ready") {
              registry.set(id, { filePath: item.filePath });
              attachments.push({
                id,
                name: item.name,
                mime: item.mime,
                kind: "image",
                size: item.size,
                ...(item.alt ? { alt: item.alt } : {}),
              });
            } else if (item.status === "missing") {
              attachments.push({
                id,
                name: item.name,
                mime: "image/png",
                kind: "image",
                size: 0,
                missing: true,
                ...(item.alt ? { alt: item.alt } : {}),
              });
            }
          }
        }
        return { ...message, attachments };
      }),
    };
  }

  async function fullState({ refreshProviders = false, backgroundProviders = false } = {}, context) {
    ensureStore({ retry: true });
    const service = ensureCapabilityService();
    if (context) backgroundProviders = false;
    if (backgroundProviders && !refreshProviders) refreshProvidersInBackground();
    else await service.discover({ force: refreshProviders });
    refreshVisibleQuotas();
    const records = providerRecords();

    if (services.store && !services.store.readOnly && services.store.listSessions().length === 0) {
      createThread({}, { local: !context });
    }
    const activeSessionId = getActiveSessionId(context);
    if (context && !context.activeSessionId) setActiveSessionId(activeSessionId, context);
    if (activeSessionId) {
      if (!backgroundProviders || refreshProviders) await discoverParticipants(services.store.readMeta(activeSessionId), refreshProviders);
      refreshRoomAgents(activeSessionId);
    }
    return {
      // 저장소 문제는 하드 실패가 아니라 경고 배너로 전달합니다.
      error: services.storeError || null,
      appearance: options.getChatAppearance?.() ?? options.getAppearance?.(),
      usageMini: services.usageMini,
      usageWarningThreshold: getUsageWarningThreshold(),
      providers: toPublicProviders(records),
      providersLoading: !context && Boolean(services.providerRefresh),
      diagnostics: sessionDiagnostics(activeSessionId),
      permissionModes: PERMISSION_MODES,
      ...sessionsPayload(context),
      activeSessionId,
      session: activeSessionId ? sessionState(activeSessionId, context) : null,
    };
  }

  return {
    sessionState, publicMessagePage, fullState,
  };
}

module.exports = { createChatState };
