// 채팅 창: 입력창·전송·발언 제어
// --- 입력창 ---
function autoresize() {
  composerInput.style.height = "auto";
  composerInput.style.height = `${Math.min(composerInput.scrollHeight, 132)}px`;
}

async function sendCurrentMessage() {
  if (sendButton.disabled) return;
  const text = composerInput.value.trim();
  if (!text && pendingAttachments.length === 0) return;
  const sessionId = activeSessionId;
  const attachmentIds = pendingAttachments.map((attachment) => attachment.id);
  const replyTo = pendingReplyTo;
  const skillIds = pickedSkillIds(text);
  composerInput.value = "";
  pickedSkills.clear();
  closeMentionPopup();
  autoresize();
  const result = await call(window.chatApi.send(sessionId, text, attachmentIds, replyTo, skillIds));
  if (result && sessionId === activeSessionId) {
    pendingAttachments = [];
    renderPendingAttachments();
    if (pendingReplyTo === replyTo) clearPendingReply();
  }
  composerInput.focus();
}

composerInput.addEventListener("input", () => {
  autoresize();
  updateMentionPopup();
});

composerInput.addEventListener("click", updateMentionPopup);

composerInput.addEventListener("keydown", (event) => {
  if (event.isComposing) return;
  if (event.key === "Escape" && skillCatalog.loading && mentionPopup.hidden) {
    event.preventDefault();
    closeMentionPopup();
    return;
  }
  const ctrlEnter = currentAppearance?.sendKey === "ctrl-enter";
  const enterToSend = event.key === "Enter" && event.ctrlKey === ctrlEnter && !event.shiftKey && !event.altKey && !event.metaKey;
  if (mentionState && !mentionPopup.hidden) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveMentionSelection(1);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      moveMentionSelection(-1);
      return;
    }
    if (event.key === "Tab" || (event.key === "Enter" && !event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey)) {
      event.preventDefault();
      acceptMention(mentionState.index);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      closeMentionPopup();
      return;
    }
  }
  if (enterToSend) {
    event.preventDefault();
    sendCurrentMessage();
  }
});

composerInput.addEventListener("blur", () => {
  setTimeout(closeMentionPopup, 120);
});

sendButton.addEventListener("click", sendCurrentMessage);
clearReplyButton.addEventListener("click", () => {
  clearPendingReply();
  composerInput.focus();
});
interjectButton.addEventListener("click", async () => {
  if (!activeSessionId) return;
  const sessionId = activeSessionId;
  interjectButton.disabled = true;
  await call(window.chatApi.turnInterject(sessionId));
  if (sessionId === activeSessionId) interjectButton.disabled = false;
});
clearTurnsButton.addEventListener("click", async () => {
  if (!activeSessionId) return;
  const hasCurrent = Boolean(turnState.current);
  const prompt = hasCurrent
    ? uiText("현재 응답과 대기 중인 모든 턴을 중지할까요?")
    : uiText("대기 중인 모든 턴을 비울까요?");
  if (!(await globalThis.codepetDialog.confirm(prompt, { danger: true })) || !activeSessionId) return;
  const sessionId = activeSessionId;
  clearTurnsButton.disabled = true;
  await call(window.chatApi.stop(sessionId));
  if (sessionId === activeSessionId) clearTurnsButton.disabled = false;
});
