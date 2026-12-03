function mountSettings(root = document, { embedded = false } = {}) {
  const api = window.settingsApi;
  const { effortLabel } = globalThis.chatModelLabels;
  const themeApi = globalThis.codepetTheme;
  const rootElement = embedded ? root.host : document.documentElement;
  const toastElement = root.querySelector("#toast");
  const fontSelect = root.querySelector("#font");
  const fontSearch = root.querySelector("#font-search");
  const fontSizeInput = root.querySelector("#font-size");
  const fontSizeValue = root.querySelector("#font-size-value");

  let state = null;
  let installedFonts = [];
  let fontsReady = false;
  let fontsFailed = false;
  let lastFontRender = null;
  let fontSearchTimer = null;
  let fontPreviewFrame = null;
  let fontListVisible = false;
  const previewedFontOptions = new Set();
  let selectedFont = "";
  let selectedFontSize = 12;
  let themeDraft = themeApi ? { ...themeApi.DEFAULT_THEME_SETTINGS } : {};
  let generalDraft = themeApi ? { ...themeApi.DEFAULT_GENERAL_SETTINGS } : {
    uiLanguage: "system",
    closeToTray: true,
    autoUpdate: true,
    notifyOnComplete: true,
    sendKey: "enter",
    busyMessageMode: { codex: "queue", claude: "queue", agy: "queue" },
    defaultPermissionMode: "chat",
    defaultWorkspaceMode: "local",
  };
  const busyMessageModeDraft = new Map();
  let themeAutoSaveTimer = null;
  let toastTimer = null;
  let instructionsLoaded = false;
  const chatModelCatalog = new Map();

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

  function quoteFontFamily(fontFamily) {
    if (!fontFamily) return null;
    const escaped = String(fontFamily)
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"');
    return `"${escaped}"`;
  }

  function createFontOption(label, value) {
    return new Option(label, value);
  }

  function scheduleFontPreviews() {
    if (!fontListVisible || fontPreviewFrame !== null) return;
    fontPreviewFrame = requestAnimationFrame(() => {
      fontPreviewFrame = null;
      if (!fontListVisible || !fontSelect.options.length) return;
      // Fixed-height native options retain keyboard navigation and scroll position.
      const rowHeight = fontSelect.options[0].getBoundingClientRect().height + 1;
      if (rowHeight <= 1) return;
      const first = Math.max(0, Math.floor(fontSelect.scrollTop / rowHeight) - 1);
      const end = Math.min(fontSelect.options.length, first + Math.ceil(fontSelect.clientHeight / rowHeight) + 3);
      const visible = new Set();
      for (let index = first; index < end; index++) {
        const option = fontSelect.options[index];
        if (option.value && !option.disabled) visible.add(option);
      }
      for (const option of previewedFontOptions) {
        if (visible.has(option)) continue;
        option.style.removeProperty("font-family");
        previewedFontOptions.delete(option);
      }
      for (const option of visible) {
        if (previewedFontOptions.has(option)) continue;
        option.style.fontFamily = quoteFontFamily(option.value);
        previewedFontOptions.add(option);
      }
    });
  }

  function syncThemeAttributes(target, resolved) {
    if (!target || !resolved) return;
    const { resolvedMode, theme } = resolved;
    target.dataset.colorMode = resolvedMode;
    target.dataset.themePreset = theme.themePreset;
    target.dataset.reducedMotion = theme.reducedMotion;
  }

  function applyAppearance(appearance, fontFamily = appearance?.fontFamily || "") {
    const merged = { ...(appearance || {}), fontFamily };
    if (themeApi?.applyThemeToDocument) {
      const resolved = themeApi.applyThemeToDocument(document.documentElement, merged);
      if (embedded && rootElement !== document.documentElement) {
        syncThemeAttributes(rootElement, resolved);
        const quoted = quoteFontFamily(fontFamily);
        if (quoted) {
          rootElement.style.setProperty("--user-font", quoted);
          rootElement.style.setProperty("--font-display", quoted);
        } else {
          rootElement.style.removeProperty("--user-font");
          rootElement.style.removeProperty("--font-display");
        }
      }
    } else {
      const quotedFont = quoteFontFamily(fontFamily);
      if (quotedFont) {
        rootElement.style.setProperty("--user-font", quotedFont);
        rootElement.style.setProperty("--font-display", quotedFont);
      } else {
        rootElement.style.removeProperty("--user-font");
        rootElement.style.removeProperty("--font-display");
      }
    }

    const fontSize = Number(merged.fontSize);
    if (Number.isFinite(fontSize)) {
      rootElement.style.setProperty("--preview-font-size", `${fontSize}px`);
    } else {
      rootElement.style.removeProperty("--preview-font-size");
    }

    if (merged.bubbleBgColor) {
      rootElement.style.setProperty("--bubble-bg", merged.bubbleBgColor);
    } else {
      rootElement.style.removeProperty("--bubble-bg");
    }
    if (merged.bubbleTextColor) {
      rootElement.style.setProperty("--bubble-ink", merged.bubbleTextColor);
      const textHex = String(merged.bubbleTextColor).trim();
      if (textHex.startsWith("#") && textHex.length === 7) {
        rootElement.style.setProperty("--bubble-muted", textHex + "a6");
      } else {
        rootElement.style.setProperty("--bubble-muted", textHex);
      }
    } else {
      rootElement.style.removeProperty("--bubble-ink");
      rootElement.style.removeProperty("--bubble-muted");
    }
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

  function resolveInstalledFontFamily(fontFamily) {
    const requested = String(fontFamily || "").trim();
    if (!requested) return "";
    // Keep the saved choice while discovery is pending or unavailable.
    if (!fontsReady || installedFonts.length === 0) return requested;
    const exact = installedFonts.find(
      (font) => font.toLocaleLowerCase("en") === requested.toLocaleLowerCase("en")
    );
    if (exact) return exact;

    // 이전 버전은 Arial Bold처럼 개별 face 이름을 저장했습니다. 현재 목록은 CSS가 실제로
    // 인식하는 family 이름만 제공하므로, 남아 있는 style 꼬리표를 한 번 걷어내 이관합니다.
    const family = requested.replace(
      /\s+(?:Regular|Roman|Book|Medium|SemiBold|DemiBold|Bold|Light|Thin|Black|Italic)$/i,
      ""
    );
    return installedFonts.find(
      (font) => font.toLocaleLowerCase("en") === family.toLocaleLowerCase("en")
    ) || "";
  }

  function currentThemePreviewPayload() {
    return {
      ...(state?.appearance || {}),
      ...themeDraft,
      fontFamily: selectedFont || "",
      fontSize: selectedFontSize,
    };
  }

  function updateFontPreview() {
    $("#font-preview-name").textContent = selectedFont || uiText("시스템 기본");
    fontSizeInput.value = String(selectedFontSize);
    fontSizeValue.value = `${selectedFontSize}px`;
    applyAppearance(currentThemePreviewPayload(), selectedFont);
  }

  function renderFonts() {
    const query = fontSearch.value.trim().toLocaleLowerCase("ko");
    if (lastFontRender?.fonts === installedFonts && lastFontRender.query === query
      && lastFontRender.selected === selectedFont && lastFontRender.ready === fontsReady
      && lastFontRender.failed === fontsFailed) {
      updateFontPreview();
      return;
    }
    lastFontRender = { fonts: installedFonts, query, selected: selectedFont, ready: fontsReady, failed: fontsFailed };
    const filteredFonts = query
      ? installedFonts.filter((font) => font.toLocaleLowerCase("ko").includes(query))
      : installedFonts;
    const options = [createFontOption(uiText("시스템 기본"), "")];

    if (selectedFont && !filteredFonts.includes(selectedFont)) {
      options.push(createFontOption(uiText`${selectedFont} · 현재`, selectedFont));
    }
    options.push(...filteredFonts.map((font) => createFontOption(font, font)));
    if (fontsReady && query && filteredFonts.length === 0) {
      const empty = new Option(uiText("검색 결과 없음"), "__empty__");
      empty.disabled = true;
      options.push(empty);
    }

    replaceOptions(fontSelect, options, selectedFont);
    previewedFontOptions.clear();
    fontSelect.setAttribute("aria-busy", String(!fontsReady && !fontsFailed));
    $("#font-count").textContent = !fontsReady ? (fontsFailed ? uiText("조회 실패") : uiText("불러오는 중")) : query
      ? uiText`${filteredFonts.length} / ${installedFonts.length}개`
      : uiText`${installedFonts.length}개`;
    updateFontPreview();
    scheduleFontPreviews();
  }

  async function loadFonts() {
    try {
      const response = await api.fonts();
      if (!response?.ok || !Array.isArray(response.data)) throw new Error("fonts unavailable");
      installedFonts = response.data;
      fontsReady = true;
      selectedFont = resolveInstalledFontFamily(selectedFont);
    } catch {
      fontsFailed = true;
    }
    if (state) renderFonts();
  }

  function renderThemeControls() {
    setSegmentedValue("[data-color-mode-choice]", "colorModeChoice", themeDraft.colorMode);
    const presetSelect = $("#theme-preset");
    presetSelect.value = themeDraft.themePreset;

    const preset = themeApi?.getThemePreset?.(themeDraft.themePreset);
    const resolvedMode = themeApi?.resolveColorMode?.(themeDraft.colorMode, themeApi.detectSystemDark()) || "light";
    const activePalette = preset?.[resolvedMode] || {};
    const swatch = $("#theme-preset-swatch");
    if (swatch && preset) swatch.style.background = activePalette.accent || preset.swatch;

    const accentPresetSelect = $("#accent-preset");
    accentPresetSelect.value = themeDraft.accentPreset;
    const accentEntry = themeApi?.getAccentPreset?.(themeDraft.accentPreset);
    const effectiveAccent = themeDraft.accentPreset === "custom"
      ? (themeDraft.accentColor || activePalette.accent || "#171717")
      : themeDraft.accentPreset === "default"
        ? (activePalette.accent || "#171717")
        : (resolvedMode === "dark" ? accentEntry?.dark : accentEntry?.light) || "#171717";
    $("#accent-color-picker").value = effectiveAccent;
    $("#accent-color").value = themeDraft.accentPreset === "custom"
      ? (themeDraft.accentColor || "")
      : (themeDraft.accentPreset === "default" ? "" : effectiveAccent);

    $("#ui-font-size").value = String(themeDraft.uiFontSize);
    fontSizeInput.value = String(selectedFontSize);
    fontSizeValue.value = `${selectedFontSize}px`;
    $("#code-font-size").value = String(themeDraft.codeFontSize);
    $("#code-font-size-value").value = `${themeDraft.codeFontSize}px`;
    setSegmentedValue("[data-reduced-motion]", "reducedMotion", themeDraft.reducedMotion);
  }

  function scheduleThemeAutoSave(delayMs = 180) {
    if (!state) return;
    clearTimeout(themeAutoSaveTimer);
    themeAutoSaveTimer = setTimeout(() => {
      void saveThemeOnly();
    }, delayMs);
  }

  async function saveThemeOnly() {
    if (!state) return;
    try {
      const response = await api.save({
        ...themeDraft,
        fontFamily: selectedFont || null,
        fontSize: selectedFontSize,
      });
      if (!response?.ok) throw new Error(responseError(response, uiText("테마를 저장하지 못했습니다.")));
      hideError();
      state = response.data;
    } catch (error) {
      showError(error.message || String(error));
    }
  }

  function updateThemeDraft(patch, { autoSave = true, delayMs = 180 } = {}) {
    themeDraft = { ...themeDraft, ...patch };
    if (Object.hasOwn(patch, "fontSize")) {
      selectedFontSize = Number(patch.fontSize) || 12;
    }
    renderThemeControls();
    applyAppearance(currentThemePreviewPayload(), selectedFont);
    if (autoSave) scheduleThemeAutoSave(delayMs);
  }

  function fillChatModelChoices(group, model, effort) {
    const provider = chatModelCatalog.get(group.dataset.chatProvider);
    const models = provider?.modelOptions || [];
    const modelSelect = group.querySelector('[name="model"]');
    const effortSelect = group.querySelector('[name="effort"]');
    const modelOptions = [
      new Option(uiText("CLI 설정 따름"), "default"),
      ...models.map(({ id, label }) => new Option(label || id, id)),
    ];
    const selectedModel = models.find(({ id }) => id === model);
    if (!selectedModel && model !== "default") {
      const missing = new Option(uiText`${model} (저장됨 · 목록에 없음)`, model);
      missing.disabled = true;
      modelOptions.push(missing);
    }
    replaceOptions(modelSelect, modelOptions, model);
    modelSelect.disabled = !models.length && model === "default";
    modelSelect.title = models.length ? "" : provider?.reason || uiText("모델 목록을 새로고침해 주세요.");

    const efforts = selectedModel?.efforts || [];
    const effortOptions = [new Option(uiText("CLI 설정 따름"), "default"), ...efforts.map((id) => new Option(effortLabel(id), id))];
    if (effort !== "default" && !efforts.includes(effort)) {
      const missing = new Option(uiText`${effortLabel(effort)} (저장됨 · 지원 확인 불가)`, effort);
      missing.disabled = true;
      effortOptions.push(missing);
    }
    replaceOptions(effortSelect, effortOptions, effort);
    effortSelect.disabled = !selectedModel || (!efforts.length && effort === "default");
    effortSelect.title = efforts.length ? "" : uiText("선택한 모델에 별도로 제공되는 추론 단계가 없습니다.");
    const fast = group.querySelector('[name="fastMode"]');
    if (fast) {
      fast.disabled = !provider?.fastModels?.includes(model);
      const label = fast.closest(".agent-fast-toggle");
      const title = fast.disabled ? uiText("고속 모드를 지원하는 모델을 선택하세요.") : uiText("고속 모드 · 사용량·요금이 더 높을 수 있습니다.");
      fast.title = title;
      if (label) label.title = title;
    }
  }

  async function loadChatModels(force = false) {
    const button = $("#refresh-chat-models");
    const status = $("#chat-models-status");
    setButtonBusy(button, true, uiText("조회 중…"));
    status.hidden = false;
    status.textContent = uiText("설치된 CLI에서 모델 목록을 확인하고 있습니다.");
    try {
      const response = await api.chatModels(force);
      if (!response?.ok) throw new Error(responseError(response, uiText("모델 목록을 불러오지 못했습니다.")));
      chatModelCatalog.clear();
      for (const provider of response.data) chatModelCatalog.set(provider.id, provider);
      for (const group of root.querySelectorAll("[data-chat-provider]")) {
        fillChatModelChoices(group, group.querySelector('[name="model"]').value, group.querySelector('[name="effort"]').value);
      }
      status.hidden = [...chatModelCatalog.values()].some((provider) => provider.available);
      if (!status.hidden) status.textContent = uiText("사용 가능한 모델 목록이 없습니다. CLI 설치와 로그인을 확인해 주세요.");
    } catch {
      status.textContent = uiText("모델 목록을 불러오지 못했습니다. 다시 새로고침해 주세요.");
    } finally {
      setButtonBusy(button, false);
    }
  }

  function renderChatDefaults() {
    const groups = (state.chatPetProviders || []).map(({ id, name }) => {
      const row = createElement("div", "agent-defaults-row");
      row.dataset.chatProvider = id;

      const cliCell = createElement("div", "agent-defaults-cli");
      const cliName = createElement("span", "agent-defaults-cli-name", name);
      cliName.title = name;
      cliCell.append(
        createElement("span", "agent-defaults-cli-badge", name.slice(0, 1)),
        cliName
      );

      const identity = state.chatAgentDefaults?.[id] || {};
      const identityPair = createElement("div", "agent-defaults-pair");
      const nameInput = createElement("input");
      nameInput.type = "text";
      nameInput.name = "name";
      nameInput.maxLength = 40;
      nameInput.placeholder = name;
      nameInput.title = uiText`${name} 표시 이름`;
      nameInput.setAttribute("aria-label", uiText`${name} 표시 이름`);
      nameInput.defaultValue = identity.name || "";

      const mentionInput = createElement("input");
      mentionInput.type = "text";
      mentionInput.name = "mention";
      mentionInput.maxLength = 41;
      mentionInput.spellcheck = false;
      mentionInput.placeholder = `@${id}`;
      mentionInput.title = uiText`${name} 호출명 (@)`;
      mentionInput.setAttribute("aria-label", uiText`${name} 호출명`);
      mentionInput.defaultValue = identity.mention || "";
      identityPair.append(nameInput, mentionInput);

      const petCell = createElement("div", "agent-defaults-pet-cell");
      const petSelect = createElement("select");
      petSelect.dataset.chatPetProvider = id;
      petSelect.setAttribute("aria-label", uiText`${name} 채팅 펫`);
      const options = [new Option(uiText("기본 프로필"), ""), ...state.pets.map(({ key, label }) => new Option(label, key))];
      const saved = state.chatPetKeys?.[id];
      const selected = state.pets.some((pet) => pet.key === saved) ? saved : "";
      replaceOptions(petSelect, options, selected);
      petSelect.dataset.savedValue = selected;
      petCell.append(petSelect);

      const modelPair = createElement("div", "agent-defaults-model-pair");
      const modelSelect = createElement("select");
      modelSelect.name = "model";
      modelSelect.setAttribute("aria-label", uiText`${name} 기본 모델`);
      const effortSelect = createElement("select");
      effortSelect.name = "effort";
      effortSelect.setAttribute("aria-label", uiText`${name} 기본 추론`);
      const savedDefaults = state.chatModelDefaults?.[id];
      modelSelect.dataset.savedValue = savedDefaults?.model || "default";
      effortSelect.dataset.savedValue = savedDefaults?.effort || "default";
      modelPair.append(modelSelect, effortSelect);

      const fastCell = createElement("div", "agent-fast-cell");
      let fastInput = null;
      if (id === "codex" || id === "claude") {
        const fastLabel = createElement("label", "agent-fast-toggle");
        fastLabel.title = uiText`${name} 고속 모드`;
        fastInput = createElement("input");
        fastInput.type = "checkbox";
        fastInput.name = "fastMode";
        fastInput.setAttribute("aria-label", uiText`${name} 고속 모드`);
        fastInput.defaultChecked = savedDefaults?.fastMode === true;
        fastLabel.append(fastInput, createBoltIcon());
        fastCell.append(fastLabel);
      } else {
        fastCell.append(createElement("span", "agent-fast-na", "—"));
      }

      row.append(cliCell, identityPair, petCell, modelPair, fastCell);
      fillChatModelChoices(row, modelSelect.dataset.savedValue, effortSelect.dataset.savedValue);
      modelSelect.addEventListener("change", () => {
        const model = modelSelect.value;
        const option = chatModelCatalog.get(id)?.modelOptions?.find((entry) => entry.id === model);
        const effort = option?.efforts?.includes(effortSelect.value) ? effortSelect.value : "default";
        fillChatModelChoices(row, model, effort);
        if (fastInput?.disabled) fastInput.checked = false;
      });
      return row;
    });
    $("#chat-pets").replaceChildren(...groups);
  }

  function renderArtworkPreview() {
    const artwork = globalThis.codepetChatArtwork;
    const pack = $("#emoticon-pack").value;
    const example = uiText("검토완료.png");
    const previews = ["gpt", "claude", "gemini"].map(folder => {
      const image = document.createElement("img");
      image.alt = "";
      image.src = artwork.emoticonUrl(folder, example, pack);
      return image;
    });
    $("#emoticon-pack-preview").replaceChildren(...previews);
    const character = artwork.localCharacter($("#local-character").value);
    const avatar = artwork.avatarArtwork(character, pack);
    const preview = $("#local-character-preview");
    preview.src = avatar.src;
    preview.style.objectViewBox = avatar.crop;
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
    $("#autostart").checked = Boolean(state.autoStart);
    $("#close-to-tray").checked = generalDraft.closeToTray !== false;
    $("#auto-update").checked = generalDraft.autoUpdate !== false;
    $("#notify-on-complete").checked = generalDraft.notifyOnComplete !== false;
    setSegmentedValue("[data-send-key]", "sendKey", generalDraft.sendKey);
    for (const select of $$("[data-busy-message-mode]")) {
      const providerId = select.dataset.busyMessageMode;
      select.value = busyMessageModeDraft.get(providerId) || generalDraft.busyMessageMode?.[providerId] || "queue";
    }
    $("#default-permission-mode").value = generalDraft.defaultPermissionMode;
    setSegmentedValue("[data-workspace-mode]", "workspaceMode", generalDraft.defaultWorkspaceMode);

    // Pet panel
    replaceOptions(
      $("#pet"),
      state.pets.map((pet) => new Option(pet.label, pet.key)),
      state.petKey
    );
    $("#live-character").value = state.appearance.liveCharacter || "new";
    $("#emoticon-pack").value = state.appearance.emoticonPack || "new";
    $("#local-character").value = state.appearance.localCharacter || "codex";
    renderArtworkPreview();
    $("#bubble-mode").value = state.activityBubbleMode;
    $("#work-mode").checked = Boolean(state.appearance.workMode);

    const bgVal = state.appearance.bubbleBgColor || "";
    $("#bubble-bg-color").value = bgVal;
    if (/^#[0-9a-fA-F]{6}$/.test(bgVal) || /^#[0-9a-fA-F]{3}$/.test(bgVal) || /^#[0-9a-fA-F]{8}$/.test(bgVal)) {
      $("#bubble-bg-picker").value = bgVal.slice(0, 7);
    } else {
      $("#bubble-bg-picker").value = "#ffffff";
    }

    const textVal = state.appearance.bubbleTextColor || "";
    $("#bubble-text-color").value = textVal;
    if (/^#[0-9a-fA-F]{6}$/.test(textVal) || /^#[0-9a-fA-F]{3}$/.test(textVal)) {
      $("#bubble-text-picker").value = textVal.slice(0, 7);
    } else {
      $("#bubble-text-picker").value = "#09090b";
    }

    // Agents panel
    renderChatDefaults();
    $("#auto-delegate").checked = state.chatAutoDelegate?.enabled !== false;
    $("#auto-delegate-threshold").value = String(state.chatAutoDelegate?.threshold ?? 10);

    // Theme panel
    renderThemeControls();
    renderFonts();
  }

  function accountInitial(account, provider) {
    const source = account.email || account.label || provider.label || "C";
    return source.trim().slice(0, 1).toLocaleUpperCase("ko") || "C";
  }

  function createEmptyState(title) {
    const empty = createElement("div", "empty-state");
    empty.appendChild(createElement("strong", "", title));
    return empty;
  }

  function createProviderGroup(provider) {
    const group = createElement("section", "provider-group");
    const heading = createElement("header", "provider-heading");
    const title = createElement("div", "provider-title");
    title.append(
      createElement("span", "provider-mark", provider.label.slice(0, 1)),
      createElement("h2", "", provider.label)
    );

    const addButton = createElement("button", "button", uiText("계정 추가"));
    addButton.type = "button";
    addButton.addEventListener("click", () =>
      runAccountAction({ provider: provider.id, action: "login" }, addButton)
    );
    heading.append(title, addButton);
    group.appendChild(heading);

    const list = createElement("div", "stack-list");
    if (!provider.accounts?.length) {
      list.appendChild(createEmptyState(uiText("저장된 계정 없음")));
    }

    for (const account of provider.accounts || []) {
      const row = createElement("article", "list-row");
      const identity = createElement("div", "list-identity");
      identity.appendChild(
        createElement("span", "account-avatar", accountInitial(account, provider))
      );

      const copy = createElement("div", "list-copy");
      const titleRow = createElement("span");
      titleRow.appendChild(createElement("strong", "", account.email || account.label));
      if (account.active) titleRow.appendChild(createElement("span", "active-chip", uiText("현재")));
      copy.appendChild(titleRow);
      if (account.plan) copy.appendChild(createElement("small", "", account.plan));
      identity.appendChild(copy);

      const actions = createElement("div", "list-actions");
      const switchButton = createElement("button", "button", account.active ? uiText("사용 중") : uiText("전환"));
      switchButton.type = "button";
      switchButton.disabled = account.active;
      switchButton.addEventListener("click", () =>
        runAccountAction(
          { provider: provider.id, action: "switch", profileKey: account.key },
          switchButton
        )
      );
      actions.appendChild(switchButton);

      const deleteButton = createElement("button", "button danger-button", uiText("삭제"));
      deleteButton.type = "button";
      deleteButton.disabled = account.active;
      deleteButton.addEventListener("click", () => {
        const accountLabel = account.email || account.label || provider.label;
        if (!window.confirm(uiText`"${accountLabel}" 저장 계정을 삭제할까요?`)) return;
        runAccountAction(
          { provider: provider.id, action: "delete", profileKey: account.key },
          deleteButton
        );
      });
      actions.appendChild(deleteButton);
      row.append(identity, actions);
      list.appendChild(row);
    }
    group.appendChild(list);
    return group;
  }

  function renderAccounts() {
    const container = $("#provider-groups");
    container.replaceChildren();
    for (const provider of state?.providers || []) {
      container.appendChild(createProviderGroup(provider));
    }
  }

  function clampPercent(value) {
    return Math.min(100, Math.max(0, Number(value) || 0));
  }

  function resetLabel(value) {
    if (!value) return "—";
    const date = new Date(value);
    if (Number.isNaN(date.getTime()) || !/^\d{4}-\d{2}-\d{2}T/.test(String(value))) {
      return String(value);
    }
    return uiText`${new Intl.DateTimeFormat(globalThis.codepetI18n.locale, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(date)} 초기화`;
  }

  function createUsageGauge(gauge) {
    const used = clampPercent(gauge.usedPercent);
    const remaining = Math.round(100 - used);
    const container = createElement("div", "usage-gauge");
    const row = createElement("div", "usage-row");
    row.append(
      createElement("span", "", gauge.label),
      createElement("strong", "", uiText`${remaining}% 남음`)
    );
    const track = createElement("div", "usage-track");
    const fill = createElement("i", used >= 90 ? "is-danger" : used >= 70 ? "is-warn" : "");
    fill.style.width = `${remaining}%`;
    track.appendChild(fill);
    container.append(row, track, createElement("small", "", resetLabel(gauge.resetText)));
    return container;
  }

  function renderUsage() {
    if (embedded && $("#usage").hidden) return;
    const container = $("#usage-cards");
    container.replaceChildren();
    for (const item of state?.usage || []) {
      const card = createElement("article", "usage-card");
      const heading = createElement("header", "usage-card-heading");
      heading.append(
        createElement("span", "provider-mark", item.label.slice(0, 1)),
        createElement("h2", "", item.label)
      );
      card.appendChild(heading);

      if (item.error) {
        card.appendChild(createElement("p", "usage-error", item.error));
      } else if (!item.gauges?.length) {
        card.appendChild(createElement("p", "usage-error", uiText("한도 정보 없음")));
      } else {
        for (const gauge of item.gauges) card.appendChild(createUsageGauge(gauge));
      }
      container.appendChild(card);
    }
  }

  const localServer = $("#local-model-server");
  const localEditor = $("#local-model-form");
  const localChoices = $("#local-model-choices");
  const localAddSelected = $("#local-model-add-selected");
  const localStatus = $("#local-model-status");
  let localCatalog = null;
  let localLookup = 0;
  let savingLocalModels = false;

  function updateLocalSelection() {
    const count = localChoices.querySelectorAll("input:checked:not(:disabled)").length;
    localAddSelected.disabled = !count || savingLocalModels;
    localAddSelected.textContent = count ? uiText`선택한 모델 ${count}개 추가` : uiText("선택한 모델 추가");
  }

  function renderLocalChoices() {
    const editing = localEditor.dataset.key;
    $("#local-model-results").hidden = !localCatalog?.models.length;
    localAddSelected.hidden = Boolean(editing);
    $("#local-model-results legend").textContent = editing ? uiText("사용할 모델") : uiText("등록할 모델");
    const selected = new Set([...localChoices.querySelectorAll("input:checked:not(:disabled)")].map(input => input.value));
    localChoices.replaceChildren();
    if (!localCatalog) return;
    const registered = new Set((state.localModels || [])
      .filter(profile => profile.baseUrl === localCatalog.baseUrl && profile.key !== editing)
      .map(profile => profile.model));
    const rows = document.createDocumentFragment();
    for (const model of localCatalog.models) {
      const row = document.createElement("label");
      const input = document.createElement("input");
      input.type = editing ? "radio" : "checkbox";
      input.name = "server-model";
      input.value = model;
      input.disabled = registered.has(model);
      input.checked = !input.disabled && (editing ? localEditor.elements.model.value === model : selected.has(model));
      row.append(input, createElement("span", "", model));
      if (input.disabled) row.append(createElement("small", "", uiText("등록됨")));
      rows.append(row);
    }
    localChoices.append(rows);
    updateLocalSelection();
  }

  function clearLocalLookup() {
    localLookup++;
    localCatalog = null;
    renderLocalChoices();
    const button = localServer.querySelector("button");
    button.disabled = false;
    button.textContent = uiText("연결 확인");
  }

  function editLocalModel(profile) {
    localEditor.reset();
    localEditor.dataset.key = profile?.key || "";
    if (profile) {
      localServer.elements.baseUrl.value = profile.baseUrl;
      localEditor.elements.model.value = profile.model;
      localEditor.elements.label.value = profile.label;
    }
    $("#local-model-manual").open = Boolean(profile);
    $("#local-model-manual summary").textContent = profile ? uiText`${profile.label} 수정` : uiText("모델 ID 직접 입력");
    localEditor.querySelector("[type=submit]").textContent = profile ? uiText("변경 저장") : uiText("모델 추가");
    $("#local-model-cancel").hidden = !profile;
    clearLocalLookup();
    localServer.elements.baseUrl.focus();
  }

  async function checkLocalServer(event) {
    event.preventDefault();
    if (!state || !localServer.reportValidity()) return;
    clearLocalLookup();
    const request = localLookup;
    const button = localServer.querySelector("button");
    button.disabled = true;
    button.textContent = uiText("확인 중…");
    localStatus.textContent = "";
    try {
      const result = await api.localModel({ action: "list", baseUrl: localServer.elements.baseUrl.value });
      if (request !== localLookup) return;
      if (!result?.ok) throw new Error(result?.error || uiText("모델 목록을 불러오지 못했습니다."));
      localCatalog = result;
      renderLocalChoices();
      localStatus.textContent = result.models.length
        ? uiText`서버에 연결됐어요. 모델 ${result.models.length}개를 찾았습니다.`
        : uiText("서버에 연결됐어요. 모델 목록이 비어 있습니다.");
    } catch (error) {
      if (request === localLookup) localStatus.textContent = error.message;
    } finally {
      if (request === localLookup) {
        button.disabled = false;
        button.textContent = uiText("연결 확인");
      }
    }
  }

  async function changeLocalModel(input, button) {
    if (!state || savingLocalModels) return;
    savingLocalModels = true;
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    try {
      const response = await api.localModel(input);
      if (!response?.ok) throw new Error(response?.error || uiText("로컬 모델 설정을 저장하지 못했습니다."));
      state.localModels = response.localModels;
      if (input.action === "update" || input.action === "add" || (input.action === "remove" && input.key === localEditor.dataset.key)) {
        editLocalModel(null);
      }
      renderLocalModels();
      if (input.action === "remove") localStatus.textContent = uiText("등록을 해제했습니다.");
      else if (input.action === "update") localStatus.textContent = uiText("변경을 저장했어요. 기존 방에서 대화를 이어갈 수 있습니다.");
      else localStatus.textContent = response.addedCount ? uiText`모델 ${response.addedCount}개를 추가했어요.` : uiText("이미 등록된 모델입니다.");
    } catch (error) {
      localStatus.textContent = error.message;
    } finally {
      savingLocalModels = false;
      button.disabled = false;
      button.removeAttribute("aria-busy");
      updateLocalSelection();
    }
  }

  function renderLocalModels() {
    const list = $("#local-model-list");
    list.replaceChildren();
    for (const profile of state.localModels || []) {
      const row = document.createElement("li");
      const name = createElement("span", "", profile.label);
      const detail = profile.label === profile.model ? profile.baseUrl : `${profile.model} · ${profile.baseUrl}`;
      name.append(createElement("small", "", detail));
      const edit = createElement("button", "text-button", uiText("수정"));
      edit.type = "button";
      edit.setAttribute("aria-label", profile.label + uiText(" 수정"));
      edit.addEventListener("click", () => {
        if (savingLocalModels) return;
        localStatus.textContent = "";
        editLocalModel(profile);
      });
      const remove = createElement("button", "text-button", uiText("등록 해제"));
      remove.type = "button";
      remove.setAttribute("aria-label", profile.label + uiText(" 등록 해제"));
      remove.addEventListener("click", () => changeLocalModel({ action: "remove", key: profile.key }, remove));
      row.append(name, edit, remove);
      list.append(row);
    }
    renderLocalChoices();
  }

  function registerLocalModelControls() {
    localServer.addEventListener("submit", checkLocalServer);
    localServer.elements.baseUrl.addEventListener("input", () => {
      clearLocalLookup();
      localStatus.textContent = "";
    });
    localChoices.addEventListener("change", event => {
      if (localEditor.dataset.key) localEditor.elements.model.value = event.target.value;
      updateLocalSelection();
    });
    localEditor.elements.model.addEventListener("input", () => {
      if (localEditor.dataset.key && localCatalog) renderLocalChoices();
    });
    localAddSelected.addEventListener("click", () => {
      if (!localCatalog || localEditor.dataset.key) return;
      const models = [...localChoices.querySelectorAll("input:checked:not(:disabled)")].map(input => input.value);
      if (models.length) void changeLocalModel({ action: "addMany", baseUrl: localCatalog.baseUrl, models }, localAddSelected);
    });
    $("#local-model-cancel").addEventListener("click", () => {
      if (savingLocalModels) return;
      localStatus.textContent = "";
      editLocalModel(null);
    });
    localEditor.addEventListener("submit", event => {
      event.preventDefault();
      if (!localServer.reportValidity() || !localEditor.reportValidity()) return;
      const key = localEditor.dataset.key;
      const input = {
        ...Object.fromEntries(new FormData(localEditor)),
        action: key ? "update" : "add",
        baseUrl: localServer.elements.baseUrl.value,
        key,
      };
      void changeLocalModel(input, localEditor.querySelector("[type=submit]"));
    });
  }

  function renderAll(options = {}) {
    renderLocalModels();
    renderGeneral(options);
    renderAccounts();
    renderUsage();
  }

  async function runAccountAction(input, sourceButton) {
    const busyLabel = input.action === "switch"
      ? uiText("전환 중…")
      : input.action === "delete"
        ? uiText("삭제 중…")
        : uiText("여는 중…");
    setButtonBusy(sourceButton, true, busyLabel);
    try {
      const response = await api.account(input);
      if (!response?.ok) throw new Error(responseError(response, uiText("계정 작업에 실패했습니다.")));
      state = response.data;
      renderAccounts();
      renderUsage();
    } catch (error) {
      showError(error.message || String(error));
    } finally {
      setButtonBusy(sourceButton, false);
    }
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
    if (sectionId === "agents" && !instructionsLoaded) void loadInstructions();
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

  async function saveAllSettings(sourceButton) {
    if (!state) return;
    clearTimeout(themeAutoSaveTimer);
    setButtonBusy(sourceButton, true, uiText("적용 중…"));
    try {
      const petKey = $("#pet").value;
      const chatPetChanges = $$("[data-chat-pet-provider]")
        .filter((select) => select.value !== select.dataset.savedValue)
        .map((select) => [select.dataset.chatPetProvider, select.value]);
      const identityChanges = $$("[data-chat-provider]").flatMap((group) => {
        const fields = [...group.querySelectorAll('input[name="name"], input[name="mention"]')]
          .filter((input) => input.value !== input.defaultValue)
          .map((input) => [input.name, input.value]);
        return fields.length ? [[group.dataset.chatProvider, Object.fromEntries(fields)]] : [];
      });
      const modelChanges = $$("[data-chat-provider]").flatMap((group) => {
        const model = group.querySelector('[name="model"]');
        const effort = group.querySelector('[name="effort"]');
        const fast = group.querySelector('[name="fastMode"]');
        const fastMode = fast?.checked === true;
        if (model.value === model.dataset.savedValue && effort.value === effort.dataset.savedValue && fastMode === (fast?.defaultChecked === true)) return [];
        return [[group.dataset.chatProvider, { model: model.value, effort: effort.value, fastMode }]];
      });
      const submittedBusyMessageMode = Object.fromEntries($$("[data-busy-message-mode]").map((select) => [
        select.dataset.busyMessageMode, select.value,
      ]));
      const response = await api.save({
        ...themeDraft,
        fontFamily: selectedFont || null,
        fontSize: selectedFontSize,
        workMode: $("#work-mode").checked,
        ...(petKey !== state.petKey ? { petKey } : {}),
        ...($("#live-character").value !== (state.appearance.liveCharacter || "new")
          ? { liveCharacter: $("#live-character").value } : {}),
        ...($("#emoticon-pack").value !== (state.appearance.emoticonPack || "new")
          ? { emoticonPack: $("#emoticon-pack").value } : {}),
        ...($("#local-character").value !== (state.appearance.localCharacter || "codex")
          ? { localCharacter: $("#local-character").value } : {}),
        ...(chatPetChanges.length ? { chatPetKeys: Object.fromEntries(chatPetChanges) } : {}),
        ...(identityChanges.length ? { chatAgentDefaults: Object.fromEntries(identityChanges) } : {}),
        ...(modelChanges.length ? { chatModelDefaults: Object.fromEntries(modelChanges) } : {}),
        chatAutoDelegate: {
          enabled: $("#auto-delegate").checked,
          threshold: Number($("#auto-delegate-threshold").value) || 10,
        },
        activityBubbleMode: $("#bubble-mode").value,
        uiLanguage: $("#ui-language") ? $("#ui-language").value : generalDraft.uiLanguage,
        autoStart: $("#autostart").checked,
        closeToTray: $("#close-to-tray").checked,
        autoUpdate: $("#auto-update").checked,
        notifyOnComplete: $("#notify-on-complete").checked,
        sendKey: generalDraft.sendKey,
        busyMessageMode: submittedBusyMessageMode,
        defaultPermissionMode: $("#default-permission-mode").value,
        defaultWorkspaceMode: generalDraft.defaultWorkspaceMode,
        bubbleBgColor: $("#bubble-bg-color").value.trim() || null,
        bubbleTextColor: $("#bubble-text-color").value.trim() || null,
      });
      if (!response?.ok) throw new Error(responseError(response, uiText("설정을 적용하지 못했습니다.")));
      for (const [providerId, mode] of busyMessageModeDraft) {
        if (mode === submittedBusyMessageMode[providerId]) busyMessageModeDraft.delete(providerId);
      }
      hideError();
      state = response.data;
      renderAll({ resetAppearance: true });
      applyAppearance(state.appearance, selectedFont);
    } catch (error) {
      showError(error.message || String(error));
    } finally {
      setButtonBusy(sourceButton, false);
    }
  }

  function registerThemeControls() {
    for (const button of $$("[data-color-mode-choice]")) {
      button.addEventListener("click", () => {
        updateThemeDraft({ colorMode: button.dataset.colorModeChoice }, { delayMs: 40 });
      });
    }

    $("#theme-preset").addEventListener("change", (event) => {
      updateThemeDraft({ themePreset: event.target.value }, { delayMs: 40 });
    });

    $("#accent-preset").addEventListener("change", (event) => {
      const preset = event.target.value;
      const patch = { accentPreset: preset };
      if (preset !== "custom") patch.accentColor = "";
      updateThemeDraft(patch, { delayMs: 40 });
    });

    $("#accent-color-picker").addEventListener("input", (event) => {
      updateThemeDraft({ accentPreset: "custom", accentColor: event.target.value }, { delayMs: 180 });
    });

    $("#accent-color").addEventListener("input", (event) => {
      const hex = themeApi?.normalizeHexColor?.(event.target.value) || "";
      if (!event.target.value.trim()) {
        updateThemeDraft({ accentPreset: "default", accentColor: "" }, { delayMs: 220 });
      } else if (hex) {
        updateThemeDraft({ accentPreset: "custom", accentColor: hex }, { delayMs: 220 });
      }
    });

    $("#reset-theme").addEventListener("click", () => {
      const defaults = themeApi ? { ...themeApi.DEFAULT_THEME_SETTINGS } : { fontSize: 12 };
      selectedFont = "";
      selectedFontSize = defaults.fontSize;
      themeDraft = defaults;
      renderThemeControls();
      renderFonts();
      applyAppearance(currentThemePreviewPayload(), selectedFont);
      scheduleThemeAutoSave(40);
    });

    $("#ui-font-size").addEventListener("input", (event) => {
      const size = themeApi?.normalizeUiFontSize?.(event.target.value, themeDraft.uiFontSize) ?? Number(event.target.value);
      if (Number.isFinite(size)) updateThemeDraft({ uiFontSize: size }, { delayMs: 180 });
    });

    $("#code-font-size").addEventListener("input", (event) => {
      const size = themeApi?.normalizeCodeFontSize?.(event.target.value, themeDraft.codeFontSize) ?? Number(event.target.value);
      updateThemeDraft({ codeFontSize: size }, { delayMs: 180 });
    });

    for (const button of $$("[data-reduced-motion]")) {
      button.addEventListener("click", () => {
        updateThemeDraft({ reducedMotion: button.dataset.reducedMotion }, { delayMs: 40 });
      });
    }

    for (const button of $$("[data-send-key]")) {
      button.addEventListener("click", () => {
        generalDraft.sendKey = button.dataset.sendKey;
        setSegmentedValue("[data-send-key]", "sendKey", generalDraft.sendKey);
      });
    }

    for (const button of $$("[data-workspace-mode]")) {
      button.addEventListener("click", () => {
        generalDraft.defaultWorkspaceMode = button.dataset.workspaceMode;
        setSegmentedValue("[data-workspace-mode]", "workspaceMode", generalDraft.defaultWorkspaceMode);
      });
    }

    $("#general-check-update")?.addEventListener("click", () => {
      $("#check-update")?.click();
    });

    if (typeof window.matchMedia === "function") {
      const media = window.matchMedia("(prefers-color-scheme: dark)");
      media.addEventListener?.("change", () => {
        if (themeDraft.colorMode === "system") {
          renderThemeControls();
          applyAppearance(currentThemePreviewPayload(), selectedFont);
        }
      });
    }
  }

  function registerAppearanceControls() {
    $("#emoticon-pack").addEventListener("change", renderArtworkPreview);
    $("#local-character").addEventListener("change", renderArtworkPreview);
    fontSearch.addEventListener("input", () => {
      clearTimeout(fontSearchTimer);
      fontSearchTimer = setTimeout(renderFonts, 100);
    });
    fontSelect.addEventListener("scroll", scheduleFontPreviews, { passive: true });
    window.addEventListener("resize", scheduleFontPreviews);
    const fontVisibility = new IntersectionObserver(([entry]) => {
      fontListVisible = entry.isIntersecting;
      scheduleFontPreviews();
    });
    fontVisibility.observe(fontSelect);
    fontSelect.addEventListener("change", () => {
      if (fontSelect.value === "__empty__") return;
      selectedFont = fontSelect.value;
      updateFontPreview();
      scheduleFontPreviews();
      scheduleThemeAutoSave(120);
    });
    fontSizeInput.addEventListener("input", () => {
      selectedFontSize = Number(fontSizeInput.value) || 12;
      themeDraft = { ...themeDraft, fontSize: selectedFontSize };
      updateFontPreview();
      scheduleThemeAutoSave(180);
    });
    for (const saveButton of $$("[data-save-settings]")) {
      saveButton.addEventListener("click", (event) => {
        void saveAllSettings(event.currentTarget);
      });
    }
    for (const select of $$("[data-busy-message-mode]")) {
      select.addEventListener("change", () => {
        busyMessageModeDraft.set(select.dataset.busyMessageMode, select.value);
      });
    }
  }

  function registerProviderControls() {
    $("#refresh-accounts").addEventListener("click", async (event) => {
      const button = event.currentTarget;
      setButtonBusy(button, true, uiText("확인 중…"));
      try {
        const response = await api.get();
        if (!response?.ok) throw new Error(responseError(response, uiText("계정을 확인하지 못했습니다.")));
        state = response.data;
        renderAccounts();
        renderUsage();
      } catch (error) {
        showError(error.message || String(error));
      } finally {
        setButtonBusy(button, false);
      }
    });

    $("#refresh-usage").addEventListener("click", async (event) => {
      const button = event.currentTarget;
      setButtonBusy(button, true, uiText("확인 중…"));
      try {
        const response = await api.usage();
        if (!response?.ok) throw new Error(responseError(response, uiText("사용량을 확인하지 못했습니다.")));
        state = response.data;
        renderAccounts();
        renderUsage();
      } catch (error) {
        showError(error.message || String(error));
      } finally {
        setButtonBusy(button, false);
      }
    });
  }

  function registerAppearanceUpdates() {
    api.onAppearance((appearance) => {
      if (Number.isFinite(Number(appearance?.fontSize))) {
        selectedFontSize = Number(appearance.fontSize);
        fontSizeInput.value = String(selectedFontSize);
        fontSizeValue.value = `${selectedFontSize}px`;
      }
      if (themeApi && appearance) {
        themeDraft = themeApi.normalizeThemeSettings({ ...themeDraft, ...appearance });
        renderThemeControls();
      }
      applyAppearance(appearance, appearance?.fontFamily ?? selectedFont);
      if (state) state.appearance = { ...state.appearance, ...appearance };
    });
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

  function registerColorPickerControls() {
    const bgPicker = $("#bubble-bg-picker");
    const bgInput = $("#bubble-bg-color");
    const textPicker = $("#bubble-text-picker");
    const textInput = $("#bubble-text-color");

    function isValidColor(str) {
      const s = new Option().style;
      s.color = str;
      return s.color !== "";
    }

    bgPicker.addEventListener("input", () => {
      bgInput.value = bgPicker.value;
      updateLiveColors();
    });
    textPicker.addEventListener("input", () => {
      textInput.value = textPicker.value;
      updateLiveColors();
    });

    bgInput.addEventListener("input", () => {
      const val = bgInput.value.trim();
      if (/^#[0-9a-fA-F]{6}$/.test(val) || /^#[0-9a-fA-F]{3}$/.test(val) || /^#[0-9a-fA-F]{8}$/.test(val)) {
        bgPicker.value = val.slice(0, 7);
      }
      updateLiveColors();
    });
    textInput.addEventListener("input", () => {
      const val = textInput.value.trim();
      if (/^#[0-9a-fA-F]{6}$/.test(val) || /^#[0-9a-fA-F]{3}$/.test(val)) {
        textPicker.value = val.slice(0, 7);
      }
      updateLiveColors();
    });

    function updateLiveColors() {
      const bgVal = bgInput.value.trim();
      const textVal = textInput.value.trim();

      if (bgVal && isValidColor(bgVal)) {
        rootElement.style.setProperty("--bubble-bg", bgVal);
      } else {
        rootElement.style.removeProperty("--bubble-bg");
      }

      if (textVal && isValidColor(textVal)) {
        rootElement.style.setProperty("--bubble-ink", textVal);
      } else {
        rootElement.style.removeProperty("--bubble-ink");
      }
    }
  }

  function renderInstruction(item) {
    const card = createElement("article", "instruction-card");
    card.dataset.agent = item.id;
    const head = createElement("div", "instruction-head");
    const title = createElement("h3", "", item.label);
    const file = createElement("code", "instruction-path", item.file);
    file.title = item.file;
    head.append(title, file);
    const editor = document.createElement("textarea");
    editor.className = "instruction-editor";
    editor.spellcheck = false;
    editor.value = item.text || "";
    editor.setAttribute("aria-label", uiText`${item.label} 전역 지침`);
    editor.placeholder = item.exists ? "" : uiText("아직 파일이 없어요. 내용을 적고 저장하면 새로 만들어요.");
    const foot = createElement("div", "instruction-foot");
    const status = createElement("span", "instruction-status", item.error || (item.exists ? "" : uiText("파일 없음")));
    const save = createElement("button", "button button-primary", uiText("저장"));
    save.type = "button";
    save.disabled = Boolean(item.error);
    let mtimeMs = item.mtimeMs || 0;
    let saved = editor.value;
    const sync = () => {
      const dirty = editor.value !== saved;
      card.classList.toggle("is-dirty", dirty);
      if (dirty) status.textContent = uiText("저장하지 않은 변경 사항");
    };
    editor.addEventListener("input", sync);
    save.addEventListener("click", async () => {
      setButtonBusy(save, true, uiText("저장 중…"));
      try {
        const response = await api.saveInstruction({ id: item.id, text: editor.value, mtimeMs });
        if (!response?.ok) throw new Error(responseError(response, uiText("지침을 저장하지 못했습니다.")));
        mtimeMs = response.data.mtimeMs;
        saved = editor.value = response.data.text;
        card.classList.remove("is-dirty");
        status.textContent = uiText("저장했어요");
      } catch (error) {
        showError(error.message || String(error));
      } finally {
        setButtonBusy(save, false);
      }
    });
    foot.append(status, save);
    card.append(head, editor, foot);
    return card;
  }

  async function loadInstructions() {
    const list = $("#instruction-list");
    const button = $("#refresh-instructions");
    const dirty = list.querySelector(".instruction-card.is-dirty");
    if (dirty && !window.confirm(uiText("저장하지 않은 지침이 있어요. 다시 불러오면 사라집니다. 계속할까요?"))) return;
    setButtonBusy(button, true, uiText("불러오는 중…"));
    try {
      const response = await api.instructions();
      if (!response?.ok) throw new Error(responseError(response, uiText("지침을 불러오지 못했습니다.")));
      list.replaceChildren(...response.data.map(renderInstruction));
      instructionsLoaded = true;
    } catch (error) {
      showError(error.message || String(error));
    } finally {
      setButtonBusy(button, false);
    }
  }

  async function initialize() {
    if (!embedded) registerTitlebarControls();
    registerColorPickerControls();
    registerNavigation();
    registerThemeControls();
    registerAppearanceControls();
    registerProviderControls();
    registerLocalModelControls();
    registerAppearanceUpdates();
    registerUpdateControls();

    $("#refresh-instructions").addEventListener("click", () => void loadInstructions());
    void loadFonts();
    $("#refresh-chat-models").addEventListener("click", () => void loadChatModels(true));
    void loadChatModels();
    try {
      const settingsResponse = await api.get();
      if (!settingsResponse?.ok) {
        throw new Error(responseError(settingsResponse, uiText("설정을 불러오지 못했습니다.")));
      }
      state = settingsResponse.data;
      selectedFont = resolveInstalledFontFamily(state.appearance.fontFamily);
      selectedFontSize = Number(state.appearance.fontSize) || 12;
      renderAll({ resetAppearance: true });
      applyAppearance(state.appearance, selectedFont);
    } catch (error) {
      showError(error.message || String(error));
    }
  }

  function registerUpdateControls() {
    const button = $("#download-update");
    const checkButton = $("#check-update");
    const feedback = $("#update-status");
    const generalFeedback = $("#general-update-status");
    const version = $("#app-version");
    let checking = false;
    let busy = false;
    let currentVersion = version.textContent;
    let actionLabel = uiText("새 버전 다운로드");
    function syncFeedback(text) {
      feedback.textContent = text;
      if (generalFeedback) generalFeedback.textContent = text;
    }
    function renderProgress(update) {
      busy = ["downloading", "verifying", "restarting"].includes(update?.phase);
      button.disabled = busy;
      checkButton.disabled = checking || busy;
      button.setAttribute("aria-busy", String(busy));
      const label = update?.phase === "downloading" ? uiText`다운로드 ${update.percent || 0}%`
        : update?.phase === "verifying" ? uiText("파일 확인 중…")
          : update?.phase === "restarting" ? uiText("재시작 중…") : null;
      version.textContent = label || currentVersion;
      button.title = label || actionLabel;
      button.setAttribute("aria-label", button.title);
      if (busy) button.hidden = false;
    }
    async function refresh(force = false) {
      if (checking || busy) return;
      checking = true;
      checkButton.disabled = true;
      checkButton.setAttribute("aria-busy", "true");
      syncFeedback(uiText("업데이트를 확인하는 중…"));
      try {
        const result = await api.checkUpdate(force);
        if (result?.currentVersion) currentVersion = `VERSION ${result.currentVersion}`;
        if (busy) return;
        button.hidden = result?.status !== "available";
        if (!button.hidden) {
          actionLabel = result.automatic ? uiText`새 버전 ${result.latestVersion} 업데이트 후 재시작` : uiText`새 버전 ${result.latestVersion} 다운로드`;
        }
        renderProgress(result?.update);
        let statusText = result?.status === "available" ? uiText`새 버전 ${result.latestVersion}을 사용할 수 있습니다.`
          : result?.status === "up-to-date" ? uiText("최신 버전입니다.")
            : result?.status === "manual-only" ? uiText("자동 업데이트 확인이 꺼져 있습니다.")
            : uiText("업데이트를 확인하지 못했습니다. 연결을 확인한 뒤 다시 시도해 주세요.");
        if (result?.retryAfterMs) statusText += uiText` ${Math.ceil(result.retryAfterMs / 1000)}초 후 다시 확인할 수 있습니다.`;
        syncFeedback(statusText);
      } catch {
        button.hidden = true;
        syncFeedback(uiText("업데이트를 확인하지 못했습니다. 다시 시도해 주세요."));
      } finally {
        checking = false;
        checkButton.disabled = busy;
        checkButton.setAttribute("aria-busy", "false");
      }
    }
    button.addEventListener("click", async () => {
      if (busy) return;
      renderProgress({ phase: "downloading", percent: 0 });
      try {
        const result = await api.downloadUpdate();
        if (!result?.ok) {
          renderProgress({ phase: "error" });
          showError(responseError(result, uiText("업데이트를 시작하지 못했습니다.")));
        } else {
          renderProgress({ phase: result.restarting ? "restarting" : "idle" });
        }
      } catch {
        renderProgress({ phase: "error" });
        showError(uiText("업데이트를 시작하지 못했습니다. 다시 시도해 주세요."));
      }
    });
    api.onUpdateProgress?.(renderProgress);
    checkButton.addEventListener("click", () => refresh(true));
    window.addEventListener("focus", () => {
      if (!window.workspacePages || window.workspacePages.isOpen()) return refresh();
    });
    void refresh();
  }

  initialize();
  return { navigate };
}

if (document.querySelector(".app-shell")) mountSettings();
