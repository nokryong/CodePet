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
    function defaultAgentOptions(state) {
      const providers = state.chatPetProviders || [];
      return [...providers, ...Object.entries(state.chatAgentPresets || {}).map(([id, preset]) => ({
        id, name: `${preset.name} (@${preset.mention})`,
        available: providers.some(provider => provider.id === preset.providerId && provider.available !== false),
      }))];
    }
    function renderMainAgentChoice() {
      const state = ctx.getState();
      const select = $("#default-main-agent");
      if (!select || !state) return;
      const saved = state.chatMainAgent || "";
      const options = defaultAgentOptions(state).map(({ id, name, available }) => {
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
      const options = defaultAgentOptions(state).map(({ id, name, available }) => {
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

    function presetForm(id, preset = {}, isDraft = false) {
      const state = ctx.getState();
      const form = createElement("form", "agent-preset-form settings-card");
      form.dataset.presetId = id;
      const fields = createElement("div", "agent-preset-fields");
      const field = (label, control) => {
        const wrap = createElement("label");
        wrap.append(createElement("span", "", label), control);
        return wrap;
      };
      const provider = createElement("select");
      provider.required = true;
      for (const item of state.chatPetProviders || []) {
        if (!["codex", "claude", "agy"].includes(item.id)) continue;
        provider.append(new Option(item.name, item.id));
      }
      provider.value = preset.providerId || (state.chatPetProviders || []).find(item => item.available)?.id || provider.options[0]?.value || "";
      form.dataset.chatProvider = provider.value;
      const name = createElement("input");
      name.type = "text"; name.required = true; name.maxLength = 40;
      name.value = preset.name || "";
      const mention = createElement("input");
      mention.type = "text"; mention.required = true; mention.maxLength = 41; mention.spellcheck = false;
      mention.value = preset.mention || "";
      const character = globalThis.codepetChatArtwork.characterSelect(preset.character, uiText("기본 캐릭터 사용"), uiText);
      const model = createElement("select"); model.name = "model";
      const effort = createElement("select"); effort.name = "effort";
      const group = createElement("input");
      group.type = "checkbox";
      group.checked = preset.includeInGroup !== false;
      fields.append(field(uiText("기본 CLI"), provider), field(uiText("표시 이름"), name),
        field(uiText("호출명 (@)"), mention), field(uiText("캐릭터"), character),
        field(uiText("모델"), model), field(uiText("추론"), effort),
        field(uiText("그룹 호출에 포함"), group));
      const role = createElement("textarea", "agent-preset-role");
      role.rows = 5;
      role.maxLength = 8000;
      role.value = preset.roleInstructions || "";
      const roleField = field(uiText("역할 지침 (선택 사항)"), role);
      roleField.classList.add("agent-preset-role-field");
      fields.append(roleField);
      const actions = createElement("div", "agent-preset-actions");
      const save = createElement("button", "button button-compact", uiText("저장")); save.type = "submit";
      const remove = createElement("button", "text-button", isDraft ? uiText("취소") : uiText("삭제")); remove.type = "button";
      actions.append(save, remove);
      form.append(fields, actions);
      fillChatModelChoices(form, preset.model || "default", preset.effort || "default");
      provider.addEventListener("change", () => {
        form.dataset.chatProvider = provider.value;
        fillChatModelChoices(form, "default", "default");
      });
      model.addEventListener("change", () => {
        const efforts = chatModelCatalog.get(provider.value)?.modelOptions?.find(option => option.id === model.value)?.efforts || [];
        fillChatModelChoices(form, model.value, efforts.includes(effort.value) ? effort.value : "default");
      });
      form.addEventListener("submit", async event => {
        event.preventDefault();
        save.disabled = remove.disabled = true;
        try {
          await queueSettingsSave({ chatAgentPresets: { [id]: { providerId: provider.value, name: name.value,
            mention: mention.value, character: character.value, model: model.value, effort: effort.value,
            includeInGroup: group.checked, roleInstructions: role.value } } });
        } finally { save.disabled = remove.disabled = false; }
      });
      remove.addEventListener("click", async () => {
        if (isDraft) { form.remove(); return; }
        save.disabled = remove.disabled = true;
        try { await queueSettingsSave({ chatAgentPresets: { [id]: null } }); }
        finally { save.disabled = remove.disabled = false; }
      });
      return form;
    }

    function renderAgentPresets() {
      const list = $("#agent-presets");
      if (!list) return;
      list.replaceChildren(...Object.entries(ctx.getState()?.chatAgentPresets || {}).map(([id, value]) => presetForm(id, value)));
    }

    function syncAgentPresetRows(ids) {
      const list = $("#agent-presets");
      if (!list) return;
      const presets = ctx.getState()?.chatAgentPresets || {};
      for (const id of ids) {
        const row = Array.from(list.children).find(node => node.dataset.presetId === id);
        if (!Object.hasOwn(presets, id)) { row?.remove(); continue; }
        const next = presetForm(id, presets[id]);
        if (row) row.replaceWith(next);
        else list.append(next);
      }
    }

    function registerAgentPresetControls() {
      $("#add-agent-preset")?.addEventListener("click", () => {
        const list = $("#agent-presets");
        if (!ctx.getState() || !list) return;
        const row = presetForm(globalThis.crypto.randomUUID(), {}, true);
        list.append(row);
        row.querySelector("input")?.focus();
      });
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
      renderAgentPresets,
      syncAgentPresetRows,
      registerAgentPresetControls,
      syncProviderArtwork,
      previewProviderArtwork,
      renderArtworkPreview,
      registerCliDiagnosticsControls,
    };
  }

  return { createSettingsAgents };
});
