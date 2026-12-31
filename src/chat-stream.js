// 채팅 창: 실시간 실행 이벤트와 입력 중 표시
// --- 실시간 실행 이벤트 (스트리밍/상태) ---
function handleRunEvent(payload) {
  if (payload.sessionId !== activeSessionId) return;
  const { runId, agentId, kind } = payload;
  if (kind === "run-start" || kind === "step" || kind === "status" || kind === "run-end") roomState.run(payload);
  if (kind === "context-usage") {
    contextUsage[agentId] = { used: payload.used, limit: payload.limit };
    const chip = agentChipList.querySelector(`.agent-chip[data-agent-id="${CSS.escape(agentId)}"]`);
    const indicator = chip?.querySelector(".agent-context-usage");
    if (indicator) showContextUsage(indicator, contextUsage[agentId]);
    return;
  }

  if (kind === "run-start") {
    const stick = isNearBottom();
    const agent = agentById(agentId);
    const item = document.createElement("li");
    item.className = "message is-live";
    const avatar = makeAgentAvatar(agent || { id: agentId, name: agentId });
    const body = document.createElement("div");
    body.className = "body";
    const meta = document.createElement("div");
    meta.className = "meta";
    const nameEl = document.createElement("span");
    nameEl.className = "name";
    const liveMessage = { author: agentId, agentMeta: { providerId: agent?.providerId, model: agent?.model, effort: agent?.effort } };
    messageLabelData.set(nameEl, { message: liveMessage, live: true });
    renderMessageLabel(nameEl, liveMessage, true);
    const workEl = document.createElement("span");
    workEl.className = "work-time is-running";
    workEl.setAttribute("aria-hidden", "true");
    workEl.dataset.startedAt = String(Number.isFinite(payload.startedAt) ? payload.startedAt : Date.now());
    meta.append(nameEl, workEl);
    const bubble = document.createElement("div");
    bubble.className = "bubble is-live-bubble";
    const statusEl = document.createElement("div");
    statusEl.className = "live-status";
    statusEl.textContent = "…";
    const stepsView = window.chatRunStepsUi?.createLiveStepsView?.(document, {
      onUpdate: () => {
        if (isNearBottom()) scrollToBottom(true);
      },
    }) || null;
    const textEl = document.createElement("div");
    textEl.className = "live-text";
    if (stepsView) bubble.append(statusEl, stepsView.el, textEl);
    else bubble.append(statusEl, textEl);
    body.append(meta, bubble);
    if (payload.peerMessageId && window.ChatInvocations?.provenance) {
      const caller = agentById(payload.calledBy);
      const liveSource = window.ChatInvocations.provenance(
        { kind: "peer", messageId: payload.peerMessageId, author: payload.calledBy, name: caller?.name || payload.calledBy },
        activeSessionId
      );
      if (liveSource) {
        liveSource.classList.add("is-live-invocation");
        body.append(liveSource);
      }
    }
    item.append(avatar, body);
    messageList.append(item);
    liveRuns.set(runId, { item, statusEl, stepsView, textEl, text: "", blockKeys: [] });
    renderMentionDeliveryStatuses();
    updateWorkTimes();
    if (stick) scrollToBottom(true);
    return;
  }

  const live = liveRuns.get(runId);
  if (!live) return;
  if (kind === "step" && payload.step) {
    if (live.stepsView?.push(payload.step)) {
      live.statusEl.hidden = true;
    }
  } else if (kind === "status") {
    live.statusEl.textContent = payload.label || "";
  } else if (kind === "delta") {
    live.text += payload.text || "";
    // 스트리밍 미리보기만 제한하며 최종 메시지는 별도로 온전하게 표시합니다.
    if (live.text.length > 64 * 1024) {
      live.text = `…\n${live.text.slice(-60 * 1024)}`;
      // The retained suffix may begin inside a Markdown construct, so show it
      // literally until the complete final message arrives.
      live.truncated = true;
    }
    live.dirty = true;
    scheduleLiveUpdate();
  } else if (kind === "run-end") {
    live.item.querySelector(".work-time")?.remove();
    // 정식 메시지가 곧 도착하므로 초안은 짧게 유지하되, 실패 시 즉시 제거합니다.
    if (!payload.ok) {
      live.item.remove();
      liveRuns.delete(runId);
      renderMentionDeliveryStatuses();
    }
  }
}

// --- 타이핑 표시 ---
function renderTyping() {
  syncAgentRoom();
  typingRow.textContent = "";
  const active = [...typingAgents].map(agentById).filter(Boolean);
  typingRow.hidden = active.length === 0;
  for (const agent of active) {
    const pill = document.createElement("span");
    pill.className = "typing-pill";
    pill.style.setProperty("--agent-color", agent.color);
    const dots = document.createElement("span");
    dots.className = "dots";
    dots.append(document.createElement("i"), document.createElement("i"), document.createElement("i"));
    pill.append(makeStatusAgentAvatar(agent), dots, document.createTextNode(uiText`${agent.name} 입력 중`));
    typingRow.append(pill);
  }
  for (const chip of agentChipList.querySelectorAll(".agent-chip")) {
    chip.classList.toggle("is-typing", typingAgents.has(chip.dataset.agentId));
  }
  syncAgentMoreTyping();
  scrollToBottom();
}
