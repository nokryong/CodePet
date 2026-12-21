// 채팅 창: 펫 아바타, 알림 토스트, IPC 호출 래퍼
async function extractPetAvatar({ url, spriteVersionNumber }) {
  const sprite = new Image();
  sprite.src = url;
  await sprite.decode();
  const { naturalWidth: width, naturalHeight: height } = sprite;
  const { SPRITE_COLS, detectSpriteRows } = CodePetSpriteLayout;
  const rows = detectSpriteRows({ width, height, spriteVersionNumber });
  if (!width || !height || width % SPRITE_COLS || height % rows) return null;

  const canvas = document.createElement("canvas");
  canvas.width = 96;
  canvas.height = 104;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(sprite, 0, 0, width / SPRITE_COLS, height / rows, 0, 0, canvas.width, canvas.height);
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return data.some((value, index) => index % 4 === 3 && value > 0) ? canvas.toDataURL() : null;
}

function setAgentAvatarImage(avatar, src) {
  avatar.replaceChildren();
  if (src) {
    const image = document.createElement("img");
    image.src = src;
    image.alt = uiText`${avatar.dataset.profileName} 프로필`;
    image.draggable = false;
    avatar.append(image);
  } else {
    avatar.textContent = avatar.dataset.initial;
  }
}

function updateAgentAvatarPet(avatar) {
  const providerId = avatar.dataset.petProvider;
  const selected = selectedCharacter(avatar.dataset);
  const character = chatArtwork.characterFor(providerId, currentAppearance?.localCharacter, selected);
  avatar.dataset.activeCharacter = selected || "";
  const artwork = chatArtwork.avatarArtwork(character);
  const background = Object.hasOwn(AGENT_AVATAR_BACKGROUNDS, character) ? AGENT_AVATAR_BACKGROUNDS[character] : null;
  avatar.style.setProperty("--agent-bg", background || avatar.style.getPropertyValue("--agent-color"));
  avatar.classList.remove("has-pet-avatar");
  setAgentAvatarImage(avatar, artwork?.src);
  const sprite = selected ? null : chatPetSprites[providerId];
  if (!sprite?.url) return;
  if (!petAvatarImages.has(sprite.url)) {
    petAvatarImages.set(sprite.url, extractPetAvatar(sprite).catch(() => null));
  }
  petAvatarImages.get(sprite.url).then((src) => {
    if (!src || avatar.dataset.activeCharacter || avatar.dataset.petProvider !== providerId || chatPetSprites[providerId] !== sprite) return;
    avatar.classList.add("has-pet-avatar");
    setAgentAvatarImage(avatar, src);
  });
}

function makeAgentAvatar(agent, className = "avatar") {
  const avatar = document.createElement("span");
  avatar.className = className;
  avatar.dataset.petProvider = agent.providerId || agent.id;
  avatar.dataset.artworkAgent = agent.id;
  avatar.dataset.savedCharacter = agent.character || "";
  avatar.dataset.profileName = agent.name || agent.id || "?";
  avatar.dataset.initial = avatar.dataset.profileName.slice(0, 1).toUpperCase();
  avatar.style.setProperty("--agent-color", agent.color || "#52525b");
  updateAgentAvatarPet(avatar);
  return avatar;
}

function makeStatusAgentAvatar(agent) {
  const avatar = makeAgentAvatar(agent, "agent-avatar status-avatar");
  avatar.setAttribute("aria-hidden", "true");
  return avatar;
}

function flashNotice(text, isError = true) {
  storeWarning.textContent = text;
  storeWarning.classList.toggle("is-error", isError);
  storeWarning.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    storeWarning.hidden = true;
  }, 5000);
}

async function call(promise, { preserveFolderState = true } = {}) {
  // 선택 응답을 기다리는 동안 바뀐 폴더 접기 상태를 이전 값으로 덮어쓰지 않습니다.
  const folderRevision = folderCollapseRevision;
  try {
    const result = await promise;
    if (preserveFolderState && result?.projects) result.projects = mergeFolderChangesSince(result.projects, folderRevision);
    if (result && result.ok === false) {
      if (result.error) flashNotice(result.error);
      return null;
    }
    return result;
  } catch (error) {
    flashNotice(error?.message || String(error));
    return null;
  }
}
