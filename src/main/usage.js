const { fetchClaudeUsage, fetchAntigravityUsage } = require("../provider-usage");
const { commandNeedsShell } = require("../command-resolution");

function createUsage({
  uiText, codexAccountSwitcher, claudeLiveStore, claudeAccountSwitcher, antigravityAccountSwitcher,
  resolveAgyCommand, getClaudeAuthStatus, buildUsageBubbleData,
}) {
  function codexAccountRows() {
    return codexAccountSwitcher.listProfiles().map((profile) => ({
      key: profile.key,
      label: profile.label,
      active: profile.active,
      email: profile.email,
      plan: profile.planType,
      hasAuth: profile.hasAuth,
    }));
  }

  async function loadCodexUsage() {
    try {
      const data = buildUsageBubbleData(await codexAccountSwitcher.fetchCurrentUsage());
      return { id: "codex", label: "Codex", gauges: data.gauges };
    } catch {
      return { id: "codex", label: "Codex", error: uiText("조회 불가"), gauges: [] };
    }
  }

  async function loadChatAccountQuota(providerId, key) {
    if (providerId === "codex") {
      return buildUsageBubbleData(await codexAccountSwitcher.fetchProfileUsage(key)).gauges;
    }
    if (providerId === "claude") {
      const profile = claudeAccountSwitcher.store.get(key);
      if (!profile) return [];
      const usage = await fetchClaudeUsage({ credentialStore: { read: () => profile.secret }, refreshCredentials: false });
      return usage.gauges;
    }
    return [];
  }

  async function loadAntigravityProvider(forceUsage) {
    const commandPath = resolveAgyCommand();
    const accountHint = antigravityAccountSwitcher.currentAccountHint() || "";
    if (!commandPath) {
      return {
        accounts: antigravityAccountSwitcher.listProfiles(),
        usage: { id: "agy", label: "AGY", error: uiText("조회 실패"), gauges: [] },
      };
    }

    let usage;
    try {
      const data = await fetchAntigravityUsage({
        commandPath,
        needsShell: commandNeedsShell(commandPath, process.platform),
        force: forceUsage,
        accountHint,
      });
      try {
        await antigravityAccountSwitcher.snapshotCurrent(accountHint ? { email: accountHint } : {});
      } catch {
        // 로그인 저장소가 없어도 CLI가 응답한 사용량은 표시합니다.
      }
      usage = { id: "agy", label: "AGY", gauges: data.gauges };
    } catch (error) {
      usage = {
        id: "agy",
        label: "AGY",
        error: uiText("조회 실패"),
        authRequired: error.status === 401,
        gauges: [],
      };
    }
    return { accounts: antigravityAccountSwitcher.listProfiles(), usage };
  }

  async function loadClaudeProvider(forceUsage) {
    let status = {};
    try {
      status = await getClaudeAuthStatus();
    } catch {
      // 사용량과 저장된 프로필은 별도로 확인합니다.
    }
    try {
      claudeAccountSwitcher.snapshotCurrent({
        email: status.email,
        plan: status.subscriptionType,
      });
    } catch {
      return {
        accounts: claudeAccountSwitcher.listProfiles(),
        usage: { id: "claude", label: "Claude", authRequired: true, error: uiText("로그인 필요"), gauges: [] },
      };
    }

    let usage;
    try {
      const data = await fetchClaudeUsage({ force: forceUsage, credentialStore: claudeLiveStore });
      // 토큰 갱신으로 live 파일이 바뀌었을 수 있으므로 최신 값을 다시 저장합니다.
      claudeAccountSwitcher.snapshotCurrent({
        email: status.email,
        plan: status.subscriptionType,
      });
      usage = { id: "claude", label: "Claude", gauges: data.gauges };
    } catch {
      usage = { id: "claude", label: "Claude", error: uiText("조회 불가"), gauges: [] };
    }
    return { accounts: claudeAccountSwitcher.listProfiles(), usage };
  }

  return {
    codexAccountRows, loadCodexUsage, loadChatAccountQuota, loadAntigravityProvider, loadClaudeProvider,
  };
}

module.exports = { createUsage };
