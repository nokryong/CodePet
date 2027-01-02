const uiI18n = require("../ui-i18n");
const { normalizeFontFamily, normalizeFontSize, normalizeThemeSettings, normalizeGeneralSettings } = require("../appearance-settings");
const { PROVIDER_DEFS } = require("../providers/provider-capabilities");
const { updateChatPetKeys } = require("../chat/chat-pets");
const { updateDefaultIdentities } = require("../chat/chat-agent-identity");
const { assertPresetMentions, isPresetId } = require("../chat/chat-agent-presets");
const { isCharacter } = require("../chat-artwork");
const { embeddingSettings } = require("../chat/chat-memory-embeddings");

function registerPreferencesIpc({
  desktop, app, ipcMain, setLocale, resolvePreferredLocales, uiText, getInstalledFonts,
  ACTIVITY_BUBBLE_MODES, readSettings, writeSettings, setActivityBubbleMode, listAvailablePets, applyPet,
  chatFeature, isAutoLaunchEnabled, setAutoLaunchEnabled, autoLaunchError, refreshTrayMenu,
  hidePetWindowToTray, showPetWindowFromTray, checkForAutomaticUpdate, applyUiLocaleChange,
  sendAppearanceToWindows, normalizeAutoDelegate, getSettingsData,
}) {
  ipcMain.handle("settings:save", async (_event, input) => {
    const next = input && typeof input === "object" ? input : {};
    const patch = {};

    let previousSettings;
    try { previousSettings = readSettings(true); }
    catch { return { ok: false, error: uiText("설정 파일을 저장하지 못했습니다.") }; }
    if (Object.hasOwn(next, "memoryEmbeddings")) {
      patch.memoryEmbeddings = embeddingSettings(next.memoryEmbeddings);
      if (patch.memoryEmbeddings.mode !== next.memoryEmbeddings?.mode) {
        return { ok: false, error: uiText("서버 주소와 모델을 확인해 주세요. 외부 서버에는 HTTPS와 전송 허용이 필요해요.") };
      }
    }
    for (const key of ["taskbarHideUnavailable", "taskbarHideIcon"]) {
      if (typeof next[key] === "boolean") patch[key] = next[key];
    }
    if (isCharacter(next.localCharacter)) patch.localCharacter = next.localCharacter;
    if (typeof next.hideDesktopPet === "boolean") {
      patch.hideDesktopPet = next.hideDesktopPet;
      if (!next.hideDesktopPet && (typeof next.workMode === "boolean" ? next.workMode : previousSettings.workMode)) {
        patch.workModeRestorePet = true;
      }
    }
    if (typeof next.workMode === "boolean") {
      patch.workMode = next.workMode;
      if (next.workMode && !previousSettings.workMode) {
        const nextHidePet = Object.hasOwn(patch, "hideDesktopPet") ? patch.hideDesktopPet : Boolean(previousSettings.hideDesktopPet);
        patch.workModeRestorePet = !desktop.petHiddenToTray && !nextHidePet;
      }
    }

    if (Object.hasOwn(next, "fontFamily")) {
      const requested = typeof next.fontFamily === "string" ? next.fontFamily.trim() || null : null;
      if (requested !== (previousSettings.fontFamily || null)) {
        patch.fontFamily = requested ? normalizeFontFamily(requested, await getInstalledFonts()) : null;
      }
    }
    if (Object.hasOwn(next, "fontSize")) {
      patch.fontSize = normalizeFontSize(next.fontSize);
    }
    const themeKeys = [
      "colorMode",
      "themePreset",
      "accentPreset",
      "accentColor",
      "uiFontSize",
      "codeFontSize",
      "reducedMotion",
    ];
    if (typeof normalizeThemeSettings === "function" && themeKeys.some((key) => Object.hasOwn(next, key))) {
      const normalizedTheme = normalizeThemeSettings({ ...previousSettings, ...next });
      for (const key of themeKeys) {
        if (Object.hasOwn(next, key)) patch[key] = normalizedTheme[key];
      }
    }
    const generalKeys = [
      "uiLanguage",
      "closeToTray",
      "autoUpdate",
      "notifyOnComplete",
      "sendKey",
      "busyMessageMode",
      "defaultPermissionMode",
      "defaultToolApproval",
      "defaultWorkspaceMode",
    ];
    if (typeof normalizeGeneralSettings === "function" && generalKeys.some((key) => Object.hasOwn(next, key))) {
      const normalizedGeneral = normalizeGeneralSettings({
        ...previousSettings,
        ...next,
        // 설정 화면은 바뀐 CLI만 보내므로 나머지 CLI의 저장값을 유지합니다.
        busyMessageMode: { ...previousSettings.busyMessageMode, ...next.busyMessageMode },
      });
      for (const key of generalKeys) {
        if (Object.hasOwn(next, key)) patch[key] = normalizedGeneral[key];
      }
    }
    if (Object.hasOwn(patch, "defaultToolApproval")) {
      // An older client may only read the boolean. Never express full access as automatic approval.
      patch.defaultToolAutoApprove = patch.defaultToolApproval === "auto";
    }
    if (Object.hasOwn(next, "bubbleBgColor")) {
      patch.bubbleBgColor = typeof next.bubbleBgColor === "string" ? next.bubbleBgColor.trim() : "";
    }
    if (Object.hasOwn(next, "bubbleTextColor")) {
      patch.bubbleTextColor = typeof next.bubbleTextColor === "string" ? next.bubbleTextColor.trim() : "";
    }
    if (next.chatPetKeys && typeof next.chatPetKeys === "object" && !Array.isArray(next.chatPetKeys)) {
      patch.chatPetKeys = updateChatPetKeys(previousSettings.chatPetKeys, next.chatPetKeys, listAvailablePets());
    }
    if (next.chatAgentDefaults && typeof next.chatAgentDefaults === "object" && !Array.isArray(next.chatAgentDefaults)) {
      try {
        patch.chatAgentDefaults = updateDefaultIdentities(
          previousSettings.chatAgentDefaults, next.chatAgentDefaults, PROVIDER_DEFS
        );
      } catch (error) {
        return { ok: false, error: error.message };
      }
    }
    if (Object.hasOwn(next, "chatAgentPresets")) {
      try {
        patch.chatAgentPresets = chatFeature.validateAgentPresets(previousSettings.chatAgentPresets, next.chatAgentPresets,
          patch.chatAgentDefaults || previousSettings.chatAgentDefaults);
      } catch (error) {
        return { ok: false, error: error.message };
      }
    }
    if (patch.chatAgentDefaults) {
      try {
        assertPresetMentions(patch.chatAgentPresets || previousSettings.chatAgentPresets,
          PROVIDER_DEFS, patch.chatAgentDefaults);
      } catch (error) { return { ok: false, error: error.message }; }
    }
    const defaultIdentities = patch.chatAgentDefaults || previousSettings.chatAgentDefaults;
    const defaultPresets = patch.chatAgentPresets || previousSettings.chatAgentPresets || {};
    const knownChoice = id => PROVIDER_DEFS.some(def => def.id === id)
      || (isPresetId(id) && Object.hasOwn(defaultPresets, id));
    const availableChoice = id => isPresetId(id)
      ? chatFeature.canSelectDefaultAgent(id, defaultIdentities, defaultPresets)
      : chatFeature.canSelectMainAgent(id, defaultIdentities);
    if (Object.hasOwn(next, "chatMainAgent")) {
      const id = next.chatMainAgent;
      if (id !== "" && (!knownChoice(id) || !availableChoice(id))) {
        return { ok: false, error: uiText("로그인이 필요합니다.") };
      }
      patch.chatMainAgent = id;
    } else if (patch.chatAgentPresets && isPresetId(previousSettings.chatMainAgent)
        && !Object.hasOwn(defaultPresets, previousSettings.chatMainAgent)) {
      patch.chatMainAgent = "";
    }
    if (Object.hasOwn(next, "chatAdditionalAgents")) {
      const ids = next.chatAdditionalAgents;
      const previous = Array.isArray(previousSettings.chatAdditionalAgents) ? previousSettings.chatAdditionalAgents : [];
      // Keep existing choices if a CLI logs out, but do not accept newly selected unavailable CLIs.
      if (!Array.isArray(ids) || ids.some(id => !knownChoice(id) ||
          (!previous.includes(id) && !availableChoice(id)))) {
        return { ok: false, error: uiText("로그인이 필요합니다.") };
      }
      patch.chatAdditionalAgents = [...new Set(ids)];
    } else if (patch.chatAgentPresets && Array.isArray(previousSettings.chatAdditionalAgents)) {
      patch.chatAdditionalAgents = previousSettings.chatAdditionalAgents.filter(knownChoice);
    }
    if (next.chatAutoDelegate && typeof next.chatAutoDelegate === "object" && !Array.isArray(next.chatAutoDelegate)) {
      patch.chatAutoDelegate = normalizeAutoDelegate(next.chatAutoDelegate);
    }
    if (next.chatModelDefaults && typeof next.chatModelDefaults === "object" && !Array.isArray(next.chatModelDefaults)) {
      try {
        patch.chatModelDefaults = chatFeature.validateModelDefaults(previousSettings.chatModelDefaults, next.chatModelDefaults);
      } catch (error) {
        return { ok: false, error: error.message };
      }
    }
    if (
      typeof next.petKey === "string" &&
      listAvailablePets().some((pet) => pet.key === next.petKey)
    ) {
      if (applyPet(next.petKey) === false) return { ok: false, error: uiText("설정 파일을 저장하지 못했습니다.") };
    }
    if (Object.values(ACTIVITY_BUBBLE_MODES).includes(next.activityBubbleMode)) {
      setActivityBubbleMode(next.activityBubbleMode);
    }
    if (typeof next.autoStart === "boolean" && next.autoStart !== isAutoLaunchEnabled() &&
        !setAutoLaunchEnabled(next.autoStart)) {
      return { ok: false, error: autoLaunchError() };
    }

    if (!writeSettings(patch)) return { ok: false, error: uiText("설정 파일을 저장하지 못했습니다.") };
    if (Object.hasOwn(patch, "taskbarHideUnavailable") || Object.hasOwn(patch, "taskbarHideIcon")) {
      desktop.usageWindows?.refreshTaskbarPreferences();
    }
    if (patch.memoryEmbeddings) chatFeature.resetMemoryEmbeddings();
    if (patch.chatAutoDelegate) chatFeature.updateUsageWarningThreshold();
    let localeChanged = false;
    if (Object.hasOwn(patch, "uiLanguage") && typeof setLocale === "function") {
      const previousLocale = uiI18n.locale;
      setLocale(resolvePreferredLocales(patch.uiLanguage, app.getPreferredSystemLanguages()));
      localeChanged = uiI18n.locale !== previousLocale;
    }
    if (patch.autoUpdate === true) checkForAutomaticUpdate();
    if (patch.chatAgentDefaults || patch.chatModelDefaults || patch.defaultToolApproval) chatFeature.refreshAgents();
    const effectiveWorkMode = Object.hasOwn(patch, "workMode") ? patch.workMode : Boolean(previousSettings.workMode);
    const effectiveHidePet = Object.hasOwn(patch, "hideDesktopPet") ? patch.hideDesktopPet : Boolean(previousSettings.hideDesktopPet);
    if (Object.hasOwn(patch, "workMode") || Object.hasOwn(patch, "hideDesktopPet")) {
      if (effectiveWorkMode || effectiveHidePet) {
        hidePetWindowToTray({ persist: false });
      } else if (patch.hideDesktopPet === false || (patch.workMode === false && previousSettings.workMode && previousSettings.workModeRestorePet !== false)) {
        showPetWindowFromTray({ persist: false });
      }
    }
    sendAppearanceToWindows();
    refreshTrayMenu();
    const data = await getSettingsData();
    if (localeChanged) {
      setImmediate(() => applyUiLocaleChange("general"));
    }
    return { ok: true, data, localeChanged };
  });
}

module.exports = { registerPreferencesIpc };
