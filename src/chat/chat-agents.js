const { t: uiText } = require("../ui-i18n");
// 채팅방 에이전트 구성 유틸.
// CLI 탐지/검증은 src/providers/provider-capabilities.js 한 곳에서만 수행하고,
// 이 모듈은 탐지 결과, CLI별 기본값, 세션별 설정을 방 참가자로 합칩니다.

const { GROUP_ALIASES, aliasKey } = require("./chat-agent-identity");
const { isCharacter } = require("../chat-artwork");
const { selectionError, fastModeOption } = require("../providers/provider-model-catalog");
const { inheritedModelSelection, requestedModelSelection, resolveModelSelection } = require("./chat-model-defaults");

function concreteModelOptions(record) {
  return (record.modelOptions || []).filter((option) => option.id && option.id !== "default");
}

// capability record + 세션 설정 → 채팅방 참가자.
// commandPath/needsShell 같은 실행 정보는 여기서 제거되어 방/renderer로 가지 않습니다.
function roomAgentFromCapability(record, config = {}, permissionMode = "chat", modelDefaults, threadFastMode) {
  if (record.providerId === "local") {
    // A local participant follows its registered profile across edits, including in rooms that saved its old model ID.
    modelDefaults = { model: record.models[0] || "default" };
    config = { ...config, model: modelDefaults.model, effort: "default" };
  }
  const inherited = inheritedModelSelection(record, modelDefaults);
  const { model, effort } = resolveModelSelection(record, config, inherited);
  const requested = requestedModelSelection(config, modelDefaults);
  const unavailableSelection = requested.model !== model || requested.effort !== effort ? requested : null;
  const invalidSelection = selectionError(record, model, effort);
  const permission = record.permissions?.[permissionMode];
  const modeSupported = permission?.supported !== false;
  const signedOut = record.authStatus === "unauthenticated";
  const hidden = signedOut || record.status === "absent" || record.status === "gui-only";
  const available = !hidden && record.status === "cli" && modeSupported && !invalidSelection;
  const fastModeSupported = available && Boolean(fastModeOption(record, model));
  const character = config.character || record.profileCharacter;
  return {
    id: record.id,
    ...(isCharacter(character) ? { character } : {}),
    providerId: record.providerId || record.id,
    ...(config.presetId ? { presetId: config.presetId } : {}),
    accountLabel: record.accountLabel || "",
    name: config.name || record.name,
    mention: config.mention || record.id,
    color: record.color,
    aliases: [...new Set([config.mention || record.id, record.id, ...(record.aliases || [])])],
    available,
    ...(hidden ? { hidden: true } : {}),
    enabled: config.enabled ?? available,
    includeInGroup: config.includeInGroup !== false,
    reason: signedOut ? record.authReason || uiText("로그인이 필요합니다.") : modeSupported
      ? record.reason || invalidSelection
      : permissionMode === "chat"
        ? uiText("채팅 실행 통합이 아직 준비되지 않았습니다.")
        : permission?.reason || uiText`${record.name}는 이 권한 모드를 지원하지 않습니다.`,
    version: record.version || "",
    model,
    effort,
    defaultModel: inherited.model,
    defaultEffort: inherited.effort,
    ...(fastModeSupported ? { fastModeSupported, fastMode: threadFastMode ?? (modelDefaults?.fastMode === true) } : {}),
    unavailableSelection,
    autoApprove: Boolean(config.autoApprove),
  };
}

function roomAgentsFromCapabilities(records, sessionAgents = {}, permissionMode = "chat", defaults = {}, modelDefaults = {}, threadFastMode) {
  const agents = (records || []).map((record) =>
    roomAgentFromCapability(record, sessionAgents[record.id] || {}, permissionMode, modelDefaults[record.providerId || record.id], threadFastMode)
  );
  const claimed = new Map(agents.flatMap((agent) => agent.aliases.map((alias) => [aliasKey(alias), agent.id])));
  for (const agent of agents) {
    if (agent.id !== agent.providerId) continue;
    const fallback = defaults[agent.id];
    if (!fallback) continue;
    // Keep hidden aliases reserved. A direct mention must never fall through to a broadcast.
    if (fallback.hidden === true) {
      agent.hidden = true;
      agent.available = false;
      agent.enabled = false;
      agent.fastModeSupported = false;
      agent.reason = uiText("설정에서 숨긴 기본 계정입니다.");
    }
    const override = sessionAgents[agent.id];
    if (!agent.character && isCharacter(fallback.character)) agent.character = fallback.character;
    if (!override?.name && fallback.name) agent.name = fallback.name;
    if (!override?.mention && fallback.mention) {
      const key = aliasKey(fallback.mention);
      const owner = claimed.get(key);
      if (owner && owner !== agent.id) continue;
      claimed.set(key, agent.id);
      agent.mention = fallback.mention;
      agent.aliases = [...new Set([agent.mention, ...agent.aliases])];
    }
  }
  return agents;
}

module.exports = {
  GROUP_ALIASES,
  concreteModelOptions,
  roomAgentFromCapability,
  roomAgentsFromCapabilities,
};
