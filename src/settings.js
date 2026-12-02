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
    closeToTray: true,
    autoUpdate: true,
    notifyOnComplete: true,
    sendKey: "enter",
    defaultPermissionMode: "chat",
    defaultWorkspaceMode: "local",
  };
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
    target.dataset.fullWidth = String(theme.fullWidth);
    target.dataset.diffDisplay = theme.diffDisplay;
    target.dataset.pointerCursor = String(theme.pointerCursor);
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
    toastElement.textContent = String(message || "오류가 발생했습니다.");
    toastElement.hidden = false;
    toastTimer = setTimeout(hideError, 4500);
  }

  function responseError(response, fallback) {
    return response?.error || fallback;
  }

  function setButtonBusy(button, busy, busyLabel = "처리 중…") {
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
    $("#font-preview-name").textContent = selectedFont || "시스템 기본";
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
    const options = [createFontOption("시스템 기본", "")];

    if (selectedFont && !filteredFonts.includes(selectedFont)) {
      options.push(createFontOption(`${selectedFont} · 현재`, selectedFont));
    }
    options.push(...filteredFonts.map((font) => createFontOption(font, font)));
    if (fontsReady && query && filteredFonts.length === 0) {
      const empty = new Option("검색 결과 없음", "__empty__");
      empty.disabled = true;
      options.push(empty);
    }

    replaceOptions(fontSelect, options, selectedFont);
    previewedFontOptions.clear();
    fontSelect.setAttribute("aria-busy", String(!fontsReady && !fontsFailed));
    $("#font-count").textContent = !fontsReady ? (fontsFailed ? "조회 실패" : "불러오는 중") : query
      ? `${filteredFonts.length} / ${installedFonts.length}개`
      : `${installedFonts.length}개`;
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

    const effectiveBg = themeDraft.bgColor || activePalette.page || "#ffffff";
    $("#bg-color-picker").value = effectiveBg;
    $("#bg-color").value = themeDraft.bgColor || "";
    $("#clear-bg-color").hidden = !themeDraft.bgColor;

    const effectiveFg = themeDraft.fgColor || activePalette.ink || "#171717";
    $("#fg-color-picker").value = effectiveFg;
    $("#fg-color").value = themeDraft.fgColor || "";
    $("#clear-fg-color").hidden = !themeDraft.fgColor;

    $("#ui-font-size").value = String(themeDraft.uiFontSize);
    fontSizeInput.value = String(selectedFontSize);
    fontSizeValue.value = `${selectedFontSize}px`;
    $("#code-font-size").value = String(themeDraft.codeFontSize);
    $("#code-font-size-value").value = `${themeDraft.codeFontSize}px`;
    setSegmentedValue("[data-reduced-motion]", "reducedMotion", themeDraft.reducedMotion);
    $("#theme-contrast").value = String(themeDraft.contrast);
    $("#theme-contrast-value").value = String(themeDraft.contrast);
    $("#full-width").checked = Boolean(themeDraft.fullWidth);
    setSegmentedValue("[data-diff-display]", "diffDisplay", themeDraft.diffDisplay);
    $("#pointer-cursor").checked = themeDraft.pointerCursor !== false;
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
      if (!response?.ok) throw new Error(responseError(response, "테마를 저장하지 못했습니다."));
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
      new Option("CLI 설정 따름", "default"),
      ...models.map(({ id, label }) => new Option(label || id, id)),
    ];
    const selectedModel = models.find(({ id }) => id === model);
    if (!selectedModel && model !== "default") {
      const missing = new Option(`${model} (저장됨 · 목록에 없음)`, model);
      missing.disabled = true;
      modelOptions.push(missing);
    }
    replaceOptions(modelSelect, modelOptions, model);
    modelSelect.disabled = !models.length && model === "default";
    modelSelect.title = models.length ? "" : provider?.reason || "모델 목록을 새로고침해 주세요.";

    const efforts = selectedModel?.efforts || [];
    const effortOptions = [new Option("CLI 설정 따름", "default"), ...efforts.map((id) => new Option(effortLabel(id), id))];
    if (effort !== "default" && !efforts.includes(effort)) {
      const missing = new Option(`${effortLabel(effort)} (저장됨 · 지원 확인 불가)`, effort);
      missing.disabled = true;
      effortOptions.push(missing);
    }
    replaceOptions(effortSelect, effortOptions, effort);
    effortSelect.disabled = !selectedModel || (!efforts.length && effort === "default");
    effortSelect.title = efforts.length ? "" : "선택한 모델에 별도로 제공되는 추론 단계가 없습니다.";
    const fast = group.querySelector('[name="fastMode"]');
    if (fast) {
      fast.disabled = !provider?.fastModels?.includes(model);
      const label = fast.closest(".agent-fast-toggle");
      const title = fast.disabled ? "고속 모드를 지원하는 모델을 선택하세요." : "고속 모드 · 사용량·요금이 더 높을 수 있습니다.";
      fast.title = title;
      if (label) label.title = title;
    }
  }

  async function loadChatModels(force = false) {
    const button = $("#refresh-chat-models");
    const status = $("#chat-models-status");
    setButtonBusy(button, true, "조회 중…");
    status.hidden = false;
    status.textContent = "설치된 CLI에서 모델 목록을 확인하고 있습니다.";
    try {
      const response = await api.chatModels(force);
      if (!response?.ok) throw new Error(responseError(response, "모델 목록을 불러오지 못했습니다."));
      chatModelCatalog.clear();
      for (const provider of response.data) chatModelCatalog.set(provider.id, provider);
      for (const group of root.querySelectorAll("[data-chat-provider]")) {
        fillChatModelChoices(group, group.querySelector('[name="model"]').value, group.querySelector('[name="effort"]').value);
      }
      status.hidden = [...chatModelCatalog.values()].some((provider) => provider.available);
      if (!status.hidden) status.textContent = "사용 가능한 모델 목록이 없습니다. CLI 설치와 로그인을 확인해 주세요.";
    } catch {
      status.textContent = "모델 목록을 불러오지 못했습니다. 다시 새로고침해 주세요.";
    } finally {
      setButtonBusy(button, false);
    }
  }

  function renderChatDefaults() {
    const groups = (state.chatPetProviders || []).map(({ id, name }) => {
      const row = createElement("div", "agent-defaults-row");
      row.dataset.chatProvider = id;

      const cliCell = createElement("div", "agent-defaults-cli");
      cliCell.append(
        createElement("span", "agent-defaults-cli-badge", name.slice(0, 1)),
        createElement("span", "agent-defaults-cli-name", name)
      );

      const identity = state.chatAgentDefaults?.[id] || {};
      const identityPair = createElement("div", "agent-defaults-pair");
      const nameInput = createElement("input");
      nameInput.type = "text";
      nameInput.name = "name";
      nameInput.maxLength = 40;
      nameInput.placeholder = name;
      nameInput.title = `${name} 표시 이름`;
      nameInput.setAttribute("aria-label", `${name} 표시 이름`);
      nameInput.defaultValue = identity.name || "";

      const mentionInput = createElement("input");
      mentionInput.type = "text";
      mentionInput.name = "mention";
      mentionInput.maxLength = 41;
      mentionInput.spellcheck = false;
      mentionInput.placeholder = `@${id}`;
      mentionInput.title = `${name} 호출명 (@)`;
      mentionInput.setAttribute("aria-label", `${name} 호출명`);
      mentionInput.defaultValue = identity.mention || "";
      identityPair.append(nameInput, mentionInput);

      const petCell = createElement("div", "agent-defaults-pet-cell");
      const petSelect = createElement("select");
      petSelect.dataset.chatPetProvider = id;
      petSelect.setAttribute("aria-label", `${name} 채팅 펫`);
      const options = [new Option("기본 프로필", ""), ...state.pets.map(({ key, label }) => new Option(label, key))];
      const saved = state.chatPetKeys?.[id];
      const selected = state.pets.some((pet) => pet.key === saved) ? saved : "";
      replaceOptions(petSelect, options, selected);
      petSelect.dataset.savedValue = selected;
      petCell.append(petSelect);

      const modelPair = createElement("div", "agent-defaults-model-pair");
      const modelSelect = createElement("select");
      modelSelect.name = "model";
      modelSelect.setAttribute("aria-label", `${name} 기본 모델`);
      const effortSelect = createElement("select");
      effortSelect.name = "effort";
      effortSelect.setAttribute("aria-label", `${name} 기본 추론`);
      const savedDefaults = state.chatModelDefaults?.[id];
      modelSelect.dataset.savedValue = savedDefaults?.model || "default";
      effortSelect.dataset.savedValue = savedDefaults?.effort || "default";
      modelPair.append(modelSelect, effortSelect);

      const fastCell = createElement("div", "agent-fast-cell");
      let fastInput = null;
      if (id === "codex" || id === "claude") {
        const fastLabel = createElement("label", "agent-fast-toggle");
        fastLabel.title = `${name} 고속 모드`;
        fastInput = createElement("input");
        fastInput.type = "checkbox";
        fastInput.name = "fastMode";
        fastInput.setAttribute("aria-label", `${name} 고속 모드`);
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
    $("#autostart").checked = Boolean(state.autoStart);
    $("#close-to-tray").checked = generalDraft.closeToTray !== false;
    $("#auto-update").checked = generalDraft.autoUpdate !== false;
    $("#notify-on-complete").checked = generalDraft.notifyOnComplete !== false;
    setSegmentedValue("[data-send-key]", "sendKey", generalDraft.sendKey);
    $("#default-permission-mode").value = generalDraft.defaultPermissionMode;
    setSegmentedValue("[data-workspace-mode]", "workspaceMode", generalDraft.defaultWorkspaceMode);

    // Pet panel
    replaceOptions(
      $("#pet"),
      state.pets.map((pet) => new Option(pet.label, pet.key)),
      state.petKey
    );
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

  function createGrokDockerRow(provider) {
    const status = provider.dockerRead;
    const hostSync = status.loginMode === "host-sync";
    const row = createElement("article", "list-row docker-runtime-row");
    const identity = createElement("div", "list-identity");
    identity.appendChild(createElement("span", "account-avatar", "D"));

    const copy = createElement("div", "list-copy");
    const titleRow = createElement("span");
    titleRow.appendChild(createElement("strong", "", "Docker 워크스페이스"));
    if (status.authenticated) titleRow.appendChild(createElement("span", "active-chip", "연결됨"));
    copy.append(
      titleRow,
      createElement("small", "", status.reason || "프로젝트 하나만 읽기 전용으로 격리합니다.")
    );
    identity.appendChild(copy);

    let actionLabel = hostSync ? "인증 동기화" : "Docker 로그인";
    if (status.available === false) actionLabel = "사용 불가";
    else if (status.authenticated) actionLabel = hostSync ? "다시 동기화" : "다시 로그인";
    const button = createElement("button", "button", actionLabel);
    button.type = "button";
    button.disabled = status.available === false;
    button.addEventListener("click", () =>
      runAccountAction({ provider: provider.id, action: "docker-login" }, button)
    );
    row.append(identity, button);
    return row;
  }

  function createProviderGroup(provider) {
    const group = createElement("section", "provider-group");
    const heading = createElement("header", "provider-heading");
    const title = createElement("div", "provider-title");
    title.append(
      createElement("span", "provider-mark", provider.label.slice(0, 1)),
      createElement("h2", "", provider.label)
    );

    const addButton = createElement("button", "button", "계정 추가");
    addButton.type = "button";
    addButton.addEventListener("click", () =>
      runAccountAction({ provider: provider.id, action: "login" }, addButton)
    );
    heading.append(title, addButton);
    group.appendChild(heading);

    const list = createElement("div", "stack-list");
    if (provider.id === "grok" && provider.dockerRead) {
      list.appendChild(createGrokDockerRow(provider));
    }
    if (!provider.accounts?.length) {
      list.appendChild(createEmptyState("저장된 계정 없음"));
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
      if (account.active) titleRow.appendChild(createElement("span", "active-chip", "현재"));
      copy.appendChild(titleRow);
      if (account.plan) copy.appendChild(createElement("small", "", account.plan));
      identity.appendChild(copy);

      const actions = createElement("div", "list-actions");
      const switchButton = createElement("button", "button", account.active ? "사용 중" : "전환");
      switchButton.type = "button";
      switchButton.disabled = account.active;
      switchButton.addEventListener("click", () =>
        runAccountAction(
          { provider: provider.id, action: "switch", profileKey: account.key },
          switchButton
        )
      );
      actions.appendChild(switchButton);

      const deleteButton = createElement("button", "button danger-button", "삭제");
      deleteButton.type = "button";
      deleteButton.disabled = account.active;
      deleteButton.addEventListener("click", () => {
        const accountLabel = account.email || account.label || provider.label;
        if (!window.confirm(`"${accountLabel}" 저장 계정을 삭제할까요?`)) return;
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
    return `${new Intl.DateTimeFormat("ko-KR", {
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
      createElement("strong", "", `${remaining}% 남음`)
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
        card.appendChild(createElement("p", "usage-error", "한도 정보 없음"));
      } else {
        for (const gauge of item.gauges) card.appendChild(createUsageGauge(gauge));
      }
      container.appendChild(card);
    }
  }

  function renderAll(options = {}) {
    renderGeneral(options);
    renderAccounts();
    renderUsage();
  }

  async function runAccountAction(input, sourceButton) {
    const busyLabel = input.action === "switch"
      ? "전환 중…"
      : input.action === "delete"
        ? "삭제 중…"
        : input.action === "docker-login"
          ? "준비 중…"
          : "여는 중…";
    setButtonBusy(sourceButton, true, busyLabel);
    try {
      const response = await api.account(input);
      if (!response?.ok) throw new Error(responseError(response, "계정 작업에 실패했습니다."));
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
    setButtonBusy(sourceButton, true, "적용 중…");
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
      const response = await api.save({
        ...themeDraft,
        fontFamily: selectedFont || null,
        fontSize: selectedFontSize,
        workMode: $("#work-mode").checked,
        ...(petKey !== state.petKey ? { petKey } : {}),
        ...(chatPetChanges.length ? { chatPetKeys: Object.fromEntries(chatPetChanges) } : {}),
        ...(identityChanges.length ? { chatAgentDefaults: Object.fromEntries(identityChanges) } : {}),
        ...(modelChanges.length ? { chatModelDefaults: Object.fromEntries(modelChanges) } : {}),
        chatAutoDelegate: {
          enabled: $("#auto-delegate").checked,
          threshold: Number($("#auto-delegate-threshold").value) || 10,
        },
        activityBubbleMode: $("#bubble-mode").value,
        autoStart: $("#autostart").checked,
        closeToTray: $("#close-to-tray").checked,
        autoUpdate: $("#auto-update").checked,
        notifyOnComplete: $("#notify-on-complete").checked,
        sendKey: generalDraft.sendKey,
        defaultPermissionMode: $("#default-permission-mode").value,
        defaultWorkspaceMode: generalDraft.defaultWorkspaceMode,
        bubbleBgColor: $("#bubble-bg-color").value.trim() || null,
        bubbleTextColor: $("#bubble-text-color").value.trim() || null,
      });
      if (!response?.ok) throw new Error(responseError(response, "설정을 적용하지 못했습니다."));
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

    $("#bg-color-picker").addEventListener("input", (event) => {
      updateThemeDraft({ bgColor: event.target.value }, { delayMs: 180 });
    });

    $("#bg-color").addEventListener("input", (event) => {
      const raw = event.target.value.trim();
      if (!raw) {
        updateThemeDraft({ bgColor: "" }, { delayMs: 220 });
        return;
      }
      const hex = themeApi?.normalizeHexColor?.(raw) || "";
      if (hex) updateThemeDraft({ bgColor: hex }, { delayMs: 220 });
    });

    $("#clear-bg-color").addEventListener("click", () => {
      updateThemeDraft({ bgColor: "" }, { delayMs: 40 });
    });

    $("#fg-color-picker").addEventListener("input", (event) => {
      updateThemeDraft({ fgColor: event.target.value }, { delayMs: 180 });
    });

    $("#fg-color").addEventListener("input", (event) => {
      const raw = event.target.value.trim();
      if (!raw) {
        updateThemeDraft({ fgColor: "" }, { delayMs: 220 });
        return;
      }
      const hex = themeApi?.normalizeHexColor?.(raw) || "";
      if (hex) updateThemeDraft({ fgColor: hex }, { delayMs: 220 });
    });

    $("#clear-fg-color").addEventListener("click", () => {
      updateThemeDraft({ fgColor: "" }, { delayMs: 40 });
    });

    const advancedToggle = $("#toggle-theme-advanced");
    const advancedPanel = $("#theme-advanced");
    advancedToggle.addEventListener("click", () => {
      const expanded = advancedPanel.hidden;
      advancedPanel.hidden = !expanded;
      advancedToggle.setAttribute("aria-expanded", String(expanded));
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

    $("#theme-contrast").addEventListener("input", (event) => {
      const contrast = themeApi?.normalizeContrast?.(event.target.value, 50) ?? Number(event.target.value);
      updateThemeDraft({ contrast }, { delayMs: 180 });
    });

    $("#full-width").addEventListener("change", (event) => {
      updateThemeDraft({ fullWidth: event.target.checked }, { delayMs: 40 });
    });

    for (const button of $$("[data-diff-display]")) {
      button.addEventListener("click", () => {
        updateThemeDraft({ diffDisplay: button.dataset.diffDisplay }, { delayMs: 40 });
      });
    }

    $("#pointer-cursor").addEventListener("change", (event) => {
      updateThemeDraft({ pointerCursor: event.target.checked }, { delayMs: 40 });
    });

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
  }

  function registerProviderControls() {
    $("#refresh-accounts").addEventListener("click", async (event) => {
      const button = event.currentTarget;
      setButtonBusy(button, true, "확인 중…");
      try {
        const response = await api.get();
        if (!response?.ok) throw new Error(responseError(response, "계정을 확인하지 못했습니다."));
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
      setButtonBusy(button, true, "확인 중…");
      try {
        const response = await api.usage();
        if (!response?.ok) throw new Error(responseError(response, "사용량을 확인하지 못했습니다."));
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
        btn.setAttribute("aria-label", "이전 크기로 복원");
      } else {
        if (maxIcon) maxIcon.style.display = "block";
        if (restoreIcon) restoreIcon.style.display = "none";
        btn.setAttribute("aria-label", "최대화");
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
    editor.setAttribute("aria-label", `${item.label} 전역 지침`);
    editor.placeholder = item.exists ? "" : "아직 파일이 없어요. 내용을 적고 저장하면 새로 만들어요.";
    const foot = createElement("div", "instruction-foot");
    const status = createElement("span", "instruction-status", item.error || (item.exists ? "" : "파일 없음"));
    const save = createElement("button", "button button-primary", "저장");
    save.type = "button";
    save.disabled = Boolean(item.error);
    let mtimeMs = item.mtimeMs || 0;
    let saved = editor.value;
    const sync = () => {
      const dirty = editor.value !== saved;
      card.classList.toggle("is-dirty", dirty);
      if (dirty) status.textContent = "저장하지 않은 변경 사항";
    };
    editor.addEventListener("input", sync);
    save.addEventListener("click", async () => {
      setButtonBusy(save, true, "저장 중…");
      try {
        const response = await api.saveInstruction({ id: item.id, text: editor.value, mtimeMs });
        if (!response?.ok) throw new Error(responseError(response, "지침을 저장하지 못했습니다."));
        mtimeMs = response.data.mtimeMs;
        saved = editor.value = response.data.text;
        card.classList.remove("is-dirty");
        status.textContent = "저장했어요";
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
    if (dirty && !window.confirm("저장하지 않은 지침이 있어요. 다시 불러오면 사라집니다. 계속할까요?")) return;
    setButtonBusy(button, true, "불러오는 중…");
    try {
      const response = await api.instructions();
      if (!response?.ok) throw new Error(responseError(response, "지침을 불러오지 못했습니다."));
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
    registerAppearanceUpdates();
    registerUpdateControls();

    $("#refresh-instructions").addEventListener("click", () => void loadInstructions());
    void loadFonts();
    $("#refresh-chat-models").addEventListener("click", () => void loadChatModels(true));
    void loadChatModels();
    try {
      const settingsResponse = await api.get();
      if (!settingsResponse?.ok) {
        throw new Error(responseError(settingsResponse, "설정을 불러오지 못했습니다."));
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
    let actionLabel = "새 버전 다운로드";
    function syncFeedback(text) {
      feedback.textContent = text;
      if (generalFeedback) generalFeedback.textContent = text;
    }
    function renderProgress(update) {
      busy = ["downloading", "verifying", "restarting"].includes(update?.phase);
      button.disabled = busy;
      checkButton.disabled = checking || busy;
      button.setAttribute("aria-busy", String(busy));
      const label = update?.phase === "downloading" ? `다운로드 ${update.percent || 0}%`
        : update?.phase === "verifying" ? "파일 확인 중…"
          : update?.phase === "restarting" ? "재시작 중…" : null;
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
      syncFeedback("업데이트를 확인하는 중…");
      try {
        const result = await api.checkUpdate(force);
        if (result?.currentVersion) currentVersion = `VERSION ${result.currentVersion}`;
        if (busy) return;
        button.hidden = result?.status !== "available";
        if (!button.hidden) {
          actionLabel = result.automatic ? `새 버전 ${result.latestVersion} 업데이트 후 재시작` : `새 버전 ${result.latestVersion} 다운로드`;
        }
        renderProgress(result?.update);
        let statusText = result?.status === "available" ? `새 버전 ${result.latestVersion}을 사용할 수 있습니다.`
          : result?.status === "up-to-date" ? "최신 버전입니다."
            : "업데이트를 확인하지 못했습니다. 연결을 확인한 뒤 다시 시도해 주세요.";
        if (result?.retryAfterMs) statusText += ` ${Math.ceil(result.retryAfterMs / 1000)}초 후 다시 확인할 수 있습니다.`;
        syncFeedback(statusText);
      } catch {
        button.hidden = true;
        syncFeedback("업데이트를 확인하지 못했습니다. 다시 시도해 주세요.");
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
          showError(responseError(result, "업데이트를 시작하지 못했습니다."));
        } else {
          renderProgress({ phase: result.restarting ? "restarting" : "idle" });
        }
      } catch {
        renderProgress({ phase: "error" });
        showError("업데이트를 시작하지 못했습니다. 다시 시도해 주세요.");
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
