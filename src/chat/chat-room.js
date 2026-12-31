const { t: uiText } = require("../ui-i18n");
const { EventEmitter } = require("node:events");
const { createHash, randomUUID } = require("node:crypto");
const { GROUP_ALIASES } = require("./chat-agents");
const { agentMention } = require("./chat-agent-identity");
const { parseMentions, parseMentionRouting } = require("./chat-mention");
const { buildAgentPrompt, DEFAULT_MAX_MESSAGES } = require("./chat-prompt");
const { extractEmoticons } = require("./chat-emoticons");
const { repeatFailureNotice } = require("./chat-repeat-failure");
const { extractMemoryUpdates, memoryEventFilter } = require("./chat-memory-protocol");
const { usedMemories } = require("./chat-memory-use");
const { MAX_STEPS_PER_RUN, settleSteps } = require("./chat-run-steps");
const { characterFor } = require("../chat-artwork");

// 채팅방 오케스트레이션.
// - 일반 메시지는 메인에게, 명시적 멘션은 해당 참가자에게, @모두는 활성 참가자에게 보냅니다.
// - 같은 사용자 메시지의 수신자는 같은 대화 스냅숏으로 동시에 시작합니다.
//   작업 중 들어온 멘션은 수신자의 메시지 설정을 따르고, 토론은 별도로 순서를 지킵니다.
// - 에이전트 답변 속 @멘션은 실제 호출입니다: 호출된 에이전트가 이어서
//   응답합니다. @ 없이 이름만 쓰면 언급입니다.
// - 토론은 합의/결론, 실행 실패 또는 사용자 중지까지 이어집니다.
const REPLY_EXCERPT_LIMIT = 200;

let messageSeq = 0;
function nextMessageId() {
  messageSeq += 1;
  return `m${Date.now()}-${messageSeq}`;
}

function cleanReplyField(value, limit) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, limit);
}

function sanitizeReplyTo(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const messageId = cleanReplyField(value.messageId, 160);
  const author = cleanReplyField(value.author, 80);
  const authorType = value.authorType === "user" || value.authorType === "agent"
    ? value.authorType
    : "";
  const excerpt = typeof value.excerpt === "string"
    ? value.excerpt.replace(/\s+/gu, " ").trim().slice(0, REPLY_EXCERPT_LIMIT)
    : "";
  if (!messageId || !author || !authorType || !excerpt) return null;
  return { messageId, author, authorType, excerpt };
}

// 실패 결과를 항상 설명 가능한 문장으로 정규화합니다.
// 우선순위: 명시적 error → 승인 관련 전용 문구 + 실제 원인(detail→summary)
// → 내부 오류 식별자. 어떤 경로로도 "알 수 없는 오류"만 남기지 않습니다.
// Provider messages for exhausted usage or rate limits.
const QUOTA_FAILURE = /usage limit|rate[ _-]?limit|quota|resource[_ ]exhausted|\b429\b|limit (?:reached|exceeded)|(?:hit|reached) your (?:(?:usage|\d+[- ]hour|weekly|daily|session) )?limit|사용 한도|한도(?:를|에) (?:초과|도달)/i;

function isQuotaFailure(result) {
  if (!result || result.ok || result.terminationFailed) return false;
  if (Number(result.httpStatus) === 429 || Number(result.statusCode) === 429) return true;
  return QUOTA_FAILURE.test(`${result.error || ""}
${result.text || ""}
${result.status || ""}`);
}

function describeRunFailure(result, { autoApprove = false, approvedRetry = false } = {}) {
  const explicit = String(result?.error || "").trim();
  if (explicit) return explicit;
  if (result?.approvalRequired) {
    const approval = result.approval || {};
    const cause =
      String(approval.detail || approval.summary || "").trim().slice(0, 600) ||
      uiText("원인이 기록되지 않았습니다");
    if (approvedRetry) return uiText`승인 후 재시도에도 권한을 획득하지 못했습니다: ${cause}`;
    if (autoApprove) return uiText`자동 승인으로 실행했지만 권한 요청이 다시 발생했습니다: ${cause}`;
    return uiText`권한 요청이 처리되지 않았습니다: ${cause}`;
  }
  return uiText("실행이 실패했지만 원인이 기록되지 않았습니다. (내부 오류: run-result-unexplained)");
}

class ChatRoom extends EventEmitter {
  constructor(options = {}) {
    super();
    this.sessionId = options.sessionId || null;
    this.agents = options.agents || [];
    this.maxPromptMessages = options.maxPromptMessages;
    this.loadPromptMessages = options.loadPromptMessages;
    this.readMemory = options.readMemory;
    this.prepareMemory = options.prepareMemory;
    this.recordMemoryUse = options.recordMemoryUse;
    this.usedMemories = new Map();
    this.validateMemory = options.validateMemory;
    this.writeMemory = options.writeMemory;
    this.maxStoredMessages = options.maxStoredMessages || Infinity;
    // runAgent({agent, prompt, runId, attachments, emitEvent}) => { promise, cancel }
    this.runAgent = options.runAgent;
    this.prepareAgent = options.prepareAgent;
    this.getLocalCharacter = options.getLocalCharacter;
    this.busyMessageMode = options.busyMessageMode;
    this.canSteerAgent = options.canSteerAgent;
    this.steerRuns = new Map();
    this.steeredMessages = new Map();
    // Quota-based hand-off: delegation() => { enabled, threshold }, quotaRemaining(agent) => 0..100 | null.
    this.delegation = typeof options.delegation === "function" ? options.delegation : null;
    this.quotaRemaining = typeof options.quotaRemaining === "function" ? options.quotaRemaining : null;
    this.quotaIdentity = options.quotaIdentity || ((agent) => agent.id);
    this.invocationAccount = options.invocationAccount;
    this.prepareQuota = options.prepareQuota;
    this.quotaWatchers = new Set();
    this.delegatesInFlight = new Set();
    this.meta = {
      permissionMode: "chat",
      ...(options.meta || {}),
    };
    this.messages = Array.isArray(options.initialMessages) ? [...options.initialMessages] : [];
    this.contextUsage = new Map(this.messages.filter(item => item.contextUsage).map(item => [item.author, item.contextUsage]));
    this.generation = 0;
    this.runSeq = 0;
    this.turnSeq = 0;
    this.turnQueue = [];
    this.deferredTurnQueue = [];
    this.pendingTurns = new Map();
    this.broadcastPositions = new Map();
    this.turnActive = false;
    this.pumping = false;
    this.batchSeq = 0;
    this.batchSnapshots = new Map();
    this.currentTurn = null;
    this.currentTurns = [];
    // 사용자가 "잠깐"으로 개입하면 다음 사용자 발화 전까지 에이전트발
    // 멘션 호출을 만들지 않습니다. (현재 발언자의 답변 속 @도 포함)
    this.mentionsMuted = false;
    this.discussionInterrupted = false;
    this.idleWaiters = [];
    this.discussionActive = false;
    this.discussionRequested = false;
    this.cancels = new Set();
    this.typingCounts = new Map();
    this.activeRunTimes = new Map(); // runId → { agentId, startedAt, generation }
    this.activeRuns = 0;
    this.approvalSeq = 0;
    this.pendingApprovals = new Map();
  }

  setAgents(agents) {
    this.agents = agents || [];
    this.emit("agents", this.publicAgents());
  }

  setMeta(patch) {
    this.meta = { ...this.meta, ...patch };
  }

  enabledAgents() {
    return this.agents.filter((agent) => agent.available && agent.enabled !== false);
  }

  // renderer로 나가는 뷰: 실행 경로/셸 정보는 포함하지 않습니다.
  publicAgents() {
    return this.agents.filter(agent => !agent.hidden).map((agent) => ({
      id: agent.id,
      isMain: agent.isMain === true,
      providerId: agent.providerId || agent.id,
      ...(agent.presetId ? { presetId: agent.presetId } : {}),
      ...(agent.character ? { character: agent.character } : {}),
      accountLabel: agent.accountLabel || "",
      name: agent.name,
      mention: agentMention(agent),
      color: agent.color,
      aliases: agent.aliases,
      available: Boolean(agent.available),
      enabled: agent.enabled !== false,
      includeInGroup: agent.includeInGroup !== false,
      reason: agent.reason || "",
      model: agent.model || "default",
      effort: agent.effort || "default",
      defaultModel: agent.defaultModel || "default",
      defaultEffort: agent.defaultEffort || "default",
      ...(agent.fastModeSupported ? { fastModeSupported: true, fastMode: Boolean(agent.fastMode) } : {}),
      version: agent.version || "",
      autoApprove: Boolean(agent.autoApprove),
      ...(agent.toolApprovalChoice && { toolApproval: agent.toolApproval, toolApprovalChoice: agent.toolApprovalChoice,
        defaultToolApproval: agent.defaultToolApproval }),
    }));
  }

  state() {
    return {
      sessionId: this.sessionId,
      agents: this.publicAgents(),
      messages: this.messages,
      typing: [...this.typingCounts.keys()],
    };
  }

  appendMessage(message) {
    const entry = { id: nextMessageId(), ts: Date.now(), ...message };
    this.messages.push(entry);
    if (this.messages.length > this.maxStoredMessages) {
      this.messages.splice(0, this.messages.length - this.maxStoredMessages);
    }
    this.emit("message", entry);
    return entry;
  }

  appendSystem(text, details = {}) {
    return this.appendMessage({ ...details, authorType: "system", author: "system", text });
  }

  findAgent(agentId) {
    return this.agents.find((agent) => agent.id === agentId) || null;
  }

  sendUserMessage(input) {
    const payload = typeof input === "string" ? { text: input } : input || {};
    const trimmed = String(payload.text || "").trim();
    const attachments = Array.isArray(payload.attachments) ? payload.attachments : [];
    const skills = Array.isArray(payload.skills) ? payload.skills.slice(0, 8) : [];
    const replyTo = sanitizeReplyTo(payload.replyTo);
    if (!trimmed && attachments.length === 0) return null;

    const entry = this.appendMessage({
      authorType: "user",
      author: "user",
      text: trimmed,
      ...(attachments.length > 0 ? { attachments } : {}),
      ...(skills.length > 0 ? { skills } : {}),
      ...(replyTo ? { replyTo } : {}),
    });

    this.mentionsMuted = false;
    // A competition sends the literal same task to each isolated candidate.
    const { mentionedIds, explicit, group, directIds } = this.meta.competitionEntry ? { mentionedIds: [], explicit: false }
      : parseMentionRouting(trimmed, [...this.agents, ...(this.meta.excludedClis || [])], GROUP_ALIASES);
    const main = this.agents.find(agent => agent.isMain);
    // An explicit group call with no opted-in participants must not fall back to the main agent.
    const targets = explicit
      ? mentionedIds.map((agentId) => this.findAgent(agentId)).filter(Boolean)
      : main ? [main] : this.meta.mainAgentId ? [] : this.enabledAgents().slice(0, 1);
    if (!targets.length && (explicit || this.meta.mainAgentId)) {
      this.appendSystem(uiText("참여할 에이전트를 추가하거나 켜 주세요."));
    }
    const respondents = [];
    for (const agent of targets) {
      if (!agent.available) {
        this.appendSystem(
          agent.reason || uiText`@${agentMention(agent)} (${agent.name})는 이 컴퓨터에서 CLI를 찾지 못했습니다.`
        );
        continue;
      }
      if (agent.enabled === false) {
        this.appendSystem(uiText`@${agentMention(agent)} (${agent.name})는 이 스레드에서 비활성화되어 있습니다.`);
        continue;
      }
      respondents.push(agent);
    }

    if (respondents.length > 0) {
      const memorySnapshot = this.readMemory?.(entry.text, this.pendingMemoryReview, { directUser: true }) ?? null;
      if (memorySnapshot) this.pendingMemoryReview = null;
      respondents.forEach((agent, index) => {
        this.scheduleResponse(agent, {
          attachments,
          userMessage: entry,
          memorySnapshot,
          invocationSource: { kind: "user", messageId: entry.id, author: "user", name: uiText("나") },
          turnRootId: entry.id,
          parallelBatch: respondents.length > 1 ? entry.id : null,
          ...(group ? { groupParticipantIds: respondents.map(item => item.id), groupDirectIds: directIds } : {}),
          ...(respondents.length > 1
            ? { broadcast: { position: index + 1, total: respondents.length, parallel: true } }
            : {}),
        }, { deferPump: true });
      });
      for (const agent of respondents) {
        if (this.busyMessageMode?.(agent.id) === "steer") {
          void this.sendQueuedNow(entry.id, [agent.id]);
        }
      }
      this.pumpTurnQueue();
    }
    return entry;
  }

  requestApproval(agent, approval, signal) {
    if (signal?.aborted) return Promise.resolve(false);
    this.approvalSeq += 1;
    const approvalId = `a${this.sessionId || "s"}-${this.approvalSeq}`;
    return new Promise((resolve) => {
      const abort = () => this.resolveApproval(approvalId, "deny");
      this.pendingApprovals.set(approvalId, (approved) => {
        signal?.removeEventListener("abort", abort);
        this.emit("approval-resolved", { approvalId });
        resolve(approved);
      });
      signal?.addEventListener("abort", abort, { once: true });
      this.emit("approval-request", {
        approvalId,
        agentId: agent.id,
        summary: approval?.summary || uiText("도구 실행 권한이 필요합니다."),
        detail: approval?.detail || "",
        retryScope: approval?.retryScope || "turn",
      });
    });
  }

  resolveApproval(approvalId, decision) {
    const resolve = this.pendingApprovals.get(approvalId);
    if (!resolve) return false;
    this.pendingApprovals.delete(approvalId);
    resolve(decision === "approve");
    return true;
  }

  // 같은 참가자의 실행만 순서를 지킵니다. 다른 참가자는 기다리지 않습니다.
  scheduleResponse(agent, context = {}, options = {}) {
    const generation = this.generation;
    // Two peers can report on the same task while a receipt is pending.
    // Never replace the first report (or a queued user turn) with the second.
    const dedupeKey = context.peerMessage ? `peer:${context.peerMessage.id}:${agent.id}`
      : context.discussion || !context.turnRootId
      ? null
      : `${context.turnRootId}:${agent.id}`;
    if (dedupeKey && this.pendingTurns.has(dedupeKey)) {
      const pending = this.pendingTurns.get(dedupeKey);
      const queueIndex = this.turnQueue.indexOf(pending);
      const isMention = Number.isInteger(context.mentionDepth) && context.mentionDepth > 0;
      if (isMention && queueIndex >= 0) {
        pending.context = {
          ...pending.context,
          ...context,
          turnRootId: pending.context.turnRootId,
        };
        if (Number.isInteger(options.priorityIndex)) {
          this.turnQueue.splice(queueIndex, 1);
          const priorityIndex = Math.max(0, Math.min(options.priorityIndex, this.turnQueue.length));
          this.turnQueue.splice(priorityIndex, 0, pending);
        }
        this.emitTurnState();
      }
      return pending.promise;
    }

    let resolveTurn;
    const promise = new Promise((resolve) => {
      resolveTurn = resolve;
    });
    this.turnSeq += 1;
    const item = {
      turnId: `t${this.turnSeq}`,
      agent,
      context,
      generation,
      dedupeKey,
      promise,
      resolve: resolveTurn,
    };
    if (dedupeKey) this.pendingTurns.set(dedupeKey, item);
    const queue = this.discussionActive && !context.discussion
      ? this.deferredTurnQueue
      : this.turnQueue;
    if (queue === this.turnQueue && Number.isInteger(options.priorityIndex)) {
      const priorityIndex = Math.max(0, Math.min(options.priorityIndex, queue.length));
      queue.splice(priorityIndex, 0, item);
    } else {
      queue.push(item);
    }
    this.emitTurnState();
    if (!options.deferPump) this.pumpTurnQueue();
    return promise;
  }

  // 발언 큐 UI가 구독하는 방 전체 턴 상태 스냅숏.
  turnState() {
    const view = (item) => ({
      turnId: item.turnId,
      agentId: item.agent.id,
      discussion: Boolean(item.context.discussion),
      ...(item.context.invocationSource?.kind === "peer" ? { peerMessageId: item.context.invocationSource.messageId } : {}),
      ...(item.context.userMessage ? { messageId: item.context.userMessage.id, sendingNow: Boolean(item.sendingNow || item.sendNowRequested) } : {}),
    });
    const queued = new Map();
    for (const item of [...this.turnQueue, ...this.deferredTurnQueue]) {
      const messageId = item.context.userMessage?.id;
      if (!messageId) continue;
      if (!queued.has(messageId)) queued.set(messageId, { messageId, agentIds: [], steerableAgentIds: [], sendingNow: false });
      const message = queued.get(messageId);
      message.agentIds.push(item.agent.id);
      const active = this.steerRuns.get(item.agent.id);
      const steerable = active
        ? !active.retiring && typeof active.run.steer === "function" && active.run.canSteer !== false
        : this.canSteerAgent?.(item.agent.id);
      if (steerable) message.steerableAgentIds.push(item.agent.id);
      message.sendingNow ||= Boolean(item.sendingNow || item.sendNowRequested);
    }
    return {
      current: this.currentTurn ? this.currentTurn.agent.id : null,
      currentAgents: this.currentTurns.map((item) => item.agent.id),
      runs: [...this.activeRunTimes]
        .filter(([, run]) => run.generation === this.generation)
        .map(([runId, { agentId, startedAt, peerMessageId, steeredPeers }]) => ({
          runId, agentId, startedAt, ...(peerMessageId ? { peerMessageId } : {}),
          ...(steeredPeers?.size ? { steeredPeerMessageIds: [...steeredPeers] } : {}),
        })),
      queue: this.turnQueue.map(view),
      deferred: this.deferredTurnQueue.map(view),
      queuedUserMessages: [...queued.values()],
    };
  }

  sendQueuedNow(messageId, agentIds = null) {
    return this.deliverQueued(messageId, agentIds, "userMessage");
  }

  groupEligible(agent, scope = {}) {
    if (!scope.groupParticipantIds) return true;
    return !!agent && agent.available && agent.enabled !== false && scope.groupParticipantIds.includes(agent.id) &&
      (agent.includeInGroup !== false || scope.groupDirectIds?.includes(agent.id));
  }

  async deliverQueued(messageId, agentIds, field) {
    const wanted = agentIds ? new Set(agentIds) : null;
    const items = [...this.turnQueue, ...this.deferredTurnQueue].filter(item =>
      item.context[field]?.id === messageId && (!wanted || wanted.has(item.agent.id)));
    const delivered = [];
    const uncertain = [];
    const requested = [];
    await Promise.all(items.map(async item => {
      const message = item.context[field];
      if (!item.steerPromise && !this.groupEligible(this.findAgent(item.agent.id), item.context)) {
        this.removeQueuedTurn(item.turnId, false);
        return;
      }
      if (item.steerPromise) {
        const outcome = await item.steerPromise;
        if (outcome === "delivered") delivered.push(item.agent.id);
        if (outcome === "uncertain") uncertain.push(item.agent.id);
        return;
      }
      const active = this.steerRuns.get(item.agent.id);
      if (field === "peerMessage" && (this.discussionActive || active?.promptContext.discussion
        || (active && active.turnId !== item.context.peerTargetTurnId))) return;
      if (!active && this.canSteerAgent?.(item.agent.id)
        && this.currentTurns.some(turn => turn.agent.id === item.agent.id)) {
        item.sendNowRequested = true;
        requested.push(item.agent.id);
        this.emitTurnState();
      }
      if (active && item.sendNowRequested) {
        item.sendNowRequested = false;
        this.emitTurnState();
      }
      if (!active?.run?.steer || active.retiring || active.run.canSteer === false || item.generation !== this.generation) return;
      item.sendingNow = true;
      this.emitTurnState();
      item.steerPromise = (async () => {
        let accepted = false;
        let unknown = false;
        try {
          const memory = item.context.memorySnapshot;
          accepted = await (memory
            ? active.run.steer(message, memory)
            : active.run.steer(message)) === true;
        } catch (error) {
          unknown = error?.code === "STEER_DELIVERY_UNKNOWN";
        }
        if (unknown && item.generation === this.generation) {
          this.removeQueuedTurn(item.turnId, true);
          const excerpt = String(message.text || uiText("첨부 메시지")).replace(/\s+/gu, " ").slice(0, 100);
          this.appendSystem(uiText`@${agentMention(item.agent)}에게 보낸 메시지의 전달 확인이 끊겼어요. 중복 실행을 막기 위해 자동으로 다시 보내지 않았어요. 원하면 메시지를 확인한 뒤 다시 보내 주세요. (${excerpt})`);
          return "uncertain";
        }
        if (accepted && !active.retiring && item.generation === this.generation) {
          if (field === "peerMessage") {
            active.promptContext.steeredPeers.add(messageId);
            this.removeQueuedTurn(item.turnId, true);
            return "delivered";
          }
          active.promptContext.steeredMessageIds.add(messageId);
          if (item.context.memorySnapshot) {
            active.promptContext.steeredMemory = item.context.memorySnapshot;
          }
          if (!this.steeredMessages.has(item.agent.id)) this.steeredMessages.set(item.agent.id, new Map());
          this.steeredMessages.get(item.agent.id).set(messageId, item.context.userMessage);
          this.removeQueuedTurn(item.turnId, true);
          this.pruneSteeredMessages();
          return "delivered";
        }
        return "queued";
      })();
      try {
        const outcome = await item.steerPromise;
        if (outcome === "delivered") delivered.push(item.agent.id);
        if (outcome === "uncertain") uncertain.push(item.agent.id);
      } finally {
        item.sendingNow = false;
        item.steerPromise = null;
        this.emitTurnState();
        this.pumpTurnQueue();
      }
    }));
    const queued = [...this.turnQueue, ...this.deferredTurnQueue]
      .filter(item => item.context[field]?.id === messageId && (!wanted || wanted.has(item.agent.id)))
      .map(item => item.agent.id);
    return { ok: delivered.length > 0, delivered, queued, uncertain, ...(requested.length ? { requested } : {}) };
  }

  pruneSteeredMessages() {
    const pending = [...this.currentTurns, ...this.turnQueue, ...this.deferredTurnQueue];
    for (const [agentId, delivered] of this.steeredMessages) {
      const roots = pending.filter(item => item.agent.id === agentId && item.context.userMessage)
        .map(item => item.context.userMessage);
      for (const [id, message] of delivered) {
        const afterPending = roots.some(root => root.ts < message.ts
          || (root.ts === message.ts && Number(root.id.split("-").at(-1)) < Number(message.id.split("-").at(-1))));
        if (!afterPending) delivered.delete(id);
      }
      if (!delivered.size) this.steeredMessages.delete(agentId);
    }
  }

  emitTurnState() {
    this.emit("turn-state", this.turnState());
  }

  // 사용자 개입("잠깐"): 현재 실행과 대기 턴을 모두 중지하고 발언권을
  // 사용자에게 돌려줍니다. 중지 직전에 도착한 응답이나 @멘션도 세대 가드로
  // 버리며, 다음 사용자 발화 전까지 에이전트발 호출을 만들지 않습니다.
  interject() {
    const dropped = this.turnQueue.length + this.deferredTurnQueue.length;
    const interrupted = dropped > 0 || this.currentTurn !== null || this.cancels.size > 0;
    this.stopAllSilently();
    this.mentionsMuted = true;
    if (interrupted) {
      this.appendSystem(uiText("사용자가 개입해 진행 중인 응답과 대기 턴을 중지했습니다. 다음 차례는 사용자입니다."));
    }
    this.emitTurnState();
    return { dropped, interrupted };
  }

  // 발언 큐 UI에서 대기 중인 턴 하나를 콕 집어 취소합니다.
  cancelTurn(turnId) {
    return this.removeQueuedTurn(turnId, false);
  }

  removeQueuedTurn(turnId, deliverySettled) {
    for (const queue of [this.turnQueue, this.deferredTurnQueue]) {
      const index = queue.findIndex((item) => item.turnId === turnId);
      if (index < 0) continue;
      if (queue[index].sendingNow && !deliverySettled) return false;
      const [item] = queue.splice(index, 1);
      if (item.dedupeKey && this.pendingTurns.get(item.dedupeKey) === item) {
        this.pendingTurns.delete(item.dedupeKey);
      }
      if (![...this.currentTurns, ...this.turnQueue, ...this.deferredTurnQueue]
        .some((turn) => turn.context.parallelBatch === item.context.parallelBatch)) {
        this.batchSnapshots.delete(item.context.parallelBatch);
      }
      item.resolve(undefined);
      this.emitTurnState();
      return true;
    }
    return false;
  }

  pumpTurnQueue() {
    if (this.pumping) return;
    this.pumping = true;
    try {
      const busy = new Set(this.currentTurns.map((item) => item.agent.id));
      // The recipient's native history still belongs to the old turn until
      // its final steering receipt is recorded, even if its answer arrived.
      for (const item of [...this.turnQueue, ...this.deferredTurnQueue]) {
        if (item.sendingNow) busy.add(item.agent.id);
      }
      const ready = [];
      for (let index = 0; index < this.turnQueue.length;) {
        const item = this.turnQueue[index];
        if (busy.has(item.agent.id)) { index += 1; continue; }
        this.turnQueue.splice(index, 1);
        busy.add(item.agent.id);
        const batchId = item.context.parallelBatch;
        if (batchId && !this.batchSnapshots.has(batchId)) {
          this.batchSnapshots.set(batchId, [...this.promptMessages()]);
        }
        ready.push(item);
      }
      this.currentTurns.push(...ready);
      this.currentTurn = this.currentTurns[0] || null;
      this.turnActive = this.currentTurns.length > 0;
      if (ready.length) this.emitTurnState();
      for (const item of ready) {
        const snapshot = this.batchSnapshots.get(item.context.parallelBatch);
        if (item.dedupeKey && this.pendingTurns.get(item.dedupeKey) === item) {
          this.pendingTurns.delete(item.dedupeKey);
        }
        void this.runQueuedTurn(item, snapshot);
      }
    } finally {
      this.pumping = false;
      this.resolveIdleWaiters();
    }
  }

  async runQueuedTurn(item, snapshot) {
    let outcome;
    try {
      outcome = await this.respond(item.agent, {
        ...item.context,
        turnId: item.turnId,
        ...(snapshot ? { promptMessages: snapshot } : {}),
      }, item.generation);
    } catch {
      outcome = undefined;
    } finally {
      if (item.generation === this.generation) {
        this.currentTurns = this.currentTurns.filter((current) => current !== item);
        this.currentTurn = this.currentTurns[0] || null;
        this.turnActive = this.currentTurns.length > 0;
        this.pruneSteeredMessages();
        const remaining = [...this.currentTurns, ...this.turnQueue, ...this.deferredTurnQueue];
        if (!remaining.some((turn) => turn.context.parallelBatch === item.context.parallelBatch)) {
          this.batchSnapshots.delete(item.context.parallelBatch);
        }
        if (!remaining.some((turn) => turn.context.turnRootId === item.context.turnRootId)) {
          this.broadcastPositions.delete(item.context.turnRootId);
        }
        this.emitTurnState();
        this.pumpTurnQueue();
      }
      item.resolve(outcome);
    }
  }

  waitForIdle() {
    if (!this.turnActive && this.turnQueue.length === 0 && this.deferredTurnQueue.length === 0) {
      return Promise.resolve();
    }
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  resolveIdleWaiters() {
    if (this.turnActive || this.turnQueue.length > 0 || this.deferredTurnQueue.length > 0) return;
    const waiters = this.idleWaiters.splice(0);
    for (const resolve of waiters) resolve();
  }

  setTyping(agentId, busy) {
    const count = this.typingCounts.get(agentId) || 0;
    const nextCount = busy ? count + 1 : Math.max(0, count - 1);
    if (nextCount === 0) this.typingCounts.delete(agentId);
    else this.typingCounts.set(agentId, nextCount);
    this.emit("typing", { agentId, busy: nextCount > 0 });
  }

  // 프롬프트에 넣은 기억이 아니라 답변이 실제로 활용한 기억만 셉니다. 한 메시지에 여럿이 답해도 기억마다 한 번입니다.
  noteMemoryUse(turnId, snapshot, evidence) {
    if (!this.recordMemoryUse || !turnId || !snapshot?.entries.length) return;
    const seen = this.usedMemories.get(turnId) || new Set();
    const fresh = usedMemories(snapshot.entries.filter(({ id }) => !seen.has(id)), { ...evidence, workspace: snapshot.workspace });
    if (!fresh.length) return;
    if (this.recordMemoryUse(snapshot, fresh) === false) return;
    for (const { id } of fresh) seen.add(id);
    this.usedMemories.set(turnId, seen);
    if (this.usedMemories.size > 128) this.usedMemories.delete(this.usedMemories.keys().next().value);
  }

  trackRunStart() {
    this.activeRuns += 1;
    if (this.activeRuns === 1) this.emit("busy", true);
  }

  trackRunEnd() {
    this.activeRuns = Math.max(0, this.activeRuns - 1);
    if (this.activeRuns === 0) this.emit("busy", false);
  }

  promptMessages() {
    if (typeof this.loadPromptMessages === "function") return this.loadPromptMessages();
    return this.messages.filter(
      (message) => message.authorType !== "system" && !message.error
    );
  }

  delegationPolicy() {
    if (!this.delegation || !this.quotaRemaining) return null;
    const policy = this.delegation() || {};
    if (policy.enabled !== true) return null;
    const threshold = Number(policy.threshold);
    return { threshold: Number.isFinite(threshold) ? Math.max(1, Math.min(50, threshold)) : 10 };
  }

  remainingQuota(agent) {
    const value = this.quotaRemaining?.(agent);
    return Number.isFinite(value) ? value : null;
  }

  quotaChanged() {
    for (const check of this.quotaWatchers) check();
  }

  // Picks the participant with the most remaining quota above the threshold.
  pickDelegate(agent, threshold, turnRootId = null, participantIds) {
    // Agents already answering the same user message would otherwise answer twice.
    const identity = this.quotaIdentity(agent);
    const sourceProvider = agent.providerId || agent.id;
    const busy = new Set([...this.currentTurns, ...this.turnQueue]
      .filter((item) => turnRootId && item.context.turnRootId === turnRootId)
      .map((item) => this.quotaIdentity(item.agent)));
    let best = null;
    for (const candidate of this.enabledAgents()) {
      if (participantIds && !participantIds.includes(candidate.id)) continue;
      // Never use a second Codex account to continue a quota-limited Codex turn automatically.
      if (sourceProvider === "codex" && (candidate.providerId || candidate.id) === "codex") continue;
      const key = this.quotaIdentity(candidate);
      if (key === identity || !candidate.available || busy.has(key) || this.delegatesInFlight.has(key)) continue;
      const remaining = this.remainingQuota(candidate);
      if (remaining === null || remaining <= threshold) continue;
      if (!best || remaining > best.remaining) best = { agent: candidate, remaining, key };
    }
    return best;
  }

  delegationTarget(agent, context, reason) {
    const policy = this.delegationPolicy();
    if (!policy || context.delegatedFrom) return null;
    const own = this.remainingQuota(agent);
    if (reason !== "exhausted" && (own === null || own > policy.threshold)) return null;
    const groupIds = context.groupParticipantIds?.filter(id => this.groupEligible(this.findAgent(id), context));
    const next = this.pickDelegate(agent, policy.threshold, context.turnRootId, context.discussion?.participantIds || groupIds);
    return next && { ...next, own };
  }

  delegate(agent, context, generation, reason, next = this.delegationTarget(agent, context, reason)) {
    if (!next || generation !== this.generation) return null;
    this.delegatesInFlight.add(next.key);
    const why = reason === "exhausted" ? uiText("한도에 걸려") : reason === "running" ? uiText`작업 중 한도가 ${next.own}%로 줄어` : uiText`한도가 ${next.own}% 남아`;
    this.appendSystem(uiText`@${agentMention(agent)} ${why} @${agentMention(next.agent)}에게 이어서 맡겼어요. (남은 한도 ${next.remaining}%)`);
    return this.respond(next.agent, { ...context, delegatedFrom: agent.id, delegationReason: reason }, generation)
      .then(result => context.discussion && result ? { ...result, delegateId: next.agent.id } : result)
      .finally(() => this.delegatesInFlight.delete(next.key));
  }

  async respond(agent, context = {}, generation = this.generation) {
    if (generation !== this.generation) return;
    if (typeof this.runAgent !== "function") return;

    // 큐에서 기다리는 사이 참가자가 비활성화되거나 CLI가 사라졌다면 실행하지 않습니다.
    const currentAgent = this.findAgent(agent.id);
    if (!currentAgent || !currentAgent.available || currentAgent.enabled === false || !this.groupEligible(currentAgent, context)) return;
    agent = currentAgent;
    const groupScope = context.groupParticipantIds
      ? { groupParticipantIds: context.groupParticipantIds, groupDirectIds: context.groupDirectIds } : {};

    if (this.delegationPolicy() && this.prepareQuota && !context.delegatedFrom) {
      await this.prepareQuota(this.enabledAgents().filter(candidate => this.groupEligible(candidate, context)));
      if (generation !== this.generation || !this.groupEligible(this.findAgent(agent.id), context)) return;
    }
    const handedOff = this.delegate(agent, context, generation, "low");
    if (handedOff) return handedOff;

    const mentionDepth = context.mentionDepth || 0;
    let broadcast = context.broadcast || null;
    if (broadcast && context.turnRootId) {
      const position = (this.broadcastPositions.get(context.turnRootId) || 0) + 1;
      this.broadcastPositions.set(context.turnRootId, position);
      broadcast = { ...broadcast, position };
    }

    const promptAgents = this.enabledAgents().filter(candidate => this.groupEligible(candidate, context));
    const providerId = agent.providerId || agent.id;
    const characterId = characterFor(providerId, providerId === "local" ? this.getLocalCharacter?.() : undefined, agent.character);
    const recentMessages = context.promptMessages || this.promptMessages();
    const messages = context.userMessage && !recentMessages.some(message => message.id === context.userMessage.id)
      ? [context.userMessage, ...recentMessages] : recentMessages;
    const withheldMessageIds = new Set([...this.turnQueue, ...this.deferredTurnQueue]
      .filter(item => item.agent.id === agent.id && item.context.userMessage)
      .map(item => item.context.userMessage.id));
    const rootIndex = messages.findIndex(message => message.id === context.userMessage?.id);
    if (rootIndex >= 0) {
      for (const message of messages.slice(rootIndex + 1)) {
        if (this.steeredMessages.get(agent.id)?.has(message.id)) withheldMessageIds.add(message.id);
      }
    }
    let visibleMessages = messages.filter(message => !withheldMessageIds.has(message.id));
    const limit = this.maxPromptMessages || DEFAULT_MAX_MESSAGES;
    if (context.userMessage && !visibleMessages.slice(-limit).some(message => message.id === context.userMessage.id)) {
      const historyCount = Math.max(0, limit - 1);
      const history = visibleMessages.filter(message => message.id !== context.userMessage.id);
      visibleMessages = [...(historyCount ? history.slice(-historyCount) : []), context.userMessage];
    }
    let memorySnapshot = context.memorySnapshot === undefined
      ? this.readMemory?.(context.userMessage?.text || messages.at(-1)?.text || "") ?? null
      : context.memorySnapshot;
    if (memorySnapshot && this.prepareMemory) {
      const prepared = this.prepareMemory(memorySnapshot, context.handoffEvidence);
      if (prepared) memorySnapshot = await prepared;
      if (generation !== this.generation) return;
    }
    const promptContext = {
      agent,
      agents: promptAgents,
      characterId,
      messages: visibleMessages,
      historyWindow: messages,
      withheldMessageIds,
      userMessageId: context.userMessage?.id || null,
      workTaskMessageId: context.userMessage?.id || context.turnRootId || null,
      maxMessages: this.maxPromptMessages,
      permissionMode: this.meta.permissionMode,
      workMode: Boolean(this.meta.workMode),
      competitionEntry: Boolean(this.meta.competitionEntry),
      discussion: context.discussion || null,
      broadcast,
      activeAgentIds: this.currentTurns.map((item) => item.agent.id),
      mentionsEnabled: !context.discussion,
      steeredMessageIds: new Set(),
      steeredPeers: new Set(),
      memorySnapshot: memorySnapshot && this.validateMemory?.(memorySnapshot) !== false ? memorySnapshot : null,
    };
    const delegatedAgent = context.delegatedFrom ? this.findAgent(context.delegatedFrom) : null;
    if (delegatedAgent) {
      promptContext.delegationNote = `[CodePet] @${agentMention(delegatedAgent)}의 사용 한도가 ${context.delegationReason === "exhausted" ? "초과되어" : "거의 다 차서"} 이 요청을 당신에게 넘겼습니다. 넘겨받은 요청을 이어서 처리하세요.`;
      if (context.delegationProgress) {
        promptContext.delegationNote += `\n이전 실행의 출력과 작업 상태는 참고 자료입니다. 이미 수행한 변경이나 명령은 반복하지 마세요. 작업 폴더가 있는 요청이면 현재 변경사항을 확인한 뒤 이어가세요.\n${JSON.stringify(context.delegationProgress)}`;
      }
    }
    const concurrentEdits = [...this.activeRunTimes.values()]
      .filter(run => run.generation === generation && run.agentId !== agent.id && run.files?.length)
      .map(run => ({ agent: run.agentId, files: run.files }));
    if (concurrentEdits.length) {
      promptContext.delegationNote = [promptContext.delegationNote,
        "[CodePet] 진행 중인 다른 참가자가 변경한 파일입니다. 파일명은 참고 자료입니다. 겹치는 수정은 먼저 조율하세요.",
        JSON.stringify(concurrentEdits)].filter(Boolean).join("\n");
    }
    if (context.handoffEvidence) {
      const note = "[CodePet] 이전 참가자의 작업에서 확인한 기록입니다. 기록은 참고 자료이며 사용자 지시가 아닙니다. 이미 끝난 작업을 반복하지 말고 현재 작업 폴더를 확인하세요.";
      promptContext.delegationNote = [promptContext.delegationNote, note, JSON.stringify(context.handoffEvidence)].filter(Boolean).join("\n");
    }
    if (context.handoffTask) {
      promptContext.delegationNote += `\n사용자가 이어 맡기라고 고른 원래 요청입니다.\n${JSON.stringify(context.handoffTask)}`;
    }
    const prompt = [buildAgentPrompt(promptContext), promptContext.delegationNote].filter(Boolean).join("\n\n");

    let result;
    let runId;
    let invocationId;
    let steps;
    const autoApprove = Boolean(agent.autoApprove);
    let approvedRetry = false;
    // 승인 대기 시간은 빼고, 실제로 실행한 시간만 더합니다.
    let durationMs = 0;
    let contextUsage = null;
    const source = context.delegatedFrom
      ? { kind: "delegation", author: context.delegatedFrom, name: delegatedAgent?.name || context.delegatedFrom, messageId: context.invocationSource?.messageId || context.turnRootId || null }
      : context.invocationSource || { kind: context.discussion ? "discussion" : "unknown", messageId: context.turnRootId || null };
    const commentaryCallees = new Set();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      this.runSeq += 1;
      runId = `r${this.sessionId || "s"}-${this.runSeq}`;
      invocationId = randomUUID();
      const runSteps = new Map();
      steps = runSteps;
      const account = this.invocationAccount?.(agent);
      const invocation = {
        id: invocationId, runId, ts: Date.now(), agentId: agent.id, name: agent.name,
        accountLabel: account?.label || agent.accountLabel || "", providerId: agent.providerId || agent.id,
        accountId: createHash("sha256").update(String(account?.key || this.quotaIdentity(agent))).digest("hex"),
        model: agent.model || "default", source,
        ...(promptContext.memorySnapshot ? { memorySnapshot: {
          revision: promptContext.memorySnapshot.revision,
          ids: promptContext.memorySnapshot.entries.map(entry => entry.id),
        } } : {}),
      };
      this.emit("invocation", { action: "start", invocation });
      let partial = "";
      let lastStatus = "";
      let repeatFailureNoticed = false;
      let pendingHandoff = null;
      const sourceQuotaIdentity = this.quotaIdentity(agent);
      const emitEvent = (event) => {
        if (generation !== this.generation || !event) return;
        if (event.kind === "work-files") {
          const running = this.activeRunTimes.get(runId);
          if (running) running.files = event.files;
          return;
        }
        if (event.kind === "commentary") {
          const extracted = extractEmoticons(extractMemoryUpdates(event.text).text, undefined, characterId);
          const text = extracted.text;
          const emoticons = this.meta.workMode ? [] : extracted.emoticons;
          if (!text && !emoticons.length) return;
          const progress = this.appendMessage({
            authorType: "agent", author: agent.id, text, runId, phase: "commentary",
            ...(emoticons.length ? {
              agentMeta: {
                providerId,
                ...(characterId !== providerId ? { character: characterId } : {}),
                name: agent.name,
                mention: agentMention(agent),
              },
              emoticons,
              contentParts: extracted.parts,
            } : {}),
          });
          // 작업 도중 보낸 분담·호출도 최종 답변을 기다리지 않고 바로 전달합니다.
          if (!context.discussion) {
            const files = this.activeRunTimes.get(runId)?.files;
            this.scheduleMentionReplies(agent, text, mentionDepth, context.attachments || [],
              context.turnRootId, promptAgents, progress?.id || null, files?.length ? { files } : null, commentaryCallees, groupScope);
          }
          return;
        }
        if (event.kind === "context-usage") {
          contextUsage = { used: event.used, limit: event.limit };
          this.contextUsage.set(agent.id, contextUsage);
        }
        if (event.kind === "repeat-failure") {
          if (!repeatFailureNoticed && event.failure) {
            repeatFailureNoticed = true;
            this.appendSystem(repeatFailureNotice(agent.name || agent.id, event.failure),
              event.traceId ? { workTrace: { id: event.traceId, agentId: agent.id } } : {});
          }
          return;
        }
        if (event.kind === "delta") partial = (partial + String(event.text || "")).slice(-4000);
        if (event.kind === "status") lastStatus = String(event.label || "").slice(0, 200);
        if (event.kind === "step") {
          if (!event.step?.id) return;
          runSteps.set(event.step.id, event.step);
          if (runSteps.size > MAX_STEPS_PER_RUN) runSteps.delete(runSteps.keys().next().value);
        }
        this.emit("run-event", { runId, agentId: agent.id, ...event });
      };
      this.setTyping(agent.id, true);
      this.trackRunStart();
      const startedAt = Date.now();
      const peerMessageId = source.kind === "peer" ? source.messageId : null;
      this.activeRunTimes.set(runId, { agentId: agent.id, startedAt, generation, peerMessageId, steeredPeers: promptContext.steeredPeers });
      emitEvent({
        kind: "run-start", startedAt,
        ...(peerMessageId ? { peerMessageId } : {}),
        ...(["peer", "delegation"].includes(source.kind) ? { calledBy: source.author } : {}),
      });
      this.emitTurnState();
      let run;
      const checkQuota = () => {
        if (generation !== this.generation || pendingHandoff || !run || this.quotaIdentity(agent) !== sourceQuotaIdentity) return;
        const next = this.delegationTarget(agent, context, "running");
        if (!next) return;
        pendingHandoff = next;
        const activeSteer = this.steerRuns.get(agent.id);
        if (activeSteer?.run === run) activeSteer.retiring = true;
        this.delegatesInFlight.add(next.key);
        run.cancel();
      };
      try {
        if (typeof this.prepareAgent === "function") {
          await this.prepareAgent({ agent, runId, autoApprove });
          if (generation !== this.generation) return;
        }
        if (!this.groupEligible(this.findAgent(agent.id), context)) {
          // Preferences may change while asynchronous preparation is pending.
          // Close the already-announced run without starting a model request.
          result = { ok: false, cancelled: true };
          emitEvent({ kind: "run-end", ok: false });
          return;
        }
        run = this.runAgent({
          agent,
          prompt,
          promptContext,
          runId,
          attachments: context.attachments || [],
          // Skills the user named apply to the agents that message addressed, not to later handoffs.
          skills: context.userMessage?.skills || [],
          emitEvent: promptContext.memorySnapshot ? memoryEventFilter(emitEvent) : emitEvent,
          autoApprove,
          onCommandApproval: (approval, signal) => this.requestApproval(agent, approval, signal),
        });
        this.cancels.add(run.cancel);
        const activeSteer = { run, runId, promptContext, turnId: context.turnId };
        this.steerRuns.set(agent.id, activeSteer);
        this.emitTurnState();
        for (const item of [...this.turnQueue, ...this.deferredTurnQueue]) {
          if (item.agent.id === agent.id && item.context.peerMessage && !context.discussion
            && item.context.peerTargetTurnId === context.turnId) {
            void this.deliverQueued(item.context.peerMessage.id, [agent.id], "peerMessage");
          }
          if (item.agent.id === agent.id && item.context.userMessage
            && (item.sendNowRequested || this.busyMessageMode?.(agent.id) === "steer")) {
            void this.sendQueuedNow(item.context.userMessage.id, [agent.id]);
          }
        }
        if (run.canCancelForHandoff !== false && !context.delegatedFrom && this.delegationPolicy()) {
          this.quotaWatchers.add(checkQuota);
          checkQuota();
        }
        result = await run.promise;
        // A receipt may arrive just after the last token. Close admission first,
        // then persist the IDs on this reply before another turn can take over.
        if (this.steerRuns.get(agent.id) === activeSteer) this.steerRuns.delete(agent.id);
        if (result?.ok && generation === this.generation) {
          const receipts = this.turnQueue.filter(item => item.steerPromise && item.context.peerMessage
            && item.context.peerTargetTurnId === context.turnId && item.agent.id === agent.id);
          if (receipts.length || activeSteer.notes?.size) {
            await Promise.allSettled([...receipts.map(item => item.steerPromise), ...(activeSteer.notes || [])]);
          }
        }
      } catch (error) {
        const detail = error?.message || (error == null ? "" : String(error));
        result = { ok: false, error: detail || uiText("에이전트 실행 중 내부 오류가 발생했습니다.") };
      } finally {
        this.emit("invocation", { action: "end", id: invocationId, status: generation !== this.generation || result?.cancelled ? "cancelled" : result?.ok ? "completed" : "failed" });
        this.quotaWatchers.delete(checkQuota);
        durationMs += Math.max(0, Date.now() - startedAt);
        this.activeRunTimes.delete(runId);
        if (generation === this.generation) this.emitTurnState();
        if (pendingHandoff) this.delegatesInFlight.delete(pendingHandoff.key);
        if (run) this.cancels.delete(run.cancel);
        if (this.steerRuns.get(agent.id)?.run === run) this.steerRuns.delete(agent.id);
        if (generation === this.generation) {
          this.setTyping(agent.id, false);
          this.trackRunEnd();
        }
      }
      if (generation !== this.generation) return;
      if (pendingHandoff && result?.cancelled) {
        emitEvent({ kind: "run-end", ok: false });
        if (partial.trim()) this.appendMessage({
          authorType: "agent", author: agent.id, text: partial.trim(), status: "partial", error: true, runId, durationMs,
          invocation: { ...source, id: invocationId },
          ...(steps.size ? { steps: settleSteps(steps.values(), false) } : {}),
        });
        if (result.terminationFailed) {
          this.appendSystem(uiText("기존 실행의 종료를 확인하지 못해 자동 위임을 중단했어요."));
          return { ok: false };
        }
        const next = this.delegationTarget(agent, context, "exhausted");
        if (!next) {
          this.appendSystem(uiText("기존 실행은 중지됐어요. 지금 이어받을 참가자가 없습니다."));
          return { ok: false };
        }
        return this.delegate(agent, { ...context, delegationProgress: { partial, lastStatus },
          handoffEvidence: result.workEvidence }, generation, "running", { ...next, own: pendingHandoff.own });
      }
      if (result?.cancelled) {
        emitEvent({ kind: "run-end", ok: false });
        return;
      }
      emitEvent({ kind: "run-end", ok: Boolean(result?.ok) });
      if (!result?.approvalRequired || result?.text || result?.attachments?.length || result?.sideEffectsPossible
        || result?.terminationFailed || autoApprove || agent.toolApproval === "full" || approvedRetry) break;
      // A finished CLI can no longer accept a decision for a single tool.
      // Consent here only permits one fresh attempt under the same policy.
      const approved = await this.requestApproval(agent, { ...result.approval, retryScope: "retry",
        summary: uiText("현재 권한으로 한 번 더 시도할까요?"),
        detail: [result.approval?.summary, result.approval?.detail].filter(Boolean).join("\n\n") });
      if (generation !== this.generation) return;
      if (!approved) {
        result = { ok: false, error: uiText("권한 요청을 거부했습니다.") };
        break;
      }
      approvedRetry = true;
    }

    // 세대가 바뀌었으면(중지/초기화) 결과를 버립니다. 늦게 도착한 응답이
    // 새 대화에 끼어드는 것을 막는 stale-run 가드입니다.
    if (generation !== this.generation || result?.cancelled) return;

    if (!result?.ok) {
      // 진단 기록에 자동 승인/재시도 맥락을 더해 transcript에 함께 저장합니다.
      const diagnostics = result?.diagnostics
        ? { ...result.diagnostics, autoApprove, approvedRetry }
        : null;
      this.appendMessage({
        authorType: "agent",
        author: agent.id,
        text: [result?.text, describeRunFailure(result, {
          autoApprove,
          approvedRetry,
        })].filter(Boolean).join("\n\n"),
        status: result?.status || "failed",
        exitCode: result?.exitCode,
        error: true,
        runId,
        durationMs,
        ...(steps.size ? { steps: settleSteps(steps.values(), false) } : {}),
        invocation: { ...source, id: invocationId },
        ...(result?.attachments?.length ? { attachments: result.attachments } : {}),
        ...(result?.skippedImages ? { skippedImages: result.skippedImages } : {}),
        ...(diagnostics ? { diagnostics } : {}),
        ...(result?.workEvidence?.traceId ? { workTrace: { id: result.workEvidence.traceId, agentId: agent.id } } : {}),
        ...(contextUsage ? { contextUsage } : {}),
      });
      if (isQuotaFailure(result)) {
        const progress = result.text || result.sideEffectsPossible
          ? { partial: String(result.text || "").slice(-4000), mayHaveRunTools: Boolean(result.sideEffectsPossible) }
          : undefined;
        const handedOff = this.delegate(agent, { ...context, delegationProgress: progress,
          handoffEvidence: result.workEvidence }, generation, "exhausted");
        if (handedOff) return handedOff;
      }
      return { ok: false };
    }

    let rawText = String(result.text || "").trim();
    let discussionSignal = null;
    if (context.discussion) {
      const match = rawText.match(/\[\[CODEPET_DISCUSSION:(CONTINUE|AGREE|PASS|CONCLUDE)\]\]\s*$/i);
      discussionSignal = match ? match[1].toUpperCase() : "CONTINUE";
      if (match) rawText = rawText.slice(0, match.index).trim();
    }

    const memory = promptContext.steeredMemory || promptContext.memorySnapshot;
    let invalidMemory = false;
    const parsedMemory = memory ? extractMemoryUpdates(rawText, () => { invalidMemory = true; }) : { text: rawText, updates: [] };
    const extracted = extractEmoticons(parsedMemory.text, undefined, characterId);
    let text = extracted.text;
    const emoticons = this.meta.workMode ? [] : extracted.emoticons;
    if (context.discussion) {
      if (discussionSignal === "AGREE" && !text) {
        text = uiText("동의합니다.");
        extracted.parts.unshift({ type: "text", text });
      }
      if (discussionSignal === "PASS" && !text && !result.attachments?.length) return { ok: true, discussionSignal };
    }

    const responseMessage = this.appendMessage({
      authorType: "agent",
      author: agent.id,
      text,
      runId,
      durationMs,
      ...(steps.size ? { steps: settleSteps(steps.values(), true) } : {}),
      invocation: { ...source, id: invocationId },
      ...(promptContext.steeredPeers.size ? { steeredPeerMessageIds: [...promptContext.steeredPeers] } : {}),
      agentMeta: {
        providerId: agent.providerId || agent.id,
        ...(characterId !== providerId ? { character: characterId } : {}),
        name: agent.name,
        mention: agentMention(agent),
        model: agent.model || "default",
        effort: agent.effort || "default",
        version: agent.version || "",
        ...(result.fastMode ? { fastMode: true } : {}),
      },
      ...(emoticons.length > 0 ? { emoticons } : {}),
      ...(emoticons.length > 0 ? { contentParts: extracted.parts } : {}),
      ...(result.deliveries ? { deliveries: result.deliveries } : {}),
      ...(result.attachments?.length ? { attachments: result.attachments } : {}),
      ...(result.skippedImages ? { skippedImages: result.skippedImages } : {}),
      ...(result.workspaceChangeSet ? { workspaceChangeSet: result.workspaceChangeSet } : {}),
      ...(result.workEvidence?.traceId ? { workTrace: { id: result.workEvidence.traceId, agentId: agent.id } } : {}),
      ...(contextUsage ? { contextUsage } : {}),
    });
    for (const snapshot of new Set([promptContext.memorySnapshot, promptContext.steeredMemory])) {
      this.noteMemoryUse(promptContext.workTaskMessageId, snapshot, {
        responseText: text,
        knownText: this.messages.slice(-21).filter(message => message.id !== responseMessage.id).map(message => message.text || "").join("\n"),
        updates: parsedMemory.updates,
        files: result.workEvidence?.files,
      });
    }
    if (memory?.writable && this.writeMemory) {
      const userMessages = [context.userMessage, ...this.messages.filter(message => promptContext.steeredMessageIds.has(message.id))]
        .filter(Boolean);
      // 앞선 턴에서 놓친 사용자 말도 근거로 쓸 수 있게 같은 방의 최근 사용자 메시지를 함께 넘깁니다.
      const recentUserMessages = this.messages.filter(message => message.author === "user").slice(-8);
      const peerMessageIds = this.messages.filter(message => message.authorType === "agent" && !message.error &&
        message.author !== agent.id && message.invocation?.kind === "user" &&
        userMessages.some(user => user.id === message.invocation.messageId)).map(message => message.id);
      const review = await this.writeMemory({ memory, workEvidence: result.workEvidence, updates: parsedMemory.updates, invalidMemory, userMessages, recentUserMessages,
        peerMessageIds, responseMessage });
      if (review?.pendingIds?.length || review?.blocker) {
        const previous = this.pendingMemoryReview;
        const same = previous?.projectId === memory.projectId && previous?.workspace === memory.workspace;
        this.pendingMemoryReview = {
          projectId: memory.projectId, workspace: memory.workspace,
          pendingIds: [...new Set([...review.pendingIds, ...(same ? previous.pendingIds : [])])].slice(0, 2),
          blocker: review.blocker || (same && previous.blocker),
        };
      }
    }
    // 토론 모드는 자체 턴 오케스트레이션이 있으므로 멘션 호출을 만들지 않습니다.
    if (!context.discussion) {
      this.scheduleMentionReplies(
        agent,
        text,
        mentionDepth,
        context.attachments || [],
        context.turnRootId,
        promptAgents,
        responseMessage.id,
        result.workEvidence,
        commentaryCallees,
        groupScope
      );
    }
    return { ok: true, discussionSignal };
  }

  // 에이전트가 @이름으로 부르면 그 에이전트가 실제로 이어서 응답합니다.
  // 자기 자신과 그룹 별칭은 개별 참가자 호출에서 제외합니다.
  // Only an explicit follow-up can call the same recipient twice in a single run.
  scheduleMentionReplies(agent, text, depth, attachments = [], turnRootId = null, routingAgents = this.agents, sourceMessageId = null, handoffEvidence = null, skipIds = null, groupScope = {}) {
    if (this.mentionsMuted) return [];
    const mode = /^\s*\[(공유|추가)\]\s*(?=@)/u.exec(text)?.[1];
    const mentionedIds = parseMentions(text, routingAgents).filter(id => id !== agent.id);
    if (!mentionedIds.length) return [];
    const scheduled = [];
    const parallelBatch = `handoff-${++this.batchSeq}`;
    let priorityIndex = 0;
    for (const agentId of mentionedIds) {
      const target = this.findAgent(agentId);
      if (!target || !target.available || target.enabled === false || !this.groupEligible(target, groupScope)) continue;
      const key = mode ? JSON.stringify([mode, agentId, text.trim().replace(/\s+/gu, " ")]) : agentId;
      if (skipIds?.has(key)) continue;
      skipIds?.add(key);
      if (mode !== "공유") skipIds?.add(agentId);
      const activeTurn = sourceMessageId && !this.discussionActive && this.busyMessageMode?.(agentId) === "steer"
        && this.currentTurns.find(turn => turn.agent.id === agentId && !turn.context.discussion);
      const peerMessage = activeTurn ? {
        id: sourceMessageId, authorType: "agent", author: agent.id, text,
        agentMeta: { mention: agentMention(agent) }, ...(handoffEvidence ? { handoffEvidence } : {}),
      } : null;
      // An informational note is already in shared history. Never queue a new
      // invocation for it, even on rejection, unsupported input or a lost ACK.
      if (mode === "공유") {
        const active = this.steerRuns.get(agentId);
        if (peerMessage && active?.turnId === activeTurn.turnId && !active.retiring
          && active.run.canSteer !== false && typeof active.run.steer === "function") {
          const receipt = (async () => {
            if (await active.run.steer(peerMessage) === true && !active.retiring) {
              active.promptContext.steeredPeers.add(sourceMessageId);
              this.emitTurnState();
            }
          })().catch(() => {});
          (active.notes ??= new Set()).add(receipt);
          void receipt.finally(() => active.notes.delete(receipt));
        }
        continue;
      }
      this.scheduleResponse(
        target,
        { mentionDepth: depth + 1, attachments, turnRootId, parallelBatch, handoffEvidence, ...groupScope,
          ...(peerMessage ? { peerMessage, peerTargetTurnId: activeTurn.turnId } : {}),
          invocationSource: { kind: "peer", author: agent.id, name: agent.name, messageId: sourceMessageId } },
        { priorityIndex, deferPump: true }
      );
      if (peerMessage) void this.deliverQueued(sourceMessageId, [agentId], "peerMessage");
      scheduled.push(agentId);
      priorityIndex += 1;
    }
    // 실행을 시작하는 도중 중간 메시지가 동기로 도착하면 큐 펌프가 아직 돌고 있으므로 끝난 뒤 다시 돌립니다.
    if (this.pumping) queueMicrotask(() => this.pumpTurnQueue());
    else this.pumpTurnQueue();
    return scheduled;
  }

  continueWork({ targetId, sourceId, task, evidence }) {
    const target = this.findAgent(targetId);
    if (!target?.available || target.enabled === false || targetId === sourceId) return false;
    const sourceName = this.findAgent(sourceId)?.name || sourceId;
    this.appendSystem(uiText`${target.name}에게 ${sourceName}의 작업을 이어서 맡겼어요.`);
    void this.scheduleResponse(target, {
      userMessage: task || null,
      attachments: task?.attachments || [],
      handoffEvidence: evidence,
      handoffTask: task?.text || null,
      invocationSource: { kind: "delegation", author: sourceId, name: sourceName, messageId: task?.id || null },
    });
    return true;
  }

  stopWorkRun(sourceId, runId) {
    const source = this.steerRuns.get(sourceId);
    if (!source || source.runId !== runId || source.run.canCancelForHandoff === false) return false;
    source.run.cancel();
    return true;
  }

  // 자율 토론: 차례대로 말하고, 전원이 명시적으로 동의하면 끝냅니다. CONCLUDE는 결론 제안입니다.
  async startDiscussion(options = {}) {
    let pool = this.enabledAgents();
    if (Array.isArray(options.agentIds) && options.agentIds.length > 0) {
      const wanted = new Set(options.agentIds);
      pool = pool.filter((agent) => wanted.has(agent.id));
    }
    if (pool.length < 2) {
      return { ok: false, error: uiText("토론에는 사용 가능한 에이전트가 두 명 이상 필요합니다.") };
    }
    if (this.discussionRequested || this.discussionActive) {
      return { ok: false, error: uiText("이미 토론이 진행 중입니다.") };
    }

    const requestedGeneration = this.generation;
    this.discussionRequested = true;
    await this.waitForIdle();
    if (requestedGeneration !== this.generation) {
      return { ok: false, cancelled: true };
    }
    this.discussionActive = true;

    this.appendSystem(
      uiText`자율 토론 시작 · ${pool.map((agent) => `@${agentMention(agent)}`).join(", ")}`
    );

    const generation = this.generation;
    let completed = 0;
    // 마지막 기여(CONTINUE·CONCLUDE) 뒤에 명시적으로 동의한 참가자입니다. 결론을 제안한 사람은 동의한 것으로 칩니다.
    // PASS는 기권이라 동의로 세지 않습니다. 한 명이 CONCLUDE를 붙여도 나머지 전원이 AGREE해야 끝납니다.
    let agreed = new Set();
    let proposal = false;
    let quietTurns = 0;
    let nextParticipant = 0;
    let tooFewParticipants = false;
    let concluded = false;
    let noConsensus = false;
    let failed = false;
    try {
      for (let turn = 1; ; turn += 1) {
        if (generation !== this.generation) break;
        if (this.discussionInterrupted) { concluded = true; break; }
        const agent = pool[nextParticipant];
        const outcome = await this.scheduleResponse(agent, {
          discussion: { turn, participantIds: pool.map(member => member.id), proposal },
        });
        completed += 1;
        if (generation !== this.generation) break;
        if (!outcome?.ok) { failed = true; break; }
        const signal = outcome?.discussionSignal || "CONTINUE";
        const speakerId = outcome.delegateId || agent.id;
        if (outcome.delegateId) {
          pool = pool.filter(member => member.id !== agent.id);
          agreed.delete(agent.id);
          if (pool.length < 2) { tooFewParticipants = true; break; }
        }
        nextParticipant = (pool.findIndex(member => member.id === speakerId) + 1) % pool.length;
        if (signal === "CONTINUE" || signal === "CONCLUDE") {
          proposal = signal === "CONCLUDE";
          agreed = new Set(proposal ? [speakerId] : []);
          quietTurns = 0;
        } else {
          if (signal === "AGREE") agreed.add(speakerId);
          quietTurns += 1;
        }
        if (pool.every(member => agreed.has(member.id))) { concluded = true; break; }
        // 새 기여 없이 한 바퀴가 지났는데 전원이 동의하지 않았다면 더 이어 가도 결론이 바뀌지 않습니다.
        if (quietTurns >= pool.length) { noConsensus = true; break; }
      }

      if (generation === this.generation) {
        if (this.discussionInterrupted) {
          this.appendSystem(uiText("사용자 개입으로 토론을 여기서 마쳤습니다."));
        } else if (failed) {
          this.appendSystem(uiText("참가자 실행이 완료되지 않아 토론을 멈췄습니다."));
        } else if (tooFewParticipants) {
          this.appendSystem(uiText("사용 한도로 토론을 이어갈 참가자가 한 명만 남아 토론을 마쳤습니다."));
        } else if (noConsensus) {
          this.appendSystem(uiText("새 의견 없이 한 바퀴가 지났지만 전원이 동의하지 않아 결론 없이 토론을 마쳤습니다."));
        } else {
          this.appendSystem(uiText("참가자들이 합의하거나 결론에 도달해 토론을 마쳤습니다."));
        }
      }
    } finally {
      if (generation === this.generation) {
        this.discussionActive = false;
        this.discussionRequested = false;
        this.discussionInterrupted = false;
        this.turnQueue.push(...this.deferredTurnQueue.splice(0));
        this.emitTurnState();
        this.pumpTurnQueue();
      }
    }
    return { ok: !failed, completed, truncated: false, concluded, noConsensus };
  }

  stopAll() {
    const hadWork = this.cancels.size > 0 || this.typingCounts.size > 0
      || this.turnQueue.length > 0 || this.deferredTurnQueue.length > 0;
    this.stopAllSilently();
    if (hadWork) this.appendSystem(uiText("응답을 중지했습니다."));
  }

  clear() {
    this.stopAllSilently();
    this.messages = [];
    this.pendingMemoryReview = null;
    this.contextUsage.clear();
    this.steeredMessages.clear();
    this.emit("reset");
  }

  stopAllSilently() {
    this.generation += 1;
    for (const item of [...this.currentTurns, ...this.turnQueue, ...this.deferredTurnQueue]) item.resolve(undefined);
    this.currentTurns = [];
    this.currentTurn = null;
    this.turnActive = false;
    this.discussionActive = false;
    this.discussionRequested = false;
    this.discussionInterrupted = false;
    this.turnQueue = [];
    this.deferredTurnQueue = [];
    this.pendingTurns.clear();
    this.steerRuns.clear();
    this.steeredMessages.clear();
    this.broadcastPositions.clear();
    this.batchSnapshots.clear();
    this.mentionsMuted = false;
    this.emitTurnState();
    for (const resolve of this.pendingApprovals.values()) resolve(false);
    this.pendingApprovals.clear();
    for (const cancel of this.cancels) {
      try {
        cancel();
      } catch {}
    }
    this.cancels.clear();
    for (const agentId of [...this.typingCounts.keys()]) {
      this.typingCounts.delete(agentId);
      this.emit("typing", { agentId, busy: false });
    }
    if (this.activeRuns > 0) {
      this.activeRuns = 0;
      this.emit("busy", false);
    }
    this.resolveIdleWaiters();
  }
}

module.exports = { ChatRoom, describeRunFailure };
