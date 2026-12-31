// 채팅 창: 메시지·답장·이력 렌더링
const REPLY_EXCERPT_LIMIT = 200;

function makeReplyExcerpt(text) {
  const normalized = String(text || "").replace(/\s+/gu, " ").trim();
  if (normalized.length <= REPLY_EXCERPT_LIMIT) return normalized;
  return `${normalized.slice(0, REPLY_EXCERPT_LIMIT - 1)}…`;
}

function normalizeReplySnapshot(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const messageId = typeof value.messageId === "string" ? value.messageId.trim().slice(0, 160) : "";
  const author = typeof value.author === "string" ? value.author.trim().slice(0, 80) : "";
  const authorType = value.authorType === "user" || value.authorType === "agent"
    ? value.authorType
    : "";
  const excerpt = typeof value.excerpt === "string" ? makeReplyExcerpt(value.excerpt) : "";
  if (!messageId || !author || !authorType || !excerpt) return null;
  return { messageId, author, authorType, excerpt };
}

function replyAuthorLabel(replyTo) {
  if (replyTo.authorType === "user") return uiText("나");
  const agent = agentById(replyTo.author);
  return agent ? `${agent.name} · @${agentMention(agent)}` : `@${replyTo.author}`;
}

function makeReplyContext(replyTo) {
  const context = document.createElement("aside");
  context.className = "reply-context";
  const author = document.createElement("strong");
  author.dataset.replyAuthor = replyTo.author;
  author.dataset.replyAuthorType = replyTo.authorType;
  author.textContent = replyAuthorLabel(replyTo);
  const excerpt = document.createElement("span");
  excerpt.textContent = replyTo.excerpt;
  context.append(author, excerpt);
  return context;
}

function renderReplyPreview() {
  replyPreview.hidden = !pendingReplyTo;
  replyPreviewAuthor.textContent = pendingReplyTo ? uiText`${replyAuthorLabel(pendingReplyTo)}에게 답장` : "";
  replyPreviewExcerpt.textContent = pendingReplyTo?.excerpt || "";
}

function clearPendingReply() {
  pendingReplyTo = null;
  renderReplyPreview();
}

function quoteMessage(message) {
  pendingReplyTo = normalizeReplySnapshot({
    messageId: message.id,
    author: message.author,
    authorType: message.authorType,
    excerpt: message.text,
  });
  renderReplyPreview();
  if (pendingReplyTo) composerInput.focus();
}

function updateJumpLatest() {
  jumpLatestButton.hidden = isNearBottom();
}

chatScroll.addEventListener("scroll", updateJumpLatest, { passive: true });
jumpLatestButton.addEventListener("click", () => {
  chatScroll.scrollTo({ top: chatScroll.scrollHeight, behavior: "smooth" });
});
new ResizeObserver(() => {
  chatMainEl.style.setProperty("--composer-height", `${composerEl.offsetHeight}px`);
  updateJumpLatest();
}).observe(composerEl);
new ResizeObserver(updateJumpLatest).observe(messageList);

function isNearBottom() {
  return chatScroll.scrollHeight - chatScroll.scrollTop - chatScroll.clientHeight < 80;
}

function scrollToBottom(force = false) {
  if (force || isNearBottom()) chatScroll.scrollTop = chatScroll.scrollHeight;
}

function renderMessageLabel(nameEl, message, live = false) {
  const agent = agentById(message.author);
  const saved = message.agentMeta || {};
  const name = agent?.name || saved.name || message.author;
  // Unknown model or effort adds noise to every message, so only known values are shown.
  const details = [`@${agentMention(agent) || saved.mention || message.author}`];
  const model = saved.model || agent?.model;
  const effort = saved.effort || agent?.effort;
  if (model) details.push(modelLabel(model));
  if (effort && (saved.providerId || agent?.providerId) !== "local") details.push(effortLabel(effort));
  if (live) details.push(uiText("응답 중"));
  const detail = document.createElement("span");
  detail.className = "name-detail";
  detail.textContent = details.join(" · ");
  nameEl.replaceChildren(document.createTextNode(name + " "), detail);
  if (saved.fastMode) {
    const mark = document.createElement("span");
    mark.className = "message-fast-mode";
    mark.textContent = "↯";
    mark.setAttribute("aria-label", uiText("고속 모드"));
    nameEl.append(mark);
    details.push(uiText("고속 모드"));
  }
  nameEl.title = [name, ...details].join(" · ");
}

function refreshMessageLabels() {
  for (const label of messageList.querySelectorAll(".meta .name")) {
    const data = messageLabelData.get(label);
    if (!data) continue;
    renderMessageLabel(label, data.message, data.live);
    const { author, agentMeta } = data.message;
    const agent = agentById(author);
    const name = agent?.name || agentMeta?.name || author;
    const item = label.closest(".message");
    const avatar = item.querySelector(".avatar");
    if (avatar) {
      avatar.dataset.profileName = name;
      avatar.dataset.initial = name.slice(0, 1).toUpperCase();
      const providerId = agentMeta?.providerId || agent?.providerId || author;
      if (avatar.dataset.petProvider !== providerId || avatar.dataset.activeCharacter !== (selectedCharacter(avatar.dataset) || "")) {
        avatar.dataset.petProvider = providerId;
        updateAgentAvatarPet(avatar);
        for (const image of item.querySelectorAll(".message-emoticon")) updateMessageEmoticon(image);
      }
      const image = avatar.querySelector("img");
      if (image) image.alt = uiText`${name} 프로필`;
      else avatar.textContent = avatar.dataset.initial;
    }
    item.querySelector(".message-reply")?.setAttribute("aria-label", uiText`${name}의 메시지 인용`);
    item.querySelector(".message-fork")?.setAttribute("aria-label", uiText`${name}의 메시지에서 분기`);
  }
  for (const label of messageList.querySelectorAll("[data-reply-author]")) {
    label.textContent = replyAuthorLabel({ author: label.dataset.replyAuthor, authorType: label.dataset.replyAuthorType });
  }
  renderMentionDeliveryStatuses();
  renderReplyPreview();
}

function renderMessage(message) {
  const item = document.createElement("li");
  item.className = "message";
  if (message.id) item.dataset.messageId = message.id;

  if (message.authorType === "system") {
    item.classList.add("is-system");
    const bubble = document.createElement("div");
    bubble.className = "bubble";
    bubble.textContent = message.text;
    if (message.workTrace?.id) bubble.append(workReview.button(message.workTrace, uiText("실패 기록 보기")));
    item.append(bubble);
    return item;
  }

  const isUser = message.authorType === "user";
  if (isUser) item.classList.add("is-user");
  if (message.error) item.classList.add("is-error");
  if (!isUser && message.phase === "commentary") item.classList.add("is-commentary");

  const agent = isUser ? null : agentById(message.author);
  const name = isUser ? uiText("나") : agent ? agent.name : message.agentMeta?.name || message.author;
  const color = isUser ? "var(--accent)" : agent ? agent.color : "#52525b";

  const body = document.createElement("div");
  body.className = "body";

  const meta = document.createElement("div");
  meta.className = "meta";
  const nameEl = document.createElement("span");
  nameEl.className = "name";
  if (isUser) nameEl.textContent = name;
  else {
    messageLabelData.set(nameEl, { message });
    renderMessageLabel(nameEl, message);
  }
  const timeEl = document.createElement("span");
  timeEl.textContent = formatTime(message.ts);
  meta.append(nameEl, timeEl);
  if (message.workTrace?.id) meta.append(workReview.button(message.workTrace));
  if (!isUser && Number.isFinite(message.durationMs)) {
    const worked = document.createElement("span");
    worked.className = "work-time";
    worked.textContent = uiText`${formatWorkTime(message.durationMs)} 작업`;
    meta.append(worked);
  }

  const actions = document.createElement("span");
  actions.className = "message-actions";
  if (makeReplyExcerpt(message.text)) {
    const replyButton = document.createElement("button");
    replyButton.type = "button";
    replyButton.className = "message-reply";
    replyButton.textContent = uiText("인용");
    replyButton.setAttribute("aria-label", uiText`${name}의 메시지 인용`);
    replyButton.addEventListener("click", () => quoteMessage(message));
    actions.append(replyButton);
  }
  if (message.id) {
    const forkButton = document.createElement("button");
    forkButton.type = "button";
    forkButton.className = "message-fork";
    forkButton.textContent = uiText("여기서 분기");
    forkButton.title = uiText("이 메시지까지 복사해 새 스레드로 분기");
    forkButton.setAttribute("aria-label", uiText`${name}의 메시지에서 분기`);
    forkButton.disabled = storeReadOnly || Boolean(sessionMeta?.readOnly);
    forkButton.addEventListener("click", () => forkThread(activeSessionId, message.id, forkButton));
    actions.append(forkButton);
  }
  if (actions.childElementCount > 0) meta.append(actions);

  const bubble = document.createElement("div");
  bubble.className = "bubble";
  const replyTo = normalizeReplySnapshot(message.replyTo);
  if (replyTo) bubble.append(makeReplyContext(replyTo));
  if (message.error) {
    bubble.append(document.createTextNode(`⚠ ${message.text}`));
  } else if (isUser) {
    renderTextWithMentions(bubble, message.text);
  } else {
    bubble.classList.add("is-rich");
    renderAgentMessageContent(bubble, message);
  }

  if (Array.isArray(message.attachments) && message.attachments.length > 0) {
    const images = isUser ? [] : message.attachments.filter((attachment) => attachment.kind === "image");
    const files = isUser ? message.attachments : message.attachments.filter((attachment) => attachment.kind !== "image");
    if (images.length) bubble.append(chatImages.gallery(activeSessionId, images, (sessionId, result) => {
      if (sessionId !== activeSessionId) return;
      applyPendingAttachmentResult(result);
      composerInput.focus();
    }));
    const attachWrap = document.createElement("div");
    attachWrap.className = "message-attachments";
    for (const attachment of files) {
      attachWrap.append(makeAttachmentPill(attachment));
    }
    if (files.length) bubble.append(attachWrap);
  }
  // Which $skills were found and handed to the agents, so a typo or a missing skill is visible.
  if (isUser && Array.isArray(message.skills) && message.skills.length > 0) {
    const skillWrap = document.createElement("div");
    skillWrap.className = "message-skills";
    for (const skill of message.skills) {
      const pill = document.createElement("span");
      pill.className = "message-skill";
      pill.style.setProperty("--agent-color", skillColor(skill.provider));
      pill.textContent = `$${skill.name} · ${SKILL_PROVIDER_LABELS[skill.provider] || skill.provider}`;
      pill.title = uiText("이 스킬의 지침을 함께 전달했습니다.");
      skillWrap.append(pill);
    }
    bubble.append(skillWrap);
  }
  if (message.skippedImages > 0) {
    const status = document.createElement("div");
    status.className = "delivery-badge";
    status.textContent = uiText`이미지 ${message.skippedImages}장을 첨부하지 못했어요.`;
    bubble.append(status);
  }

  // 전달 배지: 일부 첨부가 이 에이전트로 전달되지 못한 경우 표시
  if (Array.isArray(message.deliveries)) {
    const failed = message.deliveries.filter((delivery) => delivery.method === "unsupported");
    if (failed.length > 0) {
      const badge = document.createElement("div");
      badge.className = "delivery-badge";
      badge.textContent = uiText`⚠ 첨부 ${failed.length}개는 이 에이전트에 전달되지 않았습니다`;
      bubble.append(badge);
    }
  }

  if (message.workspaceChangeSet?.id) {
    const changeSet = message.workspaceChangeSet;
    const review = document.createElement("section");
    review.className = "workspace-change-review";
    const title = document.createElement("strong");
    title.textContent = uiText("이전 대화의 변경 내역");
    const files = document.createElement("ul");
    for (const change of (changeSet.changes || []).slice(0, 32)) {
      const row = document.createElement("li");
      row.textContent = `${change.op === "delete" ? uiText("삭제") : uiText("변경")}: ${change.path}`;
      files.append(row);
    }
    const diff = document.createElement("pre");
    diff.textContent = changeSet.diff || uiText("표시용 diff가 없습니다. 적용에는 검증된 파일 스냅숏을 사용합니다.");
    review.append(title, files, diff);
    bubble.append(review);
  }

  body.append(meta, bubble);
  if (!isUser && Array.isArray(message.steps) && message.steps.length > 0 && window.chatRunStepsUi?.createCompletedStepsView) {
    const stepsEl = window.chatRunStepsUi.createCompletedStepsView(document, message.steps);
    if (stepsEl) body.append(stepsEl);
  }
  if (isUser) renderQueuedMessageAction(item, body);

  if (!isUser) {
    const source = window.ChatInvocations.provenance(message.invocation, activeSessionId);
    if (source) body.append(source);
    const providerId = message.agentMeta?.providerId || agent?.providerId;
    const avatar = makeAgentAvatar({ id: message.author, providerId, name, color, character: message.agentMeta?.character });
    item.append(avatar, body);
  } else {
    item.append(body);
  }
  return item;
}

function appendMessage(message) {
  if (message.id && displayedMessageIds.has(message.id)) return;
  roomState.message(message);
  const stick = isNearBottom();
  let finalMessage = message;
  const live = liveRuns.get(message.runId);
  // 같은 runId의 라이브 초안이 있으면 정식 메시지로 대체합니다.
  if (live && message.phase !== "commentary") {
    const liveSteps = live.stepsView?.getSteps?.() || [];
    if (!Array.isArray(message.steps) && liveSteps.length > 0) {
      finalMessage = { ...message, steps: liveSteps };
    }
    live.item.remove();
    liveRuns.delete(message.runId);
  }
  recordPeerInvocation(finalMessage);
  const item = renderMessage(finalMessage);
  if (live && message.phase === "commentary") messageList.append(item, live.item);
  else messageList.append(item);
  if (!emptyThreadHome?.hidden) renderEmptyThread();
  if (message.id) displayedMessageIds.add(message.id);
  renderMentionDeliveryStatuses();
  scrollToBottom(stick || message.authorType === "user");
}

function renderAllMessages(messages, history = {}) {
  historyEpoch += 1;
  historyBefore = history.before ?? null;
  historyHasMore = Boolean(history.hasMore);
  historyLoading = false;
  updateHistoryButton();
  cancelLiveUpdate();
  chatImages.release(messageList);
  widgetObserver?.disconnect();
  messageList.textContent = "";
  liveRuns.clear();
  displayedMessageIds.clear();
  completedPeerCalls.clear();
  for (const message of messages || []) recordPeerInvocation(message);
  const fragment = document.createDocumentFragment();
  for (const message of messages || []) {
    if (message.id && displayedMessageIds.has(message.id)) continue;
    fragment.append(renderMessage(message));
    if (message.id) displayedMessageIds.add(message.id);
  }
  messageList.append(fragment);
  renderMentionDeliveryStatuses();
  renderEmptyThread();
}

function updateHistoryButton(failed = false) {
  historyLoadButton.hidden = !historyHasMore;
  historyLoadButton.disabled = historyLoading;
  historyLoadButton.textContent = historyLoading ? uiText("불러오는 중…")
    : failed ? uiText("이전 대화 다시 불러오기") : uiText("이전 대화 불러오기");
}

async function loadOlderMessages() {
  if (historyLoading || !historyHasMore || !activeSessionId) return;
  const epoch = historyEpoch;
  const sessionId = activeSessionId;
  historyLoading = true;
  updateHistoryButton();
  try {
    const page = await window.chatApi.messagesHistory(sessionId, historyBefore);
    if (epoch !== historyEpoch || sessionId !== activeSessionId) return;
    if (!page?.ok) throw new Error(page?.error || "history unavailable");
    // 요청 도중 새 메시지가 와도, 삽입 직전의 화면 위치를 기준으로 복원합니다.
    const anchor = [...messageList.children].find((item) =>
      item.getBoundingClientRect().bottom > chatScroll.getBoundingClientRect().top);
    const top = anchor?.getBoundingClientRect().top;
    for (const message of page.messages || []) recordPeerInvocation(message);
    const fragment = document.createDocumentFragment();
    for (const message of page.messages || []) {
      if (message.id && displayedMessageIds.has(message.id)) continue;
      fragment.append(renderMessage(message));
      if (message.id) displayedMessageIds.add(message.id);
    }
    messageList.prepend(fragment);
    renderMentionDeliveryStatuses();
    historyBefore = page.before;
    historyHasMore = Boolean(page.hasMore);
    historyLoading = false;
    updateHistoryButton();
    if (anchor) chatScroll.scrollTop += anchor.getBoundingClientRect().top - top;
    historyScrollTop = chatScroll.scrollTop;
  } catch {
    if (epoch !== historyEpoch || sessionId !== activeSessionId) return;
    historyLoading = false;
    updateHistoryButton(true);
  }
}

async function navigateToMessage(sessionId, messageId) {
  if (!sessionId || !messageId) return;
  if (appEl.classList.contains("is-side-panel-full") || chatMainEl.clientWidth < 180) setSidePanelOpen(false);
  await selectSession(sessionId);
  if (activeSessionId !== sessionId) return;
  let target = [...messageList.children].find((item) => item.dataset.messageId === messageId);
  while (!target && historyHasMore && !historyLoading && activeSessionId === sessionId) {
    const before = historyBefore;
    await loadOlderMessages();
    if (activeSessionId !== sessionId) return;
    target = [...messageList.children].find((item) => item.dataset.messageId === messageId);
    if (before === historyBefore) break;
  }
  if (!target) { flashNotice(uiText("연결된 메시지를 불러오지 못했어요.")); return; }
  target.scrollIntoView({ block: "center" });
  target.classList.add("is-invocation-target");
  setTimeout(() => target.classList.remove("is-invocation-target"), 2000);
}

historyLoadButton.addEventListener("click", loadOlderMessages);
window.ChatInvocations.init({
  openPopover, closePopover, activeSession: () => activeSessionId,
  navigateToMessage,
});
chatScroll.addEventListener("scroll", () => {
  const top = chatScroll.scrollTop;
  const upward = top < historyScrollTop;
  historyScrollTop = top;
  if (upward && top < 160) void loadOlderMessages();
}, { passive: true });

function cancelLiveUpdate() {
  if (liveFrame !== null) cancelAnimationFrame(liveFrame);
  if (liveTimer !== null) clearTimeout(liveTimer);
  liveFrame = null;
  liveTimer = null;
}

function hasLiveSelection(live) {
  const selection = document.getSelection?.();
  if (!selection || selection.isCollapsed) return false;
  // Preserve drag/text selections, including a selection spanning multiple messages.
  return live.textEl.contains(selection.anchorNode) || live.textEl.contains(selection.focusNode)
    || (selection.rangeCount > 0 && selection.getRangeAt(0).intersectsNode(live.textEl));
}

function scheduleLiveUpdate() {
  if (liveFrame !== null || liveTimer !== null) return;
  liveTimer = setTimeout(() => {
    liveTimer = null;
    liveFrame = requestAnimationFrame(() => {
      liveFrame = null;
      const stick = isNearBottom();
      let changed = false;
      for (const live of liveRuns.values()) {
        if (!live.dirty || hasLiveSelection(live)) continue;
        renderLiveMarkdown(live);
        live.statusEl.textContent = "";
        live.dirty = false;
        changed = true;
      }
      if (stick && changed) scrollToBottom(true);
    });
  }, 100);
}

document.addEventListener("selectionchange", () => {
  // A run can have stopped sending deltas while the user was selecting text.
  for (const live of liveRuns.values()) {
    if (live.dirty && !hasLiveSelection(live)) {
      scheduleLiveUpdate();
      break;
    }
  }
});
