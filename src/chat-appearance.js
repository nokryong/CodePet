// 채팅 창: 에이전트 표시·이모티콘·테마 적용
const ENFORCEMENT_LABEL = {
  "chat-only": uiText("대화 전용"),
  "container-copy-approval": uiText("Docker 격리 복제본 · 승인 필요"),
  sandbox: uiText("샌드박스"),
  container: uiText("Docker 격리"),
  "tool-policy": uiText("도구 정책"),
  "prompt-only": uiText("프롬프트 안내만"),
  unavailable: uiText("미지원"),
};

const AGENT_AVATAR_BACKGROUNDS = Object.freeze({
  claude: "#f7d9c8",
  codex: "#d8f3ea",
  agy: "#dceaff",
  deepseek: "#dbeaff",
  exaone: "#f5dfec",
  nokryong: "#f1e5d9",
  pepper: "#d4f2e7",
  songyi: "#fff0cf",
});

const chatArtwork = globalThis.codepetChatArtwork;

function selectedCharacter(dataset) {
  const agent = agentById(dataset.artworkAgent);
  return agent ? agent.character : dataset.savedCharacter;
}

function updateMessageEmoticon(image) {
  const { emoticonProvider, emoticonFile } = image.dataset;
  const character = chatArtwork.characterFor(emoticonProvider, currentAppearance?.localCharacter, selectedCharacter(image.dataset));
  const folder = chatArtwork.emoticonFolder(character);
  const url = chatArtwork.emoticonUrl(folder, emoticonFile);
  if (url && image.getAttribute("src") !== url) image.src = url;
  return Boolean(url);
}

function makeMessageEmoticon(providerId, emoticon, message) {
  const image = document.createElement("img");
  image.className = "message-emoticon";
  image.dataset.emoticonProvider = providerId;
  image.dataset.artworkAgent = message.author;
  image.dataset.savedCharacter = message.agentMeta?.character || "";
  image.dataset.emoticonFile = emoticon.folder === "default" ? `${emoticon.key}.webp` : emoticon.file || "";
  image.alt = emoticon.key || uiText("이모티콘");
  image.title = emoticon.key || "";
  image.loading = "lazy";
  image.draggable = false;
  return updateMessageEmoticon(image) ? image : null;
}

function renderAgentMessageContent(bubble, message) {
  const providerId = message.agentMeta?.providerId || agentById(message.author)?.providerId || message.author;
  if (!Array.isArray(message.contentParts)) {
    renderRichText(bubble, message.text);
    return;
  }

  let rendered = false;
  let emoticonCount = 0;
  let emoticonRow = null;
  for (const part of message.contentParts.slice(0, 20)) {
    if (part?.type === "text" && part.text) {
      const segment = document.createElement("div");
      segment.className = "message-text-segment";
      renderRichText(segment, part.text);
      bubble.append(segment);
      rendered = true;
      emoticonRow = null;
      continue;
    }
    if (part?.type !== "emoticon" || emoticonCount >= 1) continue;
    const image = makeMessageEmoticon(providerId, part, message);
    if (!image) continue;
    if (!emoticonRow) {
      emoticonRow = document.createElement("div");
      emoticonRow.className = "message-emoticons";
      emoticonRow.setAttribute("aria-label", uiText("에이전트 이모티콘"));
      bubble.append(emoticonRow);
    }
    emoticonRow.append(image);
    emoticonCount += 1;
    rendered = true;
  }
  if (!rendered) renderRichText(bubble, message.text);
}

const { effortLabel } = globalThis.chatModelLabels;

function modelLabel(value) {
  return value === "default" ? uiText("CLI 설정") : value || uiText("모델 확인 불가");
}

let currentAppearance = null;
const colorSchemeMedia = typeof window.matchMedia === "function"
  ? window.matchMedia("(prefers-color-scheme: dark)")
  : null;
colorSchemeMedia?.addEventListener?.("change", () => {
  if (currentAppearance) applyAppearance(currentAppearance);
});

function applyAppearance(appearance) {
  const old = currentAppearance;
  currentAppearance = appearance || {};
  composerHint.querySelector("kbd").textContent = currentAppearance.sendKey === "ctrl-enter" ? "Ctrl+Enter" : "Enter";
  const root = document.documentElement;
  if (globalThis.codepetTheme?.applyThemeToDocument) {
    globalThis.codepetTheme.applyThemeToDocument(root, currentAppearance);
  } else {
    const fontFamily = currentAppearance.fontFamily;
    if (fontFamily) root.style.setProperty("--user-font", `"${fontFamily}"`);
    else root.style.removeProperty("--user-font");
    const size = Number(currentAppearance.fontSize);
    root.style.setProperty("--chat-font-size", `${size >= 10 && size <= 20 ? Math.round(size) : 12}px`);
  }
  root.classList.toggle("work-mode", Boolean(currentAppearance.workMode));
  const sprites = currentAppearance.chatPetSprites || {};
  const spritesChanged = JSON.stringify(sprites) !== JSON.stringify(chatPetSprites);
  const characterChanged = old?.localCharacter !== currentAppearance.localCharacter;
  if (spritesChanged) {
    chatPetSprites = sprites;
    petAvatarImages.clear();
  }
  if (spritesChanged || characterChanged) {
    const selector = spritesChanged ? "[data-pet-provider]" : '[data-pet-provider="local"]';
    for (const avatar of document.querySelectorAll(selector)) updateAgentAvatarPet(avatar);
  }
  if (characterChanged) {
    for (const image of messageList.querySelectorAll(".message-emoticon")) updateMessageEmoticon(image);
  }
  terminalView?.applyTheme?.(currentAppearance);
  if (characterChanged) syncAgentRoom();
  syncWidgetThemes();
}

function agentById(id) {
  return agents.find((agent) => agent.id === id) || null;
}

function agentMention(agent) {
  return agent?.mention || agent?.id || "";
}

function providerById(id) {
  return providers.find((provider) => provider.id === id) || null;
}
