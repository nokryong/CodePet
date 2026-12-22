const { t: uiText } = require("../../ui-i18n");
const os = require("node:os");
const path = require("node:path");
const { normalizeWebUrl } = require("../../chat-web-url");
const { toPublicProviders } = require("../../providers/provider-capabilities");
const { probeAccountShell, probeAccountGeneralShell } = require("../chat-account-diagnostics");
const { inspectInstallations } = require("../../providers/cli-installations");
const { memoryGuides, inspectInstructions } = require("../instruction-conflicts");

function registerDiagnosticsIpc({
  services, options, ipcMain, shell, localLinks, pendingProcesses, diagnosticProbes, accountService,
  participantRecord, discoverParticipants, participantProviders, rooms, ensureCapabilityService, buildRoomAgents,
  sessionDiagnostics, refreshVisibleQuotas, getActiveSessionId, activeAccountKey, refreshRoomAgents,
  requireSession, wrap, requireLocalLinkWindow, register,
}) {
  register(
    "chat:providers:refresh",
    wrap(async (_input, _event, context) => {
      const records = await ensureCapabilityService().discover({ force: true });
      refreshVisibleQuotas();
      for (const sessionId of rooms.keys()) {
        await discoverParticipants(services.store.readMeta(sessionId), true);
        refreshRoomAgents(sessionId);
      }
      return { providers: toPublicProviders(participantProviders(services.store?.readMeta(getActiveSessionId(context)))),
        diagnostics: sessionDiagnostics(getActiveSessionId(context)) };
    })
  );

  // Installed paths stay in this local, on-demand response, never in room state or remote events.
  ipcMain.handle("chat:diagnostics:environment", wrap(async ({ sessionId }, event) => {
    requireLocalLinkWindow(event);
    requireSession(sessionId);
    if (sessionId !== getActiveSessionId()) throw new Error(uiText("현재 스레드의 참가자만 검사할 수 있습니다."));
    const meta = services.store.readMeta(sessionId);
    const installations = new Map();
    let guides = [], memoryUnavailable = false;
    try { guides = memoryGuides(services.memoryStore, meta.projectId); }
    catch { memoryUnavailable = true; }
    const agents = buildRoomAgents(meta).filter(agent => agent.providerId !== "local");
    const environments = await Promise.all(agents.map(async agent => {
      const { id, providerId, model, effort } = agent;
      const record = participantRecord(meta, id);
      if (!installations.has(providerId)) {
        installations.set(providerId, inspectInstallations(record).catch(() => null));
      }
      const key = meta.agents?.[id]?.profileKey;
      let rules = null;
      try {
        let env = options.env || process.env;
        if (key && providerId === "codex") env = accountService(providerId).environment(key).env;
        if (key && providerId === "claude") {
          const dir = accountService(providerId).instructionHome(key);
          if (!dir) throw new Error();
          env = { CLAUDE_CONFIG_DIR: dir };
        }
        rules = await inspectInstructions(providerId, { env, guides,
          workspace: meta.permissionMode === "chat" ? null : meta.workspace });
        if (rules && memoryUnavailable) rules.incomplete = true;
      } catch { /* A missing profile must not fall back to another account's instructions. */ }
      return { id, model, effort, rules, installation: await installations.get(providerId),
        autoApprove: meta.permissionMode === "workspace-write" && Boolean(agent.autoApprove) };
    }));
    return { environments };
  }));

  ipcMain.handle("chat:diagnostics:probe", wrap(async ({ sessionId, agentId, check = "sandbox" }) => {
    requireSession(sessionId);
    if (sessionId !== getActiveSessionId()) throw new Error(uiText("현재 스레드의 참가자만 검사할 수 있습니다."));
    const meta = services.store.readMeta(sessionId);
    const diagnostic = sessionDiagnostics(sessionId).find(item => item.agentId === agentId);
    if (!["sandbox", "general"].includes(check)) throw new Error(uiText("지원하지 않는 검사입니다."));
    const field = check === "general" ? "generalProbe" : "shellProbe";
    if (!diagnostic?.[field]?.supported) throw new Error(diagnostic?.[field]?.message || uiText("검사할 참가자를 찾지 못했습니다."));
    const key = `${sessionId}:${agentId}:${check}`;
    if (diagnosticProbes.has(key)) return diagnosticProbes.get(key);
    if (diagnosticProbes.size >= 2) throw new Error(uiText("다른 계정의 검사가 끝나면 다시 시도해 주세요."));
    const config = meta.agents?.[agentId] || {};
    const account = config.profileKey ? accountService("codex")?.environment(config.profileKey) : null;
    if (config.profileKey && !account) throw new Error(uiText("이 계정의 실행 환경을 확인할 수 없습니다."));
    const env = account?.env || options.env || process.env;
    const sourceHome = env.CODEX_HOME || path.join(os.homedir(), ".codex");
    const probe = check === "general" ? probeAccountGeneralShell : probeAccountShell;
    const pending = probe({ runtime: services.codexRuntime, sourceHome,
      identity: activeAccountKey("codex", config), record: participantRecord(meta, agentId), env,
      permissionMode: meta.permissionMode || "chat",
      separate: diagnostic.shellProbe.separate,
      cwd: meta.permissionMode === "chat" ? services.store.runtimeChatDir() : meta.workspace || services.store.runtimeChatDir(),
    }).then(result => ({ agentId, [field]: result })).finally(() => {
      diagnosticProbes.delete(key);
      pendingProcesses.delete(pending);
    });
    diagnosticProbes.set(key, pending);
    pendingProcesses.add(pending);
    return pending;
  }));

  ipcMain.handle(
    "chat:open-external",
    wrap(async ({ url }) => {
      const allowedUrls = new Set(
        ensureCapabilityService().defs.map((def) => def.installUrl).filter(Boolean)
      );
      if (!allowedUrls.has(url)) throw new Error(uiText("허용되지 않은 외부 주소입니다."));
      await shell.openExternal(url);
      return {};
    })
  );
  ipcMain.handle("chat:local-link:open", wrap(({ path }, event) => localLinks.open(path, requireLocalLinkWindow(event))));
  ipcMain.handle("chat:local-link:menu", wrap(({ path }, event) => localLinks.showMenu(path, requireLocalLinkWindow(event))));
  ipcMain.handle("chat:web-link:open", wrap(async ({ url }, event) => {
    requireLocalLinkWindow(event);
    const href = normalizeWebUrl(url);
    if (!href) throw new Error(uiText("허용되지 않은 외부 주소입니다."));
    await shell.openExternal(href);
    return {};
  }));
}

module.exports = { registerDiagnosticsIpc };
