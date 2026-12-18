function mountSettings(root = document, { embedded = false, providerRefreshTimeoutMs } = {}) {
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
    busyMessageMode: { codex: "steer", claude: "steer", agy: "steer" },
    defaultPermissionMode: "chat",
    defaultToolAutoApprove: false,
    defaultWorkspaceMode: "local",
  };
  const busyMessageModeDraft = new Map();
  let saveDebounceTimer = null;
  let saveInFlight = null;
  let pendingSavePatch = null;
  let toastTimer = null;
  let instructionsLoaded = false;
  let instructionsSyncController = null;
  const chatModelCatalog = new Map();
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
    queueSettingsSave({
      ...themeDraft,
      fontFamily: selectedFont || null,
      fontSize: selectedFontSize,
    }, { delayMs });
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

  // 로그인된 CLI만 메인으로 고를 수 있습니다. 저장값이 로그아웃된 CLI면 그대로 보여 주되 표시합니다.
  function renderMainAgentChoice() {
    const select = $("#default-main-agent");
    if (!select || !state) return;
    const saved = state.chatMainAgent || "";
    const options = (state.chatPetProviders || []).map(({ id, name, available }) => {
      const option = new Option(available === false ? uiText`${name} (로그인 필요)` : name, id);
      option.disabled = available === false && id !== saved;
      return option;
    });
    // 빈 값은 "로그인된 첫 CLI"를 뜻합니다(chat-ipc의 메인 선택 규칙).
    options.unshift(new Option(options.length ? uiText("자동 (로그인된 첫 CLI)") : uiText("사용 가능한 CLI 없음"), ""));
    select.replaceChildren(...options);
    select.value = options.some((option) => option.value === saved) ? saved : "";
    select.disabled = options.length === 1;
  }

  function renderChatDefaults() {
    const groups = (state.chatPetProviders || []).map(({ id, name }) => {
      const row = createElement("div", "agent-defaults-row");
      row.dataset.chatProvider = id;

      const cliCell = createElement("label", "agent-defaults-cli");
      const cliName = createElement("span", "agent-defaults-cli-name", name);
      const identity = state.chatAgentDefaults?.[id] || {};
      const visibleInput = createElement("input");
      visibleInput.type = "checkbox";
      visibleInput.name = "hidden";
      visibleInput.defaultChecked = identity.hidden !== true;
      cliCell.title = uiText`${name} 기본 계정을 채팅과 한도 목록에 표시`;
      visibleInput.setAttribute("aria-label", cliCell.title);
      visibleInput.addEventListener("change", () => {
        queueSettingsSave({ chatAgentDefaults: { [id]: { hidden: !visibleInput.checked } } });
      });
      cliCell.append(visibleInput, cliName);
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
      const artwork = globalThis.codepetChatArtwork;
      const portrait = createElement("img", "character-preview");
      portrait.alt = "";
      const petSelect = artwork.characterSelect(identity.character, uiText("기본 프로필"), uiText);
      petSelect.dataset.chatPetProvider = id;
      petSelect.setAttribute("aria-label", name + " · " + uiText("프로필과 이모티콘"));
      const petGroup = createElement("optgroup");
      petGroup.label = uiText("채팅 펫");
      for (const { key, label } of state.pets) petGroup.append(new Option(label, "pet:" + key));
      if (petGroup.children.length) petSelect.append(petGroup);
      petCell.append(portrait, petSelect);
      syncProviderArtwork(petSelect, id);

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
      const saveModelDefaults = () => {
        queueSettingsSave({
          chatModelDefaults: {
            [id]: {
              model: modelSelect.value,
              effort: effortSelect.value,
              fastMode: fastInput?.checked === true,
            },
          },
        });
      };
      nameInput.addEventListener("change", () => {
        if (nameInput.value === nameInput.defaultValue) return;
        queueSettingsSave({ chatAgentDefaults: { [id]: { name: nameInput.value } } });
      });
      mentionInput.addEventListener("change", () => {
        if (mentionInput.value === mentionInput.defaultValue) return;
        queueSettingsSave({ chatAgentDefaults: { [id]: { mention: mentionInput.value } } });
      });
      petSelect.addEventListener("change", () => {
        const value = petSelect.value;
        previewProviderArtwork(petSelect, id);
        queueSettingsSave({
          chatPetKeys: { [id]: value.startsWith("pet:") ? value.slice(4) : "" },
          chatAgentDefaults: { [id]: { character: artwork.isCharacter(value) ? value : "" } },
        });
      });
      modelSelect.addEventListener("change", () => {
        const model = modelSelect.value;
        const option = chatModelCatalog.get(id)?.modelOptions?.find((entry) => entry.id === model);
        const effort = option?.efforts?.includes(effortSelect.value) ? effortSelect.value : "default";
        fillChatModelChoices(row, model, effort);
        if (fastInput?.disabled) fastInput.checked = false;
        saveModelDefaults();
      });
      effortSelect.addEventListener("change", saveModelDefaults);
      fastInput?.addEventListener("change", saveModelDefaults);
      return row;
    });
    $("#chat-pets").replaceChildren(...groups);
  }

  function syncProviderArtwork(select, id) {
    const character = state.chatAgentDefaults?.[id]?.character;
    const pet = state.chatPetKeys?.[id];
    select.value = globalThis.codepetChatArtwork.isCharacter(character) ? character
      : state.pets.some(item => item.key === pet) ? "pet:" + pet : "";
    previewProviderArtwork(select, id);
  }

  function previewProviderArtwork(select, id) {
    const portrait = select.parentElement.querySelector("img");
    const art = globalThis.codepetChatArtwork.avatarArtwork(select.value || id);
    portrait.hidden = !art;
    if (art) portrait.src = art.src;
  }

  function renderArtworkPreview() {
    const artwork = globalThis.codepetChatArtwork;
    const character = artwork.localCharacter($("#local-character").value);
    const avatar = artwork.avatarArtwork(character);
    const preview = $("#local-character-preview");
    preview.src = avatar.src;
    modelCharacterPreview.dataset.modelCharacter = modelCharacter.value;
    for (const image of $$("[data-model-character]")) {
      const art = artwork.avatarArtwork(image.dataset.modelCharacter || character);
      image.src = art.src;
    }
  }

  function syncBubbleBgControl() {
    const bgVal = state?.appearance?.bubbleBgColor || "";
    $("#bubble-bg-color").value = bgVal;
    if (/^#[0-9a-fA-F]{6}$/.test(bgVal) || /^#[0-9a-fA-F]{3}$/.test(bgVal) || /^#[0-9a-fA-F]{8}$/.test(bgVal)) {
      $("#bubble-bg-picker").value = bgVal.slice(0, 7);
    } else {
      $("#bubble-bg-picker").value = "#ffffff";
    }
  }

  function syncBubbleTextControl() {
    const textVal = state?.appearance?.bubbleTextColor || "";
    $("#bubble-text-color").value = textVal;
    if (/^#[0-9a-fA-F]{6}$/.test(textVal) || /^#[0-9a-fA-F]{3}$/.test(textVal)) {
      $("#bubble-text-picker").value = textVal.slice(0, 7);
    } else {
      $("#bubble-text-picker").value = "#09090b";
    }
  }

  function syncBubbleColorControls() {
    syncBubbleBgControl();
    syncBubbleTextControl();
  }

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
    $("#default-tool-auto-approve").checked = generalDraft.defaultToolAutoApprove === true;
    setSegmentedValue("[data-workspace-mode]", "workspaceMode", generalDraft.defaultWorkspaceMode);
    renderMainAgentChoice();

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
      deleteButton.addEventListener("click", async () => {
        const accountLabel = account.email || account.label || provider.label;
        if (!(await globalThis.codepetDialog.confirm(uiText`"${accountLabel}" 저장 계정을 삭제할까요?`,
          { confirmLabel: uiText("삭제"), danger: true }))) return;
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

  const openOptionalUsageProviders = new Set();

  function usageWindowSortOrder(label) {
    const text = String(label || "").trim();
    if (text === uiText("5시간") || text === "5시간") return 0;
    if (text === uiText("7일") || text === "7일") return 1;
    return 2;
  }

  function orderUsageGauges(gauges) {
    const groupRank = new Map();
    return gauges
      .map((gauge, index) => {
        const group = String(gauge?.groupLabel || "");
        if (!groupRank.has(group)) groupRank.set(group, groupRank.size);
        return { gauge, index, groupOrder: groupRank.get(group), winOrder: usageWindowSortOrder(gauge?.label) };
      })
      .sort((a, b) => a.groupOrder - b.groupOrder || a.winOrder - b.winOrder || a.index - b.index)
      .map(({ gauge }) => gauge);
  }

  function usageGaugeLabel(gauge, { includeGroup = true } = {}) {
    const group = String(gauge?.groupLabel || "").trim();
    const label = globalThis.codepetQuotaDisplay.displayLabel(gauge?.label, uiText);
    if (includeGroup && group) return label ? `${group} · ${label}` : group;
    return label || group;
  }

  function createUsageGauge(gauge, { includeGroup = true } = {}) {
    const used = clampPercent(gauge.usedPercent);
    const remaining = Math.round(100 - used);
    const container = createElement("div", "usage-gauge");
    const row = createElement("div", "usage-row");
    const name = createElement("span", "", usageGaugeLabel(gauge, { includeGroup }));
    name.title = usageGaugeLabel(gauge, { includeGroup: true });
    row.append(
      name,
      createElement("strong", "", uiText`${remaining}% 남음`)
    );
    const track = createElement("div", "usage-track");
    const fill = createElement("i", used >= 90 ? "is-danger" : used >= 70 ? "is-warn" : "");
    fill.style.width = `${remaining}%`;
    track.appendChild(fill);
    container.append(row, track, createElement("small", "", resetLabel(gauge.resetText)));
    return container;
  }

  function syncTaskbarControls(batch) {
    const group = $("#taskbar-widget-options");
    if (!group) return;
    group.hidden = !state?.taskbarWidget;
    if (group.hidden) return;
    for (const input of $$("[data-taskbar-pref]")) {
      const key = input.dataset.taskbarPref;
      if ((!batch || Object.hasOwn(batch, key)) && !hasPendingKey(key)) input.checked = state.taskbarWidget[key] === true;
    }
  }

  function renderUsage() {
    if (embedded && $("#usage").hidden) return;
    syncTaskbarControls();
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
        const primaryGauges = orderUsageGauges(item.gauges.filter((gauge) => !gauge.optional));
        const optionalGauges = orderUsageGauges(item.gauges.filter((gauge) => gauge.optional));
        const labelPrimaryAsGemini = item.id === "agy" && optionalGauges.length > 0;
        for (const gauge of primaryGauges) {
          const displayGauge = labelPrimaryAsGemini && !String(gauge?.groupLabel || "").trim()
            ? { ...gauge, groupLabel: "Gemini" }
            : gauge;
          card.appendChild(createUsageGauge(displayGauge, { includeGroup: true }));
        }
        if (optionalGauges.length) {
          const providerKey = item.id || item.label;
          const details = createElement("details", "usage-optional");
          details.open = openOptionalUsageProviders.has(providerKey);
          details.addEventListener("toggle", () => {
            if (details.open) openOptionalUsageProviders.add(providerKey);
            else openOptionalUsageProviders.delete(providerKey);
          });
          details.appendChild(createElement("summary", "usage-optional-toggle", uiText("Claude·GPT (Sonnet·Opus 공유)")));
          const list = createElement("div", "usage-optional-list");
          const distinctGroups = new Set(optionalGauges.map((gauge) => String(gauge?.groupLabel || "").trim()).filter(Boolean));
          const showOptionalGroup = distinctGroups.size > 1;
          for (const gauge of optionalGauges) list.appendChild(createUsageGauge(gauge, { includeGroup: showOptionalGroup }));
          details.appendChild(list);
          card.appendChild(details);
        }
      }
      container.appendChild(card);
    }
  }

  const localServer = $("#local-model-server");
  const localPreset = $("#local-model-preset");
  const localApiKey = $("#local-model-api-key");
  const localClearKeyRow = $("#local-model-clear-key-row");
  const localClearKey = $("#local-model-clear-key");
  const localEditor = $("#local-model-form");
  const modelCharacter = globalThis.codepetChatArtwork.characterSelect("", uiText("기본 캐릭터 사용"), uiText);
  const modelCharacterPreview = createElement("img", "character-preview");
  modelCharacterPreview.alt = "";
  modelCharacter.name = "character";
  modelCharacter.className = "compact-select";
  const localChoices = $("#local-model-choices");
  const localAddSelected = $("#local-model-add-selected");
  const localStatus = $("#local-model-status");
  let localCatalog = null;
  let localLookup = 0;
  let savingLocalModels = false;

  // The main process owns all provider addresses, including during edits.
  function apiPresetById(id) {
    return state?.apiPresets?.find(preset => preset.id === id);
  }

  function resetCheckButton() {
    const button = localServer.querySelector("button");
    button.disabled = false;
    button.textContent = uiText("연결 확인");
  }

  function needsProviderUpdate(profile) {
    const preset = apiPresetById(profile?.preset);
    return preset?.id === "exaone" && profile.baseUrl !== preset.baseUrl;
  }

  function updateApiKeyHint(editingProfile = null) {
    const preset = apiPresetById(localPreset?.value || "local");
    if (localEditor?.elements?.model && preset?.placeholderModel) {
      localEditor.elements.model.placeholder = uiText`예: ${preset.placeholderModel}`;
    }
    localServer.elements.baseUrl.readOnly = Boolean(preset?.fixedEndpoint);
    $("#local-model-check-note").hidden = preset?.id !== "exaone";
    if (!localApiKey) return;
    if (editingProfile?.hasApiKey && editingProfile.preset === preset?.id && editingProfile.baseUrl === localServer.elements.baseUrl.value) {
      localApiKey.placeholder = uiText("저장됨 (변경할 때만 입력)");
      if (localClearKeyRow) localClearKeyRow.hidden = false;
    } else {
      localApiKey.placeholder = preset?.requiresKey ? uiText("API 키") : uiText("로컬 서버는 비워 두세요");
      if (localClearKeyRow) localClearKeyRow.hidden = true;
      if (localClearKey) localClearKey.checked = false;
    }
  }

  function applyApiPreset(presetId) {
    const preset = apiPresetById(presetId);
    if (!preset) return;
    localServer.elements.baseUrl.value = preset.baseUrl;
    if (localApiKey) localApiKey.value = "";
    if (preset.id === "exaone") localEditor.elements.model.value = preset.placeholderModel;
    else localEditor.elements.model.value = "";
    updateApiKeyHint(state?.localModels?.find(entry => entry.key === localEditor.dataset.key));
    clearLocalLookup();
    if (preset.suggestedModels?.length) {
      localCatalog = { baseUrl: preset.baseUrl, models: [...preset.suggestedModels], suggested: true };
      renderLocalChoices();
    }
  }

  function updateLocalSelection() {
    const count = localChoices.querySelectorAll("input:checked:not(:disabled)").length;
    localAddSelected.disabled = !count || savingLocalModels;
    localAddSelected.textContent = count ? uiText`선택한 모델 ${count}개 추가` : uiText("선택한 모델 추가");
  }

  function renderLocalChoices() {
    const editing = localEditor.dataset.key;
    $("#local-model-results").hidden = !localCatalog?.models.length;
    localAddSelected.hidden = Boolean(editing);
    $("#local-model-results legend").textContent = editing
      ? uiText("사용할 모델")
      : localCatalog?.suggested
        ? uiText("추천 모델 (연결 확인 전)")
        : uiText("등록할 모델");
    const selected = new Map([...localChoices.querySelectorAll("input:checked:not(:disabled)")].map(input =>
      [input.value, input.closest(".model-choice")?.querySelector("select")?.value || ""]));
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
      const choice = createElement("div", "model-choice");
      choice.append(row);
      if (!editing && !input.disabled) {
        const picker = globalThis.codepetChatArtwork.characterSelect(selected.get(model), uiText("기본 캐릭터 사용"), uiText);
        picker.className = "compact-select";
        picker.setAttribute("aria-label", model + " · " + uiText("프로필과 이모티콘"));
        picker.addEventListener("change", () => {
          input.checked = true;
          updateLocalSelection();
        });
        choice.append(picker);
      }
      rows.append(choice);
    }
    localChoices.append(rows);
    updateLocalSelection();
  }

  function clearLocalLookup() {
    localLookup++;
    localCatalog = null;
    renderLocalChoices();
    resetCheckButton();
  }

  function editLocalModel(profile) {
    localEditor.reset();
    modelCharacter.value = profile?.character || "";
    renderArtworkPreview();
    localEditor.dataset.key = profile?.key || "";
    if (localApiKey) localApiKey.value = "";
    if (localClearKey) localClearKey.checked = false;
    if (profile) {
      if (localPreset) localPreset.value = profile.preset || (profile.kind === "api" ? "custom" : "local");
      const replacement = needsProviderUpdate(profile) ? apiPresetById(profile.preset) : null;
      localServer.elements.baseUrl.value = replacement?.baseUrl || profile.baseUrl;
      localEditor.elements.model.value = replacement?.placeholderModel || profile.model;
      localEditor.elements.label.value = replacement && profile.label === profile.model ? replacement.placeholderModel : profile.label;
      if (replacement) localStatus.textContent = uiText("이전 EXAONE 연결이 차단됐어요. LG에서 키를 재발급받아 입력하고 저장해 주세요.");
      localEditor.elements.instructions.value = profile.instructions || "";
    }
    if (!profile && localPreset && apiPresetById("local")) {
      localPreset.value = "local";
      localServer.elements.baseUrl.value = apiPresetById("local").baseUrl;
    }
    updateApiKeyHint(profile || null);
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
    // Keep the selected suggestions and their characters while refreshing the same server.
    const request = ++localLookup;
    const button = localServer.querySelector("button");
    button.disabled = true;
    button.textContent = uiText("확인 중…");
    localStatus.textContent = "";
    try {
      const result = await api.localModel({
        action: "list",
        preset: localPreset?.value || "local",
        baseUrl: localServer.elements.baseUrl.value,
        apiKey: localApiKey?.value || "",
        ...(localEditor.dataset.key && !localClearKey?.checked ? { key: localEditor.dataset.key } : {}),
      });
      if (request !== localLookup) return;
      if (!result?.ok) throw new Error(result?.error || uiText("모델 목록을 불러오지 못했습니다."));
      localCatalog = result;
      renderLocalChoices();
      localStatus.textContent = localPreset.value === "exaone"
        ? uiText("K-EXAONE 테스트 요청에 성공했어요.")
        : result.models.length
          ? uiText`모델 목록에서 ${result.models.length}개를 찾았습니다.`
          : uiText("서버에 연결됐어요. 모델 목록이 비어 있습니다.");
    } catch (error) {
      if (request === localLookup) localStatus.textContent = error.message;
    } finally {
      if (request === localLookup) resetCheckButton();
    }
  }

  async function changeLocalModel(input, button) {
    if (!state || savingLocalModels) return;
    savingLocalModels = true;
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    try {
      const response = await api.localModel(input);
      if (!response?.ok) throw new Error(response?.error || uiText("모델 설정을 저장하지 못했습니다."));
      state.localModels = response.localModels;
      if (input.action !== "character") {
        if (localApiKey && input.action !== "remove") localApiKey.value = "";
        if (localClearKey) localClearKey.checked = false;
      }
      if (input.action === "update" || input.action === "add" || (input.action === "remove" && input.key === localEditor.dataset.key)) {
        editLocalModel(null);
      }
      renderLocalModels();
      if (input.action === "remove") localStatus.textContent = uiText("등록을 해제했습니다.");
      else if (input.action === "update" || input.action === "character") localStatus.textContent = uiText("변경을 저장했어요. 기존 방에서 대화를 이어갈 수 있습니다.");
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
      const isApi = profile.kind === "api";
      name.append(createElement("span", "local-model-badge", isApi ? "API" : uiText("로컬")));
      if (needsProviderUpdate(profile)) name.append(createElement("small", "", uiText("이전 EXAONE 연결이 차단됐어요. LG에서 키를 재발급받아 입력하고 저장해 주세요.")));
      else if (profile.hasApiKey) name.append(createElement("span", "local-model-badge", uiText("키 저장됨")));
      if (profile.instructions) name.append(createElement("span", "local-model-badge", uiText("지침")));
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
      const artwork = globalThis.codepetChatArtwork;
      const picker = artwork.characterSelect(profile.character, uiText("기본 캐릭터 사용"), uiText);
      picker.className = "compact-select";
      picker.setAttribute("aria-label", profile.label + " · " + uiText("프로필과 이모티콘"));
      picker.addEventListener("change", async () => {
        await changeLocalModel({ action: "character", key: profile.key, character: picker.value }, picker);
        if (picker.isConnected) picker.value = profile.character || "";
        else if (localEditor.dataset.key === profile.key) {
          modelCharacter.value = picker.value;
          renderArtworkPreview();
        }
      });
      const preview = createElement("img", "character-preview");
      preview.alt = "";
      preview.dataset.modelCharacter = artwork.isCharacter(profile.character) ? profile.character : "";
      row.append(preview, name, picker, edit, remove);
      list.append(row);
    }
    renderArtworkPreview();
    renderLocalChoices();
  }

  function registerLocalModelControls() {
    const field = createElement("label", "local-model-field model-character-field");
    const control = createElement("span", "model-character-control");
    control.append(modelCharacterPreview, modelCharacter);
    field.append(createElement("span", "local-model-field-label", uiText("프로필과 이모티콘")), control);
    localEditor.querySelector(".connection-instructions").before(field);
    modelCharacter.addEventListener("change", renderArtworkPreview);
    localServer.addEventListener("submit", checkLocalServer);
    localPreset.disabled = true;
    localPreset.addEventListener("change", () => {
      localStatus.textContent = "";
      applyApiPreset(localPreset.value);
    });
    function invalidateKeyCheck() {
      localStatus.textContent = "";
      if (!localCatalog?.suggested) return clearLocalLookup();
      localLookup++;
      resetCheckButton();
    }
    localApiKey.addEventListener("input", invalidateKeyCheck);
    localClearKey.addEventListener("change", invalidateKeyCheck);
    localServer.elements.baseUrl.addEventListener("input", () => {
      if (localApiKey) localApiKey.value = "";
      updateApiKeyHint(state?.localModels?.find(entry => entry.key === localEditor.dataset.key));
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
      const models = [...localChoices.querySelectorAll("input:checked:not(:disabled)")].map(input => ({
        model: input.value, character: input.closest(".model-choice").querySelector("select").value,
      }));
      if (models.length) {
        void changeLocalModel({
          action: "addMany",
          baseUrl: localCatalog.baseUrl,
          preset: localPreset?.value || "local",
          apiKey: localApiKey?.value || "",
          models,
        }, localAddSelected);
      }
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
        preset: localPreset?.value || "local",
        apiKey: localApiKey?.value || "",
        clearApiKey: Boolean(key && localClearKey?.checked),
        key,
      };
      void changeLocalModel(input, localEditor.querySelector("[type=submit]"));
    });
    updateApiKeyHint(null);
  }

  function renderAll(options = {}) {
    renderLocalModels();
    renderGeneral(options);
    renderMemorySearch();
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
        (key === "chatPetKeys" || key === "chatModelDefaults" || key === "busyMessageMode" || key === "chatAutoDelegate")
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
    if (Object.hasOwn(batch, "defaultToolAutoApprove") && !hasPendingKey("defaultToolAutoApprove")) {
      generalDraft.defaultToolAutoApprove = committedGeneral.defaultToolAutoApprove === true;
      if ($("#default-tool-auto-approve")) $("#default-tool-auto-approve").checked = generalDraft.defaultToolAutoApprove;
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
    if (Object.hasOwn(batch, "memoryEmbeddings") && !hasPendingKey("memoryEmbeddings")) renderMemorySearch();
    if (Object.hasOwn(batch, "chatMainAgent") && !hasPendingKey("chatMainAgent")) renderMainAgentChoice();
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
    for (const button of $$("[data-color-mode-choice]")) {
      button.addEventListener("click", () => {
        updateThemeDraft({ colorMode: button.dataset.colorModeChoice }, { delayMs: 0 });
      });
    }

    $("#theme-preset").addEventListener("change", (event) => {
      updateThemeDraft({ themePreset: event.target.value }, { delayMs: 0 });
    });

    $("#accent-preset").addEventListener("change", (event) => {
      const preset = event.target.value;
      const patch = { accentPreset: preset };
      if (preset !== "custom") patch.accentColor = "";
      updateThemeDraft(patch, { delayMs: 0 });
    });

    $("#accent-color-picker").addEventListener("input", (event) => {
      updateThemeDraft({ accentPreset: "custom", accentColor: event.target.value }, { delayMs: 180 });
    });
    $("#accent-color-picker").addEventListener("change", (event) => {
      updateThemeDraft({ accentPreset: "custom", accentColor: event.target.value }, { delayMs: 0 });
    });

    $("#accent-color").addEventListener("input", (event) => {
      const raw = event.target.value;
      const hex = themeApi?.normalizeHexColor?.(raw) || "";
      if (!raw.trim()) {
        themeDraft = { ...themeDraft, accentPreset: "default", accentColor: "" };
        applyAppearance(currentThemePreviewPayload(), selectedFont);
      } else if (hex) {
        themeDraft = { ...themeDraft, accentPreset: "custom", accentColor: hex };
        $("#accent-preset").value = "custom";
        $("#accent-color-picker").value = hex;
        applyAppearance(currentThemePreviewPayload(), selectedFont);
      }
    });
    $("#accent-color").addEventListener("change", (event) => {
      const raw = event.target.value.trim();
      const hex = themeApi?.normalizeHexColor?.(raw) || "";
      if (!raw) {
        updateThemeDraft({ accentPreset: "default", accentColor: "" }, { delayMs: 0 });
      } else if (hex) {
        updateThemeDraft({ accentPreset: "custom", accentColor: hex }, { delayMs: 0 });
      } else {
        themeDraft = themeApi ? themeApi.normalizeThemeSettings(state?.appearance) : themeDraft;
        renderThemeControls();
        applyAppearance(currentThemePreviewPayload(), selectedFont);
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
      scheduleThemeAutoSave(0);
    });

    $("#ui-font-size").addEventListener("input", (event) => {
      const raw = Number(event.target.value);
      if (Number.isFinite(raw) && raw >= 11 && raw <= 18) {
        themeDraft = { ...themeDraft, uiFontSize: Math.round(raw) };
        applyAppearance(currentThemePreviewPayload(), selectedFont);
      }
    });
    $("#ui-font-size").addEventListener("change", (event) => {
      const size = themeApi?.normalizeUiFontSize?.(event.target.value, themeDraft.uiFontSize) ?? Number(event.target.value);
      if (Number.isFinite(size)) updateThemeDraft({ uiFontSize: size }, { delayMs: 0 });
    });

    $("#code-font-size").addEventListener("input", (event) => {
      const size = themeApi?.normalizeCodeFontSize?.(event.target.value, themeDraft.codeFontSize) ?? Number(event.target.value);
      updateThemeDraft({ codeFontSize: size }, { delayMs: 180 });
    });
    $("#code-font-size").addEventListener("change", (event) => {
      const size = themeApi?.normalizeCodeFontSize?.(event.target.value, themeDraft.codeFontSize) ?? Number(event.target.value);
      updateThemeDraft({ codeFontSize: size }, { delayMs: 0 });
    });

    for (const button of $$("[data-reduced-motion]")) {
      button.addEventListener("click", () => {
        updateThemeDraft({ reducedMotion: button.dataset.reducedMotion }, { delayMs: 0 });
      });
    }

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
    $("#default-tool-auto-approve")?.addEventListener("change", async (event) => {
      const toggle = event.currentTarget;
      if (toggle.checked && !(await globalThis.codepetDialog.confirm(uiText("새 스레드에서 도구를 자동 승인할까요?\n이 PC에서 쓰기 권한으로 새로 시작하는 모든 프로젝트의 CLI가 명령 실행과 파일 변경을 개별 확인 없이 진행합니다. 기존 스레드와 원격에서 만든 스레드는 그대로 유지됩니다."),
        { confirmLabel: uiText("켜기") }))) {
        toggle.checked = false;
        return;
      }
      generalDraft.defaultToolAutoApprove = toggle.checked;
      void queueSettingsSave({ defaultToolAutoApprove: toggle.checked });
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
      scheduleThemeAutoSave(0);
    });
    fontSizeInput.addEventListener("input", () => {
      selectedFontSize = Number(fontSizeInput.value) || 12;
      themeDraft = { ...themeDraft, fontSize: selectedFontSize };
      updateFontPreview();
      scheduleThemeAutoSave(180);
    });
    fontSizeInput.addEventListener("change", () => {
      selectedFontSize = Number(fontSizeInput.value) || 12;
      themeDraft = { ...themeDraft, fontSize: selectedFontSize };
      updateFontPreview();
      scheduleThemeAutoSave(0);
    });
    for (const select of $$("[data-busy-message-mode]")) {
      select.addEventListener("change", () => {
        const providerId = select.dataset.busyMessageMode;
        busyMessageModeDraft.set(providerId, select.value);
        void queueSettingsSave({ busyMessageMode: { [providerId]: select.value } });
      });
    }
  }

  function registerCliDiagnosticsControls() {
    const doctorButton = $("#settings-open-doctor");
    const refreshButton = $("#settings-refresh-providers");
    const refreshStatus = $("#settings-refresh-providers-status");
    let refreshingProviders = false;

    doctorButton?.addEventListener("click", () => {
      const doctorBackdrop = document.getElementById("doctor-backdrop");
      const detail = { handled: false };
      const event = new CustomEvent("codepet:open-doctor", { cancelable: true, detail });
      document.dispatchEvent(event);
      const opened = event.defaultPrevented || detail.handled || Boolean(doctorBackdrop && !doctorBackdrop.hidden);
      if (!opened) {
        showError(uiText("환경 진단을 열지 못했습니다. 채팅 창에서 다시 시도해 주세요."));
      }
    });

    refreshButton?.addEventListener("click", () => {
      if (refreshingProviders) return;
      refreshingProviders = true;
      setButtonBusy(refreshButton, true, uiText("확인 중…"));
      if (refreshStatus) refreshStatus.textContent = uiText("설치된 CLI를 다시 확인하고 있습니다.");

      let settled = false;
      let timer = null;
      const done = (ok, message) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        refreshingProviders = false;
        setButtonBusy(refreshButton, false);
        if (ok) {
          hideError();
          if (refreshStatus) refreshStatus.textContent = message || uiText("CLI 탐지를 새로 고쳤습니다.");
        } else {
          const errorMessage = message || uiText("CLI를 다시 탐지하지 못했습니다.");
          if (refreshStatus) refreshStatus.textContent = errorMessage;
          showError(errorMessage);
        }
      };

      const timeoutMs = Number.isFinite(providerRefreshTimeoutMs)
        ? providerRefreshTimeoutMs
        : (embedded ? 60000 : 800);
      timer = setTimeout(() => {
        done(false, uiText("CLI 다시 탐지 응답이 없습니다. 채팅 창에서 다시 시도해 주세요."));
      }, timeoutMs);

      const event = new CustomEvent("codepet:refresh-providers", {
        cancelable: true,
        detail: { done },
      });
      document.dispatchEvent(event);
    });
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

    for (const input of $$("[data-taskbar-pref]")) {
      input.addEventListener("change", () => {
        void queueSettingsSave({ [input.dataset.taskbarPref]: input.checked });
      });
    }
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
      if (state) state.appearance = { ...state.appearance, ...appearance };
      if (saveInFlight || pendingSavePatch || saveDebounceTimer) return;
      if ($("#hide-desktop-pet") && Object.hasOwn(appearance || {}, "hideDesktopPet")) {
        $("#hide-desktop-pet").checked = Boolean(appearance.hideDesktopPet);
      }
      if ($("#work-mode") && Object.hasOwn(appearance || {}, "workMode")) {
        $("#work-mode").checked = Boolean(appearance.workMode);
      }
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
    bgPicker.addEventListener("change", () => {
      bgInput.value = bgPicker.value;
      updateLiveColors();
      void queueSettingsSave({ bubbleBgColor: bgInput.value.trim() || null });
    });
    textPicker.addEventListener("input", () => {
      textInput.value = textPicker.value;
      updateLiveColors();
    });
    textPicker.addEventListener("change", () => {
      textInput.value = textPicker.value;
      updateLiveColors();
      void queueSettingsSave({ bubbleTextColor: textInput.value.trim() || null });
    });

    bgInput.addEventListener("input", () => {
      const val = bgInput.value.trim();
      if (/^#[0-9a-fA-F]{6}$/.test(val) || /^#[0-9a-fA-F]{3}$/.test(val) || /^#[0-9a-fA-F]{8}$/.test(val)) {
        bgPicker.value = val.slice(0, 7);
      }
      updateLiveColors();
    });
    bgInput.addEventListener("change", () => {
      const val = bgInput.value.trim();
      if (/^#[0-9a-fA-F]{6}$/.test(val) || /^#[0-9a-fA-F]{3}$/.test(val) || /^#[0-9a-fA-F]{8}$/.test(val)) {
        bgPicker.value = val.slice(0, 7);
      }
      updateLiveColors();
      void queueSettingsSave({ bubbleBgColor: val || null });
    });
    textInput.addEventListener("input", () => {
      const val = textInput.value.trim();
      if (/^#[0-9a-fA-F]{6}$/.test(val) || /^#[0-9a-fA-F]{3}$/.test(val)) {
        textPicker.value = val.slice(0, 7);
      }
      updateLiveColors();
    });
    textInput.addEventListener("change", () => {
      const val = textInput.value.trim();
      if (/^#[0-9a-fA-F]{6}$/.test(val) || /^#[0-9a-fA-F]{3}$/.test(val)) {
        textPicker.value = val.slice(0, 7);
      }
      updateLiveColors();
      void queueSettingsSave({ bubbleTextColor: val || null });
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
    const actions = createElement("div", "instruction-foot-actions");
    const insertLocal = createElement("button", "button button-compact", uiText("로컬 전용 구역 넣기"));
    insertLocal.type = "button";
    insertLocal.disabled = Boolean(item.error);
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
    insertLocal.addEventListener("click", () => {
      const startMarker = "<!-- codepet:local-only:start -->";
      const endMarker = "<!-- codepet:local-only:end -->";
      const base = editor.value.replace(/\s+$/, "");
      const snippet = `${startMarker}\n\n${endMarker}\n`;
      editor.value = base ? `${base}\n\n${snippet}` : snippet;
      const cursor = editor.value.length - (`\n${endMarker}\n`).length;
      editor.focus();
      editor.setSelectionRange?.(cursor, cursor);
      sync();
    });
    save.addEventListener("click", async () => {
      setButtonBusy(save, true, uiText("저장 중…"));
      try {
        const response = await api.saveInstruction({ id: item.id, text: editor.value, mtimeMs });
        if (!response?.ok) throw new Error(responseError(response, uiText("지침을 저장하지 못했습니다.")));
        mtimeMs = response.data.mtimeMs;
        saved = editor.value = response.data.text;
        card.classList.remove("is-dirty");
        status.textContent = uiText("저장했어요");
        void instructionsSyncController?.reload?.();
      } catch (error) {
        showError(error.message || String(error));
      } finally {
        setButtonBusy(save, false);
      }
    });
    actions.append(insertLocal, save);
    foot.append(status, actions);
    card.append(head, editor, foot);
    return card;
  }

  async function reloadCleanInstructions(appliedIds = []) {
    if (!instructionsLoaded) return;
    const list = $("#instruction-list");
    if (!list) return;
    try {
      const response = await api.instructions();
      if (!response?.ok) return;
      const byId = new Map(response.data.map((entry) => [entry.id, entry]));
      for (const id of appliedIds) {
        const existing = list.querySelector(`.instruction-card[data-agent="${id}"]`);
        const fresh = byId.get(id);
        if (!existing || !fresh || existing.classList.contains("is-dirty")) continue;
        existing.replaceWith(renderInstruction(fresh));
      }
    } catch {}
  }

  async function loadInstructions() {
    const list = $("#instruction-list");
    const button = $("#refresh-instructions");
    const dirty = list.querySelector(".instruction-card.is-dirty");
    if (dirty && !(await globalThis.codepetDialog.confirm(uiText("저장하지 않은 지침이 있어요. 다시 불러오면 사라집니다. 계속할까요?"),
      { danger: true }))) return;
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
    registerCliDiagnosticsControls();
    registerProviderControls();
    registerLocalModelControls();
    registerAppearanceUpdates();
    registerUpdateControls();
    globalThis.settingsMemorySync?.mountMemorySyncSettings?.($("#memory-sync-section"), {
      api: window.settingsApi?.memorySync || window.chatApi?.memorySync || null,
      showError,
    });
    instructionsSyncController = globalThis.settingsInstructionsSync?.mountInstructionsSyncSettings?.($("#instructions-sync-panel"), {
      api: window.settingsApi?.instructionsSync || null,
      hasDirtyInstructions: () => Boolean($("#instruction-list")?.querySelector(".instruction-card.is-dirty")),
      onRemoteApplied: (ids) => void reloadCleanInstructions(ids),
      showError,
    }) || null;
    globalThis.settingsRemoteAccess?.mountRemoteAccessSettings?.($("#remote-access-section"), {
      api: window.settingsApi?.remote || window.chatApi?.remote || null,
      showError,
    });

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
      localPreset.disabled = !state.apiPresets?.length;
      updateApiKeyHint(null);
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
    const autoDescription = $("#auto-update-description");
    const version = $("#app-version");
    let checking = false;
    let busy = false;
    let ready = false;
    let currentVersion = version.textContent;
    let latestVersion;
    let actionLabel = uiText("새 버전 다운로드");
    function syncFeedback(text) {
      feedback.textContent = text;
      if (generalFeedback) generalFeedback.textContent = text;
    }
    function renderProgress(update) {
      ready = update?.phase === "ready";
      busy = ["downloading", "verifying", "restarting"].includes(update?.phase);
      button.disabled = busy;
      checkButton.disabled = checking || busy;
      button.setAttribute("aria-busy", String(busy));
      const label = update?.phase === "downloading" ? uiText`다운로드 ${update.percent || 0}%`
        : update?.phase === "verifying" ? uiText("파일 확인 중…")
          : update?.phase === "restarting" ? uiText("재시작 중…") : null;
      version.textContent = label || currentVersion;
      button.title = label || (ready
        ? (latestVersion ? uiText`새 버전 ${latestVersion} 설치 및 재시작` : uiText("설치 및 재시작"))
        : actionLabel);
      button.setAttribute("aria-label", button.title);
      if (busy || ready) button.hidden = false;
      if (ready) syncFeedback(uiText("다운로드 및 검증 완료. 설치하면 CodePet이 재시작합니다."));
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
        latestVersion = result?.latestVersion;
        if (autoDescription && result?.automatic) autoDescription.textContent = uiText("새 버전을 미리 받아 검증합니다. 설치를 누르면 재시작합니다.");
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
        if (!ready) syncFeedback(statusText);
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
      renderProgress(ready ? { phase: "verifying" } : { phase: "downloading", percent: 0 });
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
