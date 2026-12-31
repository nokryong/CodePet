(function attachSettingsAgents(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.settingsAgents = api;
})(globalThis, () => {
  const defaultUiText = typeof module === "object" && module.exports ? require("./ui-i18n").t : globalThis.uiText;

  function createSettingsAgents(ctx) {
    const {
      api,
      root,
      embedded,
      providerRefreshTimeoutMs,
      effortLabel,
      $,
      $$,
      createElement,
      createBoltIcon,
      replaceOptions,
      setButtonBusy,
      hideError,
      showError,
      responseError,
      queueSettingsSave,
    } = ctx;
    const uiText = ctx.uiText || defaultUiText;
    const doc = ctx.document || globalThis.document;
    const EventCtor = ctx.CustomEvent || globalThis.CustomEvent;
    const chatModelCatalog = new Map();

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
      const state = ctx.getState();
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

    function renderAdditionalAgentChoices() {
      const state = ctx.getState();
      const group = $("#default-additional-agents");
      if (!group || !state) return;
      const saved = new Set(Array.isArray(state.chatAdditionalAgents) ? state.chatAdditionalAgents : []);
      const options = (state.chatPetProviders || []).map(({ id, name, available }) => {
        const label = createElement("label", "additional-agent-option");
        const input = doc.createElement("input");
        input.type = "checkbox";
        input.value = id;
        input.checked = saved.has(id);
        // A logged-out saved CLI can be unchecked, but cannot be newly chosen.
        input.disabled = available === false && !input.checked;
        const title = createElement("span", "", available === false ? uiText`${name} (로그인 필요)` : name);
        input.addEventListener("change", () => {
          void queueSettingsSave({ chatAdditionalAgents: Array.from(group.querySelectorAll("input:checked"), item => item.value) });
        });
        label.append(input, title);
        return label;
      });
      if (!options.length) options.push(createElement("span", "row-copy", uiText("사용 가능한 CLI 없음")));
      group.replaceChildren(...options);
    }

    function previewProviderArtwork(select, id) {
      const portrait = select.parentElement.querySelector("img");
      const art = globalThis.codepetChatArtwork.avatarArtwork(select.value || id);
      portrait.hidden = !art;
      if (art) portrait.src = art.src;
    }

    function syncProviderArtwork(select, id) {
      const state = ctx.getState();
      const character = state.chatAgentDefaults?.[id]?.character;
      const pet = state.chatPetKeys?.[id];
      select.value = globalThis.codepetChatArtwork.isCharacter(character) ? character
        : state.pets.some(item => item.key === pet) ? "pet:" + pet : "";
      previewProviderArtwork(select, id);
    }

    function renderArtworkPreview() {
      const artwork = globalThis.codepetChatArtwork;
      const character = artwork.localCharacter($("#local-character").value);
      const avatar = artwork.avatarArtwork(character);
      const preview = $("#local-character-preview");
      preview.src = avatar.src;
      ctx.syncLocalModelCharacterPreview?.();
      for (const image of $$("[data-model-character]")) {
        const art = artwork.avatarArtwork(image.dataset.modelCharacter || character);
        image.src = art.src;
      }
    }

    function renderChatDefaults() {
      const state = ctx.getState();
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

    function registerCliDiagnosticsControls() {
      const doctorButton = $("#settings-open-doctor");
      const refreshButton = $("#settings-refresh-providers");
      const refreshStatus = $("#settings-refresh-providers-status");
      let refreshingProviders = false;

      doctorButton?.addEventListener("click", () => {
        const doctorBackdrop = doc.getElementById("doctor-backdrop");
        const detail = { handled: false };
        const event = new EventCtor("codepet:open-doctor", { cancelable: true, detail });
        doc.dispatchEvent(event);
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

        const event = new EventCtor("codepet:refresh-providers", {
          cancelable: true,
          detail: { done },
        });
        doc.dispatchEvent(event);
      });
    }

    return {
      fillChatModelChoices,
      loadChatModels,
      renderMainAgentChoice,
      renderAdditionalAgentChoices,
      renderChatDefaults,
      syncProviderArtwork,
      previewProviderArtwork,
      renderArtworkPreview,
      registerCliDiagnosticsControls,
    };
  }

  return { createSettingsAgents };
});
