const { t: uiText } = require("../ui-i18n");
const { CodexChatAccounts } = require("./codex-chat-accounts");
const { SavedChatAccounts } = require("./saved-chat-accounts");
const { localModelRecord } = require("./local-models");
const { remainingQuotaPercent } = require("../usage-monitor");
const { PRESET_PROVIDERS, isPresetId } = require("./chat-agent-presets");

function createChatParticipants({
  services, options, activeQuotaAccounts, savedQuota, rooms, ensureCapabilityService, providerRecords,
}) {
  const accountServices = new Map();
  const accountProviders = ["codex", "claude"];

  function quotaAccount(sessionId, agent) {
    const provider = agent.providerId || agent.id;
    const profile = services.store.readMeta(sessionId)?.agents?.[agent.id]?.profileKey;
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
    if (isPresetId(config?.presetId) && !config.profileKey && PRESET_PROVIDERS.includes(config.providerId)) {
      const provider = ensureCapabilityService().getRecord(config.providerId);
      // Distinct participant IDs share only the active CLI login, never the base aliases.
      return provider ? { ...provider, id, providerId: config.providerId, aliases: [id] } : null;
    }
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

  function canFollowDefault(context) {
    return !context || context.canEnableFullAccess === true;
  }

  function initialParticipants(records, mainAgentId, config) {
    if (!mainAgentId) return {};
    const agents = { [mainAgentId]: { ...config } };
    const additional = options.getAdditionalAgents?.();
    if (!Array.isArray(additional)) return agents;
    const available = new Set(records.filter(({ id }) => canSelectMainAgent(id)).map(({ id }) => id));
    for (const id of additional) {
      if (available.has(id)) agents[id] ??= { ...config };
    }
    return agents;
  }

  function createThread(input = {}, context) {
    const records = providerRecords();
    const mainAgentId = defaultCli(records);
    const inheritToolApproval = canFollowDefault(context);
    const config = inheritToolApproval ? { toolApproval: "default" } : {};
    return services.store.createSession({ ...input, inheritToolApproval, mainAgentId,
      agents: initialParticipants(records, mainAgentId, config) });
  }

  function initialCliSettings(meta, context) {
    return canFollowDefault(context) && meta.inheritToolApproval === true ? { toolApproval: "default" } : {};
  }

  // Once initialized, the keys of agents are the roster. A missing mainAgentId
  // denotes a pre-roster thread, an empty one a new thread awaiting CLI discovery.
  function roomMeta(sessionId) {
    const meta = services.store.readMeta(sessionId);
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
    // A new empty roster awaiting CLI discovery gets the defaults once, like createThread.
    // Existing and migrated rosters keep their own membership.
    if (!legacy && !ids.length) Object.assign(agents, initialParticipants(records, main, initialCliSettings(meta)));
    if (main) agents[main] ??= initialCliSettings(meta);
    return services.store.initializeParticipants(meta, agents, main);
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

  return {
    accountProviders, quotaAccount, refreshSavedQuotas, prepareSavedQuotas, accountService,
    participantRecord, discoverParticipants, canSelectMainAgent, mainAgentChoices, createThread,
    initialCliSettings, roomMeta, participantProviders,
  };
}

module.exports = { createChatParticipants };
