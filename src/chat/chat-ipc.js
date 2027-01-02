const { MODES: TOOL_APPROVAL_MODES, resolveApproval } = require("./tool-approval");
const { t: uiText } = require("../ui-i18n");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { pathToFileURL } = require("node:url");
const { ChatStore } = require("./chat-store");
const { ChatMemoryStore } = require("./chat-memory-store");
const { createChatMemorySync } = require("./chat-memory-sync");
const { createMemoryUsage } = require("./chat-memory-usage");
const { createMemorySleep } = require("./chat-memory-sleep");
const { createMemorySleepPlan } = require("./chat-memory-sleep-plan");
const { createAgentInstructionsSync } = require("../agent-instructions-sync");
const { createRemoteFeature } = require("../remote/remote-feature");
const { methods: desktopChatMethods } = require("../remote/desktop-chat-contract");
const {
  createCapabilityService,
  toPublicProviders,
} = require("../providers/provider-capabilities");
const { toDiagnostics } = require("../providers/provider-diagnostics");
const { accountDiagnostic } = require("./chat-account-diagnostics");
const { identityPatch } = require("./chat-agent-identity");
const { updateAgentPresets } = require("./chat-agent-presets");
const { isCharacter } = require("../chat-artwork");
const { selectionError } = require("../providers/provider-model-catalog");
const { inheritedModelSelection, resolveModelSelection, updateModelDefaults } = require("./chat-model-defaults");
const { ChatActivity } = require("./chat-activity");
const { CodexChatRuntime } = require("./codex-chat-runtime");
const { buildAgentInvocation, INLINE_TEXT_LIMIT } = require("./chat-argv");
const { createLineParser } = require("./chat-events");
const { runAgentProcess } = require("./chat-agent-runner");
const { ChatTraceStore } = require("./chat-traces");
const { reverseEvents } = require("./chat-history");
const { readInlineText } = require("./chat-attachments");
const { createChatWindow } = require("./chat-window");
const { remainingQuotaPercent, limitingQuotaSummary } = require("../usage-monitor");
const { createLocalLinkActions } = require("./chat-local-links");
const { discoverSkills, skillPromptLines } = require("./chat-skills");

const { createChatParticipants } = require("./chat-participants");
const { createChatTurnMemory } = require("./chat-turn-memory");
const { createChatAttachmentService } = require("./chat-attachment-service");
const { createChatRunService } = require("./chat-run-service");
const { createChatRoomManager } = require("./chat-room-manager");
const { createChatState } = require("./chat-state");
const { createChatRemoteApi } = require("./chat-remote-api");
const { createChatProjectWorkspace } = require("./chat-project-workspace");
const { registerSyncIpc } = require("./ipc/sync");
const { registerHistoryIpc } = require("./ipc/history");
const { registerMemoryIpc } = require("./ipc/memory");
const { registerWorkspaceIpc } = require("./ipc/workspace");
const { registerDiagnosticsIpc } = require("./ipc/diagnostics");
const { registerProjectsIpc } = require("./ipc/projects");
const { registerSessionsIpc } = require("./ipc/sessions");
const { registerTurnsIpc } = require("./ipc/turns");
const { registerAgentsIpc } = require("./ipc/agents");
const { registerAttachmentsIpc } = require("./ipc/attachments");

// 채팅 기능 전체(저장소·세션·프로바이더 실행·IPC·창)를 묶는 조립 모듈.
// main.js는 createChatFeature() 한 번과 openWindow()/shutdown()만 호출합니다.

function publicMeta(meta) {
  if (!meta) return null;
  return {
    id: meta.id,
    title: meta.title,
    workspace: meta.workspace || null,
    projectId: meta.projectId ?? null,
    folderId: meta.folderId ?? null,
    archived: meta.archived === true,
    ...(meta.worktree ? { worktree: { branch: meta.worktree.branch } } : {}),
    ...(meta.competitionEntry ? { competitionParent: meta.competitionEntry.parentId } : {}),
    ...(meta.competitions?.length ? { hasCompetitions: true } : {}),
    permissionMode: meta.permissionMode || "chat",
    agents: meta.agents || {},
    mainAgentId: meta.mainAgentId || "",
    status: meta.status || "idle",
    readOnly: Boolean(meta.readOnly),
  };
}

// renderer로 보내는 첨부 레코드: 원본 경로/저장 경로는 제외합니다.
// fileName은 내용 해시라 경로 정보가 없지만, 뷰에서는 쓰지 않습니다.
function publicAttachment(record) {
  return {
    id: record.id,
    name: record.name,
    mime: record.mime,
    kind: record.kind,
    size: record.size,
    ...(record.alt ? { alt: record.alt } : {}),
  };
}

function attachmentContextLines({ attachments, deliveries, attachmentsDir }) {
  const lines = [];
  for (let index = 0; index < attachments.length; index += 1) {
    const attachment = attachments[index];
    const delivery = deliveries[index];
    if (!delivery) continue;
    if (delivery.method === "inline") {
      const text = readInlineText({
        attachmentsDir,
        fileName: attachment.fileName,
        limit: INLINE_TEXT_LIMIT,
      });
      if (text !== null) {
        lines.push(`=== 첨부 파일: ${attachment.name} ===`);
        lines.push(text);
        lines.push("=== 첨부 끝 ===");
      } else {
        delivery.method = "unsupported";
      }
    } else if (delivery.method === "path") {
      lines.push(
        `첨부 파일 "${attachment.name}" 경로: ${path.join(attachmentsDir, attachment.fileName)} (읽기 도구로 열 수 있습니다)`
      );
    } else if (delivery.method === "native-image") {
      lines.push(`(이미지 "${attachment.name}"가 함께 전달되었습니다.)`);
    } else if (delivery.method === "unsupported") {
      lines.push(`(첨부 "${attachment.name}"는 이 에이전트로 전달할 수 없었습니다.)`);
    }
  }
  return lines;
}

function createChatFeature(options) {
  const { electron, onWindowReady, openSettings } = options;
  const { ipcMain, dialog, BrowserWindow, shell, Menu, clipboard } = electron;
  const chatPageUrl = pathToFileURL(path.join(__dirname, "..", "chat.html")).href;
  const localLinks = createLocalLinkActions({ shell, Menu, clipboard, reportError: (win, error) => {
    if (!win.isDestroyed()) win.webContents.send("chat:local-link:error", error);
  } });

  // Services are opened lazily and can change after handlers are registered.
  const services = {
    store: null,
    workspaceTools: null,
    workspaceBrowsers: new Map(),
    codexRuntime: null,
    traceStore: null,
    memoryStore: null,
    memorySync: null,
    memoryUsage: null,
    memorySleep: null,
    instructionsSync: null,
    remote: null,
    storeError: null,
    providerRefresh: null,
    usageMini: [],
    chatWindow: null,
    desktopPcView: null,
    desktopPcDirectory: null,
    changeListing: null,
    changeListingRequest: 0,
    shuttingDown: false,
  };

  const workspaceJobs = new Set();
  const pendingProcesses = new Set();

  const codexRooms = new Map();
  const indexedRooms = new Set();
  const legacyGeneratedImages = new Map(); // sessionId -> Map<legacyId, { filePath }>

  const pendingWorkHandoffs = new Set();

  let capabilityService = null;

  let connectedQuotaRows = [];
  const activeInvocations = new Set();
  let usageMiniKey = "[]";
  const activeQuotaAccounts = new Map();
  const activeQuotaBalances = new Map();
  const savedQuota = new Map();
  const diagnosticProbes = new Map();

  const desktopHandlers = new Map();
  const desktopChannels = new Set(Object.values(desktopChatMethods).map(([channel]) => channel));

  const rooms = new Map();
  const activity = new ChatActivity(options.onActivity);
  // 세션별 "아직 전송 전" 첨부: id → 내부 레코드(fileName 포함)
  const pendingAttachments = new Map();

  function ensureStore({ retry = false } = {}) {
    if (services.store || (services.storeError && !retry)) return services.store;
    let openedStore;
    try {
      openedStore = options.store || new ChatStore({ root: options.storeRoot }).init();
      const runtime = options.codexRuntime || new CodexChatRuntime({ root: path.join(openedStore.root, "runtime", "codex"), platform: options.platform });
      const traces = openedStore.readOnly ? null : new ChatTraceStore({ root: openedStore.root, hasSession: (id) => openedStore.hasSession(id) });
      services.memoryStore = ChatMemoryStore.forChatStore(openedStore);
      services.store = openedStore;
      if (!services.store.readOnly) {
        services.memoryUsage = createMemoryUsage(services.memoryStore);
        services.memoryStore.setUsageSource?.(() => {
          try { return services.memoryUsage.aggregate(); }
          catch { return null; }
        });
        // 이미 등록된 Git이 아닌 프로젝트에도 폴더 이름표를 붙이고, 이 PC에만 있던 기억을 공유 범위로 옮깁니다.
        // Git 확인이 프로젝트마다 걸리므로 시작을 막지 않게 하나씩 나눠 처리합니다.
        const adopting = services.store.listProjects().map(project => project.id);
        const adoptNext = (opened) => {
          if (services.shuttingDown || services.store !== opened || !adopting.length) return;
          try { services.memoryStore.adoptProjects?.([adopting.shift()]); } catch {}
          setTimeout(adoptNext, 50, opened).unref?.();
        };
        setTimeout(adoptNext, 2000, services.store).unref?.();
        const projectForScope = (scope, localOnly = false) => services.memoryStore.resolveScope(scope, { includeLocal: localOnly });
        const sleepStatusPayload = status => ({ ...status, history: status.history.map(entry => ({ ...entry,
          operations: entry.operations.map(operation => {
            const projectId = services.memorySync.allows(operation.scopeKey) ? projectForScope(operation.scopeKey, !status.syncEnabled) : null;
            const label = projectId && operation.after.map(({ id }) => services.memoryStore.get(projectId, id))
              .find(memory => memory?.status === "active");
            return { ...operation, ...(label ? { text: label.key || label.text } : {}) };
          }),
        })) });
        const onSleepStatus = status => broadcast("chat:memory-sleep:status", status);
        services.memorySync = createChatMemorySync({
          store: services.memoryStore, usage: services.memoryUsage, listProjects: () => services.store.listProjects(),
          getConfig: () => services.store.getConfig().memorySync,
          setConfig: value => services.store.patchConfig({ memorySync: value }),
          onStatus: status => {
            broadcast("chat:memory-sync:status", status);
            if (services.memorySleep) onSleepStatus(services.memorySleep.status());
            if (services.instructionsSync) broadcast("chat:instructions-sync:status", services.instructionsSync.status());
          },
          onChanged: () => {
            broadcast("chat:memory:changed", {});
            if (services.memorySleep) onSleepStatus(services.memorySleep.status());
          },
          onInstructionsChanged: entries => {
            services.instructionsSync?.reconcileRemote(entries);
          },
          transport: options.memorySyncTransport,
        });
        services.instructionsSync = createAgentInstructionsSync({
          sync: services.memorySync,
          getConfig: () => services.store.getConfig().instructionsSync,
          setConfig: value => services.store.patchConfig({ instructionsSync: value }),
          backupDir: path.join(openedStore.root, "instruction-backups"),
          deviceId: () => services.memoryStore.deviceId(),
          instructionOptions: options.instructionOptions,
          onStatus: status => broadcast("chat:instructions-sync:status", status),
        });
        const plan = createMemorySleepPlan({ store: services.memoryStore, sync: services.memorySync,
          invoke: options.runMemorySleepAgent || runMemorySleepAgent, projectForScope });
        services.memorySleep = createMemorySleep({ ...plan, store: services.memoryStore, sync: services.memorySync,
          onStatus: onSleepStatus, formatStatus: sleepStatusPayload, onChanged: () => broadcast("chat:memory:changed", {}),
          idle: () => ![...rooms.values()].some(room => room.activeRuns > 0 || room.discussionActive),
          autoStart: options.startMemorySync === true });
      }
      if (!openedStore.readOnly && options.remote !== false) services.remote = createRemoteFeature({
        dir: path.join(openedStore.root, "remote"),
        api: remoteApi(),
        getConfig: () => services.store.getConfig().remote,
        setConfig: value => services.store.patchConfig({ remote: value }),
        readOnly: () => Boolean(services.store?.readOnly),
        version: options.appVersion || require("../../package.json").version,
        createSidecar: options.createRemoteSidecar || null,
        onStatus: status => {
          broadcast("chat:remote:status", status);
          void services.desktopPcDirectory?.refresh().catch(() => {});
        },
        log: (...args) => console.warn("[code-pet]", ...args),
      });
      services.codexRuntime = runtime;
      services.traceStore = traces;
      services.storeError = null;
    } catch (error) {
      if (!options.store) openedStore?.close();
      services.storeError = error?.message || String(error);
      console.warn("[code-pet] 채팅 저장소 초기화 실패:", services.storeError);
    }
    return services.store;
  }

  function ensureCapabilityService() {
    if (capabilityService) return capabilityService;
    capabilityService = createCapabilityService({
      cache: {
        get: () => ensureStore()?.getConfig()?.capabilityCache || null,
        set: (value) => ensureStore()?.patchConfig({ capabilityCache: value }),
      },
    });
    return capabilityService;
  }

  function providerRecords() {
    const service = ensureCapabilityService();
    return service.defs.map((def) => service.getRecord(def.id)).filter(Boolean);
  }

  async function runMemorySleepAgent(prompt, signal) {
    const service = ensureCapabilityService();
    if (!service.getRecord("codex")?.commandPath) await service.discover();
    const provider = service.getRecord("codex");
    if (signal.aborted) throw new Error("Memory consolidation stopped.");
    if (!provider?.commandPath) throw new Error("Codex CLI is required for memory consolidation.");
    const selection = inheritedModelSelection(provider, options.getModelDefaults?.()?.codex);
    const invocation = buildAgentInvocation({ provider, permissionMode: "chat", chatCwd: services.store.runtimeChatDir(), ...selection });
    if (!invocation.ok) throw new Error(invocation.error);
    const run = runAgentProcess({ commandPath: provider.commandPath, needsShell: provider.needsShell,
      argv: [...invocation.argv, "--ephemeral", "--ignore-user-config", "--ignore-rules", "-c", 'approval_policy="never"',
        "--disable", "shell_tool", "--disable", "apps", "--disable", "hooks", "--disable", "memories"],
      env: options.env || process.env, cwd: invocation.cwd, prompt, promptTransport: invocation.promptTransport,
      provider: "codex", parseLine: createLineParser("codex"), timeoutMs: 180_000, maxOutputBytes: 256_000 });
    const cancel = () => run.cancel();
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const result = await run.promise;
      if (!result.ok) throw new Error("Codex could not consolidate memories.");
      return result.text;
    } finally { signal.removeEventListener("abort", cancel); }
  }

  function sessionDiagnostics(sessionId = getActiveSessionId()) {
    const meta = sessionId ? services.store?.readMeta(sessionId) : null;
    if (!meta) return toDiagnostics(providerRecords());
    const agents = buildRoomAgents(meta);
    return participantProviders(meta).map(record => accountDiagnostic(record,
      agents.find(agent => agent.id === record.id), meta.permissionMode || "chat", options.platform || process.platform));
  }

  function refreshProvidersInBackground() {
    if (services.providerRefresh || services.shuttingDown) return;
    // Yield so session selection/creation can paint before any CLI startup work.
    services.providerRefresh = new Promise((resolve) => setImmediate(resolve)).then(async () => {
      await ensureCapabilityService().discover();
      refreshVisibleQuotas();
      for (const sessionId of rooms.keys()) {
        if (services.shuttingDown) return;
        await discoverParticipants(services.store.readMeta(sessionId));
        refreshRoomAgents(sessionId);
      }
    }).catch((error) => {
      console.warn("[code-pet] CLI 탐지 실패:", error?.message || String(error));
    }).finally(() => {
      services.providerRefresh = null;
      if (services.shuttingDown) return;
      const sessionId = getActiveSessionId();
      broadcast("chat:providers-changed", {
        sessionId,
        providers: toPublicProviders(participantProviders(services.store?.readMeta(sessionId))),
        diagnostics: sessionDiagnostics(sessionId),
      });
    });
  }

  function broadcast(channel, payload) {
    if (services.remote && !channel.startsWith("chat:remote:")) {
      try { services.remote.handleChatEvent(channel, payload); } catch (error) { console.warn("[code-pet] remote event:", error?.message); }
    }
    if (services.chatWindow && !services.chatWindow.isDestroyed()) {
      services.chatWindow.webContents.send(channel, payload);
    }
  }

  function updateUsageMini(snapshot) {
    activeQuotaAccounts.clear();
    activeQuotaBalances.clear();
    connectedQuotaRows = snapshot.providers.filter(row =>
      row.connected === true || (row.connected == null && row.gauges?.length)
    ).map(({ id, label, gauges, stale, accountKey }) => {
      if (accountKey) activeQuotaAccounts.set(id, accountKey);
      if (!stale) activeQuotaBalances.set(id, remainingQuotaPercent(gauges, { includeOptional: true }));
      const summary = limitingQuotaSummary(gauges);
      return { id, label: id === "agy" ? "Antigravity" : label, remaining: summary.remaining, stale: Boolean(stale),
        window: summary.window, windows: summary.windows, warningThreshold: getUsageWarningThreshold() };
    });
    if (options.getAutoDelegate?.()?.enabled) {
      for (const [sessionId, room] of rooms) {
        if (!room.quotaWatchers.size) continue;
        room.quotaChanged();
        refreshSavedQuotas(sessionId, room.enabledAgents());
      }
    }
    refreshVisibleQuotas();
  }

  function refreshVisibleQuotas() {
    const defaults = options.getDefaultIdentities?.();
    const rows = connectedQuotaRows.filter(({ id }) => {
      const record = capabilityService?.getRecord(id);
      return defaults?.[id]?.hidden !== true && record?.authStatus !== "unauthenticated"
        && record?.status !== "absent" && record?.status !== "gui-only";
    });
    const key = JSON.stringify(rows);
    services.usageMini = rows;
    if (key !== usageMiniKey) {
      usageMiniKey = key;
      broadcast("chat:usage-mini", rows);
    }
  }

  function getUsageWarningThreshold() {
    const threshold = Math.round(Number(options.getAutoDelegate?.()?.threshold));
    return Number.isFinite(threshold) ? Math.max(1, Math.min(50, threshold)) : 10;
  }

  function updateUsageWarningThreshold() {
    const threshold = getUsageWarningThreshold();
    connectedQuotaRows = connectedQuotaRows.map(row => ({ ...row, warningThreshold: threshold }));
    refreshVisibleQuotas();
    return threshold;
  }

  let publishedAttentionCount = null;

  function publishAttentionCount(list) {
    const count = list.filter(entry => entry.attention).length;
    if (count === publishedAttentionCount) return;
    publishedAttentionCount = count;
    try { options.onAttentionCount?.(count); } catch { /* The badge does not affect chat functionality. */ }
  }

  function refreshAttentionBadge() {
    publishAttentionCount(ensureStore() ? services.store.listSessions() : []);
  }

  function sessionsPayload(context) {
    const list = ensureStore() ? services.store.listSessions() : [];
    publishAttentionCount(list);
    return {
      sessions: list,
      projects: services.store?.listProjects() || [],
      sidebarLayout: services.store?.getSidebarLayout(),
      activeSessionId: getActiveSessionId(context),
      readOnly: Boolean(services.store?.readOnly || services.storeError),
    };
  }

  function getActiveSessionId(context) {
    if (!ensureStore()) return null;
    const configured = context?.activeSessionId || services.store.getConfig().activeSessionId;
    if (configured && services.store.hasSession(configured)) return configured;
    const first = services.store.listSessions()[0];
    return first ? first.id : null;
  }

  function setActiveSessionId(sessionId, context) {
    if (!ensureStore() || services.store.readOnly) return;
    if (context) {
      if (context.activeSessionId !== sessionId) {
        context.disposeTools?.();
        context.changeListing = null;
        context.workspaceFiles = null;
      }
      context.activeSessionId = sessionId;
      return;
    }
    if (services.workspaceTools && services.workspaceTools.sessionId !== sessionId) suspendWorkspaceTools();
    services.store.patchConfig({ activeSessionId: sessionId });
  }

  function indexCodexRoom(roomId) {
    if (indexedRooms.has(roomId)) return;
    for (const event of reverseEvents(services.store.transcriptPath(roomId))) {
      if (event.kind === "cli-session" && event.providerId === "codex" && typeof event.cliSessionId === "string") {
        codexRooms.set(event.cliSessionId.toLowerCase(), roomId);
      }
    }
    indexedRooms.add(roomId);
  }

  function findCodexSession(threadId) {
    if (!/^[0-9a-f-]{36}$/i.test(String(threadId || "")) || !ensureStore()) return null;
    for (const room of services.store.listSessions()) indexCodexRoom(room.id);
    const id = codexRooms.get(threadId.toLowerCase());
    return id && services.store.hasSession(id) ? id : null;
  }

  function activeAccountKey(providerId, config, knownProfiles) {
    const switcher = providerId === "codex" ? options.getCodexAccountSwitcher?.() : options.getAccountSwitcher?.(providerId);
    return config.profileKey || (knownProfiles || switcher?.listProfiles?.())?.find(profile => profile.active)?.key
      || switcher?.currentAccountHint?.() || null;
  }

  function notifyChat(sessionId, agentId, kind, text) {
    if (services.shuttingDown || !services.store?.hasSession(sessionId)) return;
    options.onChatNotification?.({ sessionId, agentId, kind, text,
      agentName: rooms.get(sessionId)?.findAgent(agentId)?.name || agentId });
  }

  function chatWindowFocused() {
    return Boolean(services.chatWindow && !services.chatWindow.isDestroyed() && services.chatWindow.isVisible?.() !== false
      && services.chatWindow.isFocused?.() && !services.chatWindow.isMinimized?.());
  }

  // Marks a thread the user has not seen finish. A thread open in the focused window needs no mark,
  // and the OS notification is only for when the chat window is not in front.
  function markAttention(sessionId, kind, agentId, text) {
    if (services.shuttingDown || !services.store?.hasSession(sessionId)) return false;
    const focused = chatWindowFocused();
    if (kind !== "approval" && focused && getActiveSessionId() === sessionId) return false;
    const changed = services.store.setSessionAttention(sessionId, kind);
    if (!focused) {
      try { if (services.chatWindow && !services.chatWindow.isDestroyed()) services.chatWindow.flashFrame?.(true); } catch {}
      try {
        options.onChatAttention?.({ sessionId, kind, text, title: services.store.readMeta(sessionId)?.title || "",
          agentName: rooms.get(sessionId)?.findAgent(agentId)?.name || agentId || "" });
      } catch { /* A notification failure must not affect the chat. */ }
    }
    return changed;
  }

  function clearAttention(sessionId) {
    if (!sessionId || !services.store?.hasSession(sessionId)) return false;
    if (rooms.get(sessionId)?.pendingApprovals.size && services.store.readMeta(sessionId)?.attention === "approval") return false;
    return services.store.setSessionAttention(sessionId, null);
  }

  // Skills are found in every CLI's folders and the thread's workspace. A short cache keeps the
  // $ picker quick while typing; a new skill folder shows up within a few seconds.
  const skillCache = new Map();
  function sessionSkills(sessionId, { fresh = false } = {}) {
    const workspace = services.store?.readMeta(sessionId)?.workspace || null;
    const key = workspace || "";
    const cached = skillCache.get(key);
    if (!fresh && cached && Date.now() - cached.at < 5000) return cached.skills;
    let skills = [];
    try { skills = discoverSkills({ env: options.env || process.env, home: options.home || os.homedir(), workspace }); } catch {}
    skillCache.set(key, { at: Date.now(), skills });
    return skills;
  }

  function selectedSkillLines(sessionId, skills) {
    return skills?.length ? skillPromptLines(skills, { known: sessionSkills(sessionId) }) : [];
  }

  async function loadModelCatalog(force = false) {
    await ensureCapabilityService().discover({ force });
    refreshAgents();
    const defaults = options.getDefaultIdentities?.() || {};
    return toPublicProviders(providerRecords()).map(provider => ({
      ...provider, mainEligible: canSelectMainAgent(provider.id, defaults),
    }));
  }

  function validateModelDefaults(saved, changes) {
    return updateModelDefaults(saved, changes, ensureCapabilityService());
  }

  function validateAgentPresets(saved, changes, defaults) {
    return updateAgentPresets(saved, changes, ensureCapabilityService(), defaults);
  }

  function requireSession(sessionId) {
    if (!ensureStore()) throw new Error(services.storeError || uiText("저장소를 사용할 수 없습니다."));
    if (!sessionId || !services.store.hasSession(sessionId)) throw new Error(uiText("스레드를 찾을 수 없습니다."));
  }

  function activeWorkspace(sessionId, context) {
    requireSession(sessionId);
    if (sessionId !== getActiveSessionId(context)) throw new Error(uiText("현재 스레드의 변경사항만 볼 수 있습니다."));
    return services.store.readMeta(sessionId)?.workspace || null;
  }

  function activeMemoryProject(sessionId, expectedProjectId, event, scope, context) {
    if (!context) requireLocalLinkWindow(event);
    requireSession(sessionId);
    if (sessionId !== getActiveSessionId(context)) throw new Error(uiText("현재 스레드의 프로젝트 기억만 볼 수 있어요."));
    const meta = services.store.readMeta(sessionId);
    if (scope !== "user" && (expectedProjectId ?? null) !== (meta?.projectId ?? null)) throw new Error(uiText("스레드의 프로젝트가 바뀌었어요."));
    return meta;
  }

  function publicProjectMemory(projectId, memory) {
    const source = memory.source;
    if (source?.sessionId && (!services.store.hasSession(source.sessionId) || (projectId !== "user" && services.store.readMeta(source.sessionId)?.projectId !== projectId))) {
      return { ...memory, source: { ...source, sessionId: null, messageId: null } };
    }
    return memory;
  }

  function listedWorkspace(sessionId, file, context) {
    const workspace = activeWorkspace(sessionId, context);
    const listing = context ? context.changeListing : services.changeListing;
    if (!workspace || listing?.sessionId !== sessionId || listing.workspace !== workspace || !listing.files.has(file)) {
      throw new Error(uiText("변경 목록에서 파일을 선택해 주세요."));
    }
    return workspace;
  }

  // 데스크톱과 폰이 함께 쓰는 에이전트 설정 변경입니다.
  function configuredAgents(meta, agentId, patch) {
    if (services.store.readOnly || meta.readOnly) throw new Error(uiText("읽기 전용 저장소입니다."));
    const record = participantRecord(meta, agentId);
    if (!record || !Object.hasOwn(meta.agents || {}, agentId)) throw new Error(uiText("알 수 없는 에이전트입니다."));
    const current = meta.agents?.[agentId] || {};
    const next = { ...current };
    Object.assign(next, identityPatch(patch, agentId, [...buildRoomAgents(meta), ...excludedClis(meta)]));
    if (Object.hasOwn(patch || {}, "character")) {
      if (patch.character !== "" && !isCharacter(patch.character)) {
        throw new Error(uiText("캐릭터를 선택해 주세요."));
      }
      if (patch.character) next.character = patch.character;
      else delete next.character;
    }
    if (typeof patch?.enabled === "boolean") next.enabled = patch.enabled;
    if (patch?.includeInGroup !== undefined) {
      if (typeof patch.includeInGroup !== "boolean") throw new Error(uiText("그룹 호출 참여 여부를 선택해 주세요."));
      next.includeInGroup = patch.includeInGroup;
    }
    if (typeof patch?.model === "string" || typeof patch?.effort === "string") {
      for (const [key, limit] of [["model", 64], ["effort", 16]]) {
        if (typeof patch[key] !== "string") continue;
        if (patch[key]) next[key] = patch[key].slice(0, limit);
        else delete next[key];
      }
      const defaults = options.getModelDefaults?.()?.[record.providerId || record.id];
      const inherited = inheritedModelSelection(record, defaults);
      const selection = resolveModelSelection(record, next, inherited);
      const effort = typeof patch.effort === "string" && patch.effort ? next.effort : selection.effort;
      const invalidSelection = selectionError(record, selection.model, effort);
      if (invalidSelection) throw new Error(invalidSelection);
    }
    if (patch?.toolApproval !== undefined || patch?.autoApprove !== undefined) {
      const legacy = patch.toolApproval === undefined && typeof patch.autoApprove === "boolean";
      const choice = legacy ? (patch.autoApprove ? "auto" : "manual") : patch.toolApproval;
      if ((!legacy && patch.autoApprove !== undefined) || (choice !== "default" && !TOOL_APPROVAL_MODES.includes(choice))) {
        throw new Error(uiText("도구 승인 방식을 선택해 주세요."));
      }
      if (record.providerId === "local") throw new Error(uiText("로컬 모델에는 실행 도구가 없습니다."));
      const mode = resolveApproval({ toolApproval: choice }, generalSettings().defaultToolApproval);
      if (mode !== "manual" && meta.permissionMode !== "workspace-write") {
        throw new Error(uiText("워크스페이스 쓰기 권한에서만 사용할 수 있습니다"));
      }
      if (mode === "full" && patch.confirmToolApproval !== "full") throw new Error(uiText("전체 권한을 확인해 주세요."));
      next.toolApproval = choice;
      if (choice === "default") delete next.autoApprove;
      else next.autoApprove = mode === "auto";
    }
    return { ...meta.agents, [agentId]: next };
  }

  function configureAgent(sessionId, agentId, patch) {
    requireSession(sessionId);
    const meta = roomMeta(sessionId);
    const agents = configuredAgents(meta, agentId, patch);
    if (patch?.isMain === true) {
      const candidate = buildRoomAgents({ ...meta, agents }).find(agent => agent.id === agentId);
      if (!candidate?.available || candidate.hidden || candidate.id !== candidate.providerId ||
          !canSelectMainAgent(agentId)) throw new Error(uiText("로그인이 필요합니다."));
      agents[agentId].enabled = true;
    }
    services.store.updateMeta(sessionId, { agents, ...(patch?.isMain === true ? { mainAgentId: agentId } : {}) });
    refreshRoomAgents(sessionId);
    broadcast("chat:sessions-changed", sessionsPayload());
  }

  function checkFastMode(meta, enabled) {
    if (!meta || meta.readOnly || typeof enabled !== "boolean") {
      throw new Error(uiText("현재 스레드의 고속 모드를 바꿀 수 없습니다."));
    }
    if (enabled && !buildRoomAgents(meta).some(agent => agent.enabled && agent.fastModeSupported)) {
      throw new Error(uiText("참여 중인 에이전트가 사용하는 모델에서 고속 모드를 확인할 수 없습니다."));
    }
  }

  // A remote thread can have a different account catalog from the host's open thread.
  async function prepareRoomSettings(sessionId) {
    requireSession(sessionId);
    await ensureCapabilityService().discover();
    await discoverParticipants(services.store.readMeta(sessionId));
    requireSession(sessionId);
    refreshRoomAgents(sessionId);
  }

  function workTraceScope(meta) {
    return createHash("sha256").update(JSON.stringify([meta?.workspace || "", meta?.permissionMode || "chat"])).digest("hex");
  }

  function wrap(handler) {
    return async (event, input, context) => {
      try {
        const data = await handler(input || {}, event, context);
        return { ok: true, ...(data || {}) };
      } catch (error) {
        return { ok: false, error: error?.message || String(error) };
      }
    };
  }

  function requireLocalLinkWindow(event) {
    const win = getWindow();
    if (!win || event?.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame
      || event.senderFrame?.url !== chatPageUrl) {
      throw new Error(uiText("채팅창에서만 이 기능을 사용할 수 있습니다."));
    }
    return win;
  }

  function suspendWorkspaceTools() {
    const current = services.workspaceTools;
    services.workspaceTools = null;
    current?.terminal?.stop();
    current?.browser?.bounds(null);
    current?.browser?.cancelPick().catch(() => {});
  }

  function closeWorkspaceTools(sessionId = services.workspaceTools?.sessionId) {
    if (services.workspaceTools && services.workspaceTools.sessionId === sessionId) {
      services.workspaceTools.terminal?.stop();
      services.workspaceTools = null;
    }
    const retained = services.workspaceBrowsers.get(sessionId);
    services.workspaceBrowsers.delete(sessionId);
    retained?.browser.close();
  }

  function closeAllWorkspaceTools() {
    closeWorkspaceTools();
    for (const id of services.workspaceBrowsers.keys()) closeWorkspaceTools(id);
  }

  function closeDesktopPcs() {
    services.desktopPcView?.close();
    services.desktopPcDirectory?.close();
    services.desktopPcView = null;
    services.desktopPcDirectory = null;
  }

  function desktopView(win) {
    if (typeof options.createDesktopPcView !== "function") throw new Error(uiText("원격 접속 기능을 준비하는 중이에요."));
    return services.desktopPcView ||= options.createDesktopPcView(win, () => {
      if (getWindow() === win) broadcast("chat:remote:pcs:changed", { activeHost: null, crashed: true });
    });
  }

  function activateWorkspaceTool({ sessionId, tab }, event) {
    const win = requireLocalLinkWindow(event);
    if (tab === null) {
      // A late close from an outgoing renderer must not destroy that room's
      // retained browser after selecting another conversation.
      if (sessionId === getActiveSessionId()) closeWorkspaceTools(sessionId);
      return {};
    }
    const restoreBrowser = tab === "browser-restore";
    if (restoreBrowser) tab = "browser";
    if (!["changes", "files", "terminal", "browser", "memory", "room"].includes(tab)) throw new Error(uiText("알 수 없는 작업 탭입니다."));
    const workspace = activeWorkspace(sessionId);
    if (services.workspaceTools && services.workspaceTools.sessionId !== sessionId) suspendWorkspaceTools();
    if (services.workspaceTools?.sessionId === sessionId && services.workspaceTools.workspace !== workspace) closeWorkspaceTools(sessionId);
    let retained = services.workspaceBrowsers.get(sessionId);
    if (retained && (retained.workspace !== workspace || !retained.browser.alive())) {
      closeWorkspaceTools(sessionId);
      retained = null;
    }
    // Restore only a browser that really remains loaded. Never create a new
    // WebContentsView or navigate merely because the panel UI was restored.
    if (restoreBrowser && !retained) return { retained: false };
    if ((tab === "changes" || tab === "room") && !services.workspaceTools && !retained) return {};
    const tools = services.workspaceTools ||= { sessionId, workspace };
    tools.tab = tab;
    if (tab !== "browser") {
      retained?.browser.bounds(null);
      retained?.browser.cancelPick().catch(() => {});
    }
    if (tab === "files" && workspace && !tools.files) {
      tools.files = require("./chat-workspace-tools").createWorkspaceFiles(workspace);
    }
    if (tab === "browser") {
      if (!retained) {
        const browser = require("./chat-workspace-browser").createWorkspaceBrowser(win, (payload) => {
          const active = services.workspaceTools;
          if (active?.sessionId === sessionId && active.tab === "browser" &&
              active.browser === services.workspaceBrowsers.get(sessionId)?.browser) {
            broadcast("chat:tools:browser-event", { sessionId, ...payload });
          }
        }, electron.WebContentsView);
        retained = { workspace, browser };
        services.workspaceBrowsers.set(sessionId, retained);
      }
      tools.browser = retained.browser;
      return { retained: true, browserState: tools.browser.state() };
    }
    return {};
  }

  function requireWorkspaceTool(sessionId, tab, event, { allowHidden = false } = {}) {
    requireLocalLinkWindow(event);
    const workspace = activeWorkspace(sessionId);
    if (!services.workspaceTools || services.workspaceTools.sessionId !== sessionId || services.workspaceTools.workspace !== workspace
      || (!allowHidden && services.workspaceTools.tab !== tab)) {
      throw new Error(uiText("현재 스레드에서 작업 탭을 먼저 열어 주세요."));
    }
    if (tab !== "browser" && !workspace) throw new Error(uiText("작업 폴더를 선택해 주세요."));
    return services.workspaceTools;
  }

  function requireDesktopFiles(sessionId, context) {
    const workspace = activeWorkspace(sessionId, context);
    const current = context.workspaceFiles;
    if (!workspace || current?.sessionId !== sessionId || current.workspace !== workspace) {
      throw new Error(uiText("현재 스레드에서 작업 탭을 먼저 열어 주세요."));
    }
    return current;
  }

  function terminalWorkspace(workspace) {
    const real = fs.realpathSync(workspace);
    if (path.relative(workspace, real)) throw new Error(uiText("작업 폴더가 변경되었습니다. 다시 선택해 주세요."));
    return real;
  }

  function registerIpcHandlers() {
    const register = (channel, handler) => {
      if (desktopChannels.has(channel)) desktopHandlers.set(channel, handler);
      ipcMain.handle(channel, handler);
    };
    registerSyncIpc({
      services, options, openSettings, ipcMain, shell, ensureStore, broadcast, requireWritableStore, wrap,
      requireLocalLinkWindow, desktopView,
    });
    registerHistoryIpc({
      services, options, BrowserWindow, workspaceJobs, pendingWorkHandoffs, activeInvocations, rooms,
      ensureStore, getRoom, publicMessagePage, fullState, requireSession, activeWorkspace,
      requireWritableStore, requireStableWorkspace, generalSettings, workTraceScope, wrap,
      requireLocalLinkWindow, terminalWorkspace, register,
    });
    registerMemoryIpc({
      services, broadcast, activeMemoryProject, publicProjectMemory, requireWritableStore, wrap, register,
    });
    registerWorkspaceIpc({
      services, ipcMain, localLinks, workspaceJobs, broadcast, getActiveSessionId, activeWorkspace,
      listedWorkspace, requireWritableStore, requireStableWorkspace, wrap, requireLocalLinkWindow,
      activateWorkspaceTool, requireWorkspaceTool, requireDesktopFiles, terminalWorkspace, getWindow,
      register,
    });
    registerDiagnosticsIpc({
      buildRoomAgents,
      services, options, ipcMain, shell, localLinks, pendingProcesses, diagnosticProbes, accountService,
      participantRecord, discoverParticipants, participantProviders, rooms, ensureCapabilityService,
      sessionDiagnostics, refreshVisibleQuotas, getActiveSessionId, activeAccountKey, refreshRoomAgents,
      requireSession, wrap, requireLocalLinkWindow, register,
    });
    registerProjectsIpc({
      services, publicMeta, workspaceJobs, discoverParticipants, createThread, rooms,
      refreshProvidersInBackground, broadcast, sessionsPayload, getActiveSessionId, setActiveSessionId,
      getRoom, refreshRoomAgents, sessionState, requireSession, activeWorkspace, checkFastMode,
      prepareRoomSettings, requireWritableStore, requireStableWorkspace, isEmptyThread, requireEmptyThread,
      updateThreadWorkspace, generalSettings, requireProject, useProjectWorktree, setInitialProjectWorkspace,
      requireIndependentWorkspace, requireStableProject, chooseWorkspaceFolder, wrap, requireLocalLinkWindow,
      closeWorkspaceTools, register,
    });
    registerSessionsIpc({
      services, publicMeta, dialog, workspaceJobs, legacyGeneratedImages, createThread, rooms,
      pendingAttachments, ensureStore, refreshProvidersInBackground, sessionsPayload, getActiveSessionId,
      setActiveSessionId, clearAttention, refreshRoomAgents, sessionState, requireSession,
      prepareRoomSettings, requireStableWorkspace, wrap, closeWorkspaceTools, register,
    });
    registerTurnsIpc({
      services, pendingFor, sessionSkills, getRoom, requireSession, requireWritableStore,
      requireStableWorkspace, wrap, register,
    });
    registerAgentsIpc({
      services, publicMeta, options, accountProviders, accountService, canSelectMainAgent,
      initialCliSettings, roomMeta, ensureCapabilityService, providerRecords, broadcast, sessionsPayload,
      excludedClis, buildRoomAgents, getRoom, refreshRoomAgents, sessionState, requireSession,
      configureAgent, wrap, register,
    });
    registerAttachmentsIpc({
      services, publicAttachment, ipcMain, dialog, pendingFor, attachmentImageSource,
      showAttachmentImageMenu, requireSession, requireWritableStore, wrap, requireLocalLinkWindow,
      importPaths, importPastedImages, register,
    });
    ipcMain.on("chat:open-settings", (_event, section) => {
      if (typeof openSettings === "function") openSettings(section === "accounts" || section === "usage" ? section : undefined);
    });
    ipcMain.on("chat:open-pet-settings", () => options.openChatPetSettings?.());
    ipcMain.on("chat:minimize", () => {
      if (services.chatWindow && !services.chatWindow.isDestroyed()) services.chatWindow.minimize();
    });
    ipcMain.on("chat:maximize", () => {
      if (services.chatWindow && !services.chatWindow.isDestroyed()) {
        if (services.chatWindow.isMaximized()) services.chatWindow.unmaximize();
        else services.chatWindow.maximize();
      }
    });
    ipcMain.on("chat:close", (event) => {
      const win = getWindow();
      if (win && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame) win.close();
    });
  }

  const {
    accountProviders, quotaAccount, refreshSavedQuotas, prepareSavedQuotas, accountService,
    participantRecord, discoverParticipants, canSelectMainAgent, canSelectDefaultAgent, mainAgentChoices, createThread,
    initialCliSettings, roomMeta, participantProviders,
  } = createChatParticipants({
    services, options, activeQuotaAccounts, savedQuota, rooms, ensureCapabilityService, providerRecords,
  });

  const {
    retrievals, resetMemoryEmbeddings, prepareMemory, readProjectMemory, memoryScopeMatches,
    recordProjectMemoryUse, writeProjectMemory,
  } = createChatTurnMemory({
    services, options, broadcast,
  });

  const {
    pendingFor, attachmentImageSource, showAttachmentImageMenu, importPaths, importPastedImages,
  } = createChatAttachmentService({
    services, publicAttachment, dialog, shell, Menu, legacyGeneratedImages, pendingAttachments, ensureStore,
    getActiveSessionId, requireSession, requireWritableStore: (...args) => requireWritableStore(...args),
    requireLocalLinkWindow,
  });

  const {
    makeRunAgent,
  } = createChatRunService({
    services, runAgentProcess, attachmentContextLines, options, pendingProcesses, codexRooms, accountService,
    participantRecord, memoryScopeMatches, activeAccountKey, selectedSkillLines, workTraceScope,
  });

  const {
    excludedClis, buildRoomAgents, getRoom, refreshRoomAgents, refreshAgents,
  } = createChatRoomManager({
    services, publicAttachment, options, retrievals, activeInvocations, activeQuotaAccounts,
    activeQuotaBalances, savedQuota, quotaAccount, prepareSavedQuotas, accountService, participantRecord,
    roomMeta, participantProviders, rooms, activity, ensureStore, prepareMemory, readProjectMemory,
    memoryScopeMatches, recordProjectMemoryUse, writeProjectMemory, ensureCapabilityService,
    sessionDiagnostics, broadcast, refreshVisibleQuotas, sessionsPayload, getActiveSessionId,
    activeAccountKey, notifyChat, markAttention, clearAttention, makeRunAgent,
    generalSettings: (...args) => generalSettings(...args), getWindow,
  });

  const {
    sessionState, publicMessagePage, fullState,
  } = createChatState({
    services, publicMeta, publicAttachment, options, codexRooms, legacyGeneratedImages, discoverParticipants,
    createThread, participantProviders, ensureStore, ensureCapabilityService, providerRecords,
    sessionDiagnostics, refreshProvidersInBackground, refreshVisibleQuotas, getUsageWarningThreshold,
    sessionsPayload, getActiveSessionId, setActiveSessionId, indexCodexRoom, pendingFor, getRoom,
    refreshRoomAgents,
  });

  const {
    remoteApi,
  } = createChatRemoteApi({
    services, publicAttachment, options, createThread, roomMeta, participantProviders, desktopHandlers,
    rooms, ensureStore, refreshProvidersInBackground, broadcast, sessionsPayload, pendingFor,
    attachmentImageSource, sessionSkills, buildRoomAgents, getRoom, refreshRoomAgents, publicMessagePage,
    requireSession, publicProjectMemory, configuredAgents, checkFastMode, prepareRoomSettings,
    requireWritableStore: (...args) => requireWritableStore(...args),
    requireStableWorkspace: (...args) => requireStableWorkspace(...args),
    setInitialProjectWorkspace: (...args) => setInitialProjectWorkspace(...args), importPastedImages,
  });

  const {
    requireWritableStore, requireStableWorkspace, isEmptyThread, requireEmptyThread, updateThreadWorkspace,
    generalSettings, requireProject, useProjectWorktree, setInitialProjectWorkspace,
    requireIndependentWorkspace, requireStableProject, chooseWorkspaceFolder,
  } = createChatProjectWorkspace({
    services, publicMeta, options, dialog, workspaceJobs, rooms, ensureStore, sessionsPayload,
    refreshRoomAgents, requireSession, closeWorkspaceTools,
  });

  function openWindow(sessionId = null) {
    if (sessionId !== null) {
      if (!ensureStore()?.hasSession(sessionId)) return null;
      setActiveSessionId(sessionId);
      if (clearAttention(sessionId)) broadcast("chat:sessions-changed", sessionsPayload());
    }
    if (services.chatWindow && !services.chatWindow.isDestroyed()) {
      if (services.chatWindow.isMinimized?.()) services.chatWindow.restore();
      services.chatWindow.show();
      services.chatWindow.focus();
      if (sessionId) services.chatWindow.webContents.send("chat:open-session", { sessionId });
      return services.chatWindow;
    }
    services.chatWindow = createChatWindow({
      BrowserWindow,
      onReady: () => {
        if (sessionId) services.chatWindow.webContents.send("chat:open-session", { sessionId: getActiveSessionId() });
        if (typeof onWindowReady === "function") onWindowReady(services.chatWindow);
      },
      onClosed: () => {
        closeAllWorkspaceTools();
        closeDesktopPcs();
        services.chatWindow = null;
      },
    });
    services.chatWindow.on("hide", closeAllWorkspaceTools);
    services.chatWindow.on("focus", () => {
      try { services.chatWindow?.flashFrame?.(false); } catch {}
      if (clearAttention(getActiveSessionId())) broadcast("chat:sessions-changed", sessionsPayload());
    });
    services.chatWindow.on("minimize", closeAllWorkspaceTools);
    services.chatWindow.on("close", (event) => options.onWindowClose?.(event, services.chatWindow));
    services.chatWindow.webContents.on?.("render-process-gone", () => {
      closeAllWorkspaceTools();
      closeDesktopPcs();
    });
    services.chatWindow.webContents.on?.("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
      if (isMainFrame && !isSameDocument) {
        closeAllWorkspaceTools();
        closeDesktopPcs();
      }
    });
    return services.chatWindow;
  }

  function getWindow() {
    return services.chatWindow && !services.chatWindow.isDestroyed() ? services.chatWindow : null;
  }

  // 앱 종료: 진행 중이던 세션은 interrupted로 남겨 다음 시작 때 안내합니다.
  function shutdown() {
    services.shuttingDown = true;
    closeAllWorkspaceTools();
    closeDesktopPcs();
    activity.clear();
    legacyGeneratedImages.clear();
    for (const [sessionId, room] of rooms) {
      try {
        if (room.activeRuns > 0 && services.store && !services.store.readOnly) {
          services.store.setSessionStatus(sessionId, "running");
        } else if (services.store && !services.store.readOnly) {
          const meta = services.store.readMeta(sessionId);
          if (meta && meta.status === "running") services.store.setSessionStatus(sessionId, "idle");
        }
        room.stopAllSilently();
      } catch {}
    }
    const release = () => { if (!options.store) services.store?.close(); };
    const sleepDone = services.memorySleep?.close();
    const instructionsDone = services.instructionsSync?.close();
    const syncDone = sleepDone ? Promise.resolve(sleepDone).finally(() => services.memorySync?.close()) : services.memorySync?.close();
    const closing = [syncDone, instructionsDone, resetMemoryEmbeddings(), services.remote?.close()].filter(Boolean);
    if (!pendingProcesses.size && !closing.length) { release(); return Promise.resolve(); }
    return Promise.allSettled([...pendingProcesses, ...closing]).then(release);
  }

  return { registerIpcHandlers, openWindow, getWindow, findCodexSession, refreshAttentionBadge, loadModelCatalog, validateModelDefaults, validateAgentPresets,
    mainAgentChoices, canSelectMainAgent, canSelectDefaultAgent, refreshAgents, updateUsageMini, updateUsageWarningThreshold, resetMemoryEmbeddings, shutdown };
}

module.exports = {
  createChatFeature,
  publicMeta,
  publicAttachment,
  attachmentContextLines,
};
