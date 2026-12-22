const { isWorkFollowUp } = require("./chat-memory-finish");
const { awaitsRelease, checkReleased, checkWork, captureWork, workPaths } = require("./chat-memory-evidence");
const { embeddingSettings, MemoryEmbeddings } = require("./chat-memory-embeddings");
const { finishMemoryTurn } = require("./chat-memory-protocol");

// Only match a direct request, never a quoted example or a discussion about the feature.
function isMemoryReviewRequest(text) {
  const request = text.normalize("NFKC").trim().replace(/^(?:@[\p{L}\p{N}_.-]+[,\s]+)+/u, "")
    .replace(/[.!。！~]+$/u, "").trim().toLowerCase();
  const compact = request.replace(/\s+/gu, "");
  const korean = compact.replace(/^(?:넌|너는)?(?:우리|내)?(?:전체|모든|저장된)?(?:공유)?기억들?을?(?:전체|전부|다)?(?:좀|한번)?/u, "");
  return (korean !== compact && /^(?:정리|검토|점검)(?:한번|좀)?(?:하자|해|해줘|해주세요|해줄래|해봐|부탁해|부탁드려요)?\??$/u.test(korean))
    || /^(?:please )?(?:review|organize|clean up) (?:all )?(?:my |our |shared |the )?memories(?: please)?$/u.test(request)
    || /^(?:すべての|全ての|共有)?(?:メモリ|記憶)を(?:全部)?(?:整理|確認)して(?:ください)?$/u.test(compact)
    || /^(?:请|請)?(?:整理|检查|檢查)(?:一下)?(?:全部|所有|共享|共用)?(?:记忆|記憶)$/u.test(compact);
}

function createChatTurnMemory({
  services, options, broadcast,
}) {
  let embeddings = null;
  const retrievals = new WeakMap();
  const preparedTurns = new WeakMap();
  const previousWork = new Map();

  function resetMemoryEmbeddings() {
    const previous = embeddings;
    embeddings = null;
    return previous?.close();
  }

  function prepareMemory(sessionId, snapshot, handoff) {
    if (snapshot.fullReview) return null;
    const request = retrievals.get(snapshot);
    if (!request || !memoryScopeMatches(services.store.readMeta(sessionId), snapshot)) return null;
    const config = embeddingSettings(options.getMemoryEmbeddings?.());
    const recent = previousWork.get(sessionId);
    const sameTask = recent && memoryScopeMatches(snapshot, recent) &&
      isWorkFollowUp(request.query);
    const files = workPaths(snapshot.workspace, handoff?.files || (sameTask ? recent.files : []));
    if (!files.length && config.mode === "off" && !snapshot.entries.some(e => e.source?.work || awaitsRelease(e))) return null;
    if (!files.length && preparedTurns.has(snapshot)) return preparedTurns.get(snapshot);
    const check = async current => checkReleased(await checkWork(current));
    const task = (async () => {
      let user = [], project = [];
      if (config.mode !== "off" && !services.store.readOnly && request.query.trim()) {
        const service = embeddings ||= new MemoryEmbeddings(services.store.root, config);
        const search = id => service.search(id, services.memoryStore.list(id, { includeArchived: false }), request.query.slice(0, 2000));
        [user, project] = await Promise.all([search("user"), snapshot.projectId ? search(snapshot.projectId) : []]);
        if (service !== embeddings) return snapshot;
      }
      if (!memoryScopeMatches(services.store.readMeta(sessionId), snapshot)) return snapshot;
      if (files.length || user.length || project.length) {
        const next = readProjectMemory(sessionId, request.query, request.previousReview, { files, user, project });
        if (next && next.revision.project === snapshot.revision.project && next.revision.user === snapshot.revision.user) {
          return check({ ...next, writable: snapshot.writable && next.writable });
        }
      }
      return check(snapshot);
    })().catch(() => snapshot);
    if (!files.length) preparedTurns.set(snapshot, task);
    return task;
  }

  function readProjectMemory(sessionId, query, previousReview, related = {}) {
    const meta = services.store?.readMeta(sessionId);
    if (!meta) return null;
    try {
      const fullReview = related.directUser === true && isMemoryReviewRequest(query);
      const context = fullReview ? [] : services.store.readMessagesPage(sessionId, {
        limit: 4,
        filter: message => message.author === "user" && typeof message.text === "string" && message.text !== query,
      }).messages.map(message => message.text.slice(0, 300));
      const options = { query: query.slice(0, 2000), context, limit: 6, maxChars: 1500, fullReview };
      const review = previousReview && memoryScopeMatches(meta, previousReview) ? previousReview : null;
      const project = meta.projectId ? services.memoryStore.snapshot(meta.projectId, {
        ...options, sessionId, reviewIds: review?.pendingIds, files: related.files, semantic: related.project,
      }) : null;
      const excludeKeys = project && !fullReview ? services.memoryStore.list(meta.projectId).map(memory => memory.key).filter(Boolean) : [];
      const user = services.memoryStore.snapshot("user", { ...options, excludeKeys, semantic: related.user, limit: project ? 4 : 6, maxChars: project ? 900 : 1500 });
      const entries = [
        ...user.memories.map(memory => ({ ...memory, scope: "user", scopeKey: "user" })),
        ...(project?.memories || []).map(memory => ({ ...memory, scope: "project", scopeKey: project.scopeKey })),
      ];
      return { projectId: meta.projectId ?? null, workspace: meta.workspace, entries,
        fullReview,
        reviewBlocker: Boolean(review?.blocker),
        revision: { user: user.revision, project: project?.revision ?? null },
        writable: !meta.readOnly && (!services.store.readOnly && (services.memoryStore.canWrite("user") || Boolean(meta.projectId && services.memoryStore.canWrite(meta.projectId)))) };
    } catch {
      console.warn("[code-pet] 프로젝트 기억 읽기 실패");
      return null;
    }
  }

  function memoryScopeMatches(meta, memory) {
    return Boolean(meta && meta.projectId === memory.projectId && meta.workspace === memory.workspace);
  }

  function recordProjectMemoryUse(sessionId, snapshot, entries) {
    if (snapshot.fullReview) return false;
    if (!services.memoryUsage || !memoryScopeMatches(services.store?.readMeta(sessionId), snapshot)) return false;
    try {
      if (services.memoryUsage.record(entries)) services.memorySync.schedule();
      return true;
    } catch {
      console.warn("[code-pet] 기억 사용 기록 저장 실패");
      return false;
    }
  }

  async function writeProjectMemory(sessionId, input) {
    const files = workPaths(input.memory.workspace, input.workEvidence?.files);
    if (input.memory.projectId && files.length && memoryScopeMatches(services.store.readMeta(sessionId), input.memory)) {
      previousWork.delete(sessionId);
      previousWork.set(sessionId, { projectId: input.memory.projectId, workspace: input.memory.workspace, files });
      if (previousWork.size > 64) previousWork.delete(previousWork.keys().next().value);
    }
    if (input.memory.projectId && input.updates.some(u => u.scope !== "user" && ["fact", "error"].includes(u.type))) {
      input.work = await captureWork(input.memory.workspace, input.workEvidence);
    }
    const meta = services.store?.readMeta(sessionId);
    const warn = reason => broadcast("chat:memory:warning", { sessionId, agentId: input.responseMessage.author, reason });
    if (!input.memory.writable || !memoryScopeMatches(meta, input.memory) || meta.readOnly || services.store.readOnly) {
      if (input.updates.length || input.invalidMemory) warn("failed");
      return;
    }
    try {
      const { changed, reason, review } = finishMemoryTurn(services.memoryStore, sessionId, input);
      if (changed) {
        broadcast("chat:memory:changed", {});
        services.memorySync?.schedule();
      }
      if (reason) warn(reason);
      return review;
    } catch {
      console.warn("[code-pet] 프로젝트 기억 저장 실패");
      warn("failed");
    }
  }

  return {
    retrievals, resetMemoryEmbeddings, prepareMemory, readProjectMemory, memoryScopeMatches,
    recordProjectMemoryUse, writeProjectMemory,
  };
}

module.exports = { createChatTurnMemory, isMemoryReviewRequest };
