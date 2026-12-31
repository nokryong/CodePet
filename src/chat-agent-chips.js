// 채팅 창: 참가자 칩 배치와 팝오버 기본 동작
// --- 에이전트 칩 + 팝오버 ---
// 입력창 툴바는 항상 한 줄입니다. 공간이 모자라면 메인을 뺀 참가자를 프사만 남기고,
// 그래도 모자라면 뒤쪽부터 +N 버튼으로 묶습니다. 가로 스크롤은 쓰지 않습니다.
let agentPopoverTrigger = null;
const agentMoreButton = document.createElement("button");
agentMoreButton.type = "button";
agentMoreButton.className = "agent-more-btn";
agentMoreButton.hidden = true;
agentMoreButton.setAttribute("aria-controls", "popover");
agentMoreButton.setAttribute("aria-expanded", "false");
agentMoreButton.addEventListener("click", () => openParticipantsPopover(agentMoreButton));

function isDefaultCliAgent(agent) {
  return Boolean(agent) && agent.providerId !== "local" && agent.id === (agent.providerId || agent.id) && !sessionMeta?.agents?.[agent.id]?.profileKey;
}

function orderedAgents() {
  const main = agents.find((agent) => agent.isMain);
  return main ? [main, ...agents.filter((agent) => agent !== main)] : agents;
}

function syncAgentMoreTyping() {
  const hiddenTyping = [...agentChipList.querySelectorAll(".agent-chip[hidden]")]
    .some((chip) => typingAgents.has(chip.dataset.agentId));
  agentMoreButton.classList.toggle("is-typing", hiddenTyping);
}

function layoutAgentChips() {
  const chips = [...agentChipList.querySelectorAll(".agent-chip")];
  for (const chip of chips) {
    chip.hidden = false;
    chip.classList.remove("is-compact");
  }
  agentMoreButton.hidden = true;
  const fits = () => agentChipList.scrollWidth <= agentChips.clientWidth + 0.5;
  if (chips.length && agentChips.clientWidth > 0 && !fits()) {
    chips.forEach((chip, index) => chip.classList.toggle("is-compact", index > 0));
    if (!fits()) {
      agentMoreButton.hidden = false;
      let visible = chips.length;
      do {
        visible -= 1;
        chips[visible].hidden = true;
        agentMoreButton.textContent = `+${chips.length - visible}`;
      } while (visible > 1 && !fits());
      if (!fits()) chips[0].classList.add("is-compact");
      const label = uiText`참가자 ${chips.length}명 모두 보기`;
      agentMoreButton.title = label;
      agentMoreButton.setAttribute("aria-label", label);
    }
  }
  syncAgentMoreTyping();
}

const agentChipObserver = new ResizeObserver(() => layoutAgentChips());
agentChipObserver.observe(agentChips);

function showContextUsage(node, sample) {
  const hasSample = Number.isFinite(sample?.used) && Number.isFinite(sample?.limit) && sample.limit > 0;
  node.hidden = !hasSample;
  if (!hasSample) return;
  const percent = Math.round(sample.used / sample.limit * 100);
  node.textContent = `${percent}%`;
  node.title = `${uiText("직전 요청 컨텍스트")} · ${sample.used.toLocaleString()} / ${sample.limit.toLocaleString()}`;
  node.setAttribute("aria-label", `${node.title} (${percent}%)`);
}

function renderAgents() {
  const chips = document.createDocumentFragment();
  const portraits = document.createDocumentFragment();
  for (const agent of orderedAgents()) {
    const alias = agentMention(agent);
    const canMention = agent.available && agent.enabled;
    const chip = document.createElement("div");
    chip.className = "agent-chip";
    if (agent.isMain) chip.classList.add("is-main");
    chip.dataset.agentId = agent.id;
    chip.style.setProperty("--agent-color", agent.color);
    if (!canMention) chip.classList.add("is-unavailable");
    if (typingAgents.has(agent.id)) chip.classList.add("is-typing");

    const mention = document.createElement("button");
    mention.type = "button";
    mention.className = "agent-chip-mention";
    const mentionLabel = uiText`@${alias} 멘션`;
    const unavailable = agent.available
      ? uiText("이 스레드에서 비활성화됨")
      : agent.reason || uiText("CLI를 찾지 못했습니다");
    mention.title = canMention ? mentionLabel : `${mentionLabel} · ${unavailable}`;
    mention.setAttribute("aria-label", mentionLabel);
    if (!canMention) {
      mention.setAttribute("aria-disabled", "true");
      mention.setAttribute("aria-description", unavailable);
    }

    const avatar = makeAgentAvatar(agent, "agent-avatar");
    avatar.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.className = "agent-chip-label";
    label.textContent = `@${alias}`;
    mention.append(avatar, label);
    // 프사만 남은 칩은 이름표 대신 설정을 엽니다. 멘션은 설정 상단 버튼으로 넣습니다.
    mention.addEventListener("click", () => {
      if (chip.classList.contains("is-compact")) openAgentPopover(mention, agent.id, { withMention: true });
      else if (canMention) insertAgentMention(alias);
    });

    const settings = document.createElement("button");
    settings.type = "button";
    settings.className = "agent-chip-settings";
    settings.title = uiText`@${alias} 참가자 설정`;
    settings.setAttribute("aria-label", settings.title);
    settings.setAttribute("aria-controls", "popover");
    settings.setAttribute("aria-expanded", "false");
    settings.append(agentSettingsIcon.content.cloneNode(true));
    settings.addEventListener("click", () => openAgentPopover(settings, agent.id));
    const context = document.createElement("span");
    context.className = "agent-context-usage";
    showContextUsage(context, contextUsage[agent.id]);
    chip.append(mention, context, settings);
    chips.append(chip);

    const portrait = makeAgentAvatar(agent, "agent-avatar");
    portrait.title = `${agent.name} (@${alias})`;
    portrait.setAttribute("role", "img");
    portrait.setAttribute("aria-label", portrait.title);
    portraits.append(portrait);
  }
  const focused = agentChipList.contains(document.activeElement) ? document.activeElement : null;
  const focusedAgent = focused?.closest(".agent-chip");
  const openAgent = agentPopoverTrigger?.closest(".agent-chip");
  const openTriggerClass = agentPopoverTrigger?.classList.contains("agent-chip-mention") ? ".agent-chip-mention" : ".agent-chip-settings";
  agentChipList.replaceChildren(chips, agentMoreButton);
  const rendered = [...agentChipList.children];
  if (focusedAgent) {
    const replacement = rendered.find((chip) => chip.dataset.agentId === focusedAgent.dataset.agentId);
    replacement?.querySelector(`.${focused.className}`)?.focus();
  }
  if (openAgent) {
    const replacement = rendered.find((chip) => chip.dataset.agentId === openAgent.dataset.agentId);
    agentPopoverTrigger = replacement?.querySelector(openTriggerClass) ?? null;
    agentPopoverTrigger?.setAttribute("aria-expanded", "true");
  }
  agentChips.hidden = agents.length === 0;
  emptyThreadParticipants.replaceChildren(portraits);
  emptyThreadParticipants.hidden = agents.length === 0;
  layoutAgentChips();
}

function closePopover() {
  popover.hidden = true;
  popover.textContent = "";
  popover.classList.remove("invocation-popover", "project-popover");
  popoverBackdrop.hidden = true;
  agentPopoverTrigger?.setAttribute("aria-expanded", "false");
  agentPopoverTrigger?.focus();
  agentPopoverTrigger = null;
}

function openPopover(anchor, build) {
  agentPopoverTrigger?.setAttribute("aria-expanded", "false");
  agentPopoverTrigger = null;
  popover.textContent = "";
  popover.classList.remove("invocation-popover", "project-popover");
  build(popover);
  popover.hidden = false;
  popoverBackdrop.hidden = false;
  const rect = anchor.getBoundingClientRect();
  const popRect = popover.getBoundingClientRect();
  let left = Math.min(rect.left, window.innerWidth - popRect.width - 12);
  let top = rect.bottom + 6;
  if (top + popRect.height > window.innerHeight - 8) {
    top = Math.max(8, rect.top - popRect.height - 6);
  }
  popover.style.left = `${Math.max(8, left)}px`;
  popover.style.top = `${top}px`;
}

popoverBackdrop.addEventListener("click", closePopover);
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !popover.hidden) closePopover();
  const mod = event.ctrlKey || event.metaKey;
  if (!mod || event.altKey || event.shiftKey || event.isComposing || window.workspacePages?.isOpen()) return;
  const key = event.key.toLowerCase();
  if (key === "n") {
    event.preventDefault();
    if (!event.repeat) void createThread(null, newSessionButton, true);
  } else if (key === "k") {
    event.preventDefault();
    if (appEl.classList.contains("is-sidebar-collapsed")) setSidebarCollapsed(false, false);
    sessionSearchInput.focus();
    sessionSearchInput.select();
  }
});
