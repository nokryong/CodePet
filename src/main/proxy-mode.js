const fs = require("node:fs");
const path = require("node:path");
const { CodexProxy, disableProxyInConfig, enableProxyInConfig } = require("../codex-proxy");

function createProxyMode({
  desktop, nativePetUi, uiText, readSettings, writeSettings, codexAccountSwitcher, appendDebugLog,
  showCodexAccountBubble, refreshTrayMenu,
}) {
  // Codex 재시작 없는 전환 + 한도 자동 로테이션용 로컬 프록시입니다. (명시적 opt-in)
  // 선호 순서: 활성 프로필 → 나머지 저장 프로필. 저장 프로필이 하나도 없으면 live auth.json 하나로 동작.
  // 저장 프로필에서 직접 읽으므로 실행 중인 Codex 앱이 auth.json을 되덮어써도 전환이 유지됩니다.
  // listProfiles()는 디렉토리 스캔 + auth.json 해시 등 무거운 동기 fs라서, 프록시가 요청마다
  // 호출하면 메인 프로세스가 매번 블로킹됩니다. 프로필은 명시적 전환/로그인 때만 바뀌므로
  // 짧은 TTL로 캐시하고, 전환 지점에서 명시적으로 무효화합니다.
  const PROXY_ACCOUNTS_TTL_MS = 1500;
  let cachedProxyAccounts = null;
  let cachedProxyAccountsAt = 0;

  function invalidateProxyAccountsCache() {
    cachedProxyAccounts = null;
  }

  function listCodexProxyAccounts() {
    const now = Date.now();
    if (cachedProxyAccounts && now - cachedProxyAccountsAt < PROXY_ACCOUNTS_TTL_MS) {
      return cachedProxyAccounts;
    }

    const profiles = codexAccountSwitcher.listProfiles().filter((profile) => profile.hasAuth);
    const activeKey = codexAccountSwitcher.readActiveProfileKey();
    const accounts = profiles.map((profile) => ({
      key: profile.key,
      label: profile.label,
      authPath: path.join(profile.homePath, "auth.json"),
    }));
    accounts.sort((left, right) =>
      (right.key === activeKey ? 1 : 0) - (left.key === activeKey ? 1 : 0)
    );
    if (accounts.length === 0 && fs.existsSync(codexAccountSwitcher.targetAuthPath)) {
      accounts.push({ key: "live", label: uiText("현재 계정"), authPath: codexAccountSwitcher.targetAuthPath });
    }

    cachedProxyAccounts = accounts;
    cachedProxyAccountsAt = now;
    return accounts;
  }

  const codexProxy = new CodexProxy({
    log: appendDebugLog,
    resolveAccounts: async () => listCodexProxyAccounts(),
    readAuth: (authPath) => {
      const summary = codexAccountSwitcher.readAuthSummaryFromFile(authPath);
      return summary.hasAuth ? { accessToken: summary.accessToken, accountId: summary.accountId } : null;
    },
    notifySwitch: (account, reason) => {
      // 프록시는 이미 이 계정으로 응답을 스트리밍하는 중입니다. 활성 프로필 영속화(디스크 백업 복사 등
      // 무거운 동기 작업)와 UI 갱신은 응답 중계를 지연시키지 않도록 다음 tick으로 미룹니다.
      setImmediate(() => {
        try {
          if (account.key !== "live") {
            codexAccountSwitcher.switchToProfile(account.key);
            invalidateProxyAccountsCache();
            refreshTrayMenu();
          }
        } catch (error) {
          appendDebugLog(`auto-switch persist failed: ${error.message || String(error)}`);
        }
        appendDebugLog(`codex auto-switch to ${account.key} (${reason})`);
        showCodexAccountBubble(
          uiText`Codex 한도가 소진돼 "${account.label}" 계정으로 자동 전환했습니다.\n재시작 없이 바로 적용됐어요.`
        );
      });
    },
  });

  // PR에서 약속한 동작대로 신규/기존 설정 모두 기본값은 켜짐입니다.
  // 사용자가 메뉴에서 명시적으로 끈 경우에만 false가 저장됩니다.
  function isCodexProxyModeEnabled() {
    return !nativePetUi && readSettings().codexProxyMode !== false;
  }

  // 프록시가 실제로 config.toml에 주입되어 Codex 트래픽이 프록시를 타는 상태인지입니다.
  // start()만 성공하고 주입이 실패하면 running은 true여도 이 값은 false입니다.



  let codexProxyRecoveryPromise = null;

  // 채팅에서 Codex를 실행하기 직전에 설정과 실제 리스너 상태를 다시 맞춥니다.
  // 앱 강제 종료나 오래된 인스턴스가 남긴 죽은 localhost 주소 때문에 새 CLI가
  // 재시도만 반복하는 상황을 시작 시점뿐 아니라 매 실행마다 복구합니다.
  async function ensureCodexProxyReadyForRun() {
    if (nativePetUi) return;
    if (codexProxyRecoveryPromise) return codexProxyRecoveryPromise;
    codexProxyRecoveryPromise = (async () => {
      if (desktop.codexProxyStartupPromise) await desktop.codexProxyStartupPromise;

      if (!isCodexProxyModeEnabled()) {
        disableProxyInConfig();
        if (codexProxy.running) codexProxy.stop();
        desktop.codexProxyActive = false;
        desktop.codexProxyLastError = null;
        return;
      }

      if (desktop.codexProxyActive && codexProxy.running) return;

      try {
        disableProxyInConfig();
        codexProxy.stop();
        const port = await codexProxy.start();
        enableProxyInConfig(port);
        desktop.codexProxyActive = true;
        desktop.codexProxyLastError = null;
      } catch (error) {
        desktop.codexProxyActive = false;
        desktop.codexProxyLastError = error;
        try {
          disableProxyInConfig();
        } catch {}
        codexProxy.stop();
        throw new Error(uiText`Codex 로컬 프록시 복구 실패: ${error?.message || String(error)}`);
      }
    })().finally(() => {
      codexProxyRecoveryPromise = null;
    });
    return codexProxyRecoveryPromise;
  }

  async function prepareChatAgent(agent) {
    if (agent?.id === "codex") await ensureCodexProxyReadyForRun();
  }

  async function setCodexProxyMode(enabled) {
    try {
      if (enabled) {
        const port = await codexProxy.start();
        enableProxyInConfig(port);
        desktop.codexProxyActive = true;
        desktop.codexProxyLastError = null;
        writeSettings({ codexProxyMode: true });
        showCodexAccountBubble(
          uiText("재시작 없는 전환(프록시)을 켰습니다.\n실행 중인 Codex CLI/앱은 한 번만 다시 시작하면 이후 전환부터는 재시작이 필요 없습니다.")
        );
      } else {
        disableProxyInConfig();
        codexProxy.stop();
        desktop.codexProxyActive = false;
        desktop.codexProxyLastError = null;
        writeSettings({ codexProxyMode: false });
        showCodexAccountBubble(uiText("재시작 없는 전환(프록시)을 껐습니다.\nCodex는 원래 방식으로 되돌아갑니다."));
      }
    } catch (error) {
      appendDebugLog(`codex proxy toggle failed: ${error.message || String(error)}`);
      showCodexAccountBubble(uiText`프록시 모드 전환에 실패했습니다.\n${error.message || String(error)}`);
      if (enabled) {
        // 주입이 실패했으면 Codex가 반쯤 걸린 상태가 되지 않도록 config를 원복하고 완전히 끕니다.
        desktop.codexProxyActive = false;
        desktop.codexProxyLastError = error;
        try {
          disableProxyInConfig();
        } catch {
          // 원복 실패는 무시합니다.
        }
        codexProxy.stop();
        writeSettings({ codexProxyMode: false });
      }
    }
    refreshTrayMenu();
  }

  // 앱 시작 시 프록시를 복원합니다.
  async function restoreCodexProxyMode() {
    // crash/강제 종료로 이전 실행이 남긴 죽은 프록시 마커를 항상 먼저 정리합니다. (fail-closed)
    // 이렇게 하지 않으면 config.toml이 죽은 포트를 가리켜 Codex 전체가 막힙니다.
    try {
      disableProxyInConfig();
    } catch (error) {
      appendDebugLog(`codex proxy stale cleanup failed: ${error.message || String(error)}`);
    }
    if (!isCodexProxyModeEnabled()) return;
    try {
      const port = await codexProxy.start();
      enableProxyInConfig(port);
      desktop.codexProxyActive = true;
      desktop.codexProxyLastError = null;
    } catch (error) {
      // 주입 실패(예: 사용자가 직접 openai_base_url을 설정)면 프록시를 완전히 끕니다.
      // 그래야 switchCodexAccount가 프록시 경로로 잘못 빠져 조용히 아무것도 안 하는 상황을 막습니다.
      appendDebugLog(`codex proxy restore failed: ${error.message || String(error)}`);
      desktop.codexProxyActive = false;
      desktop.codexProxyLastError = error;
      codexProxy.stop();
    }
  }

  // 종료 시 모드와 무관하게 주입된 마커를 항상 제거합니다. (다음 실행 때 필요하면 재주입)
  function teardownCodexProxyOnQuit() {
    try {
      disableProxyInConfig();
    } catch {
      // 종료 경로에서는 실패해도 앱 종료를 막지 않습니다.
    }
    codexProxy.stop();
    desktop.codexProxyActive = false;
  }

  return {
    invalidateProxyAccountsCache, codexProxy, isCodexProxyModeEnabled, prepareChatAgent, setCodexProxyMode,
    restoreCodexProxyMode, teardownCodexProxyOnQuit,
  };
}

module.exports = { createProxyMode };
