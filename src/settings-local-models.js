(function attachSettingsLocalModels(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.settingsLocalModels = api;
})(globalThis, () => {
  const defaultUiText = typeof module === "object" && module.exports ? require("./ui-i18n").t : globalThis.uiText;

  function createSettingsLocalModels(ctx) {
    const { api, $, createElement, renderArtworkPreview } = ctx;
    const uiText = ctx.uiText || defaultUiText;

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

    function syncModelCharacterPreview() {
      modelCharacterPreview.dataset.modelCharacter = modelCharacter.value;
    }

    function syncPresetsDisabled() {
      const state = ctx.getState();
      localPreset.disabled = !state?.apiPresets?.length;
    }

    // The main process owns all provider addresses, including during edits.
    function apiPresetById(id) {
      return ctx.getState()?.apiPresets?.find(preset => preset.id === id);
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
      updateApiKeyHint(ctx.getState()?.localModels?.find(entry => entry.key === localEditor.dataset.key));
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
      const state = ctx.getState();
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
      if (!ctx.getState() || !localServer.reportValidity()) return;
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
      const state = ctx.getState();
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
      const state = ctx.getState();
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
        updateApiKeyHint(ctx.getState()?.localModels?.find(entry => entry.key === localEditor.dataset.key));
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

    return {
      syncModelCharacterPreview,
      syncPresetsDisabled,
      apiPresetById,
      resetCheckButton,
      needsProviderUpdate,
      updateApiKeyHint,
      applyApiPreset,
      updateLocalSelection,
      renderLocalChoices,
      clearLocalLookup,
      editLocalModel,
      checkLocalServer,
      changeLocalModel,
      renderLocalModels,
      registerLocalModelControls,
    };
  }

  return { createSettingsLocalModels };
});
