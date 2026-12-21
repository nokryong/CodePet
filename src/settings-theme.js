(function attachSettingsTheme(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.settingsTheme = api;
})(globalThis, () => {
  const defaultUiText = typeof module === "object" && module.exports ? require("./ui-i18n").t : globalThis.uiText;

  function createSettingsTheme(ctx) {
    const {
      api,
      themeApi,
      embedded,
      rootElement,
      $,
      $$,
      replaceOptions,
      setSegmentedValue,
      queueSettingsSave,
    } = ctx;
    const uiText = ctx.uiText || defaultUiText;
    const fontSelect = $("#font");
    const fontSearch = $("#font-search");
    const fontSizeInput = $("#font-size");
    const fontSizeValue = $("#font-size-value");

    let installedFonts = [];
    let fontsReady = false;
    let fontsFailed = false;
    let lastFontRender = null;
    let fontSearchTimer = null;
    let fontPreviewFrame = null;
    let fontListVisible = false;
    const previewedFontOptions = new Set();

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
      const state = ctx.getState();
      return {
        ...(state?.appearance || {}),
        ...ctx.getThemeDraft(),
        fontFamily: ctx.getSelectedFont() || "",
        fontSize: ctx.getSelectedFontSize(),
      };
    }

    function updateFontPreview() {
      const selectedFont = ctx.getSelectedFont();
      const selectedFontSize = ctx.getSelectedFontSize();
      $("#font-preview-name").textContent = selectedFont || uiText("시스템 기본");
      fontSizeInput.value = String(selectedFontSize);
      fontSizeValue.value = `${selectedFontSize}px`;
      applyAppearance(currentThemePreviewPayload(), selectedFont);
    }

    function renderFonts() {
      const selectedFont = ctx.getSelectedFont();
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
        ctx.setSelectedFont(resolveInstalledFontFamily(ctx.getSelectedFont()));
      } catch {
        fontsFailed = true;
      }
      if (ctx.getState()) renderFonts();
    }

    function renderThemeControls() {
      const themeDraft = ctx.getThemeDraft();
      const selectedFontSize = ctx.getSelectedFontSize();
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
      if (!ctx.getState()) return;
      const selectedFontSize = ctx.getSelectedFontSize();
      queueSettingsSave({
        ...ctx.getThemeDraft(),
        fontFamily: ctx.getSelectedFont() || null,
        fontSize: selectedFontSize,
      }, { delayMs });
    }

    function updateThemeDraft(patch, { autoSave = true, delayMs = 180 } = {}) {
      ctx.setThemeDraft({ ...ctx.getThemeDraft(), ...patch });
      if (Object.hasOwn(patch, "fontSize")) {
        ctx.setSelectedFontSize(Number(patch.fontSize) || 12);
      }
      renderThemeControls();
      applyAppearance(currentThemePreviewPayload(), ctx.getSelectedFont());
      if (autoSave) scheduleThemeAutoSave(delayMs);
    }

    function syncBubbleBgControl() {
      const bgVal = ctx.getState()?.appearance?.bubbleBgColor || "";
      $("#bubble-bg-color").value = bgVal;
      if (/^#[0-9a-fA-F]{6}$/.test(bgVal) || /^#[0-9a-fA-F]{3}$/.test(bgVal) || /^#[0-9a-fA-F]{8}$/.test(bgVal)) {
        $("#bubble-bg-picker").value = bgVal.slice(0, 7);
      } else {
        $("#bubble-bg-picker").value = "#ffffff";
      }
    }

    function syncBubbleTextControl() {
      const textVal = ctx.getState()?.appearance?.bubbleTextColor || "";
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
          ctx.setThemeDraft({ ...ctx.getThemeDraft(), accentPreset: "default", accentColor: "" });
          applyAppearance(currentThemePreviewPayload(), ctx.getSelectedFont());
        } else if (hex) {
          ctx.setThemeDraft({ ...ctx.getThemeDraft(), accentPreset: "custom", accentColor: hex });
          $("#accent-preset").value = "custom";
          $("#accent-color-picker").value = hex;
          applyAppearance(currentThemePreviewPayload(), ctx.getSelectedFont());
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
          ctx.setThemeDraft(themeApi ? themeApi.normalizeThemeSettings(ctx.getState()?.appearance) : ctx.getThemeDraft());
          renderThemeControls();
          applyAppearance(currentThemePreviewPayload(), ctx.getSelectedFont());
        }
      });

      $("#reset-theme").addEventListener("click", () => {
        const defaults = themeApi ? { ...themeApi.DEFAULT_THEME_SETTINGS } : { fontSize: 12 };
        ctx.setSelectedFont("");
        ctx.setSelectedFontSize(defaults.fontSize);
        ctx.setThemeDraft(defaults);
        renderThemeControls();
        renderFonts();
        applyAppearance(currentThemePreviewPayload(), "");
        scheduleThemeAutoSave(0);
      });

      $("#ui-font-size").addEventListener("input", (event) => {
        const raw = Number(event.target.value);
        if (Number.isFinite(raw) && raw >= 11 && raw <= 18) {
          ctx.setThemeDraft({ ...ctx.getThemeDraft(), uiFontSize: Math.round(raw) });
          applyAppearance(currentThemePreviewPayload(), ctx.getSelectedFont());
        }
      });
      $("#ui-font-size").addEventListener("change", (event) => {
        const size = themeApi?.normalizeUiFontSize?.(event.target.value, ctx.getThemeDraft().uiFontSize) ?? Number(event.target.value);
        if (Number.isFinite(size)) updateThemeDraft({ uiFontSize: size }, { delayMs: 0 });
      });

      $("#code-font-size").addEventListener("input", (event) => {
        const size = themeApi?.normalizeCodeFontSize?.(event.target.value, ctx.getThemeDraft().codeFontSize) ?? Number(event.target.value);
        updateThemeDraft({ codeFontSize: size }, { delayMs: 180 });
      });
      $("#code-font-size").addEventListener("change", (event) => {
        const size = themeApi?.normalizeCodeFontSize?.(event.target.value, ctx.getThemeDraft().codeFontSize) ?? Number(event.target.value);
        updateThemeDraft({ codeFontSize: size }, { delayMs: 0 });
      });

      for (const button of $$("[data-reduced-motion]")) {
        button.addEventListener("click", () => {
          updateThemeDraft({ reducedMotion: button.dataset.reducedMotion }, { delayMs: 0 });
        });
      }

      if (typeof window.matchMedia === "function") {
        const media = window.matchMedia("(prefers-color-scheme: dark)");
        media.addEventListener?.("change", () => {
          if (ctx.getThemeDraft().colorMode === "system") {
            renderThemeControls();
            applyAppearance(currentThemePreviewPayload(), ctx.getSelectedFont());
          }
        });
      }
    }

    function registerFontControls() {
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
        ctx.setSelectedFont(fontSelect.value);
        updateFontPreview();
        scheduleFontPreviews();
        scheduleThemeAutoSave(0);
      });
      fontSizeInput.addEventListener("input", () => {
        const nextSize = Number(fontSizeInput.value) || 12;
        ctx.setSelectedFontSize(nextSize);
        ctx.setThemeDraft({ ...ctx.getThemeDraft(), fontSize: nextSize });
        updateFontPreview();
        scheduleThemeAutoSave(180);
      });
      fontSizeInput.addEventListener("change", () => {
        const nextSize = Number(fontSizeInput.value) || 12;
        ctx.setSelectedFontSize(nextSize);
        ctx.setThemeDraft({ ...ctx.getThemeDraft(), fontSize: nextSize });
        updateFontPreview();
        scheduleThemeAutoSave(0);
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
    }

    function registerAppearanceUpdates() {
      api.onAppearance((appearance) => {
        const state = ctx.getState();
        if (state) state.appearance = { ...state.appearance, ...appearance };
        if (ctx.hasActiveSave()) return;
        if ($("#hide-desktop-pet") && Object.hasOwn(appearance || {}, "hideDesktopPet")) {
          $("#hide-desktop-pet").checked = Boolean(appearance.hideDesktopPet);
        }
        if ($("#work-mode") && Object.hasOwn(appearance || {}, "workMode")) {
          $("#work-mode").checked = Boolean(appearance.workMode);
        }
        if (Number.isFinite(Number(appearance?.fontSize))) {
          const nextSize = Number(appearance.fontSize);
          ctx.setSelectedFontSize(nextSize);
          fontSizeInput.value = String(nextSize);
          fontSizeValue.value = `${nextSize}px`;
        }
        if (themeApi && appearance) {
          ctx.setThemeDraft(themeApi.normalizeThemeSettings({ ...ctx.getThemeDraft(), ...appearance }));
          renderThemeControls();
        }
        applyAppearance(appearance, appearance?.fontFamily ?? ctx.getSelectedFont());
      });
    }

    return {
      quoteFontFamily,
      createFontOption,
      scheduleFontPreviews,
      syncThemeAttributes,
      applyAppearance,
      resolveInstalledFontFamily,
      currentThemePreviewPayload,
      updateFontPreview,
      renderFonts,
      loadFonts,
      renderThemeControls,
      scheduleThemeAutoSave,
      updateThemeDraft,
      syncBubbleBgControl,
      syncBubbleTextControl,
      syncBubbleColorControls,
      registerThemeControls,
      registerFontControls,
      registerColorPickerControls,
      registerAppearanceUpdates,
    };
  }

  return { createSettingsTheme };
});
