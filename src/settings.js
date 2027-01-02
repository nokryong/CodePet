function mountSettings(root = document, { embedded = false, providerRefreshTimeoutMs } = {}) {
  const api = window.settingsApi;
  const { effortLabel } = globalThis.chatModelLabels;
  const themeApi = globalThis.codepetTheme;
  const rootElement = embedded ? root.host : document.documentElement;
  const toastElement = root.querySelector("#toast");

  let state = null;
  let selectedFont = "";
  let selectedFontSize = 12;
  let themeDraft = themeApi ? { ...themeApi.DEFAULT_THEME_SETTINGS } : {};
  let generalDraft = themeApi ? { ...themeApi.DEFAULT_GENERAL_SETTINGS } : {
    uiLanguage: "system",
    closeToTray: true,
    autoUpdate: true,
    notifyOnComplete: true,
    sendKey: "enter",
    busyMessageMode: { codex: "steer", claude: "steer", agy: "steer" },
    defaultPermissionMode: "chat",
    defaultToolApproval: "manual",
    defaultWorkspaceMode: "local",
  };
  const busyMessageModeDraft = new Map();
  let saveDebounceTimer = null;
  let saveInFlight = null;
  let pendingSavePatch = null;
  let toastTimer = null;
  let instructionsSyncController = null;
  const THEME_PATCH_KEYS = new Set([
    "colorMode",
    "themePreset",
    "accentPreset",
    "accentColor",
    "uiFontSize",
    "codeFontSize",
    "reducedMotion",
    "fontFamily",
    "fontSize",
  ]);

  function $(selector) {
    return root.querySelector(selector);
  }

  function $$(selector) {
    return [...root.querySelectorAll(selector)];
  }

  function createElement(tagName, className, text) {
    const element = document.createElement(tagName);
    if (className) element.className = className;
    if (text !== undefined && text !== null) element.textContent = String(text);
    return element;
  }

  function createBoltIcon() {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", "m13 2-8 12h6l-1 8 9-13h-6l1-7Z");
    svg.appendChild(path);
    return svg;
  }

  function renderToolApproval() {
    const select = $("#default-tool-approval");
    if (!select) return;
    select.value = generalDraft.defaultToolApproval;
    select.title = globalThis.codepetToolApproval.description(uiText, select.value);
  }

  function hideError() {
    clearTimeout(toastTimer);
    toastElement.hidden = true;
    toastElement.textContent = "";
  }

  function showError(message) {
    clearTimeout(toastTimer);
    toastElement.textContent = String(message || uiText("오류가 발생했습니다."));
    toastElement.hidden = false;
    toastTimer = setTimeout(hideError, 4500);
  }

  function responseError(response, fallback) {
    return response?.error || fallback;
  }

  function setButtonBusy(button, busy, busyLabel = uiText("처리 중…")) {
    if (!button) return;
    if (busy) {
      button.dataset.label = button.textContent;
      button.dataset.wasDisabled = String(button.disabled);
      button.textContent = busyLabel;
      button.disabled = true;
      return;
    }
    if (button.dataset.label) {
      button.textContent = button.dataset.label;
      delete button.dataset.label;
    }
    button.disabled = button.dataset.wasDisabled === "true";
    delete button.dataset.wasDisabled;
  }

  function replaceOptions(select, options, selectedValue) {
    select.replaceChildren(...options);
    select.value = selectedValue || "";
  }

  function setSegmentedValue(selector, dataAttr, value) {
    for (const button of $$(selector)) {
      const active = button.dataset[dataAttr] === value;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-checked", String(active));
    }
  }

  const sharedCtx = {
    api,
    root,
    embedded,
    providerRefreshTimeoutMs,
    effortLabel,
    themeApi,
    rootElement,
    $,
    $$,
    createElement,
    createBoltIcon,
    replaceOptions,
    setSegmentedValue,
    hideError,
    showError,
    responseError,
    setButtonBusy,
    getState: () => state,
    setState: (next) => { state = next; },
    getSelectedFont: () => selectedFont,
    setSelectedFont: (next) => { selectedFont = next; },
    getSelectedFontSize: () => selectedFontSize,
    setSelectedFontSize: (next) => { selectedFontSize = next; },
    getThemeDraft: () => themeDraft,
    setThemeDraft: (next) => { themeDraft = next; },
    hasActiveSave: () => Boolean(saveInFlight || pendingSavePatch || saveDebounceTimer),
    hasPendingKey: (...args) => hasPendingKey(...args),
    queueSettingsSave: (...args) => queueSettingsSave(...args),
    getInstructionsSyncController: () => instructionsSyncController,
    syncLocalModelCharacterPreview: () => localModelsController.syncModelCharacterPreview(),
    renderArtworkPreview: () => agentsController.renderArtworkPreview(),
  };

  const themeController = globalThis.settingsTheme.createSettingsTheme(sharedCtx);
  const agentsController = globalThis.settingsAgents.createSettingsAgents(sharedCtx);
  const accountsUsageController = globalThis.settingsAccountsUsage.createSettingsAccountsUsage(sharedCtx);
  const localModelsController = globalThis.settingsLocalModels.createSettingsLocalModels(sharedCtx);
  const instructionsController = globalThis.settingsInstructions.createSettingsInstructions(sharedCtx);

  const resolveInstalledFontFamily = (value) => themeController.resolveInstalledFontFamily(value);
  const applyAppearance = (appearance, fontFamily) => themeController.applyAppearance(appearance, fontFamily);
  const currentThemePreviewPayload = () => themeController.currentThemePreviewPayload();
  const renderThemeControls = () => themeController.renderThemeControls();
  const renderFonts = () => themeController.renderFonts();
  const syncBubbleBgControl = () => themeController.syncBubbleBgControl();
  const syncBubbleTextControl = () => themeController.syncBubbleTextControl();
  const syncBubbleColorControls = () => themeController.syncBubbleColorControls();
  const renderMainAgentChoice = () => agentsController.renderMainAgentChoice();
  const renderAdditionalAgentChoices = () => agentsController.renderAdditionalAgentChoices();
  const renderChatDefaults = () => agentsController.renderChatDefaults();
  const renderArtworkPreview = () => agentsController.renderArtworkPreview();
  const syncProviderArtwork = (select, id) => agentsController.syncProviderArtwork(select, id);
  const fillChatModelChoices = (group, model, effort) => agentsController.fillChatModelChoices(group, model, effort);
  const syncTaskbarControls = (batch) => accountsUsageController.syncTaskbarControls(batch);
  const renderAccounts = () => accountsUsageController.renderAccounts();
  const renderUsage = () => accountsUsageController.renderUsage();
  const renderLocalModels = () => localModelsController.renderLocalModels();

  function renderMemorySearch() {
    const select = $("#memory-embedding-mode");
    if (!select) return;
    const config = state.memoryEmbeddings || { mode: "off" };
    select.value = config.mode;
    $("#memory-embedding-server").hidden = config.mode !== "server";
    $("#memory-embedding-url").value = config.url || "http://localhost:11434";
    $("#memory-embedding-model").value = config.model || "";
    $("#memory-embedding-remote").checked = config.remote === true;
  }

  function renderGeneral({ resetAppearance = false } = {}) {
    if (!state) return;
    if (resetAppearance) {
      selectedFont = resolveInstalledFontFamily(state.appearance.fontFamily);
      selectedFontSize = Number(state.appearance.fontSize) || 12;
      themeDraft = themeApi
        ? themeApi.normalizeThemeSettings(state.appearance)
        : { ...themeDraft, fontSize: selectedFontSize };
    }
    generalDraft = themeApi
      ? themeApi.normalizeGeneralSettings(state.general)
      : { ...generalDraft, ...(state.general || {}) };

    // General panel
    if ($("#ui-language")) $("#ui-language").value = generalDraft.uiLanguage || "system";
    syncAutoStartControl();
    $("#close-to-tray").checked = generalDraft.closeToTray !== false;
    $("#auto-update").checked = generalDraft.autoUpdate !== false;
    $("#notify-on-complete").checked = generalDraft.notifyOnComplete !== false;
    setSegmentedValue("[data-send-key]", "sendKey", generalDraft.sendKey);
    for (const select of $$("[data-busy-message-mode]")) {
      const providerId = select.dataset.busyMessageMode;
      select.value = busyMessageModeDraft.get(providerId) || generalDraft.busyMessageMode?.[providerId] || "steer";
    }
    $("#default-permission-mode").value = generalDraft.defaultPermissionMode;
    renderToolApproval();
    setSegmentedValue("[data-workspace-mode]", "workspaceMode", generalDraft.defaultWorkspaceMode);
    renderMainAgentChoice();
    renderAdditionalAgentChoices();

    // Pet panel
    replaceOptions(
      $("#pet"),
      state.pets.map((pet) => new Option(pet.label, pet.key)),
      state.petKey
    );
    $("#local-character").value = state.appearance.localCharacter || "codex";
    renderArtworkPreview();
    $("#bubble-mode").value = state.activityBubbleMode;
    if ($("#hide-desktop-pet")) $("#hide-desktop-pet").checked = Boolean(state.appearance.hideDesktopPet);
    $("#work-mode").checked = Boolean(state.appearance.workMode);
    syncBubbleColorControls();

    // Agents panel
    renderChatDefaults();
    agentsController.renderAgentPresets();
    $("#auto-delegate").checked = state.chatAutoDelegate?.enabled !== false;
    $("#auto-delegate-threshold").value = String(state.chatAutoDelegate?.threshold ?? 10);

    // Theme panel
    renderThemeControls();
    renderFonts();
  }

  function renderAll(options = {}) {
    renderLocalModels();
    renderGeneral(options);
    renderMemorySearch();
    renderAccounts();
    renderUsage();
  }

  function activateSection(button, { focus = false, scroll = true } = {}) {
    const sectionId = button.dataset.section;
    for (const navButton of $$(".nav-item")) {
      const active = navButton === button;
      navButton.classList.toggle("is-active", active);
      navButton.setAttribute("aria-selected", String(active));
      navButton.tabIndex = active ? 0 : -1;
    }
    for (const panel of $$(".panel")) {
      const active = (panel.dataset.panel || panel.id) === sectionId;
      panel.classList.toggle("is-active", active);
      panel.hidden = !active;
    }
    $("#section-label").textContent = button.dataset.label;
    if (embedded && sectionId === "usage" && state) renderUsage();
    if (sectionId === "agents" && !instructionsController.isLoaded()) void instructionsController.loadInstructions();
    if (focus) button.focus();
    if (scroll) $(".workspace").scrollTo({ top: 0, behavior: "smooth" });
  }

  function registerNavigation() {
    const buttons = $$(".nav-item");
    buttons.forEach((button, index) => {
      button.addEventListener("click", () => activateSection(button));
      button.addEventListener("keydown", (event) => {
        if (!["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft", "Home", "End"].includes(event.key)) {
          return;
        }
        event.preventDefault();
        let targetIndex = index;
        if (event.key === "ArrowDown" || event.key === "ArrowRight") {
          targetIndex = (index + 1) % buttons.length;
        } else if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
          targetIndex = (index - 1 + buttons.length) % buttons.length;
        } else if (event.key === "Home") {
          targetIndex = 0;
        } else if (event.key === "End") {
          targetIndex = buttons.length - 1;
        }
        activateSection(buttons[targetIndex], { focus: true });
      });
    });
    if (!embedded) api.onNavigate(navigate);
  }

  function navigate(section) {
    const buttons = $$(".nav-item");
    const chatPets = section === "chat-pets";
    const instructions = section === "instructions";
    const mapped = (chatPets || instructions) ? "agents" : section;
    const target = buttons.find((button) => button.dataset.section === mapped);
    if (target) activateSection(target, { scroll: !chatPets && !instructions });
    if (chatPets) {
      const heading = $("#chat-pets-title");
      heading?.focus({ preventScroll: true });
      heading?.scrollIntoView({ block: "start" });
    } else if (instructions) {
      $("#instructions-section")?.scrollIntoView({ block: "start" });
    }
  }

  function mergeSavePatch(target, patch) {
    const merged = { ...(target || {}) };
    for (const [key, value] of Object.entries(patch || {})) {
      if (key === "chatAgentDefaults" && value && typeof value === "object") {
        const nextDefaults = { ...(merged.chatAgentDefaults || {}) };
        for (const [providerId, fields] of Object.entries(value)) {
          nextDefaults[providerId] = { ...(nextDefaults[providerId] || {}), ...fields };
        }
        merged.chatAgentDefaults = nextDefaults;
      } else if (
        (key === "chatPetKeys" || key === "chatModelDefaults" || key === "busyMessageMode" || key === "chatAutoDelegate" || key === "chatAgentPresets")
        && value
        && typeof value === "object"
      ) {
        merged[key] = { ...(merged[key] || {}), ...value };
      } else {
        merged[key] = value;
      }
    }
    return merged;
  }

  function hasPendingKey(key, subKey, nestedKey) {
    if (!pendingSavePatch || !Object.hasOwn(pendingSavePatch, key)) return false;
    if (subKey === undefined) return true;
    const sub = pendingSavePatch[key];
    if (!sub || typeof sub !== "object" || !Object.hasOwn(sub, subKey)) return false;
    if (nestedKey === undefined) return true;
    const nested = sub[subKey];
    return Boolean(nested && typeof nested === "object" && Object.hasOwn(nested, nestedKey));
  }

  function syncAutoStartControl() {
    const input = $("#autostart");
    if (input) input.checked = Boolean(state.autoStart);
    const hint = $("#autostart-hint");
    if (hint) hint.textContent = state.autoStartBlocked
      ? uiText("Windows에서 자동 실행이 꺼져 있어요. 이 스위치를 켜면 다시 허용해요.")
      : uiText("로그인하면 CodePet을 자동으로 시작합니다");
  }

  function syncBatchControls(batch, { revert = false } = {}) {
    if (!state || !batch) return;
    if (Object.hasOwn(batch, "taskbarHideUnavailable") || Object.hasOwn(batch, "taskbarHideIcon")) {
      syncTaskbarControls(batch);
    }
    const committedGeneral = themeApi
      ? themeApi.normalizeGeneralSettings(state.general)
      : { ...generalDraft, ...(state.general || {}) };

    if (Object.hasOwn(batch, "uiLanguage") && !hasPendingKey("uiLanguage")) {
      generalDraft.uiLanguage = committedGeneral.uiLanguage;
      if ($("#ui-language")) $("#ui-language").value = committedGeneral.uiLanguage || "system";
    }
    if (Object.hasOwn(batch, "autoStart") && !hasPendingKey("autoStart")) {
      syncAutoStartControl();
    }
    if (Object.hasOwn(batch, "closeToTray") && !hasPendingKey("closeToTray")) {
      generalDraft.closeToTray = committedGeneral.closeToTray;
      if ($("#close-to-tray")) $("#close-to-tray").checked = committedGeneral.closeToTray !== false;
    }
    if (Object.hasOwn(batch, "autoUpdate") && !hasPendingKey("autoUpdate")) {
      generalDraft.autoUpdate = committedGeneral.autoUpdate;
      if ($("#auto-update")) $("#auto-update").checked = committedGeneral.autoUpdate !== false;
    }
    if (Object.hasOwn(batch, "notifyOnComplete") && !hasPendingKey("notifyOnComplete")) {
      generalDraft.notifyOnComplete = committedGeneral.notifyOnComplete;
      if ($("#notify-on-complete")) $("#notify-on-complete").checked = committedGeneral.notifyOnComplete !== false;
    }
    if (Object.hasOwn(batch, "sendKey") && !hasPendingKey("sendKey")) {
      generalDraft.sendKey = committedGeneral.sendKey;
      setSegmentedValue("[data-send-key]", "sendKey", generalDraft.sendKey);
    }
    if (Object.hasOwn(batch, "defaultPermissionMode") && !hasPendingKey("defaultPermissionMode")) {
      generalDraft.defaultPermissionMode = committedGeneral.defaultPermissionMode;
      if ($("#default-permission-mode")) $("#default-permission-mode").value = committedGeneral.defaultPermissionMode;
    }
    if (Object.hasOwn(batch, "defaultToolApproval") && !hasPendingKey("defaultToolApproval")) {
      generalDraft.defaultToolApproval = committedGeneral.defaultToolApproval;
      renderToolApproval();
    }
    if (Object.hasOwn(batch, "defaultWorkspaceMode") && !hasPendingKey("defaultWorkspaceMode")) {
      generalDraft.defaultWorkspaceMode = committedGeneral.defaultWorkspaceMode;
      setSegmentedValue("[data-workspace-mode]", "workspaceMode", generalDraft.defaultWorkspaceMode);
    }
    if (Object.hasOwn(batch, "busyMessageMode")) {
      generalDraft.busyMessageMode = { ...(generalDraft.busyMessageMode || {}), ...(committedGeneral.busyMessageMode || {}) };
      for (const [providerId, submittedMode] of Object.entries(batch.busyMessageMode || {})) {
        if (hasPendingKey("busyMessageMode", providerId)) continue;
        if (revert || busyMessageModeDraft.get(providerId) === submittedMode) {
          busyMessageModeDraft.delete(providerId);
        }
        const select = $$(`[data-busy-message-mode]`).find((item) => item.dataset.busyMessageMode === providerId);
        if (select) {
          select.value = busyMessageModeDraft.get(providerId) || committedGeneral.busyMessageMode?.[providerId] || "queue";
        }
      }
    }

    if (Object.hasOwn(batch, "petKey") && !hasPendingKey("petKey") && $("#pet")) {
      $("#pet").value = state.petKey;
    }
    if (Object.hasOwn(batch, "localCharacter") && !hasPendingKey("localCharacter") && $("#local-character")) {
      $("#local-character").value = state.appearance?.localCharacter || "codex";
      renderArtworkPreview();
    }
    if (Object.hasOwn(batch, "activityBubbleMode") && !hasPendingKey("activityBubbleMode") && $("#bubble-mode")) {
      $("#bubble-mode").value = state.activityBubbleMode;
    }
    if (Object.hasOwn(batch, "hideDesktopPet") && !hasPendingKey("hideDesktopPet") && $("#hide-desktop-pet")) {
      $("#hide-desktop-pet").checked = Boolean(state.appearance?.hideDesktopPet);
    }
    if (Object.hasOwn(batch, "workMode") && !hasPendingKey("workMode") && $("#work-mode")) {
      $("#work-mode").checked = Boolean(state.appearance?.workMode);
    }
    let bubbleColorChanged = false;
    if (Object.hasOwn(batch, "bubbleBgColor") && !hasPendingKey("bubbleBgColor")) {
      syncBubbleBgControl();
      bubbleColorChanged = true;
    }
    if (Object.hasOwn(batch, "bubbleTextColor") && !hasPendingKey("bubbleTextColor")) {
      syncBubbleTextControl();
      bubbleColorChanged = true;
    }
    if (bubbleColorChanged) {
      applyAppearance(currentThemePreviewPayload(), selectedFont);
    }

    if (Object.hasOwn(batch, "chatPetKeys")) {
      for (const providerId of Object.keys(batch.chatPetKeys || {})) {
        if (hasPendingKey("chatPetKeys", providerId)) continue;
        const select = $$(`[data-chat-pet-provider]`).find((item) => item.dataset.chatPetProvider === providerId);
        if (!select) continue;
        syncProviderArtwork(select, providerId);
      }
    }
    if (Object.hasOwn(batch, "chatAgentDefaults")) {
      for (const [providerId, fields] of Object.entries(batch.chatAgentDefaults || {})) {
        const group = $$(`[data-chat-provider]`).find((item) => item.dataset.chatProvider === providerId);
        if (!group) continue;
        for (const fieldName of Object.keys(fields || {})) {
          if (hasPendingKey("chatAgentDefaults", providerId, fieldName)) continue;
          const input = group.querySelector(`input[name="${fieldName}"]`);
          if (!input) continue;
          const committed = state.chatAgentDefaults?.[providerId]?.[fieldName] || "";
          if (fieldName === "hidden") {
            input.checked = input.defaultChecked = committed !== true;
            continue;
          }
          input.value = committed;
          input.defaultValue = committed;
        }
      }
    }
    if (Object.hasOwn(batch, "chatModelDefaults")) {
      for (const providerId of Object.keys(batch.chatModelDefaults || {})) {
        if (hasPendingKey("chatModelDefaults", providerId)) continue;
        const group = $$(`[data-chat-provider]`).find((item) => item.dataset.chatProvider === providerId);
        if (!group) continue;
        const modelSelect = group.querySelector('[name="model"]');
        const effortSelect = group.querySelector('[name="effort"]');
        const fastInput = group.querySelector('[name="fastMode"]');
        const savedDefaults = state.chatModelDefaults?.[providerId];
        const committedModel = savedDefaults?.model || "default";
        const committedEffort = savedDefaults?.effort || "default";
        modelSelect.dataset.savedValue = committedModel;
        effortSelect.dataset.savedValue = committedEffort;
        fillChatModelChoices(group, committedModel, committedEffort);
        if (fastInput) {
          fastInput.checked = savedDefaults?.fastMode === true;
          fastInput.defaultChecked = fastInput.checked;
        }
      }
    }
    if (Object.hasOwn(batch, "chatAgentPresets") && !revert) {
      agentsController.syncAgentPresetRows(Object.keys(batch.chatAgentPresets || {}).filter(id => !hasPendingKey("chatAgentPresets", id)));
    }
    if (Object.hasOwn(batch, "memoryEmbeddings") && !hasPendingKey("memoryEmbeddings")) renderMemorySearch();
    if ((Object.hasOwn(batch, "chatMainAgent") || Object.hasOwn(batch, "chatAgentPresets")) && !hasPendingKey("chatMainAgent")) renderMainAgentChoice();
    if ((Object.hasOwn(batch, "chatAdditionalAgents") || Object.hasOwn(batch, "chatAgentDefaults") || Object.hasOwn(batch, "chatAgentPresets"))
        && !hasPendingKey("chatAdditionalAgents")) renderAdditionalAgentChoices();
    if (Object.hasOwn(batch, "chatAutoDelegate") && !hasPendingKey("chatAutoDelegate")) {
      if ($("#auto-delegate")) $("#auto-delegate").checked = state.chatAutoDelegate?.enabled !== false;
      if ($("#auto-delegate-threshold")) $("#auto-delegate-threshold").value = String(state.chatAutoDelegate?.threshold ?? 10);
    }

    const batchHasTheme = Object.keys(batch).some((key) => THEME_PATCH_KEYS.has(key));
    const hasPendingTheme = [...THEME_PATCH_KEYS].some((key) => hasPendingKey(key));
    if (batchHasTheme && !hasPendingTheme) {
      selectedFont = resolveInstalledFontFamily(state.appearance?.fontFamily);
      selectedFontSize = Number(state.appearance?.fontSize) || 12;
      themeDraft = themeApi
        ? themeApi.normalizeThemeSettings(state.appearance)
        : { ...themeDraft, fontSize: selectedFontSize };
      renderThemeControls();
      renderFonts();
      applyAppearance(state.appearance, selectedFont);
    }
  }

  function queueSettingsSave(patch, { delayMs = 0 } = {}) {
    if (!state || !patch || typeof patch !== "object") return Promise.resolve();
    pendingSavePatch = mergeSavePatch(pendingSavePatch, patch);
    if (delayMs > 0) {
      clearTimeout(saveDebounceTimer);
      saveDebounceTimer = setTimeout(() => {
        saveDebounceTimer = null;
        void flushSettingsSave();
      }, delayMs);
      return Promise.resolve();
    }
    clearTimeout(saveDebounceTimer);
    saveDebounceTimer = null;
    return flushSettingsSave();
  }

  async function flushSettingsSave() {
    if (!state) return;
    if (saveInFlight) return saveInFlight;
    clearTimeout(saveDebounceTimer);
    saveDebounceTimer = null;
    saveInFlight = (async () => {
      while (pendingSavePatch) {
        const batch = pendingSavePatch;
        pendingSavePatch = null;
        try {
          const response = await api.save(batch);
          if (!response?.ok) throw new Error(responseError(response, uiText("설정을 저장하지 못했습니다.")));
          hideError();
          state = response.data;
          syncBatchControls(batch, { revert: false });
        } catch (error) {
          showError(error.message || String(error));
          syncBatchControls(batch, { revert: true });
        }
      }
    })();
    try {
      await saveInFlight;
    } finally {
      saveInFlight = null;
      if (pendingSavePatch && !saveDebounceTimer) void flushSettingsSave();
    }
  }

  function registerThemeControls() {
    themeController.registerThemeControls();
  }

  function registerGeneralControls() {
    $("#ui-language")?.addEventListener("change", () => {
      generalDraft.uiLanguage = $("#ui-language").value;
      void queueSettingsSave({ uiLanguage: $("#ui-language").value });
    });
    $("#autostart")?.addEventListener("change", () => {
      void queueSettingsSave({ autoStart: $("#autostart").checked });
    });
    $("#close-to-tray")?.addEventListener("change", () => {
      generalDraft.closeToTray = $("#close-to-tray").checked;
      void queueSettingsSave({ closeToTray: generalDraft.closeToTray });
    });
    $("#auto-update")?.addEventListener("change", () => {
      generalDraft.autoUpdate = $("#auto-update").checked;
      void queueSettingsSave({ autoUpdate: generalDraft.autoUpdate });
    });
    $("#notify-on-complete")?.addEventListener("change", () => {
      generalDraft.notifyOnComplete = $("#notify-on-complete").checked;
      void queueSettingsSave({ notifyOnComplete: generalDraft.notifyOnComplete });
    });
    $("#default-main-agent")?.addEventListener("change", () => {
      void queueSettingsSave({ chatMainAgent: $("#default-main-agent").value });
    });
    $("#default-tool-approval")?.addEventListener("change", async (event) => {
      const select = event.currentTarget;
      const mode = select.value;
      select.disabled = true;
      try {
        if (mode === "full" && !await globalThis.codepetDialog.confirm(
          uiText("전체 권한을 기본값으로 지정할까요?") + "\n" +
          uiText("쓰기 권한이 있는 스레드에서 앱 기본값을 따르는 CLI에 적용합니다.") + "\n" +
          globalThis.codepetToolApproval.description(uiText, mode), { confirmLabel: uiText("전체 권한") }
        )) return;
        generalDraft.defaultToolApproval = mode;
        void queueSettingsSave({ defaultToolApproval: mode });
      } finally {
        renderToolApproval();
        select.disabled = false;
      }
    });
    $("#default-permission-mode")?.addEventListener("change", () => {
      generalDraft.defaultPermissionMode = $("#default-permission-mode").value;
      void queueSettingsSave({ defaultPermissionMode: generalDraft.defaultPermissionMode });
    });

    for (const button of $$("[data-send-key]")) {
      button.addEventListener("click", () => {
        generalDraft.sendKey = button.dataset.sendKey;
        setSegmentedValue("[data-send-key]", "sendKey", generalDraft.sendKey);
        void queueSettingsSave({ sendKey: generalDraft.sendKey });
      });
    }

    for (const button of $$("[data-workspace-mode]")) {
      button.addEventListener("click", () => {
        generalDraft.defaultWorkspaceMode = button.dataset.workspaceMode;
        setSegmentedValue("[data-workspace-mode]", "workspaceMode", generalDraft.defaultWorkspaceMode);
        void queueSettingsSave({ defaultWorkspaceMode: generalDraft.defaultWorkspaceMode });
      });
    }

    $("#general-check-update")?.addEventListener("click", () => {
      $("#check-update")?.click();
    });

    $("#pet")?.addEventListener("change", () => {
      void queueSettingsSave({ petKey: $("#pet").value });
    });
    $("#local-character").addEventListener("change", () => {
      renderArtworkPreview();
      void queueSettingsSave({ localCharacter: $("#local-character").value });
    });
    $("#bubble-mode")?.addEventListener("change", () => {
      void queueSettingsSave({ activityBubbleMode: $("#bubble-mode").value });
    });
    $("#hide-desktop-pet")?.addEventListener("change", () => {
      void queueSettingsSave({ hideDesktopPet: $("#hide-desktop-pet").checked });
    });
    $("#work-mode")?.addEventListener("change", () => {
      void queueSettingsSave({ workMode: $("#work-mode").checked });
    });
    $("#memory-embedding-mode")?.addEventListener("change", event => {
      const mode = event.target.value;
      $("#memory-embedding-server").hidden = mode !== "server";
      if (mode !== "server") void queueSettingsSave({ memoryEmbeddings: { mode } });
    });
    $("#memory-embedding-url")?.addEventListener("input", () => {
      $("#memory-embedding-remote").checked = false;
    });
    $("#memory-embedding-remote")?.addEventListener("change", event => {
      if (!event.target.checked && state.memoryEmbeddings?.remote) {
        void queueSettingsSave({ memoryEmbeddings: { mode: "off" } });
      }
    });
    $("#memory-embedding-apply")?.addEventListener("click", () => {
      void queueSettingsSave({ memoryEmbeddings: {
        mode: "server", url: $("#memory-embedding-url").value.trim(),
        model: $("#memory-embedding-model").value.trim(), remote: $("#memory-embedding-remote").checked,
      } });
    });
    const saveAutoDelegate = () => {
      void queueSettingsSave({
        chatAutoDelegate: {
          enabled: $("#auto-delegate").checked,
          threshold: Number($("#auto-delegate-threshold").value) || 10,
        },
      });
    };
    $("#auto-delegate")?.addEventListener("change", saveAutoDelegate);
    $("#auto-delegate-threshold")?.addEventListener("change", saveAutoDelegate);

    for (const select of $$("[data-busy-message-mode]")) {
      select.addEventListener("change", () => {
        const providerId = select.dataset.busyMessageMode;
        busyMessageModeDraft.set(providerId, select.value);
        void queueSettingsSave({ busyMessageMode: { [providerId]: select.value } });
      });
    }
  }

  function registerTitlebarControls() {
    $("#btn-minimize").addEventListener("click", () => api.minimize());
    $("#btn-maximize").addEventListener("click", () => api.maximize());
    $("#btn-close").addEventListener("click", () => api.close());

    api.onMaximizedState((isMaximized) => {
      const btn = $("#btn-maximize");
      const maxIcon = btn.querySelector(".icon-maximize");
      const restoreIcon = btn.querySelector(".icon-restore");
      if (isMaximized) {
        if (maxIcon) maxIcon.style.display = "none";
        if (restoreIcon) restoreIcon.style.display = "block";
        btn.setAttribute("aria-label", uiText("이전 크기로 복원"));
      } else {
        if (maxIcon) maxIcon.style.display = "block";
        if (restoreIcon) restoreIcon.style.display = "none";
        btn.setAttribute("aria-label", uiText("최대화"));
      }
    });
  }

  async function initialize() {
    if (!embedded) registerTitlebarControls();
    themeController.registerColorPickerControls();
    registerNavigation();
    registerThemeControls();
    registerGeneralControls();
    themeController.registerFontControls();
    agentsController.registerCliDiagnosticsControls();
    accountsUsageController.registerProviderControls();
    localModelsController.registerLocalModelControls();
    themeController.registerAppearanceUpdates();
    globalThis.settingsUpdate.registerUpdateControls({ $, api, showError, responseError });
    globalThis.settingsMemorySync?.mountMemorySyncSettings?.($("#memory-sync-section"), {
      api: window.settingsApi?.memorySync || window.chatApi?.memorySync || null,
      showError,
    });
    instructionsSyncController = globalThis.settingsInstructionsSync?.mountInstructionsSyncSettings?.($("#instructions-sync-panel"), {
      api: window.settingsApi?.instructionsSync || null,
      hasDirtyInstructions: () => Boolean($("#instruction-list")?.querySelector(".instruction-card.is-dirty")),
      onRemoteApplied: (ids) => void instructionsController.reloadCleanInstructions(ids),
      showError,
    }) || null;
    globalThis.settingsRemoteAccess?.mountRemoteAccessSettings?.($("#remote-access-section"), {
      api: window.settingsApi?.remote || window.chatApi?.remote || null,
      showError,
    });

    $("#refresh-instructions").addEventListener("click", () => void instructionsController.loadInstructions());
    void themeController.loadFonts();
    agentsController.registerAgentPresetControls();
    $("#refresh-chat-models").addEventListener("click", () => void agentsController.loadChatModels(true));
    void agentsController.loadChatModels();
    try {
      const settingsResponse = await api.get();
      if (!settingsResponse?.ok) {
        throw new Error(responseError(settingsResponse, uiText("설정을 불러오지 못했습니다.")));
      }
      state = settingsResponse.data;
      localModelsController.syncPresetsDisabled();
      localModelsController.updateApiKeyHint(null);
      selectedFont = resolveInstalledFontFamily(state.appearance.fontFamily);
      selectedFontSize = Number(state.appearance.fontSize) || 12;
      renderAll({ resetAppearance: true });
      applyAppearance(state.appearance, selectedFont);
    } catch (error) {
      showError(error.message || String(error));
    }
  }

  initialize();
  return { navigate };
}

if (document.querySelector(".app-shell")) mountSettings();
