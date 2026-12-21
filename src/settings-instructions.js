(function attachSettingsInstructions(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.settingsInstructions = api;
})(globalThis, () => {
  const defaultUiText = typeof module === "object" && module.exports ? require("./ui-i18n").t : globalThis.uiText;

  function createSettingsInstructions(ctx) {
    const { api, $, createElement, setButtonBusy, showError, responseError, getInstructionsSyncController } = ctx;
    const uiText = ctx.uiText || defaultUiText;
    let instructionsLoaded = false;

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
          void getInstructionsSyncController?.()?.reload?.();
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

    function isLoaded() {
      return instructionsLoaded;
    }

    return {
      renderInstruction,
      reloadCleanInstructions,
      loadInstructions,
      isLoaded,
    };
  }

  return { createSettingsInstructions };
});
