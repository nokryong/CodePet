(function attachSettingsUpdate(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.settingsUpdate = api;
})(globalThis, () => {
  const defaultUiText = typeof module === "object" && module.exports ? require("./ui-i18n").t : globalThis.uiText;

  function registerUpdateControls({ $, api, showError, responseError, uiText = defaultUiText, win = globalThis.window }) {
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
    win.addEventListener("focus", () => {
      if (!win.workspacePages || win.workspacePages.isOpen()) return refresh();
    });
    void refresh();
  }

  return { registerUpdateControls };
});
