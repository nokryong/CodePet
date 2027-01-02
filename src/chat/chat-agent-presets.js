const { t: uiText } = require("../ui-i18n");
const { aliasKey, identityPatch } = require("./chat-agent-identity");
const { isCharacter } = require("../chat-artwork");
const { selectionError } = require("../providers/provider-model-catalog");

const PRESET_PROVIDERS = Object.freeze(["codex", "claude", "agy"]);
const MAX_PRESETS = 100;
const MAX_ROLE_INSTRUCTIONS = 8000;
const PRESET_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const isPresetId = id => typeof id === "string" && PRESET_ID.test(id);

function normalizeRoleInstructions(value) {
  if (value === undefined) return "";
  if (typeof value !== "string" || value.length > MAX_ROLE_INSTRUCTIONS || value.includes("\0")) {
    throw new Error(uiText("역할 지침은 8000자 이내의 텍스트여야 합니다."));
  }
  return value.replace(/\r\n?/g, "\n").trim();
}

function presetRoleInstructions(config, saved) {
  // Role instructions are applied only for the selected preset/participant.
  // A deleted or replaced-provider preset keeps the room's original snapshot.
  if (!isPresetId(config?.presetId) || config.profileKey) return "";
  const current = saved && Object.hasOwn(saved, config.presetId) ? saved[config.presetId] : null;
  try {
    return normalizeRoleInstructions(current?.providerId === config.providerId
      ? current.roleInstructions : config.roleInstructions);
  } catch { return ""; }
}

function reservedAliases(defs, defaults = {}) {
  return defs.map(({ id, aliases }) => ({ id, aliases: [id, ...(aliases || []), defaults?.[id]?.mention].filter(Boolean) }));
}

function normalizePreset(value, defs, defaults) {
  if (!value || typeof value !== "object" || Array.isArray(value)
      || !PRESET_PROVIDERS.includes(value.providerId) || !defs.some(def => def.id === value.providerId)) {
    throw new Error(uiText("기본 CLI를 선택해 주세요."));
  }
  const { name, mention } = identityPatch({ name: value.name, mention: value.mention },
    "preset", reservedAliases(defs, defaults));
  if (!name || !mention) throw new Error(uiText("표시 이름과 호출명을 입력해 주세요."));
  const { model, effort, character = "", includeInGroup = true } = value;
  if (typeof model !== "string" || !model || model.length > 64 ||
      typeof effort !== "string" || !effort || effort.length > 16 ||
      (model === "default" && effort !== "default")) {
    throw new Error(uiText("모델과 추론 설정을 확인해 주세요."));
  }
  if (character !== "" && !isCharacter(character)) throw new Error(uiText("캐릭터를 선택해 주세요."));
  if (typeof includeInGroup !== "boolean") throw new Error(uiText("그룹 호출 참여 여부를 선택해 주세요."));
  // A preset is a UI identity and CLI model choice, not saved credentials or permissions.
  const roleInstructions = normalizeRoleInstructions(value.roleInstructions);
  return { providerId: value.providerId, name, mention, model, effort, character, includeInGroup,
    ...(roleInstructions ? { roleInstructions } : {}) };
}

function presetEntries(saved, defs, defaults) {
  const result = [];
  for (const [id, value] of Object.entries(saved || {})) {
    if (!isPresetId(id)) continue;
    try { result.push({ id, ...normalizePreset(value, defs, defaults) }); }
    catch { /* Unrecognized legacy/corrupt data cannot become an executable participant. */ }
  }
  return result;
}

function assertPresetMentions(saved, defs, defaults) {
  const keys = new Set();
  for (const [id, value] of Object.entries(saved || {})) {
    if (!isPresetId(id)) continue;
    // Check reserved aliases even when changing CLI defaults rather than the preset.
    const { mention } = normalizePreset(value, defs, defaults);
    const key = aliasKey(mention);
    if (keys.has(key)) throw new Error(uiText("이미 사용 중인 호출명입니다."));
    keys.add(key);
  }
}

function updateAgentPresets(saved, changes, { defs, getRecord }, defaults) {
  if (!changes || typeof changes !== "object" || Array.isArray(changes)) {
    throw new Error(uiText("에이전트 프리셋을 확인해 주세요."));
  }
  // Preserve existing IDs even if the same settings batch changes a default alias.
  // Validation below must reject a conflict, not silently lose a saved preset.
  const next = Object.fromEntries(Object.entries(saved || {}).filter(([id]) => isPresetId(id)));
  for (const [id, value] of Object.entries(changes)) {
    if (!isPresetId(id)) throw new Error(uiText("알 수 없는 에이전트 프리셋입니다."));
    if (value === null) {
      delete next[id];
      continue;
    }
    const previous = next[id];
    // Older settings clients may omit the new optional field on update.
    const preset = normalizePreset({ ...value, roleInstructions: Object.hasOwn(value || {}, "roleInstructions")
      ? value.roleInstructions : previous?.roleInstructions }, defs, defaults);
    const changedSelection = !previous || previous.providerId !== preset.providerId
      || previous.model !== preset.model || previous.effort !== preset.effort;
    // CLI defaults may be saved while offline. Specific saved choices are rechecked
    // when adding a participant; stale presets can still be renamed or removed.
    if (changedSelection && (preset.model !== "default" || preset.effort !== "default")) {
      const error = selectionError(getRecord(preset.providerId) || {}, preset.model, preset.effort);
      if (error) throw new Error(error);
    }
    next[id] = preset;
  }
  if (Object.keys(next).length > MAX_PRESETS) throw new Error(uiText("프리셋은 100개까지 저장할 수 있어요."));
  assertPresetMentions(next, defs, defaults);
  return next;
}

module.exports = { PRESET_PROVIDERS, MAX_ROLE_INSTRUCTIONS, normalizeRoleInstructions, presetRoleInstructions, isPresetId, normalizePreset, presetEntries, assertPresetMentions, updateAgentPresets };
