const { t: uiText } = require("../ui-i18n");
const { selectionError, fastModeOption } = require("../providers/provider-model-catalog");

function inheritedModelSelection(record, defaults = {}) {
  const option = record.catalogStatus === "ready" && record.modelOptions?.find(({ id }) => id === defaults?.model);
  return {
    model: option?.id || "default",
    effort: option?.efforts?.includes(defaults?.effort) ? defaults.effort : "default",
  };
}

function requestedModelSelection(config = {}, defaults = {}) {
  const defaultModel = defaults?.model || "default";
  const model = config.model || defaultModel;
  const effort = config.effort || (model === defaultModel ? defaults?.effort : null) || "default";
  return { model, effort };
}

function resolveModelSelection(record, config = {}, inherited = inheritedModelSelection(record)) {
  const model = config.model || inherited.model;
  const inheritedEffort = model === inherited.model ? inherited.effort : "default";
  let effort = config.effort || inheritedEffort;
  // An effort override can outlive an inherited model. Keep the saved override
  // so it can apply again when the room returns to a compatible model.
  if (!config.model && config.effort && effort !== "default"
    && !record.modelOptions?.find(({ id }) => id === model)?.efforts?.includes(effort)) {
    effort = "default";
  }
  return { model, effort };
}

function updateModelDefaults(saved, changes, { defs, getRecord }) {
  const defaults = { ...saved };
  for (const { id, name } of defs) {
    if (!Object.hasOwn(changes, id)) continue;
    const { model, effort, fastMode = false } = changes[id] || {};
    if (model === "default" && effort === "default" && fastMode === false) {
      delete defaults[id];
      continue;
    }
    if (typeof model !== "string" || !model || typeof effort !== "string" || !effort) {
      throw new Error(uiText`${name} · 모델과 추론 설정을 확인해 주세요.`);
    }
    const error = selectionError(getRecord(id) || {}, model, effort);
    if (error) throw new Error(`${name} · ${error}`);
    if (typeof fastMode !== "boolean" || (fastMode && !fastModeOption(getRecord(id) || {}, model))) {
      throw new Error(uiText`${name} · 고속 모드를 지원하는 모델을 선택해 주세요.`);
    }
    defaults[id] = { model, effort, ...(fastMode ? { fastMode } : {}) };
  }
  return defaults;
}

module.exports = { inheritedModelSelection, requestedModelSelection, resolveModelSelection, updateModelDefaults };
