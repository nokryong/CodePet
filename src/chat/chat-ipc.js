const { t: uiText } = require("../ui-i18n");
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { pathToFileURL } = require("node:url");
const { normalizeWebUrl } = require("../chat-web-url");
const { ChatStore } = require("./chat-store");
const { isWorkFollowUp } = require("./chat-memory-finish");
const { checkWork, captureWork, workPaths } = require("./chat-memory-evidence");
const { embeddingSettings, MemoryEmbeddings } = require("./chat-memory-embeddings");
const { ChatMemoryStore } = require("./chat-memory-store");
const { createChatMemorySync, GITHUB_DEVICE_LOGIN_URL } = require("./chat-memory-sync");
const { createMemoryUsage } = require("./chat-memory-usage");
const { createMemorySleep } = require("./chat-memory-sleep");
const { createMemorySleepPlan } = require("./chat-memory-sleep-plan");
const { createAgentInstructionsSync } = require("../agent-instructions-sync");
const { createRemoteFeature } = require("../remote/remote-feature");
const { createDesktopPcDirectory } = require("../remote/desktop-pcs");
const { methods: desktopChatMethods } = require("../remote/desktop-chat-contract");
const { finishMemoryTurn } = require("./chat-memory-protocol");
const {
  createCapabilityService,
  toPublicProviders,
} = require("../providers/provider-capabilities");
const { toDiagnostics } = require("../providers/provider-diagnostics");
const { accountDiagnostic, probeAccountShell, probeAccountGeneralShell } = require("./chat-account-diagnostics");
const { roomAgentsFromCapabilities } = require("./chat-agents");
const { identityPatch, aliasKey, agentMention, modelMention } = require("./chat-agent-identity");
const { isCharacter, characterFor } = require("../chat-artwork");
const { selectionError } = require("../providers/provider-model-catalog");
const { inheritedModelSelection, resolveModelSelection, updateModelDefaults } = require("./chat-model-defaults");
const { ChatRoom } = require("./chat-room");
const { ChatActivity } = require("./chat-activity");
const { CodexChatAccounts, FILE_AUTH_ARGS } = require("./codex-chat-accounts");
const { CodexChatRuntime } = require("./codex-chat-runtime");
const { SavedChatAccounts } = require("./saved-chat-accounts");
const { buildAgentInvocation, buildDeliveries, supportsLiveInput, PERMISSION_MODES, INLINE_TEXT_LIMIT } = require("./chat-argv");
const { createLineParser } = require("./chat-events");
const { runAgentProcess } = require("./chat-agent-runner");
const { withRealPwshPath } = require("./windows-pwsh-path");
const { ChatTraceStore } = require("./chat-traces");
const { runWithTraceAccess } = require("./chat-trace-access");
const { DEFAULT_MAX_MESSAGES, buildAgentPrompt, localChatMessages, steeringPrompt } = require("./chat-prompt");
const { NativeSessionLink } = require("./chat-native-sessions");
const { readMessageRange, reverseEvents } = require("./chat-history");
const { recallConversation } = require("./chat-recall");
const { localModelRecord, runLocalModel } = require("./local-models");
const {
  importAttachment,
  importAttachmentBuffer,
  readImagePreview,
  readInlineText,
} = require("./chat-attachments");
const {
  codexImageFiles,
  captureResponseImages,
  extractLegacyGeneratedImages,
  readVerifiedImageFile,
} = require("./chat-response-images");
const { createChatWindow } = require("./chat-window");
const { formatSessionMarkdown, safeExportFileName } = require("./chat-export");
const { listChanges, fileDiff, applyFileHunk } = require("./chat-workspace-git");
const { highlightCode } = require("../chat-syntax");
const parseDiffLines = require("../chat-diff-lines");
const { worktreeAvailability, createThreadWorktree, removeThreadWorktree } = require("./chat-worktrees");
const { createCompetition } = require("./chat-competition");
const { normalizeGeneralSettings } = require("../appearance-settings");
const { remainingQuotaPercent, limitingQuotaSummary } = require("../usage-monitor");
const { createLocalLinkActions } = require("./chat-local-links");
const { discoverSkills, publicSkill, resolveMessageSkills, skillPromptLines } = require("./chat-skills");

// How long a room must stay idle after a reply before the thread counts as finished.
const TURN_SETTLE_MS = 300;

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

  let store = null;
  let workspaceTools = null;
  const workspaceJobs = new Set();
  const pendingProcesses = new Set();
  let codexRuntime = null;
  const codexRooms = new Map();
  const indexedRooms = new Set();
  const legacyGeneratedImages = new Map(); // sessionId -> Map<legacyId, { filePath }>
  let traceStore = null;
  const pendingWorkHandoffs = new Set();
  let memoryStore = null;
  let embeddings = null;
  const retrievals = new WeakMap();
  const preparedTurns = new WeakMap();
  const previousWork = new Map();
  let memorySync = null;
  let memoryUsage = null;
  let memorySleep = null;
  let instructionsSync = null;
  let remote = null;
  let storeError = null;
  let capabilityService = null;
  let providerRefresh = null;
  const accountServices = new Map();
  const accountProviders = ["codex", "claude"];
  let usageMini = [];
  let connectedQuotaRows = [];
  const activeInvocations = new Set();
  let usageMiniKey = "[]";
  const activeQuotaAccounts = new Map();
  const activeQuotaBalances = new Map();
  const savedQuota = new Map();
  const diagnosticProbes = new Map();

  function quotaAccount(sessionId, agent) {
    const provider = agent.providerId || agent.id;
    const profile = store.readMeta(sessionId)?.agents?.[agent.id]?.profileKey;
    return { provider, profile, key: `${provider}:${profile || activeQuotaAccounts.get(provider) || "live"}` };
  }

  function refreshSavedQuotas(sessionId, agents) {
    if (!options.loadAccountQuota) return [];
    const now = Date.now();
    const pending = [];
    let slots = 2 - [...savedQuota.values()].filter((entry) => entry.pending).length;
    for (const agent of agents) {
      const { provider, profile, key } = quotaAccount(sessionId, agent);
      if (!agent.available || !profile || !accountProviders.includes(provider) || profile === activeQuotaAccounts.get(provider)) continue;
      const previous = savedQuota.get(key);
      if (previous?.pending) {
        pending.push(previous.pending);
        continue;
      }
      if (slots <= 0 || (previous && now - previous.started < 60_000)) continue;
      slots--;
      const entry = { started: now, remaining: previous?.remaining ?? null, updated: previous?.updated || 0 };
      savedQuota.set(key, entry);
      entry.pending = Promise.resolve().then(() => options.loadAccountQuota(provider, profile)).then((gauges) => {
        entry.remaining = remainingQuotaPercent(gauges || [], { includeOptional: true });
        entry.updated = Date.now();
      }).catch(() => { entry.remaining = null; }).finally(() => {
        entry.pending = null;
        for (const room of rooms.values()) room.quotaChanged();
      });
      pending.push(entry.pending);
    }
    for (const [key, entry] of savedQuota) {
      if (!entry.pending && now - entry.started > 5 * 60_000) savedQuota.delete(key);
    }
    return pending;
  }

  async function prepareSavedQuotas(sessionId, agents) {
    const pending = refreshSavedQuotas(sessionId, agents);
    if (pending.length === 0) return;
    let timer;
    try {
      await Promise.race([Promise.all(pending), new Promise((resolve) => { timer = setTimeout(resolve, 1500); })]);
    } finally { clearTimeout(timer); }
  }
  function accountService(providerId = "codex") {
    if (!accountProviders.includes(providerId)) return null;
    if (accountServices.has(providerId)) return accountServices.get(providerId);
    const injected = options[`${providerId}Accounts`];
    const switcher = providerId === "codex" ? options.getCodexAccountSwitcher?.() : options.getAccountSwitcher?.(providerId);
    const service = injected || (switcher && (providerId === "codex"
      ? new CodexChatAccounts({ switcher })
      : new SavedChatAccounts({ providerId, switcher })));
    if (service) accountServices.set(providerId, service);
    return service;
  }

  function participantRecord(meta, id) {
    const base = ensureCapabilityService().getRecord(id);
    if (base) return base;
    const config = meta?.agents?.[id];
    if (!config?.profileKey) return null;
    if (config.providerId === "local") {
      const profile = options.getLocalModels?.().find((entry) => entry.key === config.profileKey);
      return { ...localModelRecord(profile), id, providerId: "local", aliases: [id], accountLabel: profile?.model || "",
        profileCharacter: profile?.character };
    }
    const service = accountService(config.providerId);
    const provider = ensureCapabilityService().getRecord(config.providerId);
    if (!service || !provider) return null;
    const profile = service.list().find((entry) => entry.key === config.profileKey);
    const saved = service.record(config.profileKey, provider);
    return {
      ...saved, id, providerId: config.providerId,
      // The default CLI login and this profile have separate credentials.
      authStatus: saved.catalogStatus === "ready" ? "authenticated" : "unknown", authReason: "",
      name: `${provider.name} ${id.slice(config.providerId.length + 1)}`, aliases: [id], accountLabel: profile?.label || uiText("계정 없음"),
    };
  }

  async function discoverParticipants(meta, force = false) {
    await Promise.all(accountProviders.map(async (providerId) => {
      const service = accountService(providerId);
      if (!service) return;
      const keys = new Set(Object.values(meta?.agents || {})
        .filter((config) => config?.providerId === providerId && config.profileKey).map((config) => config.profileKey));
      await Promise.all([...keys].map((key) => service.discover(key, ensureCapabilityService().getRecord(providerId), { force })));
    }));
  }

  function canSelectMainAgent(id, defaults = options.getDefaultIdentities?.()) {
    const record = ensureCapabilityService().getRecord(id);
    // AGY has no login status command, but reports authentication errors during model discovery.
    return !!record && record.id === id && !record.providerId && record.status === "cli" && record.catalogStatus === "ready" && !defaults?.[id]?.hidden &&
      (record.authStatus === "authenticated" || !record.authStatus || (id === "agy" && record.authStatus === "unknown"));
  }

  async function mainAgentChoices(defaults = {}) {
    const service = ensureCapabilityService();
    // Settings may open before the first background discovery finishes.
    if (!providerRecords().length) await service.discover().catch(() => {});
    return service.defs.map(({ id, name }) => ({ id, name, available: canSelectMainAgent(id, defaults) }));
  }

  function defaultCli(records, agents) {
    const defaults = options.getDefaultIdentities?.() || {};
    const candidates = records.filter(({ id }) => canSelectMainAgent(id, defaults) && agents?.[id]?.enabled !== false);
    const preferred = options.getMainAgent?.();
    return (candidates.find(({ id }) => id === preferred) || candidates[0])?.id || "";
  }

  function createThread(input = {}, { local = false } = {}) {
    const mainAgentId = defaultCli(providerRecords());
    const pendingToolAutoApprove = local && generalSettings().defaultToolAutoApprove;
    return store.createSession({ ...input, pendingToolAutoApprove, mainAgentId, agents: mainAgentId ? { [mainAgentId]: {} } : {} });
  }

  function initialCliSettings(meta, context) {
    return !context && meta.defaultToolAutoApprove === true && meta.permissionMode === "workspace-write"
      ? { autoApprove: true } : {};
  }

  // Once initialized, the keys of agents are the roster. A missing mainAgentId
  // denotes a pre-roster thread, an empty one a new thread awaiting CLI discovery.
  function roomMeta(sessionId) {
    const meta = store.readMeta(sessionId);
    if (!meta || meta.mainAgentId || meta.competitionEntry) return meta;
    const records = providerRecords();
    if (!records.length && ensureCapabilityService().defs.length) return meta;
    const agents = { ...meta.agents };
    const legacy = !Object.hasOwn(meta, "mainAgentId");
    if (legacy) {
      const defaults = options.getDefaultIdentities?.();
      for (const record of records) {
        if (record.status === "cli" && record.authStatus !== "unauthenticated" && !defaults?.[record.id]?.hidden) {
          agents[record.id] ??= {};
        }
      }
    }
    const ids = Object.keys(agents);
    const main = defaultCli(records.filter(({ id }) => !ids.length || ids.includes(id)), agents)
      || records.find(({ id, status }) => status === "cli" && ids.includes(id) && !agents[id]?.profileKey)?.id || "";
    if (!legacy && !main) return meta;
    if (main) agents[main] ??= initialCliSettings(meta);
    return store.initializeParticipants(meta, agents, main);
  }

  function participantProviders(meta) {
    const records = providerRecords().filter(({ id }) => !meta || Object.hasOwn(meta.agents || {}, id)
      || (!Object.hasOwn(meta, "mainAgentId") && !meta.competitionEntry));
    for (const id of Object.keys(meta?.agents || {})) {
      if (!records.some((record) => record.id === id)) {
        const record = participantRecord(meta, id);
        if (record) records.push(record);
      }
    }
    return records;
  }

  let chatWindow = null;
  let desktopPcView = null;
  let desktopPcDirectory = null;
  const desktopHandlers = new Map();
  const desktopChannels = new Set(Object.values(desktopChatMethods).map(([channel]) => channel));
  let changeListing = null;
  let changeListingRequest = 0;
  let shuttingDown = false;
  const rooms = new Map();
  const activity = new ChatActivity(options.onActivity);
  // 세션별 "아직 전송 전" 첨부: id → 내부 레코드(fileName 포함)
  const pendingAttachments = new Map();

  function ensureStore({ retry = false } = {}) {
    if (store || (storeError && !retry)) return store;
    let openedStore;
    try {
      openedStore = options.store || new ChatStore({ root: options.storeRoot }).init();
      const runtime = options.codexRuntime || new CodexChatRuntime({ root: path.join(openedStore.root, "runtime", "codex"), platform: options.platform });
      const traces = openedStore.readOnly ? null : new ChatTraceStore({ root: openedStore.root, hasSession: (id) => openedStore.hasSession(id) });
      memoryStore = ChatMemoryStore.forChatStore(openedStore);
      store = openedStore;
      if (!store.readOnly) {
        memoryUsage = createMemoryUsage(memoryStore);
        memoryStore.setUsageSource?.(() => {
          try { return memoryUsage.aggregate(); }
          catch { return null; }
        });
        // 이미 등록된 Git이 아닌 프로젝트에도 폴더 이름표를 붙이고, 이 PC에만 있던 기억을 공유 범위로 옮깁니다.
        // Git 확인이 프로젝트마다 걸리므로 시작을 막지 않게 하나씩 나눠 처리합니다.
        const adopting = store.listProjects().map(project => project.id);
        const adoptNext = (opened) => {
          if (shuttingDown || store !== opened || !adopting.length) return;
          try { memoryStore.adoptProjects?.([adopting.shift()]); } catch {}
          setTimeout(adoptNext, 50, opened).unref?.();
        };
        setTimeout(adoptNext, 2000, store).unref?.();
        const projectForScope = (scope, localOnly = false) => memoryStore.resolveScope(scope, { includeLocal: localOnly });
        const sleepStatusPayload = status => ({ ...status, history: status.history.map(entry => ({ ...entry,
          operations: entry.operations.map(operation => {
            const projectId = memorySync.allows(operation.scopeKey) ? projectForScope(operation.scopeKey, !status.syncEnabled) : null;
            const label = projectId && operation.after.map(({ id }) => memoryStore.get(projectId, id))
              .find(memory => memory?.status === "active");
            return { ...operation, ...(label ? { text: label.key || label.text } : {}) };
          }),
        })) });
        const onSleepStatus = status => broadcast("chat:memory-sleep:status", status);
        memorySync = createChatMemorySync({
          store: memoryStore, usage: memoryUsage, listProjects: () => store.listProjects(),
          getConfig: () => store.getConfig().memorySync,
          setConfig: value => store.patchConfig({ memorySync: value }),
          onStatus: status => {
            broadcast("chat:memory-sync:status", status);
            if (memorySleep) onSleepStatus(memorySleep.status());
            if (instructionsSync) broadcast("chat:instructions-sync:status", instructionsSync.status());
          },
          onChanged: () => {
            broadcast("chat:memory:changed", {});
            if (memorySleep) onSleepStatus(memorySleep.status());
          },
          onInstructionsChanged: entries => {
            instructionsSync?.reconcileRemote(entries);
          },
          transport: options.memorySyncTransport,
        });
        instructionsSync = createAgentInstructionsSync({
          sync: memorySync,
          getConfig: () => store.getConfig().instructionsSync,
          setConfig: value => store.patchConfig({ instructionsSync: value }),
          backupDir: path.join(openedStore.root, "instruction-backups"),
          deviceId: () => memoryStore.deviceId(),
          instructionOptions: options.instructionOptions,
          onStatus: status => broadcast("chat:instructions-sync:status", status),
        });
        const plan = createMemorySleepPlan({ store: memoryStore, sync: memorySync,
          invoke: options.runMemorySleepAgent || runMemorySleepAgent, projectForScope });
        memorySleep = createMemorySleep({ ...plan, store: memoryStore, sync: memorySync,
          onStatus: onSleepStatus, formatStatus: sleepStatusPayload, onChanged: () => broadcast("chat:memory:changed", {}),
          idle: () => ![...rooms.values()].some(room => room.activeRuns > 0 || room.discussionActive),
          autoStart: options.startMemorySync === true });
      }
      if (!openedStore.readOnly && options.remote !== false) remote = createRemoteFeature({
        dir: path.join(openedStore.root, "remote"),
        api: remoteApi(),
        getConfig: () => store.getConfig().remote,
        setConfig: value => store.patchConfig({ remote: value }),
        readOnly: () => Boolean(store?.readOnly),
        version: options.appVersion || require("../../package.json").version,
        createSidecar: options.createRemoteSidecar || null,
        onStatus: status => {
          broadcast("chat:remote:status", status);
          void desktopPcDirectory?.refresh().catch(() => {});
        },
        log: (...args) => console.warn("[code-pet]", ...args),
      });
      codexRuntime = runtime;
      traceStore = traces;
      storeError = null;
    } catch (error) {
      if (!options.store) openedStore?.close();
      storeError = error?.message || String(error);
      console.warn("[code-pet] 채팅 저장소 초기화 실패:", storeError);
    }
    return store;
  }

  function resetMemoryEmbeddings() {
    const previous = embeddings;
    embeddings = null;
    return previous?.close();
  }

  function prepareMemory(sessionId, snapshot, handoff) {
    const request = retrievals.get(snapshot);
    if (!request || !memoryScopeMatches(store.readMeta(sessionId), snapshot)) return null;
    const config = embeddingSettings(options.getMemoryEmbeddings?.());
    const recent = previousWork.get(sessionId);
    const sameTask = recent && memoryScopeMatches(snapshot, recent) &&
      isWorkFollowUp(request.query);
    const files = workPaths(snapshot.workspace, handoff?.files || (sameTask ? recent.files : []));
    if (!files.length && config.mode === "off" && !snapshot.entries.some(e => e.source?.work)) return null;
    if (!files.length && preparedTurns.has(snapshot)) return preparedTurns.get(snapshot);
    const task = (async () => {
      let user = [], project = [];
      if (config.mode !== "off" && !store.readOnly && request.query.trim()) {
        const service = embeddings ||= new MemoryEmbeddings(store.root, config);
        const search = id => service.search(id, memoryStore.list(id, { includeArchived: false }), request.query.slice(0, 2000));
        [user, project] = await Promise.all([search("user"), snapshot.projectId ? search(snapshot.projectId) : []]);
        if (service !== embeddings) return snapshot;
      }
      if (!memoryScopeMatches(store.readMeta(sessionId), snapshot)) return snapshot;
      if (files.length || user.length || project.length) {
        const next = readProjectMemory(sessionId, request.query, request.previousReview, { files, user, project });
        if (next && next.revision.project === snapshot.revision.project && next.revision.user === snapshot.revision.user) {
          return checkWork({ ...next, writable: snapshot.writable && next.writable });
        }
      }
      return checkWork(snapshot);
    })().catch(() => snapshot);
    if (!files.length) preparedTurns.set(snapshot, task);
    return task;
  }

  function readProjectMemory(sessionId, query, previousReview, related = {}) {
    const meta = store?.readMeta(sessionId);
    if (!meta) return null;
    try {
      const context = store.readMessagesPage(sessionId, {
        limit: 4,
        filter: message => message.author === "user" && typeof message.text === "string" && message.text !== query,
      }).messages.map(message => message.text.slice(0, 300));
      const options = { query: query.slice(0, 2000), context, limit: 6, maxChars: 1500 };
      const review = previousReview && memoryScopeMatches(meta, previousReview) ? previousReview : null;
      const project = meta.projectId ? memoryStore.snapshot(meta.projectId, {
        ...options, sessionId, reviewIds: review?.pendingIds, files: related.files, semantic: related.project,
      }) : null;
      const excludeKeys = project ? memoryStore.list(meta.projectId).map(memory => memory.key).filter(Boolean) : [];
      const user = memoryStore.snapshot("user", { ...options, excludeKeys, semantic: related.user, limit: project ? 4 : 6, maxChars: project ? 900 : 1500 });
      const entries = [
        ...user.memories.map(memory => ({ ...memory, scope: "user", scopeKey: "user" })),
        ...(project?.memories || []).map(memory => ({ ...memory, scope: "project", scopeKey: project.scopeKey })),
      ];
      return { projectId: meta.projectId ?? null, workspace: meta.workspace, entries,
        reviewBlocker: Boolean(review?.blocker),
        revision: { user: user.revision, project: project?.revision ?? null },
        writable: !meta.readOnly && (!store.readOnly && (memoryStore.canWrite("user") || Boolean(meta.projectId && memoryStore.canWrite(meta.projectId)))) };
    } catch {
      console.warn("[code-pet] 프로젝트 기억 읽기 실패");
      return null;
    }
  }

  function memoryScopeMatches(meta, memory) {
    return Boolean(meta && meta.projectId === memory.projectId && meta.workspace === memory.workspace);
  }

  function recordProjectMemoryUse(sessionId, snapshot, entries) {
    if (!memoryUsage || !memoryScopeMatches(store?.readMeta(sessionId), snapshot)) return false;
    try {
      if (memoryUsage.record(entries)) memorySync.schedule();
      return true;
    } catch {
      console.warn("[code-pet] 기억 사용 기록 저장 실패");
      return false;
    }
  }

  async function writeProjectMemory(sessionId, input) {
    const files = workPaths(input.memory.workspace, input.workEvidence?.files);
    if (input.memory.projectId && files.length && memoryScopeMatches(store.readMeta(sessionId), input.memory)) {
      previousWork.delete(sessionId);
      previousWork.set(sessionId, { projectId: input.memory.projectId, workspace: input.memory.workspace, files });
      if (previousWork.size > 64) previousWork.delete(previousWork.keys().next().value);
    }
    if (input.memory.projectId && input.updates.some(u => u.scope !== "user" && ["fact", "error"].includes(u.type))) {
      input.work = await captureWork(input.memory.workspace, input.workEvidence);
    }
    const meta = store?.readMeta(sessionId);
    const warn = reason => broadcast("chat:memory:warning", { sessionId, agentId: input.responseMessage.author, reason });
    if (!input.memory.writable || !memoryScopeMatches(meta, input.memory) || meta.readOnly || store.readOnly) {
      if (input.updates.length || input.invalidMemory) warn("failed");
      return;
    }
    try {
      const { changed, reason, review } = finishMemoryTurn(memoryStore, sessionId, input);
      if (changed) {
        broadcast("chat:memory:changed", {});
        memorySync?.schedule();
      }
      if (reason) warn(reason);
      return review;
    } catch {
      console.warn("[code-pet] 프로젝트 기억 저장 실패");
      warn("failed");
    }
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
    const invocation = buildAgentInvocation({ provider, permissionMode: "chat", chatCwd: store.runtimeChatDir(), ...selection });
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
    const meta = sessionId ? store?.readMeta(sessionId) : null;
    if (!meta) return toDiagnostics(providerRecords());
    const agents = buildRoomAgents(meta);
    return participantProviders(meta).map(record => accountDiagnostic(record,
      agents.find(agent => agent.id === record.id), meta.permissionMode || "chat", options.platform || process.platform));
  }

  function refreshProvidersInBackground() {
    if (providerRefresh || shuttingDown) return;
    // Yield so session selection/creation can paint before any CLI startup work.
    providerRefresh = new Promise((resolve) => setImmediate(resolve)).then(async () => {
      await ensureCapabilityService().discover();
      refreshVisibleQuotas();
      for (const sessionId of rooms.keys()) {
        if (shuttingDown) return;
        await discoverParticipants(store.readMeta(sessionId));
        refreshRoomAgents(sessionId);
      }
    }).catch((error) => {
      console.warn("[code-pet] CLI 탐지 실패:", error?.message || String(error));
    }).finally(() => {
      providerRefresh = null;
      if (shuttingDown) return;
      const sessionId = getActiveSessionId();
      broadcast("chat:providers-changed", {
        sessionId,
        providers: toPublicProviders(participantProviders(store?.readMeta(sessionId))),
        diagnostics: sessionDiagnostics(sessionId),
      });
    });
  }

  function broadcast(channel, payload) {
    if (remote && !channel.startsWith("chat:remote:")) {
      try { remote.handleChatEvent(channel, payload); } catch (error) { console.warn("[code-pet] remote event:", error?.message); }
    }
    if (chatWindow && !chatWindow.isDestroyed()) {
      chatWindow.webContents.send(channel, payload);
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
    usageMini = rows;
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
    publishAttentionCount(ensureStore() ? store.listSessions() : []);
  }

  function sessionsPayload(context) {
    const list = ensureStore() ? store.listSessions() : [];
    publishAttentionCount(list);
    return {
      sessions: list,
      projects: store?.listProjects() || [],
      sidebarLayout: store?.getSidebarLayout(),
      activeSessionId: getActiveSessionId(context),
      readOnly: Boolean(store?.readOnly || storeError),
    };
  }

  function getActiveSessionId(context) {
    if (!ensureStore()) return null;
    const configured = context?.activeSessionId || store.getConfig().activeSessionId;
    if (configured && store.hasSession(configured)) return configured;
    const first = store.listSessions()[0];
    return first ? first.id : null;
  }

  function setActiveSessionId(sessionId, context) {
    if (!ensureStore() || store.readOnly) return;
    if (context) {
      if (context.activeSessionId !== sessionId) {
        context.disposeTools?.();
        context.changeListing = null;
        context.workspaceFiles = null;
      }
      context.activeSessionId = sessionId;
      return;
    }
    if (workspaceTools && workspaceTools.sessionId !== sessionId) closeWorkspaceTools();
    store.patchConfig({ activeSessionId: sessionId });
  }

  function indexCodexRoom(roomId) {
    if (indexedRooms.has(roomId)) return;
    for (const event of reverseEvents(store.transcriptPath(roomId))) {
      if (event.kind === "cli-session" && event.providerId === "codex" && typeof event.cliSessionId === "string") {
        codexRooms.set(event.cliSessionId.toLowerCase(), roomId);
      }
    }
    indexedRooms.add(roomId);
  }

  function findCodexSession(threadId) {
    if (!/^[0-9a-f-]{36}$/i.test(String(threadId || "")) || !ensureStore()) return null;
    for (const room of store.listSessions()) indexCodexRoom(room.id);
    const id = codexRooms.get(threadId.toLowerCase());
    return id && store.hasSession(id) ? id : null;
  }

  function activeAccountKey(providerId, config, knownProfiles) {
    const switcher = providerId === "codex" ? options.getCodexAccountSwitcher?.() : options.getAccountSwitcher?.(providerId);
    return config.profileKey || (knownProfiles || switcher?.listProfiles?.())?.find(profile => profile.active)?.key
      || switcher?.currentAccountHint?.() || null;
  }

  function notifyChat(sessionId, agentId, kind, text) {
    if (shuttingDown || !store?.hasSession(sessionId)) return;
    options.onChatNotification?.({ sessionId, agentId, kind, text,
      agentName: rooms.get(sessionId)?.findAgent(agentId)?.name || agentId });
  }

  function chatWindowFocused() {
    return Boolean(chatWindow && !chatWindow.isDestroyed() && chatWindow.isVisible?.() !== false
      && chatWindow.isFocused?.() && !chatWindow.isMinimized?.());
  }

  // Marks a thread the user has not seen finish. A thread open in the focused window needs no mark,
  // and the OS notification is only for when the chat window is not in front.
  function markAttention(sessionId, kind, agentId, text) {
    if (shuttingDown || !store?.hasSession(sessionId)) return false;
    const focused = chatWindowFocused();
    if (kind !== "approval" && focused && getActiveSessionId() === sessionId) return false;
    const changed = store.setSessionAttention(sessionId, kind);
    if (!focused) {
      try { if (chatWindow && !chatWindow.isDestroyed()) chatWindow.flashFrame?.(true); } catch {}
      try {
        options.onChatAttention?.({ sessionId, kind, text, title: store.readMeta(sessionId)?.title || "",
          agentName: rooms.get(sessionId)?.findAgent(agentId)?.name || agentId || "" });
      } catch { /* A notification failure must not affect the chat. */ }
    }
    return changed;
  }

  function clearAttention(sessionId) {
    if (!sessionId || !store?.hasSession(sessionId)) return false;
    if (rooms.get(sessionId)?.pendingApprovals.size && store.readMeta(sessionId)?.attention === "approval") return false;
    return store.setSessionAttention(sessionId, null);
  }

  function pendingFor(sessionId, context) {
    const all = context?.pendingAttachments || pendingAttachments;
    if (!all.has(sessionId)) all.set(sessionId, new Map());
    return all.get(sessionId);
  }

  // 세션 대화에 이미 저장된 첨부에서 id로 내부 레코드를 찾습니다(미리보기용).
  function findAttachmentRecord(sessionId, attachmentId, context) {
    const pending = pendingFor(sessionId, context).get(attachmentId);
    if (pending) return pending;
    if (!ensureStore()) return null;
    let before = null;
    do {
      const page = store.readMessagesPage(sessionId, { before });
      for (const message of page.messages) {
        for (const attachment of message.attachments || []) {
          if (attachment.id === attachmentId) return attachment;
        }
      }
      if (!page.hasMore) break;
      before = page.before;
    } while (before !== null);
    return null;
  }

  function attachmentImageSource(sessionId, attachmentId, context) {
    const id = String(attachmentId || "");
    if (id.startsWith("legacy-img:")) {
      const entry = legacyGeneratedImages.get(sessionId)?.get(id);
      if (!entry) throw new Error(uiText("원본 이미지가 삭제되었어요."));
      return {
        name: path.basename(entry.filePath), filePath: entry.filePath,
        read: (raw) => readVerifiedImageFile(entry.filePath, { raw }),
      };
    }
    const record = findAttachmentRecord(sessionId, id, context);
    if (!record?.fileName) throw new Error(uiText("첨부를 찾을 수 없습니다."));
    const attachmentsDir = store.attachmentsDir(sessionId);
    return {
      name: record.name || record.fileName, filePath: path.join(attachmentsDir, record.fileName),
      read: (raw) => readImagePreview({ attachmentsDir, fileName: record.fileName, raw }),
    };
  }

  async function showAttachmentImageMenu({ sessionId, attachmentId, x, y }, event) {
    const win = requireLocalLinkWindow(event);
    requireSession(sessionId);
    if (sessionId !== getActiveSessionId()) return {};
    const [width, height] = win.getContentSize();
    if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || x < 0 || y < 0 || x >= width || y >= height) {
      throw new Error(uiText("이미지 위치를 확인할 수 없어요."));
    }
    const source = attachmentImageSource(sessionId, attachmentId);
    const reveal = process.platform === "win32" ? uiText("탐색기에서 보기")
      : process.platform === "darwin" ? uiText("Finder에서 보기") : uiText("파일 관리자에서 보기");
    const action = await new Promise((resolve) => {
      const choose = (value) => () => resolve(value);
      Menu.buildFromTemplate([
        { label: uiText("채팅에 추가"), enabled: !store.readOnly && !store.readMeta(sessionId)?.readOnly, click: choose("attach") },
        { label: uiText("이미지 복사"), click: choose("copy") },
        { label: reveal, click: choose("reveal") },
        { label: uiText("다른 이름으로 저장…"), click: choose("save") },
      ]).popup({ window: win, callback: () => setImmediate(() => resolve(null)) });
    });
    if (!action || win.isDestroyed() || sessionId !== getActiveSessionId()) return {};
    if (action === "copy") {
      win.webContents.copyImageAt(x, y);
      return {};
    }

    requireSession(sessionId);
    const { ok, bytes, error } = source.read(true);
    if (!ok) throw new Error(error);
    if (action === "attach") {
      requireWritableStore();
      if (store.readMeta(sessionId)?.readOnly) throw new Error(uiText("읽기 전용 스레드입니다."));
      const result = importPastedImages(sessionId, [{ name: source.name, data: bytes }]);
      if (result.errors.length) throw new Error(result.errors[0].error);
      return result;
    }
    if (action === "reveal") {
      shell.showItemInFolder(source.filePath);
      return {};
    }

    const filename = path.win32.basename(source.name) || path.basename(source.filePath);
    const save = await dialog.showSaveDialog(win, { title: uiText("이미지 사본 저장"), defaultPath: filename });
    if (!save.canceled && save.filePath) {
      try { await fs.promises.writeFile(save.filePath, bytes); }
      catch { throw new Error(uiText("이미지 사본을 저장하지 못했어요.")); }
    }
    return {};
  }

  // Skills are found in every CLI's folders and the thread's workspace. A short cache keeps the
  // $ picker quick while typing; a new skill folder shows up within a few seconds.
  const skillCache = new Map();
  function sessionSkills(sessionId, { fresh = false } = {}) {
    const workspace = store?.readMeta(sessionId)?.workspace || null;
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

  function makeRunAgent(sessionId) {
    return ({ agent, prompt, promptContext, runId, attachments, skills = [], emitEvent, onCommandApproval, autoApprove = false }) => {
      const meta = store?.readMeta(sessionId);
      const record = participantRecord(meta, agent.id);
      const providerId = agent.providerId || agent.id;
      if (!record || !meta) {
        return {
          promise: Promise.resolve({ ok: false, error: uiText("스레드 정보를 읽지 못했습니다.") }),
          cancel: () => {},
        };
      }
      if (promptContext?.memorySnapshot && !memoryScopeMatches(meta, promptContext.memorySnapshot)) {
        promptContext = { ...promptContext, memorySnapshot: null };
        prompt = [buildAgentPrompt(promptContext), promptContext.delegationNote].filter(Boolean).join("\n\n");
      }
      const config = meta.agents?.[agent.id] || {};
      const attachmentsDir = store.attachmentsDir(sessionId);
      const enriched = (attachments || []).map((attachment) => ({
        ...attachment,
        path: path.join(attachmentsDir, attachment.fileName || ""),
      }));

      if (providerId === "local") {
        const profile = options.getLocalModels?.().find((entry) => entry.key === config.profileKey);
        if (!profile) throw new Error(uiText("등록된 모델을 찾지 못했습니다."));
        const permissionMode = meta.permissionMode || "chat";
        const deliveries = buildDeliveries({ providerId, permissionMode, attachments: enriched });
        const lines = [...attachmentContextLines({ attachments: enriched, deliveries, attachmentsDir }),
          ...selectedSkillLines(sessionId, skills)];
        const run = runLocalModel(profile, localChatMessages(promptContext, lines), deliveries, {
          getApiKey: profile.hasApiKey && typeof options.getApiModelKey === "function"
            ? () => options.getApiModelKey(profile.key, profile.baseUrl)
            : null,
          permissionMode,
          workspace: permissionMode === "chat" ? null : meta.workspace || null,
          autoApprove: permissionMode === "workspace-write" && Boolean(config.autoApprove || autoApprove),
          emitEvent,
          onCommandApproval,
        });
        pendingProcesses.add(run.promise);
        run.promise.finally(() => pendingProcesses.delete(run.promise));
        return run;
      }
      let outputFile = null;
      if (providerId === "codex") {
        outputFile = path.join(
          os.tmpdir(),
          `codepet-chat-${agent.id}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`
        );
      }

      const invocationInput = {
        provider: { ...record, id: providerId },
        permissionMode: meta.permissionMode || "chat",
        workspace: meta.workspace || null,
        model: agent.model,
        effort: agent.effort,
        fastMode: agent.fastMode,
        attachments: enriched,
        chatCwd: store.runtimeChatDir(),
        attachmentsDir,
        outputFile,
        autoApprove: (meta.permissionMode || "chat") === "workspace-write" && Boolean(config.autoApprove || autoApprove),
      };
      const invocation = buildAgentInvocation(invocationInput);
      if (!invocation.ok) {
        return {
          promise: Promise.resolve({ ok: false, error: invocation.error }),
          cancel: () => {},
        };
      }

      let fullPrompt = prompt;
      const extraLines = attachmentContextLines({
        attachments: enriched,
        deliveries: invocation.deliveries,
        attachmentsDir,
      });
      extraLines.push(...selectedSkillLines(sessionId, skills));
      if (extraLines.length > 0) fullPrompt = `${prompt}\n${extraLines.join("\n")}`;

      const permissionMode = meta.permissionMode || "chat";
      const canDeliverDuringRun = providerId === "codex" || Boolean(invocation.createInputSession);
      const nativeImages = new Set();
      let native = null;
      let cancelled = false;
      const historyWindow = promptContext?.historyWindow || promptContext?.messages || [];
      const throughId = historyWindow.at(-1)?.id || null;
      const run = runWithTraceAccess({
        traceStore,
        recall: { read: (request) => recallConversation(store, sessionId, request) },
        sessionId,
        agentId: agent.id,
        runId,
        workScope: workTraceScope(meta),
        taskMessageId: promptContext?.workTaskMessageId,
        prompt: fullPrompt,
        emitEvent,
        startRun: ({ prompt: nextPrompt, continuationPrompt, traceContext, onTrace, onEvent }) => {
          if (promptContext?.memorySnapshot && !memoryScopeMatches(store.readMeta(sessionId), promptContext.memorySnapshot)) {
            throw new Error(uiText("스레드의 프로젝트가 바뀌었어요."));
          }
          const service = config.profileKey ? accountService(providerId) : null;
          const account = service?.prepare(config.profileKey);
          const env = account?.env || options.env || process.env;
          const sourceHome = providerId === "codex" ? env.CODEX_HOME || path.join(os.homedir(), ".codex")
            : providerId === "claude" ? env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude")
            : os.homedir();
          const activeKey = activeAccountKey(providerId, config);
          const runtime = providerId === "codex" ? codexRuntime.prepare({ sourceHome, identity: activeKey, env }) : null;
          const home = runtime?.home || sourceHome;
          if (!native) {
            const scope = {
              providerId, profileKey: config.profileKey || null, activeKey, home,
              cwd: invocation.cwd, permissionMode, autoApprove: invocationInput.autoApprove,
              model: agent.model || "default", effort: agent.effort || "default",
            };
            const requestedScope = agent.unavailableSelection && { ...scope, ...agent.unavailableSelection };
            const protectedScopes = requestedScope ? [requestedScope] : [];
            if (runtime && requestedScope) protectedScopes.push({ ...requestedScope, home: sourceHome });
            native = new NativeSessionLink(store, sessionId, agent.id, scope, {
              legacyScope: runtime ? { ...scope, home: sourceHome } : null,
              migrate: runtime?.migrate,
              protectedScopes,
              memoryProjectId: meta.projectId || null,
            });
            if (providerId === "codex" && native.cliSessionId) codexRooms.set(native.cliSessionId, sessionId);
          }
          let processPrompt = nextPrompt;
          let delivery;
          if (continuationPrompt && native.cliSessionId) {
            processPrompt = continuationPrompt;
          } else if (!continuationPrompt && promptContext) {
            const continued = Boolean(native.cliSessionId && (native.lastMessageId || native.deliveredAhead.size));
            const history = native.lastMessageId ? readMessageRange(store.transcriptPath(sessionId), {
              afterId: native.lastMessageId, throughId, agentId: agent.id, allowEarlierSnapshot: true,
            }) : historyWindow;
            if (history === null) throw new Error(uiText("CLI 세션의 대화 연결 위치를 찾지 못했습니다."));
            delivery = native.planDelivery(history, promptContext.withheldMessageIds);
            if (continued) {
              processPrompt = [buildAgentPrompt({ ...promptContext, messages: delivery.messages, maxMessages: Infinity, continued: true }),
                promptContext.delegationNote, ...extraLines, traceContext].filter(Boolean).join("\n");
            }
          }
          const continuedInvocation = buildAgentInvocation({ ...invocationInput, cliSessionId: native.cliSessionId });
          if (!continuedInvocation.ok) throw new Error(continuedInvocation.error);
          const nativeSessions = new Set();
          const resumedId = native.cliSessionId;
          const imagesBefore = runtime ? codexImageFiles(runtime.home, resumedId) : null;
          let linkError = null;
          let performedWork = false;
          const processRun = runAgentProcess({
            commandPath: record.commandPath,
            liveCodex: providerId === "codex",
            onCommandApproval,
            needsShell: record.needsShell,
            argv: runtime ? [...continuedInvocation.argv, ...(account ? FILE_AUTH_ARGS : []), ...runtime.argv] : continuedInvocation.argv,
            env: runtime?.env || (providerId === "claude" ? withRealPwshPath(env) : account?.env),
            prompt: processPrompt,
            promptTransport: continuedInvocation.promptTransport,
            createInputSession: continuedInvocation.createInputSession,
            cwd: continuedInvocation.cwd,
            outputFile,
            parseLine: createLineParser(providerId, (event) => {
              performedWork = true;
              if (!cancelled) delivery?.confirm();
              return onTrace(event);
            }, (cliSessionId) => {
              if (cancelled) return;
              if (nativeSessions.has(cliSessionId)) return;
              nativeSessions.add(cliSessionId);
              try { native.observe(cliSessionId); }
              catch (error) { linkError = error; }
              if (providerId === "codex") codexRooms.set(cliSessionId, sessionId);
              store.appendEvent(sessionId, {
                kind: "cli-session", providerId, agentId: agent.id, runId, cliSessionId,
                profileKey: config.profileKey || null,
                cwd: continuedInvocation.cwd,
                home,
              });
            }, { workspace: continuedInvocation.cwd }),
            onEvent: (event) => {
              if (!cancelled && ["delta", "commentary", "final"].includes(event?.kind)) delivery?.confirm();
              onEvent(event);
            },
            timeoutMs: options.timeoutMs,
            provider: providerId,
            runId,
          });
          const completion = processRun.promise.then((result) => {
            result = { ...result, sideEffectsPossible: performedWork };
            if (runtime && !cancelled && !result.cancelled) {
              if (resumedId) nativeSessions.add(resumedId);
              for (const id of nativeSessions) {
                for (const [file, fingerprint] of codexImageFiles(runtime.home, id)) {
                  if (imagesBefore.get(file) !== fingerprint) nativeImages.add(file);
                }
              }
            }
            if (linkError) return { ...result, ok: false, error: linkError.message };
            if (result.ok && !result.cancelled && !cancelled) delivery?.confirm();
            return result;
          }).finally(async () => {
            try { await runtime?.finish(); }
            finally { await account?.finish?.(); }
          });
          pendingProcesses.add(completion);
          completion.then(() => pendingProcesses.delete(completion), () => pendingProcesses.delete(completion));
          return {
            promise: completion, cancel: processRun.cancel,
            get canSteer() { return typeof processRun.steer === "function" && processRun.canSteer !== false; },
            steer: (...args) => processRun.steer?.(...args) ?? false,
          };
        },
      });
      return {
        promise: run.promise.then(async (result) => {
          if (!cancelled && !result.cancelled && (nativeImages.size || result.text?.includes("!["))) {
            const { attachments: images, text, skipped } = captureResponseImages({
              text: result.text,
              workspace: permissionMode === "chat" ? null : meta.workspace,
              nativeImages,
              attachmentsDir,
              sessionBytes: store.sessionAttachmentsSize(sessionId),
            });
            const imageOnlySuccess = images.length > 0 && result.exitCode === 0 && !result.text && !result.approvalRequired;
            result = {
              ...result, text,
              ...(images.length ? { attachments: images } : {}),
              ...(skipped ? { skippedImages: skipped } : {}),
              ...(imageOnlySuccess ? { ok: true, status: "completed", error: undefined, diagnostics: undefined } : {}),
            };
          }
          if (!result.ok) return result;
          return {
            ...result,
            deliveries: invocation.deliveries,
            ...(invocation.fastMode ? { fastMode: true } : {}),
          };
        }),
        cancel: () => { cancelled = true; run.cancel(); },
        get canSteer() { return canDeliverDuringRun && run.canSteer; },
        async steer(message, memory) {
          if (!canDeliverDuringRun || cancelled || !["user", "agent"].includes(message?.authorType)) return false;
          const currentMeta = store.readMeta(sessionId);
          if (meta.projectId !== currentMeta?.projectId || (memory && !memoryScopeMatches(currentMeta, memory))) return false;
          const files = (message.attachments || []).map(file => ({ ...file, path: path.join(attachmentsDir, file.fileName) }));
          // An already running workspace CLI can receive inline text without
          // extending the attachment directory access it was granted at startup.
          const deliveryMode = providerId !== "codex" && !invocation.deliveries.some(item => item.method === "path")
            ? "chat" : permissionMode;
          const deliveries = buildDeliveries({ providerId, permissionMode: deliveryMode, attachments: files });
          const lines = attachmentContextLines({ attachments: files, deliveries, attachmentsDir });
          if (deliveries.some(item => item.method === "unsupported")) return false;
          const imagePaths = files.filter((_, index) => deliveries[index].method === "native-image").map(file => file.path);
          let excludeFromReplay = false;
          try {
            excludeFromReplay = await run.steer(steeringPrompt(message, promptContext.agents,
              [...lines, ...selectedSkillLines(sessionId, message.skills)], memory), { imagePaths });
            return excludeFromReplay;
          } catch (error) {
            excludeFromReplay = error?.code === "STEER_DELIVERY_UNKNOWN";
            throw error;
          } finally {
            if (excludeFromReplay) {
              try { native?.deliveredSeparately(message.id); }
              catch { emitEvent({ kind: "status", label: uiText("전달한 메시지의 대화 기록 저장 실패") }); }
            }
          }
        },
      };
    };
  }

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
    for (const agent of participants) agent.isMain = agent.id === main;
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
      initialMessages: store.readMessagesPage(sessionId).messages,
      maxStoredMessages: 100,
      // 화면의 페이지와 모델의 최근 대화 문맥은 독립적으로 유지합니다.
      loadPromptMessages: () => store.readMessagesPage(sessionId, {
        limit: DEFAULT_MAX_MESSAGES,
        maxBytes: Infinity,
        filter: (message) => message.authorType !== "system" && !message.error,
      }).messages,
      runAgent: makeRunAgent(sessionId),
      readMemory: (query, review) => {
        const snapshot = readProjectMemory(sessionId, query, review);
        // Unselected drafts must not publish competing changes to shared memory.
        if (snapshot && meta.competitionEntry) snapshot.writable = false;
        if (snapshot) retrievals.set(snapshot, { query, previousReview: review });
        return snapshot;
      },
      prepareMemory: (snapshot, handoff) => prepareMemory(sessionId, snapshot, handoff),
      recordMemoryUse: (snapshot, entries) => recordProjectMemoryUse(sessionId, snapshot, entries),
      validateMemory: (memory) => memoryScopeMatches(store.readMeta(sessionId), memory),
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
        const config = store.readMeta(sessionId)?.agents?.[agent.id] || {};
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
        const latestMeta = store?.readMeta(sessionId);
        const providerId = payload?.agent?.providerId || payload?.agent?.id;
        const participant = latestMeta?.agents?.[payload?.agent?.id];
        if (providerId === "codex" && !(latestMeta.permissionMode === "workspace-write" && (participant?.autoApprove || payload.autoApprove))) {
          const account = participant?.profileKey ? accountService("codex")?.prepare(participant.profileKey) : null;
          const env = account?.env || options.env || process.env;
          const sourceHome = env.CODEX_HOME || path.join(os.homedir(), ".codex");
          await codexRuntime.prepareSandbox({ sourceHome, identity: activeAccountKey(providerId, participant || {}),
            sandboxSource: options.getCodexAccountSwitcher?.()?.codexHome || sourceHome,
            record: participantRecord(latestMeta, payload.agent.id), permissionMode: latestMeta.permissionMode, env,
            cwd: latestMeta.permissionMode === "chat" ? store.runtimeChatDir() : latestMeta.workspace || store.runtimeChatDir() });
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
    const settleTurn = () => {
      clearTimeout(settleTimer);
      settleTimer = setTimeout(() => {
        settleTimer = null;
        if (!turnOutcome || room.activeRuns > 0 || shuttingDown) return;
        const outcome = turnOutcome;
        turnOutcome = null;
        if (markAttention(sessionId, outcome.failed ? "failed" : "done", outcome.agentId, outcome.text)) {
          broadcast("chat:sessions-changed", sessionsPayload());
        }
      }, TURN_SETTLE_MS);
      settleTimer.unref?.();
    };
    room.on("message", (message) => {
      store.appendEvent(sessionId, { kind: "message", message });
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
      store.appendEvent(sessionId, { kind: "invocation", ...event });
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
      const meta = store.readMeta(sessionId);
      const agentSettings = Object.fromEntries(agents.map(({ id, autoApprove }) => {
        const { model = "", effort = "", character = "", profileKey, providerId } = meta?.agents?.[id] || {};
        return [id, { model, effort, autoApprove, character, ...(profileKey ? { profileKey, providerId } : {}) }];
      }));
      broadcast("chat:agents", { sessionId, agents, agentSettings, permissionMode: meta?.permissionMode });
    });
    room.on("approval-request", (payload) => {
      const label = uiText("작업 승인을 기다리고 있습니다.");
      notifyChat(sessionId, payload.agentId, "waiting", label);
      if (markAttention(sessionId, "approval", payload.agentId, label)) broadcast("chat:sessions-changed", sessionsPayload());
      broadcast("chat:approval-request", { sessionId, ...payload });
    });
    room.on("approval-resolved", (payload) => {
      if (!room.pendingApprovals.size && store.readMeta(sessionId)?.attention === "approval" && clearAttention(sessionId)) {
        broadcast("chat:sessions-changed", sessionsPayload());
      }
      broadcast("chat:approval-resolved", { sessionId, ...payload });
    });
    room.on("busy", (busy) => {
      if (shuttingDown) return;
      store.setSessionStatus(sessionId, busy ? "running" : "idle");
      if (!busy && !room.pendingApprovals.size && store.readMeta(sessionId)?.attention === "approval") clearAttention(sessionId);
      if (busy) clearTimeout(settleTimer);
      else if (turnOutcome) settleTurn();
      broadcast("chat:sessions-changed", sessionsPayload());
    });

    rooms.set(sessionId, room);
    return room;
  }

  function refreshRoomAgents(sessionId) {
    const room = rooms.get(sessionId);
    if (!room || !store) return;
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
        providers: toPublicProviders(participantProviders(store?.readMeta(sessionId))),
        diagnostics: sessionDiagnostics(sessionId),
      });
    }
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

  function sessionState(sessionId, context) {
    const room = getRoom(sessionId);
    const meta = store?.readMeta(sessionId);
    if (!room || !meta) return null;
    const page = publicMessagePage(sessionId, store.readMessagesPage(sessionId), meta);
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
    if (!store) return ids;
    indexCodexRoom(sessionId);
    for (const [id, owner] of codexRooms) if (owner === sessionId) ids.add(id);
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(store.sessionDir(sessionId), "native-sessions.json"), "utf8"));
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

  function publicMessagePage(sessionId, page, meta = store?.readMeta(sessionId)) {
    let nativeSessionIds;
    const codexRuntimeRoot = codexRuntime?.root || null;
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

    if (store && !store.readOnly && store.listSessions().length === 0) {
      createThread({}, { local: !context });
    }
    const activeSessionId = getActiveSessionId(context);
    if (context && !context.activeSessionId) setActiveSessionId(activeSessionId, context);
    if (activeSessionId) {
      if (!backgroundProviders || refreshProviders) await discoverParticipants(store.readMeta(activeSessionId), refreshProviders);
      refreshRoomAgents(activeSessionId);
    }
    return {
      // 저장소 문제는 하드 실패가 아니라 경고 배너로 전달합니다.
      error: storeError || null,
      appearance: options.getChatAppearance?.() ?? options.getAppearance?.(),
      usageMini,
      usageWarningThreshold: getUsageWarningThreshold(),
      providers: toPublicProviders(records),
      providersLoading: !context && Boolean(providerRefresh),
      diagnostics: sessionDiagnostics(activeSessionId),
      permissionModes: PERMISSION_MODES,
      ...sessionsPayload(context),
      activeSessionId,
      session: activeSessionId ? sessionState(activeSessionId, context) : null,
    };
  }

  function requireSession(sessionId) {
    if (!ensureStore()) throw new Error(storeError || uiText("저장소를 사용할 수 없습니다."));
    if (!sessionId || !store.hasSession(sessionId)) throw new Error(uiText("스레드를 찾을 수 없습니다."));
  }

  function activeWorkspace(sessionId, context) {
    requireSession(sessionId);
    if (sessionId !== getActiveSessionId(context)) throw new Error(uiText("현재 스레드의 변경사항만 볼 수 있습니다."));
    return store.readMeta(sessionId)?.workspace || null;
  }

  function activeMemoryProject(sessionId, expectedProjectId, event, scope, context) {
    if (!context) requireLocalLinkWindow(event);
    requireSession(sessionId);
    if (sessionId !== getActiveSessionId(context)) throw new Error(uiText("현재 스레드의 프로젝트 기억만 볼 수 있어요."));
    const meta = store.readMeta(sessionId);
    if (scope !== "user" && (expectedProjectId ?? null) !== (meta?.projectId ?? null)) throw new Error(uiText("스레드의 프로젝트가 바뀌었어요."));
    return meta;
  }

  function publicProjectMemory(projectId, memory) {
    const source = memory.source;
    if (source?.sessionId && (!store.hasSession(source.sessionId) || (projectId !== "user" && store.readMeta(source.sessionId)?.projectId !== projectId))) {
      return { ...memory, source: { ...source, sessionId: null, messageId: null } };
    }
    return memory;
  }

  function listedWorkspace(sessionId, file, context) {
    const workspace = activeWorkspace(sessionId, context);
    const listing = context ? context.changeListing : changeListing;
    if (!workspace || listing?.sessionId !== sessionId || listing.workspace !== workspace || !listing.files.has(file)) {
      throw new Error(uiText("변경 목록에서 파일을 선택해 주세요."));
    }
    return workspace;
  }

  // 데스크톱과 폰이 함께 쓰는 에이전트 설정 변경입니다.
  function configuredAgents(meta, agentId, patch) {
    if (store.readOnly || meta.readOnly) throw new Error(uiText("읽기 전용 저장소입니다."));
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
    if (typeof patch?.autoApprove === "boolean") {
      if (patch.autoApprove && record.providerId === "local") throw new Error(uiText("로컬 모델에는 실행 도구가 없습니다."));
      if (patch.autoApprove && meta.permissionMode !== "workspace-write") {
        throw new Error(uiText("자동 승인은 워크스페이스 쓰기 권한에서만 켤 수 있습니다."));
      }
      next.autoApprove = patch.autoApprove;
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
    store.updateMeta(sessionId, { agents, ...(patch?.isMain === true ? { mainAgentId: agentId } : {}) });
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
    await discoverParticipants(store.readMeta(sessionId));
    requireSession(sessionId);
    refreshRoomAgents(sessionId);
  }

  // The shared transcript supplies the context. Never reuse the focused project's
  // native session, memory, auto-approval, workspace or selected account profile.
  async function deviceAgents(workspace) {
    // Do not hold a peer's receipt behind probes of unrelated CLIs on cache expiry.
    const discovery = ensureCapabilityService().discover();
    if (!providerRecords().length) await discovery;
    else void discovery.catch(() => {});
    const mode = workspace ? "workspace-write" : "chat";
    const agents = roomAgentsFromCapabilities(providerRecords(), {}, mode,
      options.getDefaultIdentities?.() || {}, options.getModelDefaults?.() || {});
    const main = options.getMainAgent?.();
    return agents.filter(agent => !agent.hidden).sort((a, b) => Number(b.id === main) - Number(a.id === main));
  }

  async function prepareDeviceChat() {
    if (process.platform !== "win32" || shuttingDown) return;
    const record = ensureCapabilityService().getRecord("codex");
    if (!record?.commandPath) return;
    const env = options.env || process.env;
    const sourceHome = env.CODEX_HOME || path.join(os.homedir(), ".codex");
    // Prime only the existing read-only sandbox check. No prompts, OAuth
    // changes, model calls, workspace access or automatic approvals.
    const pending = codexRuntime.prepareSandbox({ sourceHome, identity: activeAccountKey("codex", {}), record,
      sandboxSource: options.getCodexAccountSwitcher?.()?.codexHome || sourceHome,
      permissionMode: "chat", env, cwd: store.runtimeChatDir() });
    pendingProcesses.add(pending);
    try { await pending; } finally { pendingProcesses.delete(pending); }
  }

  async function deviceRun({ agentId, workspace, prompt, signal, onCommandApproval, onSteer, onDelta }) {
    const agent = (await deviceAgents(workspace)).find(entry => entry.id === agentId);
    const provider = ensureCapabilityService().getRecord(agentId);
    if (shuttingDown || signal.aborted || !agent?.available || !provider?.commandPath) {
      throw new Error(agent?.reason || uiText("참가자를 사용할 수 없어요."));
    }
    const permissionMode = workspace ? "workspace-write" : "chat";
    const chatCwd = store.runtimeChatDir();
    const invocation = buildAgentInvocation({ provider, permissionMode, workspace: workspace || null, chatCwd,
      model: agent.model, effort: agent.effort, fastMode: agent.fastMode, autoApprove: false });
    if (!invocation.ok) throw new Error(invocation.error);
    const env = options.env || process.env;
    let runtime;
    if (agentId === "codex") {
      const sourceHome = env.CODEX_HOME || path.join(os.homedir(), ".codex");
      const identity = activeAccountKey(agentId, {});
      await codexRuntime.prepareSandbox({ sourceHome, identity, record: provider,
        sandboxSource: options.getCodexAccountSwitcher?.()?.codexHome || sourceHome,
        permissionMode, env, cwd: invocation.cwd });
      if (signal.aborted || shuttingDown) throw new Error(uiText("작업이 취소됐어요."));
      runtime = codexRuntime.prepare({ sourceHome, identity, env });
    }
    try {
      const run = runAgentProcess({
        commandPath: provider.commandPath, needsShell: provider.needsShell, provider: agentId,
        liveCodex: agentId === "codex", argv: [...invocation.argv, ...(runtime?.argv || [])],
        env: runtime?.env || (agentId === "claude" ? withRealPwshPath(env) : env),
        prompt, promptTransport: invocation.promptTransport, createInputSession: invocation.createInputSession,
        cwd: invocation.cwd, runId: randomUUID(), timeoutMs: options.timeoutMs,
        parseLine: createLineParser(agentId, null, null, { workspace: invocation.cwd }),
        onEvent: event => { if (event.kind === "delta" && typeof event.text === "string") onDelta?.(event.text); },
        onCommandApproval,
      });
      const cancel = () => run.cancel();
      signal.addEventListener("abort", cancel, { once: true });
      onSteer(text => run.canSteer !== false && run.steer?.(text));
      try { return await run.promise; }
      finally { signal.removeEventListener("abort", cancel); }
    } finally { await runtime?.finish(); }
  }

  // 폰 원격 창구가 쓰는 채팅 기능입니다. 데스크톱 IPC와 같은 검사를 거칩니다.
  function remoteApi() {
    const agentName = (sessionId, agentId) =>
      rooms.get(sessionId)?.findAgent(agentId)?.name || store?.readMeta(sessionId)?.agents?.[agentId]?.name || null;
    const roomAgents = (sessionId, meta) => {
      const live = rooms.get(sessionId)?.publicAgents();
      const agents = live || (meta ? buildRoomAgents(meta) : []);
      const localDefault = agents.some(agent => agent.providerId === "local") ? options.getAppearance?.()?.localCharacter : undefined;
      return agents.filter(agent => !agent.hidden).map(agent => ({
        id: agent.id, name: agent.name, mention: agentMention(agent), providerId: agent.providerId || agent.id, isMain: !!agent.isMain,
        ...(meta?.agents?.[agent.id]?.profileKey ? { profileKey: meta.agents[agent.id].profileKey } : {}),
        characterOverride: meta?.agents?.[agent.id]?.character || "",
        character: characterFor(agent.providerId || agent.id, localDefault, agent.character),
        enabled: agent.enabled !== false, available: Boolean(agent.available),
        model: agent.model || "default", effort: agent.effort || "default",
        defaultModel: agent.defaultModel || "default", defaultEffort: agent.defaultEffort || "default",
        modelOverride: meta?.agents?.[agent.id]?.model || "", effortOverride: meta?.agents?.[agent.id]?.effort || "",
        fastModeSupported: Boolean(agent.fastModeSupported), fastMode: Boolean(agent.fastMode),
        autoApprove: Boolean(agent.autoApprove),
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
    const projectNames = () => new Map(store.listProjects().map(project => [project.id, project.name]));
    const notifySessions = () => broadcast("chat:sessions-changed", sessionsPayload());
    const memoryScope = (scope, projectId) => {
      if (scope === "user") return "user";
      if (typeof projectId !== "string" || !store.listProjects().some(project => project.id === projectId)) {
        throw new Error(uiText("프로젝트를 찾을 수 없습니다."));
      }
      return projectId;
    };
    return {
      deviceAgents,
      prepareDeviceChat,
      deviceRoomChanged(state) {
        if (chatWindow && !chatWindow.isDestroyed()) chatWindow.webContents.send("chat:device-room:changed", state);
      },
      deviceRun(input) {
        const pending = deviceRun(input);
        pendingProcesses.add(pending);
        const remove = () => pendingProcesses.delete(pending);
        pending.then(remove, remove);
        return pending;
      },
      desktopInvoke: (method, args, context) => {
        const [channel] = desktopChatMethods[method] || [];
        const handler = desktopHandlers.get(channel);
        if (!handler) return { ok: false, error: uiText("원격에서는 아직 지원하지 않아요.") };
        return handler(undefined, args, context);
      },
      hasRoom: (sessionId) => Boolean(ensureStore() && typeof sessionId === "string" && store.hasSession(sessionId)),
      wouldResumeAutoApproval: sessionId => {
        const meta = store.readMeta(sessionId);
        return meta?.permissionMode !== "workspace-write" && Object.values(meta?.agents || {}).some(agent => agent?.autoApprove);
      },
      activeAgents: () => [...rooms].flatMap(([sessionId, room]) => {
        const { typing } = room.state();
        return typing.length ? [{ sessionId, agents: typing }] : [];
      }),
      listRooms: () => {
        if (!ensureStore()) return [];
        const projects = projectNames();
        return store.listSessions().map(session => roomView(session, projects));
      },
      prepareRoomSettings,
      getRoom: (sessionId) => {
        requireSession(sessionId);
        const session = store.listSessions().find(entry => entry.id === sessionId);
        if (!session) return null;
        const view = roomView(session, projectNames());
        const providers = toPublicProviders(participantProviders(store.readMeta(sessionId))).map(provider => {
          const model = view.agents.find(agent => agent.id === provider.id)?.model;
          const modelOptions = provider.modelOptions || [];
          // Older phone clients read only this top-level array.
          const efforts = modelOptions.find(option => option.id === model)?.efforts || [];
          return { id: provider.id, available: provider.available, modelOptions, efforts, allowCustomModel: Boolean(provider.allowCustomModel) };
        });
        return { ...view, providers };
      },
      listProjects: () => (ensureStore() ? store.listProjects().map(project => ({ id: project.id, name: project.name, workspace: project.path || null })) : []),
      createRoom: async ({ projectId = null, title } = {}) => {
        requireWritableStore();
        if (projectId != null && !store.listProjects().some(project => project.id === projectId)) throw new Error(uiText("프로젝트를 찾을 수 없습니다."));
        const meta = createThread({ projectId, title: typeof title === "string" ? title : undefined });
        if (projectId != null) await setInitialProjectWorkspace(meta.id, projectId);
        refreshProvidersInBackground();
        notifySessions();
        const session = store.listSessions().find(entry => entry.id === meta.id);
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
            enabled: patch.enabled, model: patch.model, autoApprove: patch.autoApprove,
            effort: patch.effort ?? (patch.model !== undefined ? "" : undefined),
          });
        }
        if (patch.fastMode !== undefined) {
          checkFastMode({ ...meta, ...changes }, patch.fastMode);
          changes.fastMode = patch.fastMode;
        }
        if (typeof patch.title === "string") store.renameSession(sessionId, patch.title);
        if (Object.keys(changes).length) {
          store.updateMeta(sessionId, changes);
          refreshRoomAgents(sessionId);
        }
        notifySessions();
        const session = store.listSessions().find(entry => entry.id === sessionId);
        return roomView(session, projectNames());
      },
      agentName,
      // 데스크톱과 같은 경로로 첨부 내부 정보를 지우고, 예전 답변의 이미지도 검사해 등록합니다.
      readMessages: (sessionId, { before = null, limit = 50 } = {}) => {
        requireSession(sessionId);
        return publicMessagePage(sessionId, store.readMessagesPage(sessionId, { before, limit }));
      },
      addImage: (sessionId, { name, data, textFile = false }, context) => {
        requireSession(sessionId);
        requireWritableStore();
        if (store.readMeta(sessionId)?.readOnly) throw new Error(uiText("읽기 전용 스레드입니다."));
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
        if (store.readMeta(sessionId)?.readOnly) throw new Error(uiText("읽기 전용 스레드입니다."));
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
        Boolean(ensureStore() && store.hasSession(sessionId) && rooms.get(sessionId)?.resolveApproval(approvalId, decision)),
      usage: () => usageMini,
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
        return { traces: await traceStore?.list(sessionId, offset) || [] };
      },
      readTrace: async (sessionId, request) => {
        requireSession(sessionId);
        return await traceStore?.read(sessionId, request) || { error: "unavailable" };
      },
      search: async (query) => {
        if (!ensureStore()) return [];
        const projects = projectNames();
        const sessions = new Map(store.listSessions().map(session => [session.id, session]));
        return (await store.searchSessionsAsync(query)).map(hit => ({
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
        const results = text ? memoryStore.search(key, text, { limit: 100 }).results : memoryStore.list(key);
        return { memories: results.map(memory => publicProjectMemory(key, memory)), readOnly: Boolean(store.readOnly || !memoryStore.canWrite(key)) };
      },
      forgetMemory: ({ scope, projectId, id, rev } = {}) => {
        requireWritableStore();
        const key = memoryScope(scope, projectId);
        const memory = memoryStore.get(key, id);
        const result = memory?.status === "active" && memoryStore.forget(key, id, { baseRev: Number.isSafeInteger(rev) ? rev : memory.rev });
        if (!result?.ok) throw new Error(uiText("기억이 바뀌었거나 이미 삭제됐어요. 목록을 새로고침해 주세요."));
        broadcast("chat:memory:changed", scope === "user" ? {} : { projectId: key });
        memorySync?.schedule();
        return { ok: true };
      },
    };
  }

  function requireWritableStore() {
    if (!ensureStore()) throw new Error(storeError || uiText("저장소를 사용할 수 없습니다."));
    if (store.readOnly) throw new Error(uiText("읽기 전용 저장소입니다."));
  }

  function requireStableWorkspace(sessionId) {
    if (workspaceJobs.has(sessionId)) throw new Error(uiText("작업 폴더에 변경을 반영하는 중입니다. 잠시 후 다시 시도해 주세요."));
  }

  function isEmptyThread(sessionId) {
    const queue = rooms.get(sessionId)?.turnState();
    return !(queue?.current || queue?.queue.length || queue?.deferred.length || store.readMessagesPage(sessionId, { limit: 1 }).messages.length);
  }

  function requireEmptyThread(sessionId) {
    if (!isEmptyThread(sessionId)) {
      throw new Error(uiText("메시지를 보내기 전 빈 스레드에서만 작업 환경을 바꿀 수 있습니다."));
    }
  }

  function updateThreadWorkspace(sessionId, patch, context) {
    if (workspaceTools?.sessionId === sessionId) closeWorkspaceTools();
    // Consume the opt-in once, when a new local thread receives its first workspace.
    // Reopening a room or changing the global setting never overwrites an agent's choice.
    const current = store.readMeta(sessionId);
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
    const meta = store.updateMeta(sessionId, patch);
    refreshRoomAgents(sessionId);
    return { meta: publicMeta(meta), ...sessionsPayload(context) };
  }

  function generalSettings() {
    return normalizeGeneralSettings(options.getGeneralSettings?.());
  }

  function requireProject(projectId) {
    const project = store.listProjects().find(({ id }) => id === projectId);
    if (!project) throw new Error(uiText("프로젝트를 찾을 수 없습니다."));
    return project;
  }

  async function useProjectWorktree(sessionId, project, patch = {}, availability, context) {
    const worktree = await createThreadWorktree(store.root, sessionId, project.path, availability);
    try {
      requireProject(project.id);
      return updateThreadWorkspace(sessionId, { ...patch, worktree, workspace: worktree.path }, context);
    } catch (error) {
      if (!store.readMeta(sessionId)?.worktree) await removeThreadWorktree(store.root, sessionId, worktree);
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
    const meta = store.readMeta(sessionId);
    if (meta?.readOnly) throw new Error(uiText("읽기 전용 스레드입니다."));
    if (meta?.projectId || meta?.worktree) throw new Error(uiText("이 스레드는 프로젝트나 Worktree 폴더를 사용합니다."));
  }

  function requireStableProject(projectId) {
    for (const id of workspaceJobs) {
      if (store.readMeta(id)?.projectId === projectId) requireStableWorkspace(id);
    }
    for (const entry of store.listSessions()) {
      if (entry.projectId !== projectId) continue;
      const meta = store.readMeta(entry.id);
      if (meta?.worktree) continue;
      if (rooms.get(entry.id)?.turnState().current) {
        throw new Error(uiText("진행 중인 작업을 마친 뒤 프로젝트 폴더를 변경해 주세요."));
      }
      if (workspaceTools?.sessionId === entry.id && workspaceTools.terminal) {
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
    const result = chatWindow && !chatWindow.isDestroyed()
      ? await dialog.showOpenDialog(chatWindow, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions);
    if (result.canceled || !result.filePaths?.[0]) return null;
    try {
      const workspace = fs.realpathSync(result.filePaths[0]);
      if (fs.statSync(workspace).isDirectory()) return workspace;
    } catch {}
    throw new Error(uiText("선택한 폴더를 확인할 수 없습니다."));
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

  function closeWorkspaceTools() {
    const current = workspaceTools;
    workspaceTools = null;
    current?.terminal?.stop();
    current?.browser?.close();
  }

  function closeDesktopPcs() {
    desktopPcView?.close();
    desktopPcDirectory?.close();
    desktopPcView = null;
    desktopPcDirectory = null;
  }

  function desktopView(win) {
    if (typeof options.createDesktopPcView !== "function") throw new Error(uiText("원격 접속 기능을 준비하는 중이에요."));
    return desktopPcView ||= options.createDesktopPcView(win, () => {
      if (getWindow() === win) broadcast("chat:remote:pcs:changed", { activeHost: null, crashed: true });
    });
  }

  function activateWorkspaceTool({ sessionId, tab }, event) {
    const win = requireLocalLinkWindow(event);
    if (tab === null) {
      closeWorkspaceTools();
      return {};
    }
    if (!["changes", "files", "terminal", "browser", "memory", "room"].includes(tab)) throw new Error(uiText("알 수 없는 작업 탭입니다."));
    const workspace = activeWorkspace(sessionId);
    if (workspaceTools && (workspaceTools.sessionId !== sessionId || workspaceTools.workspace !== workspace)) {
      closeWorkspaceTools();
    }
    if ((tab === "changes" || tab === "room") && !workspaceTools) return {};
    const tools = workspaceTools ||= { sessionId, workspace };
    tools.tab = tab;
    if (tab !== "browser") tools.browser?.bounds(null);
    if (tab === "files" && workspace && !tools.files) {
      tools.files = require("./chat-workspace-tools").createWorkspaceFiles(workspace);
    }
    if (tab === "browser" && !tools.browser) {
      tools.browser = require("./chat-workspace-browser").createWorkspaceBrowser(win, (payload) => {
        if (workspaceTools === tools) broadcast("chat:tools:browser-event", { sessionId, ...payload });
      }, electron.WebContentsView);
    }
    return {};
  }

  function requireWorkspaceTool(sessionId, tab, event, { allowHidden = false } = {}) {
    requireLocalLinkWindow(event);
    const workspace = activeWorkspace(sessionId);
    if (!workspaceTools || workspaceTools.sessionId !== sessionId || workspaceTools.workspace !== workspace
      || (!allowHidden && workspaceTools.tab !== tab)) {
      throw new Error(uiText("현재 스레드에서 작업 탭을 먼저 열어 주세요."));
    }
    if (tab !== "browser" && !workspace) throw new Error(uiText("작업 폴더를 선택해 주세요."));
    return workspaceTools;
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
    // Start pulling configured memory even when CodePet launches into the tray.
    if (options.startMemorySync) setImmediate(() => { if (!shuttingDown) ensureStore(); });
    function syncHandler(action) {
      return wrap(async (input, event) => {
        requireLocalLinkWindow(event);
        if (action === "getStatus") {
          ensureStore();
          return memorySync ? memorySync.getStatus() : { enabled: false, readOnly: true };
        }
        requireWritableStore();
        if (action === "enable") return memorySync.enable({
          consent: input.consent === true, useExisting: typeof input.useExisting === "boolean" ? input.useExisting : undefined,
          account: typeof input.account === "string" ? input.account : undefined,
        });
        if (action === "disable") return memorySync.disable({ deleteRemote: input.deleteRemote === true });
        if (action === "setProjectSync") return memorySync.setProjectSync(input.projectId, input.on);
        await memorySync.syncNow();
        return memorySync.status();
      });
    }
    for (const action of ["getStatus", "enable", "disable", "setProjectSync", "syncNow"]) {
      ipcMain.handle(`chat:memory-sync:${action}`, syncHandler(action));
    }
    for (const action of ["getStatus", "configure", "runNow", "undo"]) {
      ipcMain.handle(`chat:memory-sleep:${action}`, wrap((input, event) => {
        requireLocalLinkWindow(event);
        ensureStore();
        if (action === "getStatus") return memorySleep?.status() || { enabled: false, time: "04:00", running: false, syncEnabled: false, history: [] };
        requireWritableStore();
        return memorySleep[action](input);
      }));
    }
    for (const action of ["getStatus", "setEnabled", "upload", "resolveConflict", "syncNow"]) {
      ipcMain.handle(`chat:instructions-sync:${action}`, wrap(async (input = {}, event) => {
        requireLocalLinkWindow(event);
        if (action === "getStatus") {
          ensureStore();
          return instructionsSync ? instructionsSync.status() : { enabled: false, memorySyncEnabled: false, readOnly: true, items: [], conflicts: [] };
        }
        requireWritableStore();
        if (action === "setEnabled") return instructionsSync.setEnabled(input.enabled === true);
        if (action === "upload") return instructionsSync.upload({ id: typeof input.id === "string" ? input.id : undefined });
        if (action === "resolveConflict") return instructionsSync.resolveConflict({ id: input.id, choice: input.choice });
        return instructionsSync.syncNow();
      }));
    }
    function remoteHandler(action) {
      return wrap(async (input = {}, event) => {
        requireLocalLinkWindow(event);
        if (!ensureStore() || !remote) return { enabled: false, running: false, readOnly: true, devices: [] };
        if (action === "getStatus") return remote.status();
        if (action === "enable") return remote.enable();
        if (action === "disable") return remote.disable({ forgetDevices: input.forgetDevices === true });
        if (action === "startPairing") return remote.startPairing();
        if (action === "cancelPairing") return remote.cancelPairing();
        if (action === "setHostAccess") return remote.setHostAccess(input.deviceId, input.enabled);
        if (action === "setAutoApproveAccess") return remote.setAutoApproveAccess(input.deviceId, input.enabled);
        return remote.revoke(input.deviceId);
      });
    }
    for (const action of ["getStatus", "enable", "disable", "startPairing", "cancelPairing", "setHostAccess", "setAutoApproveAccess", "revoke"]) {
      ipcMain.handle(`chat:remote:${action}`, remoteHandler(action));
    }
    ipcMain.handle("chat:device-room", wrap(async (input, event) => {
      requireLocalLinkWindow(event);
      if (!ensureStore() || !remote) throw new Error(uiText("원격 접속 기능을 준비하는 중이에요."));
      if (input.action === "workspace") {
        const folder = await chooseWorkspaceFolder(uiText("기기간 대화 작업 폴더"));
        return remote.deviceRoom(folder ? { action: "workspace", folder } : { action: "state" });
      }
      if (input.action === "members") throw new Error(uiText("참여 기기는 모바일에서 관리해 주세요."));
      return remote.deviceRoom(input);
    }));
    ipcMain.handle("chat:remote:openDesktop", wrap(async (_input, event) => {
      requireLocalLinkWindow(event);
      if (!ensureStore() || !remote || !options.openRemoteDesktop) throw new Error(uiText("원격 접속 기능을 준비하는 중이에요."));
      await options.openRemoteDesktop(remote);
    }));
    ipcMain.handle("chat:remote:pcs:list", wrap((_input, event) => {
      requireLocalLinkWindow(event);
      ensureStore();
      desktopPcDirectory ||= createDesktopPcDirectory({
        getRemote: () => remote,
        onChange: summary => broadcast("chat:remote:pcs:changed", summary),
      });
      return desktopPcDirectory.list();
    }));
    ipcMain.handle("chat:remote:pcs:show", wrap(async ({ host }, event) => {
      const win = requireLocalLinkWindow(event);
      if (!ensureStore() || !remote) throw new Error(uiText("원격 접속 기능을 준비하는 중이에요."));
      await desktopView(win).show(remote, host);
    }));
    ipcMain.handle("chat:remote:pcs:showLocal", wrap((_input, event) => {
      requireLocalLinkWindow(event);
      desktopPcView?.showLocal();
    }));
    ipcMain.handle("chat:remote:pcs:openLocalSettings", wrap((section, event) => {
      if (!desktopPcView?.ownsVisibleFrame?.(event) || !["general", "accounts", "usage"].includes(section)) {
        throw new Error(uiText("채팅창에서만 이 기능을 사용할 수 있습니다."));
      }
      openSettings?.(section === "general" ? undefined : section);
    }));
    ipcMain.handle("chat:remote:pcs:setBounds", wrap((rect, event) => {
      desktopView(requireLocalLinkWindow(event)).setBounds(rect);
    }));
    ipcMain.handle("chat:remote:openLogin", wrap(async (_input, event) => {
      requireLocalLinkWindow(event);
      const url = remote?.status().tailnet?.authUrl;
      if (!url || !/^https:\/\/login\.tailscale\.com\//.test(url)) throw new Error(uiText("열 수 있는 로그인 주소가 없습니다."));
      await shell.openExternal(url);
    }));
    if (options.startMemorySync) setImmediate(() => { if (!shuttingDown && ensureStore()) remote?.resume(); });
    ipcMain.handle("chat:memory-sync:openLogin", wrap(async (_input, event) => {
      requireLocalLinkWindow(event);
      await shell.openExternal(GITHUB_DEVICE_LOGIN_URL);
    }));
    register("chat:host-tools", wrap(async (input, _event, context) => {
      if (!context || context.revoked) throw new Error(uiText("원격에서는 아직 지원하지 않아요."));
      const { hostAction } = require("../remote/host-tools");
      return hostAction(input, context, {
        BrowserWindow, generalSettings, usageMini, options, requireWritableStore,
        busy: () => shuttingDown || workspaceJobs.size > 0 || [...rooms.values()].some(room =>
          room.activeRuns || room.turnState().current || room.turnState().queue.length || room.pendingApprovals.size),
        workspace(id) {
          requireStableWorkspace(id);
          const workspace = activeWorkspace(id, context);
          const meta = store.readMeta(id);
          if (!workspace || meta.readOnly || meta.permissionMode !== "workspace-write") throw new Error(uiText("수정 권한이 필요합니다."));
          return terminalWorkspace(workspace);
        },
      });
    }));
    register("chat:state", wrap((input, _event, context) => fullState(input, context)));

    register("chat:work-trace", wrap(async ({ sessionId, id, offset }, event, context) => {
      if (!context) requireLocalLinkWindow(event);
      requireSession(sessionId);
      const detail = await traceStore?.workDetails(sessionId, id);
      if (!detail) throw new Error(uiText("이 스레드에서 실행 기록을 찾지 못했습니다."));
      const { work, runId: _runId, ...info } = detail;
      const canContinue = Boolean(work && !store.readMeta(sessionId)?.readOnly &&
        work.scope === workTraceScope(store.readMeta(sessionId)) && (detail.status === "running" || work.terminationConfirmed));
      const page = Number.isSafeInteger(offset) && offset >= 0 ? await traceStore.read(sessionId, { id, offset }) : null;
      return { ...info, canContinue, files: work?.files || [], checks: work?.checks || {}, attempts: work?.attempts || [], page };
    }));

    register("chat:work-continue", wrap(async ({ sessionId, id, targetId, stopFirst }, event, context) => {
      if (!context) requireLocalLinkWindow(event);
      requireSession(sessionId);
      requireWritableStore();
      requireStableWorkspace(sessionId);
      const room = getRoom(sessionId);
      const key = `${sessionId}:${id}`;
      if (pendingWorkHandoffs.has(key)) throw new Error(uiText("이 실행은 이미 이어받기를 기다리고 있습니다."));
      const generation = room.generation;
      pendingWorkHandoffs.add(key);
      try {
        const source = await traceStore?.workDetails(sessionId, id);
        const target = room.findAgent(targetId);
        if (!source?.work || !target?.available || target.enabled === false || source.agentId === targetId) {
          throw new Error(uiText("이어받을 실행과 참가자를 확인해 주세요."));
        }
        if (source.work.scope !== workTraceScope(store.readMeta(sessionId))) {
          throw new Error(uiText("스레드 상태 또는 작업 폴더가 바뀌었습니다. 기록에서 다시 요청해 주세요."));
        }
        if (stopFirst === true && source.status === "running" && !room.stopWorkRun(source.agentId, source.runId)) {
          throw new Error(uiText("이 실행을 바로 중지할 수 없습니다. 종료 뒤 이어서 맡길 수 있습니다."));
        }
        await room.waitForIdle();
        const detail = await traceStore.workDetails(sessionId, id);
        if (!detail?.work?.terminationConfirmed || detail.status === "running") {
          throw new Error(uiText("기존 실행이 종료된 것을 확인하지 못했습니다."));
        }
        await room.waitForIdle();
        requireStableWorkspace(sessionId);
        const meta = store.readMeta(sessionId);
        if (!meta || meta.readOnly || room.generation !== generation || detail.work.scope !== workTraceScope(meta)) {
          throw new Error(uiText("스레드 상태 또는 작업 폴더가 바뀌었습니다. 기록에서 다시 요청해 주세요."));
        }
        const task = detail.work.taskMessageId ? store.readMessagesPage(sessionId, {
          limit: 1, filter: message => message.id === detail.work.taskMessageId && message.authorType === "user",
        }).messages[0] : null;
        const evidence = { traceId: id, files: detail.work.files, checks: detail.work.checks };
        if (!room.continueWork({ targetId, sourceId: detail.agentId, task, evidence })) {
          throw new Error(uiText("이어받을 참가자를 확인해 주세요."));
        }
      } finally {
        pendingWorkHandoffs.delete(key);
      }
    }));
    register("chat:invocations", wrap(async (input = {}) => {
      if (!ensureStore()) return { accounts: [], rows: [], total: 0, legacyAnswers: 0 };
      if (input.sessionId) requireSession(input.sessionId);
      return require("./chat-invocations").readInvocations(store, {
        activeIds: activeInvocations,
        sessionId: typeof input.sessionId === "string" ? input.sessionId : null,
        accountId: typeof input.accountId === "string" ? input.accountId : null,
        kind: ["user", "peer", "delegation", "discussion", "unknown"].includes(input.kind) ? input.kind : null,
        before: Number.isFinite(input.before?.ts) && typeof input.before?.id === "string" ? { ts: input.before.ts, id: input.before.id } : null,
      });
    }));

    register("chat:messages:history", wrap(async ({ sessionId, before }) => {
      requireSession(sessionId);
      return publicMessagePage(sessionId, store.readMessagesPage(sessionId, { before }));
    }));

    const memoryEntryPayload = (projectId, memory) => {
      const withTitle = (entry) => {
        const pub = publicProjectMemory(projectId, entry);
        const sid = pub.source?.sessionId;
        if (!sid || pub.source?.title) return pub;
        const title = store.readMeta(sid)?.title || null;
        return title ? { ...pub, source: { ...pub.source, title } } : pub;
      };
      return {
        ...withTitle(memory),
        // 잠든 기억도 저장소에서는 active지만, 기억 탭에서는 잠든 칸에 따로 보여 줍니다.
        ...(memory.archived ? { status: "archived" } : {}),
        history: memoryStore.history(projectId, memory.id).slice(0, -1).map(withTitle),
      };
    };
    register("chat:memory:list", wrap(({ sessionId, projectId: expectedProjectId, query, scope }, event, context) => {
      const meta = activeMemoryProject(sessionId, expectedProjectId, event, scope, context);
      const projectId = scope === "user" ? "user" : meta.projectId;
      const text = typeof query === "string" ? query.trim().slice(0, 300) : "";
      const results = text ? memoryStore.search(projectId, text, { limit: 100, includeArchived: true }).results
        : memoryStore.list(projectId, { withWeight: true });
      const memories = results.map(memory => memoryEntryPayload(projectId, memory));
      return { projectId: meta.projectId ?? null, scopeKey: memoryStore.scopeKey(projectId), scope: scope === "user" ? "user" : "project",
        memories, readOnly: Boolean(meta.readOnly || !memoryStore.canWrite(projectId)) };
    }));
    register("chat:memory:restore", wrap(({ sessionId, projectId: expectedProjectId, id, rev, scope }, event, context) => {
      const meta = activeMemoryProject(sessionId, expectedProjectId, event, scope, context);
      requireWritableStore();
      if (meta.readOnly) throw new Error(uiText("읽기 전용 저장소입니다."));
      const projectId = scope === "user" ? "user" : meta.projectId;
      const result = memoryStore.setArchived(projectId, id, false, { baseRev: rev });
      if (!result.ok) throw new Error(uiText("기억이 바뀌었거나 이미 삭제됐어요. 목록을 새로고침해 주세요."));
      if (!result.unchanged) {
        broadcast("chat:memory:changed", {});
        memorySync?.schedule();
      }
      return { memory: memoryEntryPayload(projectId, result.memory) };
    }));
    register("chat:memory:correct", wrap(({ sessionId, projectId: expectedProjectId, id, rev, scope, text, type }, event, context) => {
      const meta = activeMemoryProject(sessionId, expectedProjectId, event, scope, context);
      const projectId = scope === "user" ? "user" : meta.projectId;
      requireWritableStore();
      if (meta.readOnly) throw new Error(uiText("읽기 전용 저장소입니다."));
      const memory = memoryStore.get(projectId, id);
      if (memory?.status !== "active") throw new Error(uiText("기억이 바뀌었거나 이미 삭제됐어요. 목록을 새로고침해 주세요."));
      const nextText = typeof text === "string" ? text.trim() : "";
      if (!nextText) throw new Error(uiText("기억 내용을 입력해 주세요."));
      // Keep the link to the original message, but stamp the computer making this edit.
      const source = {
        sessionId: memory.source ? memory.source.sessionId : sessionId,
        messageId: memory.source?.messageId ?? null,
        author: "user",
        ts: Math.max(Date.now(), Number(memory.source?.ts) || 0),
      };
      const result = memoryStore.correct(projectId, id, {
        text: nextText,
        ...(typeof type === "string" && type.trim() ? { type: type.trim() } : {}),
        baseRev: rev ?? memory.rev,
        trust: "conversation",
        source,
      });
      if (!result?.ok) {
        if (result?.code === "empty_text") throw new Error(uiText("기억 내용을 입력해 주세요."));
        if (result?.code === "invalid_type") throw new Error(uiText("지원하지 않는 기억 유형이에요."));
        if (result?.code === "forgotten") throw new Error(uiText("이미 삭제한 기억과 같은 내용이에요."));
        throw new Error(uiText("기억이 바뀌었거나 이미 삭제됐어요. 목록을 새로고침해 주세요."));
      }
      if (!result.unchanged) {
        broadcast("chat:memory:changed", { ...(scope === "user" ? {} : { projectId }) });
        memorySync?.schedule();
      }
      return { memory: memoryEntryPayload(projectId, result.memory), unchanged: Boolean(result.unchanged) };
    }));
    register("chat:memory:pin", wrap(({ sessionId, projectId: expectedProjectId, id, rev, scope, pinned }, event, context) => {
      const meta = activeMemoryProject(sessionId, expectedProjectId, event, scope, context);
      const projectId = scope === "user" ? "user" : meta.projectId;
      requireWritableStore();
      if (meta.readOnly) throw new Error(uiText("읽기 전용 저장소입니다."));
      if (typeof pinned !== "boolean") throw new Error(uiText("고정 상태 값이 올바르지 않아요."));
      const memory = memoryStore.get(projectId, id);
      if (memory?.status !== "active") throw new Error(uiText("기억이 바뀌었거나 이미 삭제됐어요. 목록을 새로고침해 주세요."));
      const result = memoryStore.setPinned(projectId, id, pinned, { baseRev: rev ?? memory.rev });
      if (!result?.ok) throw new Error(uiText("기억이 바뀌었거나 이미 삭제됐어요. 목록을 새로고침해 주세요."));
      if (!result.unchanged) {
        broadcast("chat:memory:changed", { ...(scope === "user" ? {} : { projectId }) });
        memorySync?.schedule();
      }
      return { memory: memoryEntryPayload(projectId, result.memory), unchanged: Boolean(result.unchanged) };
    }));
    register("chat:memory:forget", wrap(({ sessionId, projectId: expectedProjectId, id, rev, scope }, event, context) => {
      const meta = activeMemoryProject(sessionId, expectedProjectId, event, scope, context);
      const projectId = scope === "user" ? "user" : meta.projectId;
      requireWritableStore();
      if (meta.readOnly) throw new Error(uiText("읽기 전용 저장소입니다."));
      const memory = memoryStore.get(projectId, id);
      const result = memory?.status === "active" && memoryStore.forget(projectId, id, { baseRev: rev ?? memory.rev });
      if (!result?.ok) throw new Error(uiText("기억이 바뀌었거나 이미 삭제됐어요. 목록을 새로고침해 주세요."));
      broadcast("chat:memory:changed", { ...(scope === "user" ? {} : { projectId }) });
      memorySync?.schedule();
      return { id, deleted: result.deleted };
    }));

    register("chat:workspace:changes", wrap(async ({ sessionId }, _event, context) => {
      const workspace = activeWorkspace(sessionId, context);
      if (context) {
        const pending = {};
        context.changeListing = pending;
        const changes = await listChanges(workspace);
        if (context.changeListing === pending && sessionId === getActiveSessionId(context)
          && workspace === store.readMeta(sessionId)?.workspace) {
          context.changeListing = { sessionId, workspace, files: new Set(changes.files.map(file => file.path)) };
        }
        return changes;
      }
      const request = ++changeListingRequest;
      changeListing = null;
      const { isRepo, branch, files, truncated } = await listChanges(workspace);
      if (request === changeListingRequest && sessionId === getActiveSessionId() && workspace === store.readMeta(sessionId)?.workspace) {
        changeListing = { sessionId, workspace, files: new Set(files.map((file) => file.path)) };
      }
      return { isRepo, branch, files, truncated };
    }));

    register("chat:workspace:diff", wrap(async ({ sessionId, path: file }, _event, context) => {
      const workspace = listedWorkspace(sessionId, file, context);
      const diff = await fileDiff(workspace, file);
      const comments = (store.readMeta(sessionId)?.diffComments || []).filter((comment) =>
        comment.workspace === workspace && comment.path === diff.path).map(({ workspace: _workspace, ...comment }) => comment);
      return { ...diff, comments };
    }));

    register("chat:workspace:comment", wrap(async (input, event, context) => {
      // The desktop preload flattens the comment; the remote contract sends it as `comment`.
      const { sessionId, path: file } = input;
      const { scope, token, row, text, removeId } = input.comment && typeof input.comment === "object" ? input.comment : input;
      if (!context) requireLocalLinkWindow(event);
      requireWritableStore();
      const workspace = listedWorkspace(sessionId, file, context);
      const writableMeta = () => {
        if (listedWorkspace(sessionId, file, context) !== workspace) throw new Error(uiText("작업 폴더가 변경되었습니다."));
        const meta = store.readMeta(sessionId);
        if (!meta || meta.readOnly) throw new Error(uiText("읽기 전용 스레드입니다."));
        return meta;
      };
      if (typeof removeId === "string" && removeId.length === 36) {
        const comments = writableMeta().diffComments || [];
        store.updateMeta(sessionId, { diffComments: comments.filter((comment) =>
          !(comment.id === removeId && comment.path === file && comment.workspace === workspace)) });
        return { removed: true };
      }
      const content = typeof text === "string" ? text.trim() : "";
      if (!content || content.length > 2000 || !["working", "staged"].includes(scope) ||
          !Number.isSafeInteger(row) || row < 0 || row >= 2500) throw new Error(uiText("코멘트 또는 줄 번호가 올바르지 않습니다."));
      const diff = await fileDiff(workspace, file);
      if (!token || diff.commentTokens[scope] !== token) return { stale: true };
      const lines = (diff.kind === scope ? diff.diff : diff.stagedDiff || "").split("\n", row + 1);
      const anchor = parseDiffLines(lines)[row];
      if (!anchor) throw new Error(uiText("코멘트를 달 수 있는 줄을 선택해 주세요."));
      const comments = writableMeta().diffComments || [];
      if (comments.length >= 200) throw new Error(uiText("스레드당 코멘트는 200개까지 저장할 수 있습니다."));
      const comment = { id: randomUUID(), path: diff.path, scope, token, row, ...anchor, line: lines[row].slice(0, 300), text: content };
      store.updateMeta(sessionId, { diffComments: [...comments, { ...comment, workspace }] });
      return { comment };
    }));

    register("chat:workspace:hunk", wrap(async ({ sessionId, path: file, token, hunk, action }, event, context) => {
      if (!context) requireLocalLinkWindow(event);
      requireWritableStore();
      const workspace = listedWorkspace(sessionId, file, context);
      requireStableWorkspace(sessionId);
      if (store.readMeta(sessionId)?.readOnly) throw new Error(uiText("읽기 전용 스레드입니다."));
      workspaceJobs.add(sessionId);
      try {
        return await applyFileHunk(workspace, file, { token, hunk, action }, () => {
          if (listedWorkspace(sessionId, file, context) !== workspace) throw new Error(uiText("작업 폴더가 변경되었습니다."));
        });
      } finally {
        workspaceJobs.delete(sessionId);
      }
    }));

    register("chat:tools:activate", wrap(({ sessionId, tab }, event, context) => {
      if (!context) return activateWorkspaceTool({ sessionId, tab }, event);
      if (![null, "changes", "files", "memory", "room"].includes(tab)) throw new Error(uiText("원격에서는 아직 지원하지 않아요."));
      if (tab !== "files") {
        context.workspaceFiles = null;
        return {};
      }
      const workspace = activeWorkspace(sessionId, context);
      context.workspaceFiles = workspace
        ? { sessionId, workspace, files: require("./chat-workspace-tools").createWorkspaceFiles(workspace) }
        : null;
      return {};
    }));
    register("chat:tools:files", wrap(({ sessionId, id }, event, context) =>
      (context ? requireDesktopFiles(sessionId, context) : requireWorkspaceTool(sessionId, "files", event)).files.list(id)));
    register("chat:tools:files-search", wrap(({ sessionId, query }, event, context) => {
      if (context) {
        const tools = requireDesktopFiles(sessionId, context);
        return tools.files.search(query, () => context.workspaceFiles === tools);
      }
      const tools = requireWorkspaceTool(sessionId, "files", event);
      return tools.files.search(query, () => workspaceTools === tools && tools.tab === "files");
    }));
    register("chat:tools:files-grep", wrap(({ sessionId, query }, event, context) => {
      if (context) {
        const tools = requireDesktopFiles(sessionId, context);
        return tools.files.searchText(query, () => context.workspaceFiles === tools);
      }
      const tools = requireWorkspaceTool(sessionId, "files", event);
      return tools.files.searchText(query, () => workspaceTools === tools && tools.tab === "files");
    }));
    register("chat:tools:preview", wrap(({ sessionId, id }, event, context) =>
      (context ? requireDesktopFiles(sessionId, context) : requireWorkspaceTool(sessionId, "files", event)).files.preview(id)));
    ipcMain.handle("chat:syntax:highlight", wrap(async (input = {}) => highlightCode(input)));
    ipcMain.handle("chat:tools:open-file", wrap(async ({ sessionId, id }, event) => {
      const tools = requireWorkspaceTool(sessionId, "files", event);
      const { file } = await tools.files.resolve(id);
      if (requireWorkspaceTool(sessionId, "files", event) !== tools) return {};
      return localLinks.open(file, getWindow());
    }));
    ipcMain.handle("chat:tools:terminal", wrap(({ sessionId, command }, event) => {
      requireStableWorkspace(sessionId);
      const tools = requireWorkspaceTool(sessionId, "terminal", event);
      if (tools.terminal) throw new Error(uiText("실행 중인 명령을 먼저 중지해 주세요."));
      const real = terminalWorkspace(tools.workspace);
      tools.terminal = require("./chat-workspace-tools").startWorkspaceCommand(real, command, (payload) => {
        if (payload.done) tools.terminal = null;
        if (workspaceTools === tools) broadcast("chat:tools:terminal-event", { sessionId, ...payload });
      });
    }));
    ipcMain.handle("chat:tools:terminal-stop", wrap(({ sessionId }, event) => {
      const { terminal } = requireWorkspaceTool(sessionId, "terminal", event);
      if (!terminal?.id) terminal?.stop();
    }));
    ipcMain.handle("chat:tools:pty", wrap(({ sessionId, id, action, cols, rows, text, sequence }, event) => {
      const tools = requireWorkspaceTool(sessionId, "terminal", event, { allowHidden: action === "ack" });
      const current = tools.terminal;
      if (action === "open") {
        requireStableWorkspace(sessionId);
        if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) throw new Error(uiText("터미널 ID가 올바르지 않습니다."));
        if (current) throw new Error(uiText("이미 터미널이 실행 중입니다."));
        const workspace = terminalWorkspace(tools.workspace);
        const terminal = require("./chat-workspace-terminal").startWorkspaceTerminal(workspace, { cols, rows }, (payload) => {
          if (workspaceTools !== tools || tools.terminal?.id !== id) return;
          if (payload.done) tools.terminal = null;
          broadcast("chat:tools:terminal-event", { sessionId, id, ...payload });
        });
        if (terminal.fallback) return { fallback: true };
        tools.terminal = { id, ...terminal };
        return process.platform === "win32" ? {
          windowsPty: { backend: "conpty", buildNumber: Number(os.release().split(".")[2]) },
        } : {};
      }
      if (!current?.id || current.id !== id) return {};
      if (action === "write") current.write(text);
      else if (action === "resize") current.resize(cols, rows);
      else if (action === "ack") current.acknowledge(sequence);
      else throw new Error(uiText("알 수 없는 터미널 동작입니다."));
    }));
    ipcMain.handle("chat:tools:browser", wrap(async ({ sessionId, action, url, bounds }, event) => {
      const { browser } = requireWorkspaceTool(sessionId, "browser", event);
      if (action === "navigate") await browser.navigate(url);
      else if (action === "bounds") browser.bounds(bounds);
      else if (action === "pick") return browser.pick();
      else if (action === "pick-cancel") await browser.cancelPick();
      else browser.action(action);
    }));

    register(
      "chat:providers:refresh",
      wrap(async (_input, _event, context) => {
        const records = await ensureCapabilityService().discover({ force: true });
        refreshVisibleQuotas();
        for (const sessionId of rooms.keys()) {
          await discoverParticipants(store.readMeta(sessionId), true);
          refreshRoomAgents(sessionId);
        }
        return { providers: toPublicProviders(participantProviders(store?.readMeta(getActiveSessionId(context)))),
          diagnostics: sessionDiagnostics(getActiveSessionId(context)) };
      })
    );

    ipcMain.handle("chat:diagnostics:probe", wrap(async ({ sessionId, agentId, check = "sandbox" }) => {
      requireSession(sessionId);
      if (sessionId !== getActiveSessionId()) throw new Error(uiText("현재 스레드의 참가자만 검사할 수 있습니다."));
      const meta = store.readMeta(sessionId);
      const diagnostic = sessionDiagnostics(sessionId).find(item => item.agentId === agentId);
      if (!["sandbox", "general"].includes(check)) throw new Error(uiText("지원하지 않는 검사입니다."));
      const field = check === "general" ? "generalProbe" : "shellProbe";
      if (!diagnostic?.[field]?.supported) throw new Error(diagnostic?.[field]?.message || uiText("검사할 참가자를 찾지 못했습니다."));
      const key = `${sessionId}:${agentId}:${check}`;
      if (diagnosticProbes.has(key)) return diagnosticProbes.get(key);
      if (diagnosticProbes.size >= 2) throw new Error(uiText("다른 계정의 검사가 끝나면 다시 시도해 주세요."));
      const config = meta.agents?.[agentId] || {};
      const account = config.profileKey ? accountService("codex")?.environment(config.profileKey) : null;
      if (config.profileKey && !account) throw new Error(uiText("이 계정의 실행 환경을 확인할 수 없습니다."));
      const env = account?.env || options.env || process.env;
      const sourceHome = env.CODEX_HOME || path.join(os.homedir(), ".codex");
      const probe = check === "general" ? probeAccountGeneralShell : probeAccountShell;
      const pending = probe({ runtime: codexRuntime, sourceHome,
        identity: activeAccountKey("codex", config), record: participantRecord(meta, agentId), env,
        permissionMode: meta.permissionMode || "chat",
        separate: diagnostic.shellProbe.separate,
        cwd: meta.permissionMode === "chat" ? store.runtimeChatDir() : meta.workspace || store.runtimeChatDir(),
      }).then(result => ({ agentId, [field]: result })).finally(() => {
        diagnosticProbes.delete(key);
        pendingProcesses.delete(pending);
      });
      diagnosticProbes.set(key, pending);
      pendingProcesses.add(pending);
      return pending;
    }));

    ipcMain.handle(
      "chat:open-external",
      wrap(async ({ url }) => {
        const allowedUrls = new Set(
          ensureCapabilityService().defs.map((def) => def.installUrl).filter(Boolean)
        );
        if (!allowedUrls.has(url)) throw new Error(uiText("허용되지 않은 외부 주소입니다."));
        await shell.openExternal(url);
        return {};
      })
    );
    ipcMain.handle("chat:local-link:open", wrap(({ path }, event) => localLinks.open(path, requireLocalLinkWindow(event))));
    ipcMain.handle("chat:local-link:menu", wrap(({ path }, event) => localLinks.showMenu(path, requireLocalLinkWindow(event))));
    ipcMain.handle("chat:web-link:open", wrap(async ({ url }, event) => {
      requireLocalLinkWindow(event);
      const href = normalizeWebUrl(url);
      if (!href) throw new Error(uiText("허용되지 않은 외부 주소입니다."));
      await shell.openExternal(href);
      return {};
    }));

    register(
      "chat:sessions:create",
      wrap(async ({ projectId = null, inheritProject = false, folderId = null }, _event, context) => {
        requireWritableStore();
        const activeId = inheritProject === true ? getActiveSessionId(context) : null;
        const targetProject = inheritProject === true ? (activeId && store.readMeta(activeId)?.projectId) || null : projectId;
        if (folderId != null) store.requireFolder(targetProject, folderId);
        if (targetProject != null) store.updateProject(targetProject, { collapsed: false });
        const meta = createThread({ projectId: targetProject }, { local: !context });
        if (folderId != null && targetProject != null) store.setSessionFolder(meta.id, folderId);
        const initial = targetProject ? await setInitialProjectWorkspace(meta.id, targetProject, context) : null;
        setActiveSessionId(meta.id, context);
        if (context) await prepareRoomSettings(meta.id);
        else refreshProvidersInBackground();
        return {
          ...sessionsPayload(context), providersLoading: !context && Boolean(providerRefresh), session: sessionState(meta.id, context),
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
        const source = store.readMeta(sessionId);
        if (source?.projectId != null) store.updateProject(source.projectId, { collapsed: false });
        const targetMessageId = typeof untilMessageId === "string" && untilMessageId.trim() ? untilMessageId.trim() : null;
        const meta = store.forkSession(sessionId, { untilMessageId: targetMessageId });
        setActiveSessionId(meta.id, context);
        if (context) await prepareRoomSettings(meta.id);
        else {
          await discoverParticipants(meta);
          refreshProvidersInBackground();
          refreshRoomAgents(meta.id);
        }
        return { ...sessionsPayload(context), providersLoading: !context && Boolean(providerRefresh), session: sessionState(meta.id, context) };
      })
    );

    register("chat:sessions:set-project", wrap(({ sessionId, projectId = null }, _event, context) => {
      requireWritableStore();
      requireSession(sessionId);
      requireStableWorkspace(sessionId);
      const meta = store.readMeta(sessionId);
      if (!meta || meta.readOnly || sessionId !== getActiveSessionId(context)) throw new Error(uiText("현재 스레드를 변경할 수 없습니다."));
      if (meta.projectId === projectId) return { meta: publicMeta(meta), ...sessionsPayload(context) };
      requireEmptyThread(sessionId);
      if (meta.worktree) throw new Error(uiText("작업 환경을 로컬로 바꾼 뒤 프로젝트를 선택해 주세요."));
      if (projectId !== null) store.updateProject(projectId, { collapsed: false });
      if (projectId && !meta.workspace) return setInitialProjectWorkspace(sessionId, projectId, context);
      return updateThreadWorkspace(sessionId, { projectId, workspace: null, permissionMode: "chat" }, context);
    }));

    register("chat:competition", wrap(async ({ sessionId, action, input }, event, context) => {
      if (!context) requireLocalLinkWindow(event);
      activeWorkspace(sessionId, context);
      if (action === "start" || action === "apply") requireWritableStore();
      const compete = createCompetition({
        store, getRoom, locked: workspaceJobs,
        busy(id) {
          const room = rooms.get(id);
          const turns = room?.turnState();
          return Boolean(room?.activeRuns || turns?.current || turns?.queue.length || turns?.deferred.length || room?.pendingApprovals.size);
        },
        assertActive(id) {
          if (!context) requireLocalLinkWindow(event);
          activeWorkspace(id, context);
          if (shuttingDown) throw new Error(uiText("스레드를 찾을 수 없습니다."));
        },
        workDetails: (id, traceId) => traceStore?.workDetails(id, traceId),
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
      const meta = store.readMeta(sessionId);
      const project = store.listProjects().find(({ id }) => id === meta.projectId);
      const { isRepo, canCreate } = await worktreeAvailability(project?.path);
      return { isRepo, canCreate };
    }));

    register("chat:worktree:set", wrap(async ({ sessionId, mode }, event, context) => {
      if (!context) requireLocalLinkWindow(event);
      requireWritableStore();
      activeWorkspace(sessionId, context);
      requireStableWorkspace(sessionId);
      requireEmptyThread(sessionId);
      const meta = store.readMeta(sessionId);
      if (meta.readOnly || !["local", "worktree"].includes(mode)) throw new Error(uiText("작업 환경을 바꿀 수 없습니다."));
      if (Boolean(meta.worktree) === (mode === "worktree")) return { meta: publicMeta(meta), ...sessionsPayload(context) };
      if (workspaceTools?.sessionId === sessionId && workspaceTools.terminal) throw new Error(uiText("터미널 명령을 중지한 뒤 작업 환경을 바꿔 주세요."));
      workspaceJobs.add(sessionId);
      try {
        if (mode === "local") {
          if (!await removeThreadWorktree(store.root, sessionId, meta.worktree)) {
            throw new Error(uiText("Worktree에 저장하지 않은 변경이 있거나 폴더를 확인할 수 없습니다. 기존 Worktree를 유지했습니다."));
          }
          return updateThreadWorkspace(sessionId, { worktree: null, workspace: null }, context);
        }
        const project = store.listProjects().find(({ id }) => id === meta.projectId);
        if (!project) throw new Error(uiText("Git 프로젝트를 먼저 선택해 주세요."));
        return await useProjectWorktree(sessionId, project, {}, undefined, context);
      } finally {
        workspaceJobs.delete(sessionId);
      }
    }));

    register("chat:sessions:fast-mode", wrap(({ sessionId, enabled }, _event, context) => {
      requireWritableStore();
      requireSession(sessionId);
      const meta = store.readMeta(sessionId);
      if (sessionId !== getActiveSessionId(context)) {
        throw new Error(uiText("현재 스레드의 고속 모드를 바꿀 수 없습니다."));
      }
      checkFastMode(meta, enabled);
      store.updateMeta(sessionId, { fastMode: enabled });
      refreshRoomAgents(sessionId);
      broadcast("chat:sessions-changed", sessionsPayload());
      return { agents: getRoom(sessionId).publicAgents() };
    }));

    register("chat:projects:create", wrap(async ({ folder }, _event, context) => {
      requireWritableStore();
      const workspace = context ? require("../remote/host-tools").selectedFolder(context, folder) : await chooseWorkspaceFolder(uiText("프로젝트 폴더 선택"));
      if (!workspace) return { canceled: true };
      const project = store.createProject(workspace);
      return { ...sessionsPayload(context), project };
    }));

    register("chat:projects:rename", wrap(({ projectId, name }, _event, context) => {
      requireWritableStore();
      const project = store.updateProject(projectId, { name });
      return { ...sessionsPayload(context), project };
    }));

    register("chat:projects:choose-folder", wrap(async ({ projectId, folder }, _event, context) => {
      requireWritableStore();
      const current = requireProject(projectId);
      requireStableProject(projectId);
      const workspace = context ? require("../remote/host-tools").selectedFolder(context, folder) : await chooseWorkspaceFolder(uiText("프로젝트 폴더 변경"), current.path);
      if (!workspace) return { canceled: true };
      requireWritableStore();
      const latest = requireProject(projectId);
      requireStableProject(projectId);
      const project = store.updateProject(projectId, { path: workspace });
      if (project.path !== latest.path) {
        for (const entry of store.listSessions()) {
          if (entry.projectId !== projectId) continue;
          const meta = store.readMeta(entry.id);
          if (meta?.worktree) continue;
          if (workspaceTools?.sessionId === entry.id) closeWorkspaceTools();
          if (changeListing?.sessionId === entry.id) changeListing = null;
          if (rooms.has(entry.id)) refreshRoomAgents(entry.id);
        }
      }
      const activeId = getActiveSessionId(context);
      const activeMeta = activeId ? store.readMeta(activeId) : null;
      return {
        ...sessionsPayload(context),
        project,
        ...(activeMeta ? { meta: publicMeta(activeMeta) } : {}),
      };
    }));

    register("chat:projects:set-collapsed", wrap(({ projectId, collapsed }) => {
      requireWritableStore();
      if (typeof collapsed !== "boolean") throw new Error(uiText("프로젝트 접기 상태가 올바르지 않습니다."));
      const project = store.updateProject(projectId, { collapsed });
      return { project };
    }));

    register("chat:projects:delete", wrap(({ projectId }) => {
      requireWritableStore();
      for (const id of workspaceJobs) {
        if (store.readMeta(id)?.projectId === projectId) requireStableWorkspace(id);
      }
      store.deleteProject(projectId);
      return sessionsPayload();
    }));

    register("chat:folders:create", wrap(({ projectId, name }, _event, context) => {
      requireWritableStore();
      requireProject(projectId);
      store.updateProject(projectId, { collapsed: false });
      const folder = store.createFolder(projectId, name);
      return { ...sessionsPayload(context), folder };
    }));

    register("chat:folders:rename", wrap(({ projectId, folderId, name }, _event, context) => {
      requireWritableStore();
      store.renameFolder(projectId, folderId, name);
      return sessionsPayload(context);
    }));

    register("chat:folders:set-collapsed", wrap(({ projectId, folderId, collapsed }, _event, context) => {
      requireWritableStore();
      if (typeof collapsed !== "boolean") throw new Error(uiText("폴더 접기 상태가 올바르지 않습니다."));
      store.setFolderCollapsed(projectId, folderId, collapsed);
      return sessionsPayload(context);
    }));

    register("chat:folders:delete", wrap(({ projectId, folderId }, _event, context) => {
      requireWritableStore();
      const { indexWarning } = store.deleteFolder(projectId, folderId);
      const payload = sessionsPayload(context);
      return indexWarning ? { ...payload, indexWarning } : payload;
    }));

    register("chat:sessions:set-folder", wrap(({ sessionId, folderId = null }, _event, context) => {
      requireWritableStore();
      requireSession(sessionId);
      const meta = store.setSessionFolder(sessionId, folderId);
      if (meta.projectId && folderId) store.updateProject(meta.projectId, { collapsed: false });
      return sessionsPayload(context);
    }));

    register("chat:sessions:set-archived", wrap(({ sessionId, archived }, _event, context) => {
      requireWritableStore();
      requireSession(sessionId);
      store.setSessionArchived(sessionId, archived);
      return sessionsPayload(context);
    }));

    register("chat:sidebar:update", wrap((action) => {
      requireWritableStore();
      return { sidebarLayout: store.updateSidebarLayout(action) };
    }));

    register(
      "chat:sessions:select",
      wrap(async ({ sessionId }, _event, context) => {
        requireSession(sessionId);
        setActiveSessionId(sessionId, context);
        clearAttention(sessionId);
        if (context) {
          await prepareRoomSettings(sessionId);
          if (sessionId !== getActiveSessionId(context)) throw new Error(uiText("현재 스레드를 변경할 수 없습니다."));
        } else {
          refreshProvidersInBackground();
          refreshRoomAgents(sessionId);
        }
        return { ...sessionsPayload(context), providersLoading: !context && Boolean(providerRefresh), session: sessionState(sessionId, context) };
      })
    );

    register(
      "chat:sessions:search",
      wrap(async ({ query }) => {
        if (!ensureStore()) return { results: [] };
        const cleanQuery = typeof query === "string" ? query.trim() : "";
        return { results: cleanQuery ? await store.searchSessionsAsync(cleanQuery) : [] };
      })
    );

    register(
      "chat:sessions:rename",
      wrap(async ({ sessionId, title }) => {
        requireSession(sessionId);
        store.renameSession(sessionId, title);
        return { ...sessionsPayload(), meta: publicMeta(store.readMeta(sessionId)) };
      })
    );

    register(
      "chat:sessions:delete",
      wrap(async ({ sessionId }, _event, context) => {
        requireSession(sessionId);
        requireStableWorkspace(sessionId);
        const meta = store.readMeta(sessionId);
        if (store.readOnly || meta?.readOnly) throw new Error(uiText("읽기 전용 저장소입니다."));
        const room = rooms.get(sessionId);
        const tools = workspaceTools?.sessionId === sessionId ? workspaceTools : null;
        const wasInUse = Boolean(room?.turnState().current || tools?.terminal);
        if (room) {
          room.stopAllSilently();
          rooms.delete(sessionId);
        }
        pendingAttachments.delete(sessionId);
        context?.pendingAttachments.delete(sessionId);
        legacyGeneratedImages.delete(sessionId);
        if (tools) closeWorkspaceTools();
        let worktreeNotice;
        workspaceJobs.add(sessionId);
        try {
          if (meta?.worktree) {
            if (!wasInUse && await removeThreadWorktree(store.root, sessionId, meta.worktree)) {
              store.updateMeta(sessionId, { worktree: null, workspace: null });
            } else {
              worktreeNotice = uiText`변경이 남아 있거나 사용 중인 Worktree를 보존했습니다. ${meta.worktree.path}`;
            }
          }
          store.deleteSession(sessionId);
        } finally {
          workspaceJobs.delete(sessionId);
        }
        await traceStore?.discard(sessionId).catch(() => {});
        let nextId = getActiveSessionId(context);
        if (!nextId && !store.readOnly) {
          nextId = createThread({}, { local: !context }).id;
        }
        if (nextId) setActiveSessionId(nextId, context);
        return { ...sessionsPayload(context), session: nextId ? sessionState(nextId, context) : null, worktreeNotice };
      })
    );

    register(
      "chat:session:export",
      wrap(async ({ sessionId }, _event, context) => {
        requireSession(sessionId);
        const meta = store.readMeta(sessionId);
        if (context) {
          const session = store.getSession(sessionId);
          if (!session) throw new Error(uiText("스레드를 찾을 수 없습니다."));
          return { fileName: safeExportFileName(meta?.title), markdown: formatSessionMarkdown(session.meta, session.messages) };
        }
        const saveOptions = {
          title: uiText("채팅 스레드 내보내기"),
          defaultPath: safeExportFileName(meta?.title),
          buttonLabel: uiText("내보내기"),
          filters: [{ name: "Markdown", extensions: ["md"] }],
          properties: ["createDirectory", "showOverwriteConfirmation"],
        };
        const owner = chatWindow && !chatWindow.isDestroyed() ? chatWindow : null;
        const result = owner
          ? await dialog.showSaveDialog(owner, saveOptions)
          : await dialog.showSaveDialog(saveOptions);
        if (result.canceled || !result.filePath) return { canceled: true };

        const session = store.getSession(sessionId);
        if (!session) throw new Error(uiText("스레드를 찾을 수 없습니다."));
        const markdown = formatSessionMarkdown(session.meta, session.messages);
        await fs.promises.writeFile(result.filePath, markdown, "utf8");
        return { canceled: false, fileName: path.basename(result.filePath) };
      })
    );

    register(
      "chat:send",
      wrap(async ({ sessionId, text, attachmentIds, replyTo, skillIds }, _event, context) => {
        requireSession(sessionId);
        requireStableWorkspace(sessionId);
        if (context) {
          requireWritableStore();
          if (store.readMeta(sessionId)?.readOnly) throw new Error(uiText("읽기 전용 스레드입니다."));
        }
        const room = getRoom(sessionId);
        const pending = pendingFor(sessionId, context);
        const attachments = [];
        for (const id of Array.isArray(attachmentIds) ? attachmentIds : []) {
          const record = pending.get(id);
          if (record) {
            attachments.push(record);
            pending.delete(id);
          }
        }
        const skills = /\$[\p{L}\p{N}_]/u.test(String(text || "")) || (Array.isArray(skillIds) && skillIds.length)
          ? resolveMessageSkills(text, sessionSkills(sessionId, { fresh: true }), skillIds).map(publicSkill)
          : [];
        const entry = room.sendUserMessage({ text, attachments, replyTo, skills });
        if (!entry) throw new Error(uiText("보낼 내용이 없습니다."));
        return {};
      })
    );

    register(
      "chat:skills:list",
      wrap(async ({ sessionId }) => {
        requireSession(sessionId);
        return { skills: sessionSkills(sessionId, { fresh: true }).map(publicSkill) };
      })
    );

    register(
      "chat:stop",
      wrap(async ({ sessionId }) => {
        requireSession(sessionId);
        getRoom(sessionId)?.stopAll();
        return {};
      })
    );

    register(
      "chat:turn:send-now",
      wrap(async ({ sessionId, messageId }) => {
        requireSession(sessionId);
        requireStableWorkspace(sessionId);
        requireWritableStore();
        if (store.readMeta(sessionId)?.readOnly) throw new Error(uiText("읽기 전용 스레드입니다."));
        if (typeof messageId !== "string" || !messageId || messageId.length > 160) throw new Error(uiText("대기 메시지를 찾지 못했습니다."));
        return getRoom(sessionId).sendQueuedNow(messageId);
      })
    );

    register(
      "chat:turn:interject",
      wrap(async ({ sessionId }) => {
        requireSession(sessionId);
        return getRoom(sessionId).interject();
      })
    );

    register(
      "chat:turn:cancel",
      wrap(async ({ sessionId, turnId }) => {
        requireSession(sessionId);
        if (!getRoom(sessionId).cancelTurn(String(turnId || ""))) {
          throw new Error(uiText("이미 시작되었거나 존재하지 않는 턴입니다."));
        }
        return {};
      })
    );

    register(
      "chat:discussion:start",
      wrap(async ({ sessionId, agentIds }) => {
        requireSession(sessionId);
        requireStableWorkspace(sessionId);
        const room = getRoom(sessionId);
        const cleanIds = Array.isArray(agentIds)
          ? agentIds.filter((id) => typeof id === "string")
          : undefined;
        // 토론은 오래 걸리므로 시작 확인만 동기로 반환하고, 진행은 이벤트로 전달됩니다.
        const started = room.startDiscussion({ agentIds: cleanIds });
        const result = await Promise.race([
          started,
          new Promise((resolve) => setImmediate(() => resolve({ ok: true, pending: true }))),
        ]);
        started.catch(() => {});
        if (result && result.ok === false) throw new Error(result.error);
        return {};
      })
    );

    register(
      "chat:approval:respond",
      wrap(async ({ sessionId, approvalId, decision }) => {
        requireSession(sessionId);
        if (!getRoom(sessionId)?.resolveApproval(approvalId, decision)) {
          throw new Error(uiText("이미 처리되었거나 존재하지 않는 권한 요청입니다."));
        }
        return {};
      })
    );

    register(
      "chat:workspace:choose",
      wrap(async ({ sessionId, folder }, _event, context) => {
        requireIndependentWorkspace(sessionId);
        const workspace = context ? require("../remote/host-tools").selectedFolder(context, folder) : await chooseWorkspaceFolder(uiText("스레드 워크스페이스 선택"));
        if (!workspace) return { canceled: true };
        requireIndependentWorkspace(sessionId);
        const firstWorkspace = !store.readMeta(sessionId).workspace && isEmptyThread(sessionId);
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
        if (workspaceTools?.sessionId === sessionId) closeWorkspaceTools();
        // 워크스페이스가 없으면 workspace 권한 모드도 의미가 없어 chat으로 되돌립니다.
        store.updateMeta(sessionId, { workspace: null, permissionMode: "chat" });
        refreshRoomAgents(sessionId);
        return { meta: publicMeta(store.readMeta(sessionId)), ...sessionsPayload(context) };
      })
    );

    register(
      "chat:permission:set",
      wrap(async ({ sessionId, mode }) => {
        requireSession(sessionId);
        if (!PERMISSION_MODES.includes(mode)) throw new Error(uiText("알 수 없는 권한 모드입니다."));
        const meta = store.readMeta(sessionId);
        if (mode !== "chat" && !meta.workspace) {
          throw new Error(uiText("먼저 워크스페이스 폴더를 선택해 주세요."));
        }
        store.updateMeta(sessionId, { permissionMode: mode });
        refreshRoomAgents(sessionId);
        broadcast("chat:sessions-changed", sessionsPayload());
        return { meta: publicMeta(store.readMeta(sessionId)) };
      })
    );

    register(
      "chat:agent:configure",
      wrap(async ({ sessionId, agentId, patch }) => {
        configureAgent(sessionId, agentId, patch);
        return { meta: publicMeta(store.readMeta(sessionId)) };
      })
    );

    register("chat:accounts:list", wrap(async () => {
      await ensureCapabilityService().discover();
      const candidates = accountProviders.flatMap((providerId) => {
        const base = ensureCapabilityService().getRecord(providerId);
        if (base?.status !== "cli" || !base.commandPath) return [];
        return (accountService(providerId)?.list() || []).map((profile) => ({ ...profile, providerId }));
      });
      const available = new Array(candidates.length).fill(false);
      let next = 0;
      // Bound process count when many logins are saved. Each service caches its catalog.
      await Promise.all(Array.from({ length: Math.min(2, candidates.length) }, async () => {
        while (next < candidates.length) {
          const index = next++;
          const account = candidates[index];
          try {
            const record = await accountService(account.providerId).discover(account.key, ensureCapabilityService().getRecord(account.providerId));
            available[index] = record.catalogStatus === "ready";
          } catch { /* Unavailable accounts do not appear in the picker. */ }
        }
      }));
      const local = (options.getLocalModels?.() || []).map(({ key, label, model, kind }) =>
        ({ key, label, model, kind: kind === "api" ? "api" : "local", providerId: "local" }));
      const defaults = options.getDefaultIdentities?.();
      const cli = providerRecords().filter(({ id }) => canSelectMainAgent(id, defaults))
        .map(({ id, name }) => ({ key: "", label: defaults?.[id]?.name || name, providerId: id, kind: "cli" }));
      return { accounts: [...cli, ...local, ...candidates.filter((_profile, index) => available[index])] };
    }));

    register("chat:agent:add", wrap(async ({ sessionId, profileKey, name, providerId = "codex", character = "" }, _event, context) => {
      if (character !== "" && !isCharacter(character)) throw new Error(uiText("캐릭터를 선택해 주세요."));
      requireSession(sessionId);
      if (store.readOnly || store.readMeta(sessionId)?.readOnly) throw new Error(uiText("읽기 전용 저장소입니다."));
      const label = typeof name === "string" ? name.replace(/[\r\n\t]/g, " ").trim().slice(0, 40) : "";
      if (profileKey === "") {
        await ensureCapabilityService().discover();
        const meta = roomMeta(sessionId);
        if (!meta || meta.readOnly || meta.competitionEntry) throw new Error(uiText("스레드를 수정할 수 없습니다."));
        if (!canSelectMainAgent(providerId)) throw new Error(uiText("로그인이 필요합니다."));
        if (Object.hasOwn(meta.agents, providerId)) throw new Error(uiText("이 계정은 이미 참여 중입니다."));
        const config = { enabled: true, ...initialCliSettings(meta, context), ...(label ? { name: label } : {}), ...(character ? { character } : {}) };
        store.updateMeta(sessionId, { agents: { ...meta.agents, [providerId]: config },
          mainAgentId: meta.mainAgentId || providerId });
        refreshRoomAgents(sessionId);
        return { session: sessionState(sessionId, context) };
      }
      const service = accountService(providerId);
      const localProfile = providerId === "local" && options.getLocalModels?.().find((entry) => entry.key === profileKey);
      if (!localProfile && !service?.list().some((profile) => profile.key === profileKey)) throw new Error(uiText("저장된 계정을 선택해 주세요."));
      const duplicate = (config) => config.profileKey === profileKey && config.providerId === providerId;
      const meta = store.readMeta(sessionId);
      if (Object.values(meta.agents || {}).some(duplicate)) throw new Error(uiText("이 계정은 이미 참여 중입니다."));
      if (!localProfile) await ensureCapabilityService().discover();
      const record = localProfile ? localModelRecord(localProfile) : await service.discover(profileKey, ensureCapabilityService().getRecord(providerId));
      if (record.catalogStatus !== "ready") throw new Error(record.reason || record.catalogReason);
      // Re-read after async discovery to preserve other configuration edits.
      const latest = roomMeta(sessionId);
      if (!latest || latest.readOnly || latest.competitionEntry) throw new Error(uiText("스레드를 수정할 수 없습니다."));
      if (Object.values(latest.agents || {}).some(duplicate)) throw new Error(uiText("이 계정은 이미 참여 중입니다."));
      const firstIndex = localProfile ? 1 : 2;
      let index = Math.max(firstIndex, Number(latest.nextAccountAgentIndex?.[providerId]) || firstIndex,
        providerId === "codex" ? Number(latest.nextCodexAgentIndex) || 2 : firstIndex);
      const occupiedAliases = new Set([...buildRoomAgents(latest), ...excludedClis(latest)].flatMap(agent => agent.aliases.map(aliasKey)));
      while (latest.agents?.[`${providerId}-${index}`] || occupiedAliases.has(aliasKey(`${providerId}-${index}`))) index += 1;
      const id = `${providerId}-${index}`;
      store.updateMeta(sessionId, { nextAccountAgentIndex: { ...latest.nextAccountAgentIndex, [providerId]: index + 1 }, agents: { ...latest.agents, [id]: {
        providerId, profileKey, name: label || localProfile?.label || `${record.name} ${index}`, enabled: true,
        ...(localProfile ? { mention: modelMention(label || localProfile.label || localProfile.model, occupiedAliases) } : initialCliSettings(latest, context)),
        ...(character ? { character } : {}),
      } } });
      refreshRoomAgents(sessionId);
      return { session: sessionState(sessionId, context) };
    }));

    register("chat:agent:remove", wrap(async ({ sessionId, agentId }, _event, context) => {
      requireSession(sessionId);
      if (store.readOnly || store.readMeta(sessionId)?.readOnly) throw new Error(uiText("읽기 전용 저장소입니다."));
      const meta = roomMeta(sessionId);
      if (!Object.hasOwn(meta.agents, agentId) || meta.competitionEntry || agentId === meta.mainAgentId) {
        throw new Error(uiText("현재 스레드를 변경할 수 없습니다."));
      }
      const room = getRoom(sessionId);
      if (room.turnActive || room.discussionRequested) throw new Error(uiText("진행 중인 작업을 마치거나 중지한 후 삭제해 주세요."));
      const next = { ...meta.agents };
      delete next[agentId];
      store.updateMeta(sessionId, { agents: next });
      refreshRoomAgents(sessionId);
      return { session: sessionState(sessionId, context) };
    }));

    ipcMain.handle(
      "chat:attachments:add",
      wrap(async ({ sessionId }) => {
        requireSession(sessionId);
        const result = await dialog.showOpenDialog(chatWindow || undefined, {
          properties: ["openFile", "multiSelections"],
          title: uiText("첨부할 파일 선택"),
        });
        if (result.canceled) return { attachments: [], errors: [] };
        return importPaths(sessionId, result.filePaths || []);
      })
    );

    ipcMain.handle(
      "chat:attachments:add-dropped",
      wrap(async ({ sessionId, paths }) => {
        requireSession(sessionId);
        const cleanPaths = (Array.isArray(paths) ? paths : [])
          .filter((entry) => typeof entry === "string" && entry.trim())
          .slice(0, 10);
        return importPaths(sessionId, cleanPaths);
      })
    );

    register(
      "chat:attachments:add-pasted",
      wrap(async ({ sessionId, images, files }, _event, context) => {
        requireSession(sessionId);
        if (context) {
          requireWritableStore();
          if (store.readMeta(sessionId)?.readOnly) throw new Error(uiText("읽기 전용 스레드입니다."));
        }
        const records = context && files ? files : images;
        return importPastedImages(sessionId, Array.isArray(records) ? records.slice(0, 10) : [], context, !(context && files));
      })
    );

    register(
      "chat:attachments:remove",
      wrap(async ({ sessionId, attachmentId }, _event, context) => {
        requireSession(sessionId);
        const pending = pendingFor(sessionId, context);
        pending.delete(String(attachmentId || ""));
        return { pendingAttachments: [...pending.values()].map(publicAttachment) };
      })
    );

    register(
      "chat:attachments:preview",
      wrap(async ({ sessionId, attachmentId, raw }, event, context) => {
        if (raw === true && !context) requireLocalLinkWindow(event);
        requireSession(sessionId);
        const preview = attachmentImageSource(sessionId, attachmentId, context).read(raw === true);
        if (!preview.ok) return preview;
        if (raw === true && context) return { base64: Buffer.from(preview.bytes).toString("base64"), mime: preview.mime };
        return raw === true ? { bytes: preview.bytes, mime: preview.mime } : { dataUrl: preview.dataUrl };
      })
    );
    ipcMain.handle("chat:attachments:image-menu", wrap(showAttachmentImageMenu));

    ipcMain.on("chat:open-settings", (_event, section) => {
      if (typeof openSettings === "function") openSettings(section === "accounts" || section === "usage" ? section : undefined);
    });
    ipcMain.on("chat:open-pet-settings", () => options.openChatPetSettings?.());
    ipcMain.on("chat:minimize", () => {
      if (chatWindow && !chatWindow.isDestroyed()) chatWindow.minimize();
    });
    ipcMain.on("chat:maximize", () => {
      if (chatWindow && !chatWindow.isDestroyed()) {
        if (chatWindow.isMaximized()) chatWindow.unmaximize();
        else chatWindow.maximize();
      }
    });
    ipcMain.on("chat:close", (event) => {
      const win = getWindow();
      if (win && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame) win.close();
    });
  }

  function importPaths(sessionId, filePaths) {
    const pending = pendingFor(sessionId);
    const attachments = [];
    const errors = [];
    let sessionBytes = store.sessionAttachmentsSize(sessionId);
    for (const filePath of filePaths.slice(0, 10)) {
      const result = importAttachment({
        sourcePath: filePath,
        attachmentsDir: store.attachmentsDir(sessionId),
        currentSessionBytes: sessionBytes,
      });
      if (result.ok) {
        sessionBytes += result.addedBytes;
        pending.set(result.attachment.id, result.attachment);
        attachments.push(publicAttachment(result.attachment));
      } else {
        errors.push({ name: path.basename(String(filePath)), error: result.error });
      }
    }
    return {
      attachments,
      errors,
      pendingAttachments: [...pending.values()].map(publicAttachment),
    };
  }

  function importPastedImages(sessionId, images, context, requireImage = true) {
    const pending = pendingFor(sessionId, context);
    const attachments = [];
    const errors = [];
    let sessionBytes = store.sessionAttachmentsSize(sessionId);
    for (const [index, image] of images.entries()) {
      const name = typeof image?.name === "string" && image.name.trim()
        ? image.name.slice(0, 160)
        : `붙여넣은-이미지-${index + 1}.png`;
      const result = importAttachmentBuffer({
        name,
        data: image?.data,
        attachmentsDir: store.attachmentsDir(sessionId),
        currentSessionBytes: sessionBytes,
        requireImage,
      });
      if (result.ok) {
        sessionBytes += result.addedBytes;
        pending.set(result.attachment.id, result.attachment);
        attachments.push(publicAttachment(result.attachment));
      } else {
        errors.push({ name: path.basename(name), error: result.error });
      }
    }
    return {
      attachments,
      errors,
      pendingAttachments: [...pending.values()].map(publicAttachment),
    };
  }

  function openWindow(sessionId = null) {
    if (sessionId !== null) {
      if (!ensureStore()?.hasSession(sessionId)) return null;
      setActiveSessionId(sessionId);
      if (clearAttention(sessionId)) broadcast("chat:sessions-changed", sessionsPayload());
    }
    if (chatWindow && !chatWindow.isDestroyed()) {
      if (chatWindow.isMinimized?.()) chatWindow.restore();
      chatWindow.show();
      chatWindow.focus();
      if (sessionId) chatWindow.webContents.send("chat:open-session", { sessionId });
      return chatWindow;
    }
    chatWindow = createChatWindow({
      BrowserWindow,
      onReady: () => {
        if (sessionId) chatWindow.webContents.send("chat:open-session", { sessionId: getActiveSessionId() });
        if (typeof onWindowReady === "function") onWindowReady(chatWindow);
      },
      onClosed: () => {
        closeWorkspaceTools();
        closeDesktopPcs();
        chatWindow = null;
      },
    });
    chatWindow.on("hide", closeWorkspaceTools);
    chatWindow.on("focus", () => {
      try { chatWindow?.flashFrame?.(false); } catch {}
      if (clearAttention(getActiveSessionId())) broadcast("chat:sessions-changed", sessionsPayload());
    });
    chatWindow.on("minimize", closeWorkspaceTools);
    chatWindow.on("close", (event) => options.onWindowClose?.(event, chatWindow));
    chatWindow.webContents.on?.("render-process-gone", () => {
      closeWorkspaceTools();
      closeDesktopPcs();
    });
    chatWindow.webContents.on?.("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
      if (isMainFrame && !isSameDocument) {
        closeWorkspaceTools();
        closeDesktopPcs();
      }
    });
    return chatWindow;
  }

  function getWindow() {
    return chatWindow && !chatWindow.isDestroyed() ? chatWindow : null;
  }

  // 앱 종료: 진행 중이던 세션은 interrupted로 남겨 다음 시작 때 안내합니다.
  function shutdown() {
    shuttingDown = true;
    closeWorkspaceTools();
    closeDesktopPcs();
    activity.clear();
    legacyGeneratedImages.clear();
    for (const [sessionId, room] of rooms) {
      try {
        if (room.activeRuns > 0 && store && !store.readOnly) {
          store.setSessionStatus(sessionId, "running");
        } else if (store && !store.readOnly) {
          const meta = store.readMeta(sessionId);
          if (meta && meta.status === "running") store.setSessionStatus(sessionId, "idle");
        }
        room.stopAllSilently();
      } catch {}
    }
    const release = () => { if (!options.store) store?.close(); };
    const sleepDone = memorySleep?.close();
    const instructionsDone = instructionsSync?.close();
    const syncDone = sleepDone ? Promise.resolve(sleepDone).finally(() => memorySync?.close()) : memorySync?.close();
    const closing = [syncDone, instructionsDone, resetMemoryEmbeddings(), remote?.close()].filter(Boolean);
    if (!pendingProcesses.size && !closing.length) { release(); return Promise.resolve(); }
    return Promise.allSettled([...pendingProcesses, ...closing]).then(release);
  }

  return { registerIpcHandlers, openWindow, getWindow, findCodexSession, refreshAttentionBadge, loadModelCatalog, validateModelDefaults,
    mainAgentChoices, canSelectMainAgent, refreshAgents, updateUsageMini, updateUsageWarningThreshold, resetMemoryEmbeddings, shutdown };
}

module.exports = {
  createChatFeature,
  publicMeta,
  publicAttachment,
  attachmentContextLines,
};
