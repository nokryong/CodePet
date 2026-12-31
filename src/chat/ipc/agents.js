const { t: uiText } = require("../../ui-i18n");
const { aliasKey, modelMention, identityPatch } = require("../chat-agent-identity");
const { isPresetId, normalizePreset, presetEntries } = require("../chat-agent-presets");
const { selectionError } = require("../../providers/provider-model-catalog");
const { isCharacter } = require("../../chat-artwork");
const { PERMISSION_MODES } = require("../chat-argv");
const { localModelRecord } = require("../local-models");

function registerAgentsIpc({
  services, publicMeta, options, accountProviders, accountService, canSelectMainAgent, initialCliSettings,
  roomMeta, ensureCapabilityService, providerRecords, broadcast, sessionsPayload, excludedClis,
  buildRoomAgents, getRoom, refreshRoomAgents, sessionState, requireSession, configureAgent, wrap, register,
}) {
  register(
    "chat:permission:set",
    wrap(async ({ sessionId, mode }) => {
      requireSession(sessionId);
      if (!PERMISSION_MODES.includes(mode)) throw new Error(uiText("알 수 없는 권한 모드입니다."));
      const meta = services.store.readMeta(sessionId);
      if (mode !== "chat" && !meta.workspace) {
        throw new Error(uiText("먼저 워크스페이스 폴더를 선택해 주세요."));
      }
      services.store.updateMeta(sessionId, { permissionMode: mode });
      refreshRoomAgents(sessionId);
      broadcast("chat:sessions-changed", sessionsPayload());
      return { meta: publicMeta(services.store.readMeta(sessionId)) };
    })
  );

  register(
    "chat:agent:configure",
    wrap(async ({ sessionId, agentId, patch }) => {
      configureAgent(sessionId, agentId, patch);
      return { meta: publicMeta(services.store.readMeta(sessionId)) };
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
    const presets = presetEntries(options.getAgentPresets?.(), ensureCapabilityService().defs, defaults)
      .filter(preset => canSelectMainAgent(preset.providerId, defaults)
        && !selectionError(ensureCapabilityService().getRecord(preset.providerId), preset.model, preset.effort));
    return { accounts: [...cli, ...local, ...candidates.filter((_profile, index) => available[index])], presets };
  }));

  register("chat:agent:add", wrap(async ({ sessionId, profileKey, name, providerId = "codex", character = "", presetId }, _event, context) => {
    if (character !== "" && !isCharacter(character)) throw new Error(uiText("캐릭터를 선택해 주세요."));
    requireSession(sessionId);
    if (services.store.readOnly || services.store.readMeta(sessionId)?.readOnly) throw new Error(uiText("읽기 전용 저장소입니다."));
    if (presetId !== undefined) {
      if (!isPresetId(presetId) || profileKey !== "") throw new Error(uiText("알 수 없는 에이전트 프리셋입니다."));
      await ensureCapabilityService().discover();
      const latest = roomMeta(sessionId);
      if (!latest || latest.readOnly || latest.competitionEntry) throw new Error(uiText("스레드를 수정할 수 없습니다."));
      const saved = options.getAgentPresets?.();
      if (!saved || !Object.hasOwn(saved, presetId)) throw new Error(uiText("알 수 없는 에이전트 프리셋입니다."));
      const preset = normalizePreset(saved[presetId], ensureCapabilityService().defs, options.getDefaultIdentities?.());
      if (preset.providerId !== providerId || !canSelectMainAgent(providerId)) throw new Error(uiText("로그인이 필요합니다."));
      const error = selectionError(ensureCapabilityService().getRecord(providerId), preset.model, preset.effort);
      if (error) throw new Error(error);
      if (Object.values(latest.agents || {}).some(config => config.presetId === presetId)) {
        throw new Error(uiText("이 프리셋은 이미 참여 중입니다."));
      }
      const routingAgents = [...buildRoomAgents(latest), ...excludedClis(latest)];
      const occupied = new Set(routingAgents.flatMap(agent => agent.aliases.map(aliasKey)));
      const firstIndex = 2;
      let index = Math.max(firstIndex, Number(latest.nextAccountAgentIndex?.[providerId]) || firstIndex,
        providerId === "codex" ? Number(latest.nextCodexAgentIndex) || 2 : firstIndex);
      occupied.add(aliasKey(preset.mention));
      while (latest.agents?.[providerId + "-" + index] || occupied.has(aliasKey(providerId + "-" + index))) index++;
      const id = providerId + "-" + index;
      // The library handle can collide with a room-specific custom alias. Reject
      // rather than silently renaming an existing participant or routing elsewhere.
      identityPatch({ name: preset.name, mention: preset.mention }, id, routingAgents);
      const config = { ...preset, presetId, enabled: true, ...initialCliSettings(latest, context) };
      services.store.updateMeta(sessionId, { nextAccountAgentIndex: { ...latest.nextAccountAgentIndex, [providerId]: index + 1 },
        agents: { ...latest.agents, [id]: config } });
      refreshRoomAgents(sessionId);
      return { session: sessionState(sessionId, context) };
    }
    const label = typeof name === "string" ? name.replace(/[\r\n\t]/g, " ").trim().slice(0, 40) : "";
    if (profileKey === "") {
      await ensureCapabilityService().discover();
      const meta = roomMeta(sessionId);
      if (!meta || meta.readOnly || meta.competitionEntry) throw new Error(uiText("스레드를 수정할 수 없습니다."));
      if (!canSelectMainAgent(providerId)) throw new Error(uiText("로그인이 필요합니다."));
      if (Object.hasOwn(meta.agents, providerId)) throw new Error(uiText("이 계정은 이미 참여 중입니다."));
      const config = { enabled: true, ...initialCliSettings(meta, context), ...(label ? { name: label } : {}), ...(character ? { character } : {}) };
      services.store.updateMeta(sessionId, { agents: { ...meta.agents, [providerId]: config },
        mainAgentId: meta.mainAgentId || providerId });
      refreshRoomAgents(sessionId);
      return { session: sessionState(sessionId, context) };
    }
    const service = accountService(providerId);
    const localProfile = providerId === "local" && options.getLocalModels?.().find((entry) => entry.key === profileKey);
    if (!localProfile && !service?.list().some((profile) => profile.key === profileKey)) throw new Error(uiText("저장된 계정을 선택해 주세요."));
    const duplicate = (config) => config.profileKey === profileKey && config.providerId === providerId;
    const meta = services.store.readMeta(sessionId);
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
    services.store.updateMeta(sessionId, { nextAccountAgentIndex: { ...latest.nextAccountAgentIndex, [providerId]: index + 1 }, agents: { ...latest.agents, [id]: {
      providerId, profileKey, name: label || localProfile?.label || `${record.name} ${index}`, enabled: true,
      ...(localProfile ? { mention: modelMention(label || localProfile.label || localProfile.model, occupiedAliases) } : initialCliSettings(latest, context)),
      ...(character ? { character } : {}),
    } } });
    refreshRoomAgents(sessionId);
    return { session: sessionState(sessionId, context) };
  }));

  register("chat:agent:remove", wrap(async ({ sessionId, agentId }, _event, context) => {
    requireSession(sessionId);
    if (services.store.readOnly || services.store.readMeta(sessionId)?.readOnly) throw new Error(uiText("읽기 전용 저장소입니다."));
    const meta = roomMeta(sessionId);
    if (!Object.hasOwn(meta.agents, agentId) || meta.competitionEntry || agentId === meta.mainAgentId) {
      throw new Error(uiText("현재 스레드를 변경할 수 없습니다."));
    }
    const room = getRoom(sessionId);
    if (room.turnActive || room.discussionRequested) throw new Error(uiText("진행 중인 작업을 마치거나 중지한 후 삭제해 주세요."));
    const next = { ...meta.agents };
    delete next[agentId];
    services.store.updateMeta(sessionId, { agents: next });
    refreshRoomAgents(sessionId);
    return { session: sessionState(sessionId, context) };
  }));
}

module.exports = { registerAgentsIpc };
