// 채팅 창: 첨부, 멘션·스킬 자동완성
// --- 첨부 (작성 중) ---
function renderPendingAttachments() {
  attachmentRow.textContent = "";
  attachmentRow.hidden = pendingAttachments.length === 0;
  for (const attachment of pendingAttachments) {
    attachmentRow.append(makeAttachmentPill(attachment, { removable: true }));
  }
}

function applyPendingAttachmentResult(result) {
  if (!result) return;
  pendingAttachments = result.pendingAttachments || pendingAttachments;
  for (const failure of result.errors || []) {
    flashNotice(`${failure.name}: ${failure.error}`);
  }
  renderPendingAttachments();
}

attachButton.addEventListener("click", async () => {
  const result = await call(window.chatApi.attachmentsAdd(activeSessionId));
  applyPendingAttachmentResult(result);
});

composerBox.addEventListener("dragover", (event) => {
  event.preventDefault();
  composerBox.classList.add("is-dragover");
});
composerBox.addEventListener("dragleave", () => composerBox.classList.remove("is-dragover"));
composerBox.addEventListener("drop", async (event) => {
  event.preventDefault();
  composerBox.classList.remove("is-dragover");
  const files = [...(event.dataTransfer?.files || [])];
  const input = window.chatApi.pcTarget?.remote ? files : files.map(file => window.chatApi.pathForFile(file)).filter(Boolean);
  if (input.length === 0) return;
  const sessionId = activeSessionId;
  const result = await call(window.chatApi.attachmentsAddDropped(sessionId, input));
  if (sessionId === activeSessionId) applyPendingAttachmentResult(result);
});

composerInput.addEventListener("paste", async (event) => {
  const files = chatClipboard.clipboardImageFiles(event.clipboardData);
  if (files.length === 0) return;

  // 이미지가 포함된 붙여넣기만 가로챕니다. 일반 텍스트 붙여넣기는 브라우저 기본 동작을 유지합니다.
  event.preventDefault();
  const sessionId = activeSessionId;
  const serialized = await chatClipboard.serializeClipboardImages(files);
  for (const failure of serialized.errors) {
    flashNotice(`${failure.name}: ${failure.error}`);
  }
  if (serialized.images.length === 0 || !sessionId) return;

  const result = await call(window.chatApi.attachmentsAddPasted(sessionId, serialized.images));
  // 읽는 동안 세션을 바꿨다면 이전 세션에는 저장하되 현재 화면의 첨부 목록은 덮어쓰지 않습니다.
  if (sessionId === activeSessionId) applyPendingAttachmentResult(result);
  composerInput.focus();
});

// --- 멘션 자동완성 ---
function allAgentsAlias() {
  return globalThis.codepetI18n.locale === "ko" ? "모두" : "all";
}

function mentionTargets() {
  const targets = agents.filter((agent) => agent.available && agent.enabled).map((agent) => ({
    alias: agentMention(agent),
    label: agent.name,
    color: agent.color,
  }));
  if (targets.length) {
    targets.push({ alias: allAgentsAlias(), label: uiText("참여 중인 에이전트"), color: "#52525b" });
  }
  return targets;
}

function closeMentionPopup() {
  skillPopupRequest += 1;
  mentionState = null;
  mentionPopup.hidden = true;
  mentionPopup.textContent = "";
  composerInput.removeAttribute("aria-activedescendant");
}

const PARTIAL_MENTION = /(^|[\s([{])@([\p{L}\p{N}_-]*)$/u;
const PARTIAL_SKILL = /(^|[\s([{])\$([\p{L}\p{N}_:.-]*)$/u;
const SKILL_PROVIDER_LABELS = Object.freeze({ claude: "Claude", codex: "Codex", agy: "AGY" });
const SKILL_POPUP_LIMIT = 60;

// Skills from every CLI on this computer and in the thread's workspace, for the $ picker.
let skillCatalog = { sessionId: null, at: 0, skills: [], loading: null };
let skillPopupRequest = 0;
// Which entry the user picked for a $name, so a name two CLIs share sends the chosen one.
const pickedSkills = new Map();

function loadSkillCatalog() {
  const sessionId = activeSessionId;
  if (skillCatalog.sessionId === sessionId && (skillCatalog.loading || Date.now() - skillCatalog.at < 10_000)) {
    return skillCatalog.loading || Promise.resolve(skillCatalog.skills);
  }
  const loading = window.chatApi.listSkills(sessionId).then((result) => {
    const skills = Array.isArray(result?.skills) ? result.skills : [];
    if (skillCatalog.loading === loading) skillCatalog = { sessionId, at: Date.now(), skills, loading: null };
    return skills;
  }).catch(() => {
    if (skillCatalog.loading === loading) skillCatalog = { ...skillCatalog, loading: null, at: Date.now() };
    return [];
  });
  skillCatalog = { sessionId, at: skillCatalog.sessionId === sessionId ? skillCatalog.at : 0,
    skills: skillCatalog.sessionId === sessionId ? skillCatalog.skills : [], loading };
  return loading;
}

function skillColor(providerId) {
  return agents.find((agent) => (agent.providerId || agent.id) === providerId)?.color || "#71717a";
}

function skillTargets(query) {
  const needle = query.toLowerCase();
  const scored = [];
  for (const skill of skillCatalog.skills) {
    const name = skill.name.toLowerCase();
    const rank = name.startsWith(needle) ? 0 : name.includes(needle) ? 1
      : needle && String(skill.description || "").toLowerCase().includes(needle) ? 2 : -1;
    if (rank >= 0) scored.push({ rank, skill });
  }
  scored.sort((a, b) => a.rank - b.rank || a.skill.name.localeCompare(b.skill.name));
  return scored.slice(0, SKILL_POPUP_LIMIT).map(({ skill }) => ({
    kind: "skill",
    alias: skill.name,
    key: skill.id,
    id: skill.id,
    label: SKILL_PROVIDER_LABELS[skill.provider] || skill.provider,
    description: skill.description,
    color: skillColor(skill.provider),
  }));
}

function updateMentionPopup() {
  const caret = composerInput.selectionStart;
  const value = composerInput.value.slice(0, caret);
  const skillMatch = value.match(PARTIAL_SKILL);
  if (skillMatch) {
    updateSkillPopup(caret, skillMatch[2]);
    return;
  }
  const match = value.match(PARTIAL_MENTION);
  if (!match) {
    closeMentionPopup();
    return;
  }
  const query = match[2].toLowerCase();
  const options = mentionTargets().filter((target) =>
    target.alias.toLowerCase().startsWith(query)
  );
  if (options.length === 0) {
    closeMentionPopup();
    return;
  }
  const start = caret - query.length;
  const previousAlias =
    mentionState && mentionState.options[mentionState.index]
      ? mentionState.options[mentionState.index].alias
      : null;
  const keptIndex = options.findIndex((option) => option.alias === previousAlias);
  mentionState = { start, query, options, index: keptIndex >= 0 ? keptIndex : 0 };

  mentionPopup.textContent = "";
  options.forEach((option, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "mention-option";
    button.setAttribute("role", "option");
    if (index === mentionState.index) button.classList.add("is-active");
    button.style.setProperty("--agent-color", option.color);

    const dot = document.createElement("i");
    dot.className = "dot";
    const alias = document.createElement("span");
    alias.className = "alias";
    alias.textContent = `@${option.alias}`;
    const desc = document.createElement("span");
    desc.className = "desc";
    desc.textContent = option.label;
    button.append(dot, alias, desc);
    button.addEventListener("mousedown", (event) => {
      event.preventDefault();
      acceptMention(index);
    });
    mentionPopup.append(button);
  });
  mentionPopup.hidden = false;
}

function updateSkillPopup(caret, query) {
  const sessionId = activeSessionId;
  if (skillCatalog.sessionId !== sessionId || Date.now() - skillCatalog.at >= 10_000) {
    closeMentionPopup();
    const request = ++skillPopupRequest;
    loadSkillCatalog().then(() => {
      // Redraw only if the user is still typing the same $ token in the same thread.
      if (request !== skillPopupRequest || sessionId !== activeSessionId || document.activeElement !== composerInput) return;
      const now = composerInput.value.slice(0, composerInput.selectionStart).match(PARTIAL_SKILL);
      if (now) updateSkillPopup(composerInput.selectionStart, now[2]);
    });
    return;
  }
  const options = skillTargets(query);
  if (options.length === 0) {
    closeMentionPopup();
    return;
  }
  const previousKey = mentionState?.kind === "skill" ? mentionState.options[mentionState.index]?.key : null;
  const keptIndex = options.findIndex((option) => option.key === previousKey);
  mentionState = { kind: "skill", start: caret - query.length, query, options, index: keptIndex >= 0 ? keptIndex : 0 };

  mentionPopup.textContent = "";
  options.forEach((option, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "mention-option skill-option";
    button.id = `skill-pick-${index}`;
    button.setAttribute("role", "option");
    button.setAttribute("aria-selected", String(index === mentionState.index));
    if (index === mentionState.index) button.classList.add("is-active");
    button.style.setProperty("--agent-color", option.color);
    button.title = option.description || option.alias;

    const dot = document.createElement("i");
    dot.className = "dot";
    const text = document.createElement("span");
    text.className = "skill-text";
    const alias = document.createElement("span");
    alias.className = "alias";
    alias.textContent = `$${option.alias}`;
    const summary = document.createElement("span");
    summary.className = "skill-summary";
    summary.textContent = option.description || "";
    text.append(alias, summary);
    const desc = document.createElement("span");
    desc.className = "desc";
    desc.textContent = option.label;
    button.append(dot, text, desc);
    button.addEventListener("mousedown", (event) => {
      event.preventDefault();
      acceptMention(index);
    });
    mentionPopup.append(button);
  });
  mentionPopup.hidden = false;
  sizeSkillPopup();
  focusSkillOption();
}

function sizeSkillPopup() {
  if (mentionPopup.hidden || mentionState?.kind !== "skill") return;
  const room = Math.max(24, composerBox.getBoundingClientRect().top - 24);
  mentionPopup.style.setProperty("--skill-popup-room", `${room}px`);
}

window.addEventListener("resize", sizeSkillPopup);

function focusSkillOption() {
  const active = mentionPopup.children[mentionState.index];
  if (!active) return;
  composerInput.setAttribute("aria-activedescendant", active.id);
  active.scrollIntoView?.({ block: "nearest" });
}

function acceptMention(index) {
  if (!mentionState) return;
  const option = mentionState.options[index];
  if (!option) return;
  if (option.kind === "skill") insertSkill(option);
  else insertAgentMention(option.alias);
}

function insertSkill(option) {
  const { value, selectionStart, selectionEnd } = composerInput;
  const partial = value.slice(0, selectionStart).match(PARTIAL_SKILL);
  if (!partial) return;
  const start = selectionStart - partial[2].length - 1;
  const end = selectionStart === selectionEnd
    ? selectionEnd + (value.slice(selectionEnd).match(/^[\p{L}\p{N}_:.-]*/u)?.[0].length ?? 0)
    : selectionEnd;
  const existingSpace = /[ \t]/u.test(value[end] || "");
  pickedSkills.set(option.alias.toLowerCase(), option.id);
  replaceComposerText(`$${option.alias}${existingSpace ? value[end] : " "}`, start, end + Number(existingSpace));
}

// The picks whose $name is still in the text being sent.
function pickedSkillIds(text) {
  const names = new Set([...String(text).matchAll(/(^|[\s([{])\$([\p{L}\p{N}_][\p{L}\p{N}_:.-]*)/gu)]
    .map((match) => match[2].replace(/[.:]+$/, "").toLowerCase()));
  return [...pickedSkills].filter(([name]) => names.has(name)).map(([, id]) => id);
}

function insertAgentMention(alias) {
  const { value, selectionStart, selectionEnd } = composerInput;
  const before = value.slice(0, selectionStart);
  const partial = before.match(PARTIAL_MENTION);
  const start = partial ? selectionStart - partial[2].length - 1 : selectionStart;
  const leading = !partial && before && !/[\s([{]$/u.test(before) ? " " : "";
  const end = partial && selectionStart === selectionEnd
    ? selectionEnd + (value.slice(selectionEnd).match(/^[\p{L}\p{N}_-]*/u)?.[0].length ?? 0)
    : selectionEnd;
  const existingSpace = /[ \t]/u.test(value[end] || "");
  const trailing = existingSpace ? value[end] : " ";
  replaceComposerText(`${leading}@${alias}${trailing}`, start, end + Number(existingSpace));
}

function replaceComposerText(text, start, end) {
  composerInput.setRangeText(text, start, end, "end");
  closeMentionPopup();
  autoresize();
  composerInput.focus();
}

function appendStarterDraft(prompt) {
  const draft = composerInput.value;
  const separator = draft.trim() ? "\n\n" : "";
  replaceComposerText(`${separator}${prompt}\n\n`, separator ? draft.length : 0, draft.length);
}

emptyDiscussionButton.addEventListener("click", () => {
  appendStarterDraft(`@${allAgentsAlias()} ${uiText("다음 주제로 의견을 나누고, 합의한 점과 남은 쟁점을 정리해 주세요.")}`);
});
emptyReviewButton.addEventListener("click", () => {
  appendStarterDraft(uiText("다음 변경사항을 리뷰해 주세요. 버그와 회귀 가능성을 우선으로 보고, 관련 파일과 줄 번호를 알려 주세요."));
});

function moveMentionSelection(delta) {
  if (!mentionState) return;
  const count = mentionState.options.length;
  mentionState.index = (mentionState.index + delta + count) % count;
  [...mentionPopup.children].forEach((child, index) => {
    child.classList.toggle("is-active", index === mentionState.index);
    if (mentionState.kind === "skill") child.setAttribute("aria-selected", String(index === mentionState.index));
  });
  if (mentionState.kind === "skill") focusSkillOption();
  else mentionPopup.children[mentionState.index]?.scrollIntoView?.({ block: "nearest" });
}
