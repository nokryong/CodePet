const { clearUsageCache } = require("../provider-usage");
const { buildAccountSubmenu } = require("../account-submenu");

function createAccountActions({
  desktop, Menu, uiText, BUBBLE_ACTIONS, BUBBLE_CONFIG, codexAccountSwitcher, invalidateProxyAccountsCache,
  codexProxy, isCodexProxyModeEnabled, claudeAccountSwitcher, antigravityAccountSwitcher, playReaction,
  appendDebugLog, openLoginScript, openCodexLoginTerminal, writeClaudeLoginScript, getClaudeAuthStatus,
  stopCodexDesktopApp, launchCodexDesktopApp, refreshTrayMenu, shouldHideDesktopPet, showPetWindowFromTray,
  showBubble, restoreActiveActivityBubble,
}) {
  // Codex 계정은 저장된 auth profile 단위로 표시합니다.
  // 빈 pending 로그인 폴더는 codex-account-switcher.js에서 걸러서 UI에 나오지 않습니다.
  function formatCodexAccountLabel(profile) {
    const label = profile.hasAuth
      ? profile.label || `Codex ${profile.shortId || "unknown"}`
      : uiText`${profile.id || profile.key} (로그인 필요)`;
    return profile.active ? uiText`${label} (현재)` : label;
  }

  // 사용량 말풍선 하단에 붙일 계정 관리 버튼입니다.
  function buildCodexAccountActions() {
    const profiles = codexAccountSwitcher.listProfiles();
    const readyCount = profiles.filter((profile) => profile.hasAuth).length;

    return [
      {
        id: BUBBLE_ACTIONS.LOGIN_CODEX_ACCOUNT,
        label: uiText("계정 추가"),
      },
      {
        id: BUBBLE_ACTIONS.SAVE_CODEX_ACCOUNT,
        label: uiText("현재 저장"),
      },
      {
        id: BUBBLE_ACTIONS.SWITCH_CODEX_ACCOUNT,
        label: readyCount > 0 ? uiText`전환 (${readyCount})` : uiText("전환"),
      },
    ];
  }

  // 계정 프로필 실행/전환 결과를 펫 말풍선으로 알려줍니다.
  function showCodexAccountBubble(text) {
    if (shouldHideDesktopPet()) return;
    clearTimeout(desktop.bubbleHideTimer);
    desktop.bubbleHideTimer = null;

    showPetWindowFromTray();
    showBubble({
      kind: "activity",
      title: uiText("Codex 계정"),
      busy: false,
      text,
    });

    desktop.bubbleHideTimer = setTimeout(() => {
      restoreActiveActivityBubble();
    }, BUBBLE_CONFIG.doneAutoHideMs);
  }

  // 현재 live ~/.codex/auth.json을 CodePet 저장소에 저장합니다.
  function saveCurrentCodexAccount() {
    try {
      const profile = codexAccountSwitcher.saveCurrentAccount();
      invalidateProxyAccountsCache();
      refreshTrayMenu();
      showCodexAccountBubble(
        uiText`"${profile.label}" 계정을 저장했습니다.\n전환 목록에는 로그인된 계정만 표시됩니다.`
      );
    } catch (error) {
      showCodexAccountBubble(
        uiText`현재 Codex 계정을 저장하지 못했어요.\n${error.message || String(error)}`
      );
    }
  }

  // 저장된 계정 목록을 네이티브 메뉴로 띄웁니다.
  // auth.json이 없는 pending/빈 프로필은 codex-account-switcher.js에서 제거되어 여기에 나오지 않습니다.
  function showCodexAccountSwitchMenu() {
    clearTimeout(desktop.bubbleHideTimer);
    desktop.bubbleHideTimer = null;

    const profiles = codexAccountSwitcher.listProfiles();

    if (profiles.length === 0) {
      showCodexAccountBubble(
        uiText("저장된 Codex 계정이 없습니다.\n먼저 '현재 저장'을 누르거나 '계정 추가'로 새 계정에 로그인하세요.")
      );
      return;
    }

    const template = profiles.map((profile) => ({
      label: formatCodexAccountLabel(profile),
      type: "radio",
      checked: profile.active,
      enabled: profile.hasAuth,
      click: () => switchCodexAccount(profile.key),
    }));

    Menu.buildFromTemplate(template).popup({
      window: desktop.bubbleWindow && !desktop.bubbleWindow.isDestroyed() && desktop.bubbleWindow.isVisible()
        ? desktop.bubbleWindow
        : desktop.petWindow,
    });
  }

  // 실제 계정 전환입니다.
  // Codex Desktop을 먼저 멈추고, 저장된 auth를 ~/.codex/auth.json으로 교체한 뒤 다시 실행합니다.
  // 이미 떠 있는 일반 Codex CLI 터미널 세션은 사용자가 새로 시작해야 합니다.
  async function switchCodexAccount(profileKey) {
    const proxyModeRequested = isCodexProxyModeEnabled();
    if (proxyModeRequested && desktop.codexProxyStartupPromise) {
      await desktop.codexProxyStartupPromise;
    }

    if (proxyModeRequested && !desktop.codexProxyActive) {
      const reason = desktop.codexProxyLastError?.message || uiText("프록시가 아직 활성화되지 않았습니다.");
      showCodexAccountBubble(
        uiText`Codex 계정을 전환하지 않았습니다.\n재시작 없는 프록시 모드 시작에 실패했습니다.\n${reason}`
      );
      return false;
    }

    // 프록시가 실제로 config에 주입되어 트래픽이 프록시를 탈 때만 무재시작 경로를 씁니다.
    // (start만 되고 주입이 실패한 상태에서 이 경로로 빠지면 전환이 조용히 무시됩니다.)
    if (desktop.codexProxyActive) {
      try {
        const result = codexAccountSwitcher.switchToProfile(profileKey);
        void desktop.usageMonitor?.invalidate();
        invalidateProxyAccountsCache();
        // WebSocket 인증은 handshake 시점에 고정됩니다. B 프로필과 계정 캐시를
        // 먼저 확정한 뒤 기존 터널만 끊어, Codex의 자동 재연결이 B로 handshake하게 합니다.
        const disconnectedTunnels = codexProxy.disconnectWebSocketTunnels("account-switch");
        appendDebugLog(`codex account switch disconnected ${disconnectedTunnels} websocket tunnel(s)`);
        refreshTrayMenu();
        showCodexAccountBubble(
          uiText`"${result.profile.label}" 계정으로 전환했습니다.\n프록시 모드: 재시작 없이 다음 요청부터 바로 적용됩니다.`
        );
        return true;
      } catch (error) {
        showCodexAccountBubble(uiText`Codex auth 전환에 실패했습니다.\n${error.message || String(error)}`);
        return false;
      }
    }

    try {
      showCodexAccountBubble(
        uiText("Codex Desktop App을 멈추고 계정 전환을 준비하는 중입니다.")
      );

      let stopError = null;
      try {
        await stopCodexDesktopApp();
      } catch (error) {
        stopError = error;
        appendDebugLog(`Codex Desktop stop failed before switch: ${error.message || String(error)}`);
      }

      try {
        const result = codexAccountSwitcher.switchToProfile(profileKey);
        void desktop.usageMonitor?.invalidate();
        refreshTrayMenu();

        let launchText = uiText("Codex Desktop App 재실행을 요청했습니다.");
        try {
          const restartResult = await launchCodexDesktopApp();
          launchText = restartResult.skipped
            ? uiText("재시작 설정이 꺼져 있어 auth만 교체했습니다.")
            : uiText("Codex Desktop App 재실행을 요청했습니다.");
        } catch (launchError) {
          launchText = uiText`auth 교체는 완료됐지만 Codex Desktop 재실행은 실패했습니다.\n${launchError.message || String(launchError)}`;
          appendDebugLog(`Codex Desktop launch failed after switch: ${launchError.message || String(launchError)}`);
        }

        const stopText = stopError
          ? uiText`Codex Desktop 종료 확인은 실패했지만 auth 교체는 진행했습니다.\n${stopError.message || String(stopError)}\n`
          : "";

        showCodexAccountBubble(
          uiText`"${result.profile.label}" 계정으로 전환했습니다.\n${stopText}${launchText}\n열려 있던 Codex CLI 터미널은 새로 시작해야 적용됩니다.`
        );
        return true;
      } catch (switchError) {
        showCodexAccountBubble(
          uiText`Codex auth 전환에 실패했습니다.\n${switchError.message || String(switchError)}`
        );
        return false;
      }
    } catch (error) {
      showCodexAccountBubble(
        uiText`Codex 계정을 전환하지 못했어요.\n${error.message || String(error)}`
      );
      return false;
    }
  }

  // 트레이/우클릭 메뉴에서도 같은 기능을 쓸 수 있게 작은 서브메뉴를 만듭니다.
  function buildCodexAccountSubmenu() {
    const profiles = codexAccountSwitcher.listProfiles();
    return buildAccountSubmenu({
      profiles,
      formatLabel: formatCodexAccountLabel,
      onSwitch: (key) => switchCodexAccount(key),
      onLogin: () => openCodexLoginTerminal(),
    });
  }

  async function switchProviderAccount(provider, profileKey) {
    if (provider === "codex") return switchCodexAccount(profileKey);
    const switcher = provider === "agy"
      ? antigravityAccountSwitcher
      : provider === "claude"
        ? claudeAccountSwitcher
        : null;
    if (!switcher) throw new Error(uiText("지원하지 않는 계정 유형입니다."));
    await switcher.switchToProfile(profileKey);
    clearUsageCache(provider);
    void desktop.usageMonitor?.invalidate();
    refreshTrayMenu();
    return true;
  }

  function deleteProviderAccount(provider, profileKey) {
    if (typeof profileKey !== "string" || !profileKey) {
      throw new Error(uiText("올바르지 않은 계정 키입니다."));
    }
    const switcher = provider === "codex"
      ? codexAccountSwitcher
      : provider === "agy"
        ? antigravityAccountSwitcher
        : provider === "claude"
          ? claudeAccountSwitcher
        : null;
    if (!switcher) throw new Error(uiText("지원하지 않는 계정 유형입니다."));
    const deleted = switcher.deleteProfile(profileKey);
    if (provider === "codex") invalidateProxyAccountsCache();
    clearUsageCache(provider);
    void desktop.usageMonitor?.invalidate();
    refreshTrayMenu();
    return deleted;
  }

  async function startProviderLogin(provider) {
    if (provider === "codex") return Boolean(await openCodexLoginTerminal());

    if (provider === "agy") {
      const email = antigravityAccountSwitcher.currentAccountHint();
      await antigravityAccountSwitcher.prepareLogin(email ? { email } : {});
      clearUsageCache("agy");
      refreshTrayMenu();
      return true;
    }

    if (provider === "claude") {
      try {
        const status = await getClaudeAuthStatus();
        claudeAccountSwitcher.snapshotCurrent({
          email: status.email,
          plan: status.subscriptionType,
        });
      } catch {
        // 처음 로그인하는 PC라면 저장할 현재 계정이 없습니다.
      }
      const scriptPath = writeClaudeLoginScript();
      const error = await openLoginScript(scriptPath);
      if (error) throw new Error(error);
      clearUsageCache("claude");
      return true;
    }

    throw new Error(uiText("지원하지 않는 계정 유형입니다."));
  }

  function showProviderAccountError(providerLabel, error) {
    playReaction("failed");
    showBubble({
      kind: "activity",
      title: uiText`${providerLabel} 계정`,
      busy: false,
      text: error?.message || String(error),
    });
    desktop.bubbleHideTimer = setTimeout(restoreActiveActivityBubble, BUBBLE_CONFIG.doneAutoHideMs);
  }

  function buildSimpleProviderSubmenu(switcher, provider, providerLabel) {
    const profiles = switcher.listProfiles();
    return buildAccountSubmenu({
      profiles,
      formatLabel: (profile) => profile.active ? uiText`${profile.label} (현재)` : profile.label,
      onSwitch: (key) => switchProviderAccount(provider, key)
        .catch((error) => showProviderAccountError(providerLabel, error)),
      onLogin: () => startProviderLogin(provider)
        .catch((error) => showProviderAccountError(providerLabel, error)),
    });
  }

  function buildProviderAccountSubmenu() {
    return [
      { label: "Codex", submenu: buildCodexAccountSubmenu() },
      { label: "AGY", submenu: buildSimpleProviderSubmenu(antigravityAccountSwitcher, "agy", "AGY") },
      { label: "Claude", submenu: buildSimpleProviderSubmenu(claudeAccountSwitcher, "claude", "Claude") },
    ];
  }

  return {
    showCodexAccountBubble, saveCurrentCodexAccount, showCodexAccountSwitchMenu, switchCodexAccount,
    switchProviderAccount, deleteProviderAccount, startProviderLogin, buildProviderAccountSubmenu,
  };
}

module.exports = { createAccountActions };
