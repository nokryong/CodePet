(function attachSettingsInstructionsSync(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.settingsInstructionsSync = api;
})(globalThis, () => {
  const uiText = typeof module === "object" && module.exports ? require("./ui-i18n").t : globalThis.uiText;
  const DEFAULT_REPO = "codepet-memory";
  const DEFAULT_LOCAL_START = "<!-- codepet:local-only:start -->";
  const DEFAULT_LOCAL_END = "<!-- codepet:local-only:end -->";

  function normalizeStatus(raw) {
    const data = raw && typeof raw === "object" ? (raw.data && typeof raw.data === "object" ? raw.data : raw) : {};
    return {
      enabled: data.enabled === true,
      memorySyncEnabled: data.memorySyncEnabled === true,
      repo: typeof data.repo === "string" && data.repo.trim() ? data.repo.trim() : DEFAULT_REPO,
      account: typeof data.account === "string" && data.account.trim() ? data.account.trim() : null,
      error: typeof data.error === "string" && data.error.trim() ? data.error.trim() : null,
      localOnlyStart: typeof data.localOnlyStart === "string" && data.localOnlyStart ? data.localOnlyStart : DEFAULT_LOCAL_START,
      localOnlyEnd: typeof data.localOnlyEnd === "string" && data.localOnlyEnd ? data.localOnlyEnd : DEFAULT_LOCAL_END,
      applied: Array.isArray(data.applied) ? data.applied : [],
      items: Array.isArray(data.items) ? data.items : [],
      conflicts: Array.isArray(data.conflicts) ? data.conflicts : [],
    };
  }

  function stateLabel(state) {
    if (state === "synced") return uiText("동기화됨");
    if (state === "local-modified") return uiText("올리기 대기");
    if (state === "conflict") return uiText("충돌 확인 필요");
    if (state === "local-only") return uiText("아직 안 올림");
    if (state === "error") return uiText("마커 오류");
    if (state === "out-of-sync") return uiText("원격 확인 필요");
    if (state === "empty") return uiText("비어 있음");
    return uiText("꺼짐");
  }

  function defaultFormatDateTime(ts) {
    if (!ts) return "";
    try {
      const locale = globalThis.codepetI18n?.locale || "ko";
      return new Date(ts).toLocaleString(locale, {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      return String(ts);
    }
  }

  function mountInstructionsSyncSettings(container, options = {}) {
    if (!container) return { reload: async () => {}, dispose: () => {} };
    const {
      api = globalThis.settingsApi?.instructionsSync || null,
      formatDateTime = defaultFormatDateTime,
      hasDirtyInstructions = () => false,
      onRemoteApplied = () => {},
      showError = () => {},
    } = options;

    const doc = container.ownerDocument || globalThis.document;
    let disposed = false;
    let busy = false;
    let localError = "";
    let feedback = "";
    let status = normalizeStatus({ enabled: false });

    const toggleEl = container.querySelector("#instructions-sync-toggle");
    const summaryEl = container.querySelector("#instructions-sync-summary");
    const detailsHost = container.querySelector("#instructions-sync-details");
    const conflictsHost = container.querySelector("#instructions-sync-conflicts");

    function el(tag, className, text) {
      const node = doc.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined && text !== null) node.textContent = String(text);
      return node;
    }

    function applyPayload(payload) {
      if (!payload || typeof payload !== "object") return;
      if (payload.ok === false) {
        localError = payload.error || uiText("에이전트 지침 동기화 상태를 확인하지 못했어요.");
        return;
      }
      localError = "";
      status = normalizeStatus(payload);
      if (status.applied.length) {
        feedback = uiText("원격 지침을 백업 후 자동 적용했어요.");
        onRemoteApplied(status.applied);
      }
    }

    function headline() {
      if (!api || typeof api.getStatus !== "function") return uiText("지침 동기화 기능을 준비하는 중이에요.");
      if (!status.enabled) return uiText("꺼짐 · 지침은 이 PC에만 저장됩니다.");
      if (!status.memorySyncEnabled) return uiText("켜짐 · 먼저 일반 설정에서 기억 동기화를 켜 주세요.");
      if (status.conflicts.length) return uiText`충돌 ${status.conflicts.length}건 · 아래에서 적용할 지침을 골라 주세요.`;
      return status.account
        ? uiText`@${status.account} 계정의 ${status.repo} 저장소와 연결됨 · 받기 자동, 올리기 수동`
        : uiText`${status.repo} 저장소와 연결됨 · 받기 자동, 올리기 수동`;
    }

    function renderDetails() {
      if (!detailsHost) return;
      if (!status.enabled && !localError && !status.error) {
        detailsHost.hidden = true;
        detailsHost.replaceChildren();
        return;
      }

      const nodes = [];
      if (status.enabled) {
        const help = el(
          "p",
          "instructions-sync-help",
          uiText("올리기는 수동 버튼으로만 진행하고, 다른 PC의 새 지침은 동기화 때 백업 후 자동 적용합니다.")
        );
        const markerHint = el("p", "instructions-sync-marker-hint");
        markerHint.append(
          el("code", "", status.localOnlyStart),
          doc.createTextNode(" ~ "),
          el("code", "", status.localOnlyEnd),
          doc.createTextNode(" "),
          el("span", "", uiText("사이 내용은 이 PC에만 남고 동기화에서 제외됩니다."))
        );
        nodes.push(help, markerHint);

        const actions = el("div", "instructions-sync-actions");
        const uploadBtn = el("button", "button button-compact button-primary", uiText("공유 지침 올리기"));
        uploadBtn.type = "button";
        uploadBtn.classList.add("instructions-sync-upload-btn");
        uploadBtn.disabled = busy || !status.memorySyncEnabled || typeof api?.upload !== "function";
        uploadBtn.addEventListener("click", () => void runUpload());

        const pullBtn = el("button", "button button-compact", uiText("원격 지침 확인"));
        pullBtn.type = "button";
        pullBtn.classList.add("instructions-sync-pull-btn");
        pullBtn.disabled = busy || !status.memorySyncEnabled || typeof api?.syncNow !== "function";
        pullBtn.addEventListener("click", () => void runSyncNow());
        actions.append(uploadBtn, pullBtn);
        nodes.push(actions);

        if (status.items.length) {
          const chips = el("div", "instructions-sync-chips");
          for (const item of status.items) {
            const chip = el("div", `instructions-sync-chip is-${item.state}`);
            chip.dataset.agent = item.id;
            chip.append(
              el("strong", "", item.label),
              el("span", "instructions-sync-chip-state", stateLabel(item.state))
            );
            if (item.hasLocalOnly) {
              chip.append(el("span", "instructions-sync-chip-local", uiText("로컬 구역 있음")));
            }
            if (item.lastBackupPath) {
              chip.title = uiText`최근 백업: ${item.lastBackupPath}`;
            } else if (item.lastUploadedAt) {
              chip.title = uiText`마지막 올리기: ${formatDateTime(item.lastUploadedAt)}`;
            }
            if (item.markerError) {
              chip.append(el("small", "instructions-sync-chip-error", item.markerError));
            }
            chips.append(chip);
          }
          nodes.push(chips);
        }
      }

      if (feedback) {
        nodes.push(el("p", "instructions-sync-feedback", feedback));
      }

      const activeError = localError || status.error;
      if (activeError) {
        const errorEl = el("p", "memory-sync-error", activeError);
        errorEl.setAttribute("role", "alert");
        nodes.push(errorEl);
      }

      detailsHost.hidden = nodes.length === 0;
      detailsHost.replaceChildren(...nodes);
    }

    function renderConflicts() {
      if (!conflictsHost) return;
      if (!status.enabled || !status.conflicts.length) {
        conflictsHost.hidden = true;
        conflictsHost.replaceChildren();
        return;
      }

      const cards = [];
      for (const conflict of status.conflicts) {
        const card = el("div", "instructions-conflict-card");
        card.dataset.agent = conflict.id;
        const head = el("div", "instructions-conflict-head");
        head.append(
          el("strong", "", uiText`${conflict.label} 지침 충돌`),
          el("span", "instructions-conflict-stat", `-${conflict.diff?.removed || 0} / +${conflict.diff?.added || 0}`)
        );
        const copy = el(
          "p",
          "instructions-conflict-copy",
          uiText("이 PC와 원격 지침이 서로 달라 덮어쓰지 않았어요. 차이를 보고 적용할 쪽을 골라 주세요. 원격 적용 전 기존 파일은 백업합니다.")
        );
        const legend = el("div", "instructions-conflict-legend");
        legend.append(
          el("span", "diff-badge-remove", uiText("- 이 PC 지침")),
          el("span", "diff-badge-add", uiText("+ 원격 지침"))
        );

        const diffBox = el("pre", "instructions-diff");
        const lines = Array.isArray(conflict.diff?.lines) ? conflict.diff.lines : [];
        for (const entry of lines) {
          const prefix = entry.type === "remove" ? "- " : entry.type === "add" ? "+ " : entry.type === "gap" ? "" : "  ";
          const lineEl = el("span", `diff-line diff-line-${entry.type}`, `${prefix}${entry.text}\n`);
          diffBox.append(lineEl);
        }
        if (conflict.diff?.truncated) {
          diffBox.append(el("span", "diff-line diff-line-gap", uiText("…일부 줄이 생략되었습니다.\n")));
        }

        const actions = el("div", "instructions-sync-actions");
        const useRemoteBtn = el("button", "button button-compact button-primary", uiText("원격 지침 적용"));
        useRemoteBtn.type = "button";
        useRemoteBtn.dataset.choice = "remote";
        useRemoteBtn.disabled = busy;
        useRemoteBtn.addEventListener("click", () => void runResolve(conflict.id, "remote"));

        const uploadLocalBtn = el("button", "button button-compact", uiText("이 PC 지침 올리기"));
        uploadLocalBtn.type = "button";
        uploadLocalBtn.dataset.choice = "upload-local";
        uploadLocalBtn.disabled = busy;
        uploadLocalBtn.addEventListener("click", () => void runResolve(conflict.id, "upload-local"));

        const keepLocalBtn = el("button", "button button-compact", uiText("이 PC 지침 유지"));
        keepLocalBtn.type = "button";
        keepLocalBtn.dataset.choice = "local";
        keepLocalBtn.disabled = busy;
        keepLocalBtn.addEventListener("click", () => void runResolve(conflict.id, "local"));

        actions.append(useRemoteBtn, uploadLocalBtn, keepLocalBtn);
        card.append(head, copy, legend, diffBox, actions);
        cards.push(card);
      }

      conflictsHost.hidden = false;
      conflictsHost.replaceChildren(...cards);
    }

    function render() {
      if (disposed) return;
      const supported = Boolean(api && typeof api.getStatus === "function");
      if (toggleEl) {
        toggleEl.checked = status.enabled;
        toggleEl.disabled = !supported || busy;
      }
      if (summaryEl) summaryEl.textContent = headline();
      renderDetails();
      renderConflicts();
    }

    async function runToggle(nextEnabled) {
      if (disposed || busy || typeof api?.setEnabled !== "function") return;
      busy = true;
      localError = "";
      feedback = "";
      render();
      try {
        const result = await api.setEnabled(nextEnabled);
        if (disposed) return;
        applyPayload(result);
        if (result?.ok === false) showError(localError);
      } catch (error) {
        if (disposed) return;
        localError = error?.message || uiText("에이전트 지침 동기화 설정을 바꾸지 못했어요.");
        showError(localError);
      } finally {
        busy = false;
        if (!disposed) render();
      }
    }

    async function runUpload(id) {
      if (disposed || busy || typeof api?.upload !== "function") return;
      if (hasDirtyInstructions()) {
        localError = uiText("저장하지 않은 지침 편집 내용이 있어요. 먼저 저장한 뒤 올려 주세요.");
        render();
        return;
      }
      busy = true;
      localError = "";
      feedback = "";
      render();
      try {
        const result = await api.upload(id ? { id } : {});
        if (disposed) return;
        applyPayload(result);
        if (result?.ok === false) showError(localError);
        else if (!status.conflicts.length) feedback = uiText("공유 지침을 저장소에 올렸어요.");
      } catch (error) {
        if (disposed) return;
        localError = error?.message || uiText("공유 지침을 올리지 못했어요.");
        showError(localError);
      } finally {
        busy = false;
        if (!disposed) render();
      }
    }

    async function runResolve(id, choice) {
      if (disposed || busy || typeof api?.resolveConflict !== "function") return;
      busy = true;
      localError = "";
      feedback = "";
      render();
      try {
        const result = await api.resolveConflict({ id, choice });
        if (disposed) return;
        applyPayload(result);
        if (result?.ok === false) showError(localError);
        else if (choice === "remote") feedback = uiText("원격 지침을 백업 후 적용했어요.");
        else if (choice === "upload-local") feedback = uiText("이 PC 지침을 공유 저장소에 올렸어요.");
        else feedback = uiText("이 PC 지침을 유지했어요.");
      } catch (error) {
        if (disposed) return;
        localError = error?.message || uiText("지침 충돌을 처리하지 못했어요.");
        showError(localError);
      } finally {
        busy = false;
        if (!disposed) render();
      }
    }

    async function runSyncNow() {
      if (disposed || busy || typeof api?.syncNow !== "function") return;
      busy = true;
      localError = "";
      feedback = "";
      render();
      try {
        const result = await api.syncNow();
        if (disposed) return;
        applyPayload(result);
        if (result?.ok === false) showError(localError);
        else if (!status.applied.length && !status.conflicts.length) {
          feedback = uiText("원격 지침을 확인했어요.");
        }
      } catch (error) {
        if (disposed) return;
        localError = error?.message || uiText("원격 지침을 확인하지 못했어요.");
        showError(localError);
      } finally {
        busy = false;
        if (!disposed) render();
      }
    }

    async function reload() {
      if (disposed || typeof api?.getStatus !== "function") {
        render();
        return;
      }
      try {
        const result = await api.getStatus();
        if (disposed) return;
        applyPayload(result);
      } catch (error) {
        if (disposed) return;
        localError = error?.message || uiText("에이전트 지침 동기화 상태를 확인하지 못했어요.");
      }
      render();
    }

    toggleEl?.addEventListener("change", () => {
      void runToggle(Boolean(toggleEl.checked));
    });

    const unsubscribe = typeof api?.onStatus === "function"
      ? api.onStatus((next) => {
        if (disposed) return;
        applyPayload(next);
        render();
      })
      : () => {};

    render();
    void reload();

    return {
      reload,
      dispose: () => {
        if (disposed) return;
        disposed = true;
        if (typeof unsubscribe === "function") unsubscribe();
      },
    };
  }

  return {
    normalizeStatus,
    stateLabel,
    mountInstructionsSyncSettings,
  };
});
