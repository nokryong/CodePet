const { t: uiText } = require("../../ui-i18n");

function registerHistoryIpc({
  services, options, BrowserWindow, workspaceJobs, pendingWorkHandoffs, activeInvocations, rooms,
  ensureStore, getRoom, publicMessagePage, fullState, requireSession, activeWorkspace, requireWritableStore,
  requireStableWorkspace, generalSettings, workTraceScope, wrap, requireLocalLinkWindow, terminalWorkspace,
  register,
}) {
  register("chat:host-tools", wrap(async (input, _event, context) => {
    if (!context || context.revoked) throw new Error(uiText("원격에서는 아직 지원하지 않아요."));
    const { hostAction } = require("../../remote/host-tools");
    return hostAction(input, context, {
      BrowserWindow, generalSettings, usageMini: services.usageMini, options, requireWritableStore,
      busy: () => services.shuttingDown || workspaceJobs.size > 0 || [...rooms.values()].some(room =>
        room.activeRuns || room.turnState().current || room.turnState().queue.length || room.pendingApprovals.size),
      workspace(id) {
        requireStableWorkspace(id);
        const workspace = activeWorkspace(id, context);
        const meta = services.store.readMeta(id);
        if (!workspace || meta.readOnly || meta.permissionMode !== "workspace-write") throw new Error(uiText("수정 권한이 필요합니다."));
        return terminalWorkspace(workspace);
      },
    });
  }));
  register("chat:state", wrap((input, _event, context) => fullState(input, context)));

  register("chat:work-trace", wrap(async ({ sessionId, id, offset }, event, context) => {
    if (!context) requireLocalLinkWindow(event);
    requireSession(sessionId);
    const detail = await services.traceStore?.workDetails(sessionId, id);
    if (!detail) throw new Error(uiText("이 스레드에서 실행 기록을 찾지 못했습니다."));
    const { work, runId: _runId, ...info } = detail;
    const canContinue = Boolean(work && !services.store.readMeta(sessionId)?.readOnly &&
      work.scope === workTraceScope(services.store.readMeta(sessionId)) && (detail.status === "running" || work.terminationConfirmed));
    const page = Number.isSafeInteger(offset) && offset >= 0 ? await services.traceStore.read(sessionId, { id, offset }) : null;
    return { ...info, canContinue, files: work?.files || [], checks: work?.checks || {}, attempts: work?.attempts || [], page };
  }));

  register("chat:work-continue", wrap(async ({ sessionId, id, targetId, stopFirst }, event, context) => {
    if (!context) requireLocalLinkWindow(event);
    requireSession(sessionId);
    requireWritableStore();
    requireStableWorkspace(sessionId);
    const room = getRoom(sessionId);
    const key = `${sessionId}:${id}`;
    if (pendingWorkHandoffs.has(key)) throw new Error(uiText("이 실행은 이미 이어받기를 기다리고 있습니다."));
    const generation = room.generation;
    pendingWorkHandoffs.add(key);
    try {
      const source = await services.traceStore?.workDetails(sessionId, id);
      const target = room.findAgent(targetId);
      if (!source?.work || !target?.available || target.enabled === false || source.agentId === targetId) {
        throw new Error(uiText("이어받을 실행과 참가자를 확인해 주세요."));
      }
      if (source.work.scope !== workTraceScope(services.store.readMeta(sessionId))) {
        throw new Error(uiText("스레드 상태 또는 작업 폴더가 바뀌었습니다. 기록에서 다시 요청해 주세요."));
      }
      if (stopFirst === true && source.status === "running" && !room.stopWorkRun(source.agentId, source.runId)) {
        throw new Error(uiText("이 실행을 바로 중지할 수 없습니다. 종료 뒤 이어서 맡길 수 있습니다."));
      }
      await room.waitForIdle();
      const detail = await services.traceStore.workDetails(sessionId, id);
      if (!detail?.work?.terminationConfirmed || detail.status === "running") {
        throw new Error(uiText("기존 실행이 종료된 것을 확인하지 못했습니다."));
      }
      await room.waitForIdle();
      requireStableWorkspace(sessionId);
      const meta = services.store.readMeta(sessionId);
      if (!meta || meta.readOnly || room.generation !== generation || detail.work.scope !== workTraceScope(meta)) {
        throw new Error(uiText("스레드 상태 또는 작업 폴더가 바뀌었습니다. 기록에서 다시 요청해 주세요."));
      }
      const task = detail.work.taskMessageId ? services.store.readMessagesPage(sessionId, {
        limit: 1, filter: message => message.id === detail.work.taskMessageId && message.authorType === "user",
      }).messages[0] : null;
      const evidence = { traceId: id, files: detail.work.files, checks: detail.work.checks };
      if (!room.continueWork({ targetId, sourceId: detail.agentId, task, evidence })) {
        throw new Error(uiText("이어받을 참가자를 확인해 주세요."));
      }
    } finally {
      pendingWorkHandoffs.delete(key);
    }
  }));
  register("chat:invocations", wrap(async (input = {}) => {
    if (!ensureStore()) return { accounts: [], rows: [], total: 0, legacyAnswers: 0 };
    if (input.sessionId) requireSession(input.sessionId);
    return require("../chat-invocations").readInvocations(services.store, {
      activeIds: activeInvocations,
      sessionId: typeof input.sessionId === "string" ? input.sessionId : null,
      accountId: typeof input.accountId === "string" ? input.accountId : null,
      kind: ["user", "peer", "delegation", "discussion", "unknown"].includes(input.kind) ? input.kind : null,
      before: Number.isFinite(input.before?.ts) && typeof input.before?.id === "string" ? { ts: input.before.ts, id: input.before.id } : null,
    });
  }));

  register("chat:messages:history", wrap(async ({ sessionId, before }) => {
    requireSession(sessionId);
    return publicMessagePage(sessionId, services.store.readMessagesPage(sessionId, { before }));
  }));
}

module.exports = { registerHistoryIpc };
