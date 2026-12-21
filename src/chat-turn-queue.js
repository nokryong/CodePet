// 채팅 창: 작업 시간·발언 대기열·멘션 전달 상태
// --- 발언 큐 표시와 제어 ---
// --- 작업 시간 ---
function formatWorkTime(ms) {
  const seconds = Math.max(0, Math.floor(Number(ms) / 1000) || 0);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours) return uiText`${hours}시간 ${minutes}분`;
  return minutes ? uiText`${minutes}분 ${seconds % 60}초` : uiText`${seconds}초`;
}

let workTimer = null;

// 실행 중인 표시가 있을 때만 1초마다 갱신하고, 없거나 창이 가려지면 멈춥니다.
function updateWorkTimes() {
  clearTimeout(workTimer);
  workTimer = null;
  const running = document.querySelectorAll(".work-time.is-running");
  if (!running.length || document.hidden) return;
  const now = Date.now();
  for (const element of running) {
    const text = formatWorkTime(now - Number(element.dataset.startedAt));
    element.textContent = element.classList.contains("is-compact") ? text : uiText`${text}째 작업 중`;
  }
  workTimer = setTimeout(updateWorkTimes, 1000);
}

document.addEventListener("visibilitychange", updateWorkTimes);

function normalizeTurnState(value) {
  const normalizeQueue = (queue) => Array.isArray(queue)
    ? queue.filter((turn) =>
      turn
      && typeof turn.turnId === "string"
      && typeof turn.agentId === "string"
    )
    : [];
  return {
    current: typeof value?.current === "string" ? value.current : null,
    currentAgents: Array.isArray(value?.currentAgents) ? value.currentAgents.filter((id) => typeof id === "string") : [],
    runs: Array.isArray(value?.runs)
      ? value.runs.filter((run) => run && typeof run.agentId === "string" && Number.isFinite(run.startedAt))
      : [],
    queue: normalizeQueue(value?.queue),
    deferred: normalizeQueue(value?.deferred),
    queuedUserMessages: Array.isArray(value?.queuedUserMessages)
      ? value.queuedUserMessages.filter((message) => message && typeof message.messageId === "string")
      : [],
  };
}

function renderQueuedMessageAction(item, body = item.querySelector(".body")) {
  const messageId = item.dataset.messageId;
  const queued = turnState.queuedUserMessages?.find((message) => message.messageId === messageId);
  item.querySelector(".queued-message-action")?.remove();
  if (!queued || !body || !queued.agentIds?.length) return;

  const action = document.createElement("div");
  action.className = "queued-message-action";
  const status = document.createElement("span");
  const labels = queued.agentIds.map((id) => agentById(id)?.name || id).join(", ");
  status.textContent = uiText`${labels} 전달 대기`;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "queued-message-send-now";
  const requestKey = `${activeSessionId}:${messageId}`;
  const sending = Boolean(queued.sendingNow || sendingQueuedMessages.has(requestKey));
  const supported = Boolean(queued.steerableAgentIds?.length);
  button.textContent = sending ? uiText("보내는 중…") : uiText("지금 보내기");
  button.disabled = sending || !supported || storeReadOnly || Boolean(sessionMeta?.readOnly);
  button.title = supported ? uiText("실행 중인 작업에 이 메시지 전달") : uiText("현재 실행은 작업 중 전달을 지원하지 않아 응답 후 전달해요");
  button.setAttribute("aria-label", uiText`${labels}에게 지금 보내기`);
  button.addEventListener("click", async () => {
    const sessionId = activeSessionId;
    sendingQueuedMessages.add(requestKey);
    renderQueuedMessageActions();
    try {
      const result = await window.chatApi.turnSendNow(sessionId, messageId);
      if (sessionId === activeSessionId && (result?.delivered?.length || result?.uncertain?.length)) {
        const consumed = new Set([...(result.delivered || []), ...(result.uncertain || [])]);
        turnState.queuedUserMessages = turnState.queuedUserMessages.map((message) => message.messageId === messageId
          ? { ...message, agentIds: message.agentIds.filter((id) => !consumed.has(id)),
            steerableAgentIds: message.steerableAgentIds.filter((id) => !consumed.has(id)) }
          : message).filter((message) => message.agentIds.length);
      }
      if (sessionId === activeSessionId && !result?.ok && !result?.uncertain?.length && !result?.requested?.length) {
        flashNotice(result?.error || uiText("지금 전달하지 못해 대기열에 남겼어요."), Boolean(result?.error));
      }
    } catch (error) {
      if (sessionId === activeSessionId) flashNotice(error?.message || uiText("메시지를 전달하지 못했어요."));
    } finally {
      sendingQueuedMessages.delete(requestKey);
      if (sessionId === activeSessionId) renderQueuedMessageActions();
    }
  });
  action.append(status, button);
  body.append(action);
}

function renderQueuedMessageActions() {
  for (const item of messageList.querySelectorAll(".message.is-user[data-message-id]")) {
    renderQueuedMessageAction(item);
  }
}

function makeTurnAgentDot(agent) {
  const dot = document.createElement("span");
  dot.className = "turn-agent-dot";
  dot.style.setProperty("--turn-agent-color", agent?.color || "#52525b");
  dot.setAttribute("aria-hidden", "true");
  return dot;
}

function renderTurnQueue() {
  renderQueuedMessageActions();
  renderMentionDeliveryStatuses();
  const currentAgent = turnState.current ? agentById(turnState.current) : null;
  const waiting = [
    ...turnState.queue.map((turn) => ({ ...turn, deferred: false })),
    ...turnState.deferred.map((turn) => ({ ...turn, deferred: true })),
  ];

  turnCurrent.textContent = "";
  turnCurrent.hidden = !turnState.current;
  if (turnState.current) {
    const currentIds = turnState.currentAgents.length ? turnState.currentAgents : [turnState.current];
    const avatars = currentIds.map(agentById).filter(Boolean).map(makeStatusAgentAvatar);
    turnCurrent.style.setProperty("--turn-agent-color", currentAgent?.color || "#52525b");
    turnCurrent.append(...avatars, makeTurnAgentDot(currentAgent));
    currentIds.forEach((id, index) => {
      if (index) turnCurrent.append(document.createTextNode(", "));
      turnCurrent.append(document.createTextNode(agentById(id)?.name || `@${id}`));
      const run = turnState.runs.find((candidate) => candidate.agentId === id);
      if (!run) return;
      const workEl = document.createElement("span");
      workEl.className = "work-time is-running is-compact";
      workEl.setAttribute("aria-hidden", "true");
      workEl.dataset.startedAt = String(run.startedAt);
      turnCurrent.append(workEl);
    });
    turnCurrent.append(document.createTextNode(uiText(" 작업 중")));
    updateWorkTimes();
  }

  turnQueueList.textContent = "";
  turnQueueList.hidden = waiting.length === 0;
  turnNextLabel.hidden = waiting.length === 0;
  for (const turn of waiting) {
    const agent = agentById(turn.agentId);
    const agentLabel = `@${agentMention(agent) || turn.agentId}`;
    const chip = document.createElement("span");
    chip.className = "turn-queue-chip";
    chip.setAttribute("role", "listitem");
    if (turn.deferred) chip.classList.add("is-deferred");
    chip.title = turn.deferred
      ? uiText`${agentLabel} · 토론이 끝난 뒤 대기`
      : turn.discussion
        ? `${agentLabel}${uiText(" · 토론")}`
        : turn.peerMessageId
          ? uiText`${agentLabel} · 호출 전달 대기`
          : agentLabel;

    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "turn-cancel";
    cancel.textContent = "×";
    cancel.disabled = Boolean(turn.sendingNow);
    cancel.title = uiText`${agentLabel} 턴 취소`;
    cancel.setAttribute("aria-label", uiText`${agentLabel} 대기 턴 취소`);
    cancel.addEventListener("click", async () => {
      cancel.disabled = true;
      const result = await call(window.chatApi.turnCancel(activeSessionId, turn.turnId));
      if (!result) cancel.disabled = false;
    });

    if (agent) chip.append(makeStatusAgentAvatar(agent));
    chip.append(makeTurnAgentDot(agent), document.createTextNode(agentLabel), cancel);
    turnQueueList.append(chip);
  }

  interjectButton.hidden = !turnState.current;
  clearTurnsButton.hidden = waiting.length === 0;
  turnQueueBar.hidden = !turnState.current && waiting.length === 0;
}

function recordPeerInvocation(message) {
  if (message?.authorType !== "agent" || message.error) return;
  if (!message.author) return;
  const ids = [...(message.steeredPeerMessageIds || [])];
  if (message.invocation?.kind === "peer") ids.push(message.invocation.messageId);
  for (const id of ids) {
    if (!id) continue;
    if (!completedPeerCalls.has(id)) completedPeerCalls.set(id, new Set());
    completedPeerCalls.get(id).add(message.author);
  }
}

// Use the scheduler's exact source IDs, including after a thread switch. Re-parsing
// text would attribute a queued request to unrelated mentions of the same peer.
function renderMentionDeliveryStatuses() {
  const deliveries = new Map();
  function mark(id, target, state, deferred = false) {
    if (!id || !target) return;
    if (!deliveries.has(id)) deliveries.set(id, new Map());
    deliveries.get(id).set(target, { state, deferred });
  }
  for (const [id, targets] of completedPeerCalls) {
    for (const target of targets) mark(id, target, "delivered");
  }
  for (const turn of turnState.queue || []) mark(turn.peerMessageId, turn.agentId, "queued");
  for (const turn of turnState.deferred || []) mark(turn.peerMessageId, turn.agentId, "queued", true);
  for (const run of turnState.runs || []) {
    mark(run.peerMessageId, run.agentId, "active");
    for (const id of run.steeredPeerMessageIds || []) mark(id, run.agentId, "active");
  }

  for (const item of messageList.querySelectorAll(".message[data-message-id]:not(.is-user):not(.is-system)")) {
    const targets = deliveries.get(item.dataset.messageId);
    item.querySelector(".mention-delivery-status")?.remove();
    if (!targets) continue;
    const body = item.querySelector(".body");
    if (!body) continue;
    const chips = [];
    for (const [targetId, { state, deferred }] of targets) {
      const agent = agentById(targetId);
      const label = `@${agentMention(agent) || targetId}`;
      const chip = document.createElement("span");
      chip.className = `mention-delivery-chip is-${state}`;
      chip.dataset.agentId = targetId;
      chip.dataset.state = state;
      const text = state === "active"
        ? uiText`${label} 전달됨 · 작업 중`
        : state === "queued"
          ? uiText`${label} 전달 대기`
          : uiText`${label} 전달됨`;
      chip.append(makeTurnAgentDot(agent), document.createTextNode(text));
      if (state === "queued" && deferred) chip.title = uiText`${label} · 토론이 끝난 뒤 대기`;
      chips.push(chip);
    }

    const status = document.createElement("div");
    status.className = "mention-delivery-status";
    status.setAttribute("aria-label", uiText("전달 상태"));
    status.append(...chips);
    const provenanceEl = body.querySelector(".message-invocation");
    if (provenanceEl) body.insertBefore(status, provenanceEl);
    else body.append(status);
  }
}
