(function attachSettingsMemorySync(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.settingsMemorySync = api;
})(globalThis, () => {
  const uiText = typeof module === "object" && module.exports ? require("./ui-i18n").t : globalThis.uiText;
  const DEFAULT_REPO = "codepet-memory";
  const DEFAULT_DEVICE_URL = "https://github.com/login/device";

  function normalizeProject(raw) {
    if (!raw || typeof raw !== "object") return null;
    const id = typeof raw.id === "string" && raw.id.trim()
      ? raw.id.trim()
      : typeof raw.projectId === "string" && raw.projectId.trim()
        ? raw.projectId.trim()
        : null;
    if (!id) return null;
    const name = typeof raw.name === "string" && raw.name.trim()
      ? raw.name.trim()
      : typeof raw.title === "string" && raw.title.trim()
        ? raw.title.trim()
        : id;
    const syncable = raw.syncable !== false;
    const localOnly = !syncable
      ? true
      : typeof raw.localOnly === "boolean"
        ? raw.localOnly
        : raw.sync === false || raw.enabled === false;
    return {
      id,
      name,
      sync: !localOnly,
      localOnly,
      syncable,
      reason: typeof raw.reason === "string" && raw.reason.trim() ? raw.reason.trim() : null,
    };
  }

  function normalizeSyncStatus(raw) {
    const data = raw && typeof raw === "object" ? (raw.status && typeof raw.status === "object" ? raw.status : raw) : {};
    const enabled = Boolean(data.enabled);
    const userCode = typeof data.userCode === "string" && data.userCode.trim()
      ? data.userCode.trim()
      : typeof data.deviceCode === "string" && data.deviceCode.trim()
        ? data.deviceCode.trim()
        : typeof data.auth?.userCode === "string" && data.auth.userCode.trim()
          ? data.auth.userCode.trim()
          : null;
    const verificationUri = typeof data.verificationUri === "string" && data.verificationUri.trim()
      ? data.verificationUri.trim()
      : typeof data.authUrl === "string" && data.authUrl.trim()
        ? data.authUrl.trim()
        : typeof data.auth?.verificationUri === "string" && data.auth.verificationUri.trim()
          ? data.auth.verificationUri.trim()
          : DEFAULT_DEVICE_URL;
    const account = typeof data.account === "string" && data.account.trim()
      ? data.account.trim()
      : typeof data.login === "string" && data.login.trim()
        ? data.login.trim()
        : typeof data.username === "string" && data.username.trim()
          ? data.username.trim()
          : null;
    const ghAccount = typeof data.ghAccount === "string" && data.ghAccount.trim()
      ? data.ghAccount.trim()
      : typeof data.detectedGhAccount === "string" && data.detectedGhAccount.trim()
        ? data.detectedGhAccount.trim()
        : null;
    const repo = typeof data.repo === "string" && data.repo.trim()
      ? data.repo.trim()
      : typeof data.repository === "string" && data.repository.trim()
        ? data.repository.trim()
        : DEFAULT_REPO;
    const lastSyncedRaw = Number(data.lastSyncedAt ?? data.lastSyncAt);
    const lastSyncedAt = Number.isFinite(lastSyncedRaw) && lastSyncedRaw > 0 ? lastSyncedRaw : null;
    const error = typeof data.error === "string" && data.error.trim()
      ? data.error.trim()
      : typeof data.lastError === "string" && data.lastError.trim()
        ? data.lastError.trim()
        : null;
    const projects = Array.isArray(data.projects) ? data.projects.map(normalizeProject).filter(Boolean) : [];
    const rawPhase = String(data.phase ?? data.state ?? "").trim().toLowerCase();
    const phase = rawPhase
      || (userCode ? "authenticating"
        : data.syncing ? "syncing"
          : error ? "error"
            : enabled ? "ready" : "disabled");

    return {
      enabled,
      phase,
      account,
      ghAccount,
      repo,
      userCode,
      verificationUri,
      lastSyncedAt,
      error,
      projects,
    };
  }

  function defaultFormatDateTime(ts) {
    if (!ts) return "";
    try {
      const locale = globalThis.codepetI18n?.locale || "ko";
      return new Date(ts).toLocaleString(locale, {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      return String(ts);
    }
  }

  function mountMemorySyncSettings(container, options = {}) {
    if (!container) return { reload: async () => {}, dispose: () => {} };
    const {
      api = globalThis.settingsApi?.memorySync || globalThis.chatApi?.memorySync || null,
      openExternal = (url) => {
        if (typeof globalThis.chatApi?.openExternal === "function") return globalThis.chatApi.openExternal(url);
        if (typeof globalThis.open === "function") globalThis.open(url, "_blank", "noopener");
      },
      copyText = async (text) => {
        if (globalThis.navigator?.clipboard?.writeText) await globalThis.navigator.clipboard.writeText(text);
      },
      formatDateTime = defaultFormatDateTime,
      showError = () => {},
    } = options;

    const doc = container.ownerDocument || globalThis.document;
    let disposed = false;
    let busy = false;
    let dialogMode = null; // "enable" | "disable" | null
    let deleteRemoteChecked = false;
    let copyFeedback = "";
    let localError = "";
    let status = normalizeSyncStatus({ enabled: false });
    const pendingProjects = new Set();

    const toggleEl = container.querySelector("#memory-sync-toggle");
    const summaryEl = container.querySelector("#memory-sync-summary");
    const detailsHost = container.querySelector("#memory-sync-details");
    const dialogHost = container.querySelector("#memory-sync-dialog");
    const projectsHost = container.querySelector("#memory-sync-projects");

    function el(tag, className, text) {
      const node = doc.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined && text !== null) node.textContent = String(text);
      return node;
    }

    function applyStatusPayload(payload) {
      if (!payload || typeof payload !== "object") return;
      if (payload.ok === false) {
        localError = payload.error || uiText("기억 동기화 상태를 확인하지 못했어요.");
        return;
      }
      localError = "";
      status = normalizeSyncStatus(payload);
      if (status.enabled && dialogMode === "enable") dialogMode = null;
      if (!status.enabled && dialogMode === "disable") dialogMode = null;
    }

    function statusHeadline() {
      if (!api || typeof api.getStatus !== "function") return uiText("기억 동기화 기능을 준비하는 중이에요.");
      if (status.phase === "authenticating" || status.userCode) return uiText("GitHub 로그인 승인을 기다리고 있어요.");
      if (status.phase === "syncing") return uiText("GitHub 비공개 저장소와 동기화하는 중이에요.");
      if (status.enabled) {
        return status.account
          ? uiText`@${status.account} 계정의 ${status.repo} 비공개 저장소와 동기화 중이에요.`
          : uiText`${status.repo} 비공개 저장소와 동기화 중이에요.`;
      }
      return uiText("꺼짐 · 기억은 이 PC에만 저장됩니다.");
    }

    function renderDialog() {
      if (!dialogHost) return;
      if (!dialogMode) {
        dialogHost.hidden = true;
        dialogHost.replaceChildren();
        return;
      }
      dialogHost.hidden = false;

      if (dialogMode === "enable") {
        const box = el("div", "memory-sync-notice");
        box.append(
          el("strong", "memory-sync-notice-title", uiText("기억 동기화를 켜기 전에 확인해 주세요")),
          el("p", "memory-sync-notice-copy", uiText("내 기억(개인 기억)과 Git 프로젝트 기억이 내 GitHub 비공개 저장소(codepet-memory)에 올라갑니다. 특정 프로젝트는 아래에서 이 PC에만 보관하도록 제외할 수 있어요.")),
          el("p", "memory-sync-notice-copy", uiText("비공개 저장소를 만들기 위해 GitHub 저장소 권한을 요청하지만, CodePet은 codepet-memory 저장소만 사용해요.")),
          el("p", "memory-sync-notice-copy", uiText("동기화는 언제든 스위치를 꺼서 중단할 수 있어요. 꺼도 이 PC의 기억은 남으며, 원격 저장소까지 함께 지울지 선택할 수 있어요."))
        );

        if (status.ghAccount) {
          const ghNote = el("p", "memory-sync-gh-note", uiText`이미 로그인된 GitHub 계정(@${status.ghAccount})을 발견했어요.`);
          box.append(ghNote);
        }

        const actions = el("div", "memory-sync-actions");
        if (status.ghAccount) {
          const useGhBtn = el("button", "button button-compact button-primary", uiText`@${status.ghAccount} 계정으로 연결`);
          useGhBtn.type = "button";
          useGhBtn.disabled = busy;
          useGhBtn.addEventListener("click", () => void runEnable({ useExisting: true, account: status.ghAccount }));

          const otherBtn = el("button", "button button-compact", uiText("다른 계정으로 로그인"));
          otherBtn.type = "button";
          otherBtn.disabled = busy;
          otherBtn.addEventListener("click", () => void runEnable({ useExisting: false }));
          actions.append(useGhBtn, otherBtn);
        } else {
          const confirmBtn = el("button", "button button-compact button-primary", uiText("동의하고 GitHub 연결"));
          confirmBtn.type = "button";
          confirmBtn.disabled = busy;
          confirmBtn.addEventListener("click", () => void runEnable());
          actions.append(confirmBtn);
        }

        const cancelBtn = el("button", "button button-compact", uiText("취소"));
        cancelBtn.type = "button";
        cancelBtn.disabled = busy;
        cancelBtn.addEventListener("click", () => {
          dialogMode = null;
          render();
        });
        actions.append(cancelBtn);
        box.append(actions);
        dialogHost.replaceChildren(box);
        return;
      }

      if (dialogMode === "disable") {
        const box = el("div", "memory-sync-notice memory-sync-disable-confirm");
        box.append(
          el("strong", "memory-sync-notice-title", uiText("기억 동기화를 끌까요?")),
          el("p", "memory-sync-notice-copy", uiText("동기화를 꺼도 이 PC에 저장된 기억은 그대로 남아요. 원하면 GitHub의 codepet-memory 비공개 저장소도 함께 지울 수 있어요."))
        );

        const checkLabel = el("label", "memory-sync-checkbox");
        const checkbox = doc.createElement("input");
        checkbox.type = "checkbox";
        checkbox.className = "memory-sync-delete-remote";
        checkbox.checked = deleteRemoteChecked;
        checkbox.disabled = busy;
        checkbox.addEventListener("change", () => {
          deleteRemoteChecked = checkbox.checked;
        });
        checkLabel.append(checkbox, el("span", "", uiText("GitHub의 codepet-memory 원격 저장소도 함께 삭제")));
        box.append(checkLabel);

        const actions = el("div", "memory-sync-actions");
        const offBtn = el("button", "button button-compact button-danger", uiText("동기화 끄기"));
        offBtn.type = "button";
        offBtn.disabled = busy;
        offBtn.addEventListener("click", () => void runDisable(deleteRemoteChecked));

        const cancelBtn = el("button", "button button-compact", uiText("취소"));
        cancelBtn.type = "button";
        cancelBtn.disabled = busy;
        cancelBtn.addEventListener("click", () => {
          dialogMode = null;
          deleteRemoteChecked = false;
          render();
        });
        actions.append(offBtn, cancelBtn);
        box.append(actions);
        dialogHost.replaceChildren(box);
      }
    }

    function renderDetails() {
      if (!detailsHost) return;
      const children = [];

      if (status.userCode) {
        const authBox = el("div", "memory-sync-auth");
        authBox.append(
          el("span", "memory-sync-auth-label", uiText("GitHub 로그인 코드")),
          el("code", "memory-sync-code", status.userCode)
        );
        const authActions = el("div", "memory-sync-actions");
        const copyBtn = el("button", "button button-compact", copyFeedback || uiText("코드 복사"));
        copyBtn.type = "button";
        copyBtn.addEventListener("click", async () => {
          try {
            await copyText(status.userCode);
            copyFeedback = uiText("복사됨");
            renderDetails();
          } catch {}
        });
        const openBtn = el("button", "button button-compact button-primary", uiText("GitHub에서 열기"));
        openBtn.type = "button";
        openBtn.addEventListener("click", () => void openExternal(status.verificationUri));
        authActions.append(copyBtn, openBtn);
        authBox.append(authActions);
        children.push(authBox);
      }

      if (status.enabled || status.account || status.lastSyncedAt) {
        const meta = el("div", "memory-sync-meta");
        if (status.account) {
          meta.append(el("span", "memory-sync-account", uiText`연결된 계정: @${status.account}`));
        }
        const syncedLabel = status.lastSyncedAt
          ? uiText`마지막 동기화: ${formatDateTime(status.lastSyncedAt)}`
          : uiText("아직 동기화 기록이 없어요.");
        meta.append(el("span", "memory-sync-time", syncedLabel));
        if (status.enabled && typeof api?.syncNow === "function") {
          const syncBtn = el("button", "button button-compact", uiText("지금 동기화"));
          syncBtn.type = "button";
          syncBtn.disabled = busy || status.phase === "syncing";
          syncBtn.addEventListener("click", () => void runSyncNow());
          meta.append(syncBtn);
        }
        children.push(meta);
      }

      const activeError = localError || status.error;
      if (activeError) {
        const errorEl = el("p", "memory-sync-error", activeError);
        errorEl.setAttribute("role", "alert");
        children.push(errorEl);
      }

      detailsHost.hidden = children.length === 0;
      detailsHost.replaceChildren(...children);
    }

    function renderProjects() {
      if (!projectsHost) return;
      if (!status.projects.length) {
        projectsHost.hidden = !status.enabled;
        if (status.enabled) {
          projectsHost.replaceChildren(el("p", "memory-sync-projects-empty", uiText("연결된 프로젝트가 아직 없어요.")));
        } else {
          projectsHost.replaceChildren();
        }
        return;
      }

      projectsHost.hidden = false;
      const head = el("div", "memory-sync-projects-head");
      head.append(
        el("strong", "", uiText("프로젝트별 동기화 제외")),
        el("small", "", uiText("이 PC에만 스위치를 켜면 해당 프로젝트 기억은 GitHub로 올리지 않아요."))
      );

      const list = el("div", "memory-sync-project-list");
      for (const project of status.projects) {
        const row = el("label", "settings-row switch-row memory-sync-project-row");
        const copy = el("span", "");
        const title = el("strong", "", project.name);
        const sub = el(
          "small",
          "",
          !project.syncable
            ? (project.reason || uiText("Git 저장소와 첫 커밋이 없어 이 PC에만 저장돼요."))
            : project.localOnly
              ? uiText("이 PC에만 저장 중")
              : uiText("GitHub와 함께 동기화")
        );
        copy.append(title, sub);

        const tag = el("span", "memory-sync-project-tag", uiText("이 PC에만"));
        const input = doc.createElement("input");
        input.type = "checkbox";
        input.className = "memory-sync-project-checkbox";
        input.dataset.projectId = project.id;
        input.checked = project.localOnly;
        input.disabled = busy || !project.syncable || pendingProjects.has(project.id) || typeof api?.setProjectSync !== "function";
        input.setAttribute("aria-label", uiText`${project.name} 이 PC에만 저장`);
        input.addEventListener("change", () => {
          void runProjectSync(project, !input.checked);
        });
        const track = el("i", "");
        track.setAttribute("aria-hidden", "true");

        row.append(copy, tag, input, track);
        list.append(row);
      }

      projectsHost.replaceChildren(head, list);
    }

    function render() {
      if (disposed) return;
      const supported = Boolean(api && typeof api.getStatus === "function");
      if (toggleEl) {
        toggleEl.checked = status.enabled || dialogMode === "enable" || status.phase === "authenticating";
        toggleEl.disabled = !supported || busy;
      }
      if (summaryEl) summaryEl.textContent = statusHeadline();
      renderDialog();
      renderDetails();
      renderProjects();
    }

    async function runEnable(enableOptions) {
      if (disposed || busy || typeof api?.enable !== "function") return;
      busy = true;
      localError = "";
      copyFeedback = "";
      render();
      try {
        const result = await api.enable(enableOptions);
        if (disposed) return;
        applyStatusPayload(result);
        if (result?.ok === false) showError(localError);
        else if (status.enabled || status.userCode || status.phase === "authenticating") dialogMode = null;
      } catch (error) {
        if (disposed) return;
        localError = error?.message || uiText("기억 동기화를 켜지 못했어요.");
        showError(localError);
      } finally {
        busy = false;
        if (!disposed) render();
      }
    }

    async function runDisable(deleteRemote) {
      if (disposed || busy || typeof api?.disable !== "function") return;
      busy = true;
      localError = "";
      render();
      try {
        const result = await api.disable({ deleteRemote: Boolean(deleteRemote) });
        if (disposed) return;
        applyStatusPayload(result);
        if (result?.ok === false) showError(localError);
        else {
          dialogMode = null;
          deleteRemoteChecked = false;
        }
      } catch (error) {
        if (disposed) return;
        localError = error?.message || uiText("기억 동기화를 끄지 못했어요.");
        showError(localError);
      } finally {
        busy = false;
        if (!disposed) render();
      }
    }

    async function runProjectSync(project, syncOn) {
      if (disposed || pendingProjects.has(project.id) || typeof api?.setProjectSync !== "function") return;
      pendingProjects.add(project.id);
      localError = "";
      render();
      try {
        const result = await api.setProjectSync(project.id, Boolean(syncOn));
        if (disposed) return;
        if (result?.ok === false) {
          localError = result.error || uiText("프로젝트 동기화 설정을 바꾸지 못했어요.");
          showError(localError);
        } else if (result && Array.isArray(result.projects || result.status?.projects)) {
          applyStatusPayload(result);
        } else {
          status = {
            ...status,
            projects: status.projects.map((entry) =>
              entry.id === project.id ? { ...entry, sync: Boolean(syncOn), localOnly: !syncOn } : entry
            ),
          };
        }
      } catch (error) {
        if (disposed) return;
        localError = error?.message || uiText("프로젝트 동기화 설정을 바꾸지 못했어요.");
        showError(localError);
      } finally {
        pendingProjects.delete(project.id);
        if (!disposed) render();
      }
    }

    async function runSyncNow() {
      if (disposed || busy || typeof api?.syncNow !== "function") return;
      busy = true;
      localError = "";
      render();
      try {
        const result = await api.syncNow();
        if (disposed) return;
        applyStatusPayload(result);
      } catch (error) {
        if (disposed) return;
        localError = error?.message || uiText("기억을 동기화하지 못했어요.");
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
        applyStatusPayload(result);
      } catch (error) {
        if (disposed) return;
        localError = error?.message || uiText("기억 동기화 상태를 확인하지 못했어요.");
      }
      render();
    }

    toggleEl?.addEventListener("change", () => {
      if (busy) {
        render();
        return;
      }
      if (toggleEl.checked && !status.enabled) {
        dialogMode = "enable";
        deleteRemoteChecked = false;
        localError = "";
        render();
      } else if (!toggleEl.checked && (status.enabled || status.phase === "authenticating")) {
        dialogMode = "disable";
        deleteRemoteChecked = false;
        localError = "";
        render();
      } else {
        dialogMode = null;
        render();
      }
    });

    const unsubscribe = typeof api?.onStatus === "function"
      ? api.onStatus((next) => {
        if (disposed) return;
        applyStatusPayload(next);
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
    normalizeProject,
    normalizeSyncStatus,
    mountMemorySyncSettings,
  };
});
