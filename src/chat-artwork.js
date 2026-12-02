(function attachChatArtwork(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.codepetChatArtwork = api;
})(globalThis, function createChatArtwork() {
  const folders = Object.freeze({ codex: "gpt", claude: "claude", agy: "gemini", grok: "grok" });
  const avatarCrops = Object.freeze({
    gpt: "inset(23% 19% 23% 27%)",
    claude: "inset(30% 24% 20% 26%)",
    gemini: "inset(26% 25% 21% 22%)",
  });
  // The other images in the new pack are identical to the classic files.
  const newFiles = new Set(["검토완료", "내가볼게", "파일줘봐", "이건웃기네", "수정완료", "몰루", "주인님"]);

  function localCharacter(value) {
    return value === "claude" || value === "agy" ? value : "codex";
  }

  function characterFor(providerId, selected) {
    return providerId === "local" ? localCharacter(selected) : providerId;
  }

  function emoticonFolder(character) {
    return Object.hasOwn(folders, character) ? folders[character] : null;
  }

  function emoticonUrl(folder, file, pack = "new") {
    if (!["gpt", "claude", "gemini", "grok", "default"].includes(folder)
        || typeof file !== "string" || file.length > 100 || !/^[^\\/:*?"<>|\x00-\x1f]+\.png$/u.test(file)
        || file.includes("..")) return null;
    const key = file.slice(0, -4);
    if (pack !== "classic" && folder !== "grok" && folder !== "default" && newFiles.has(key)) {
      return `./chat-icon/emoticons/new/${folder}/${encodeURIComponent(key)}.webp`;
    }
    return `./chat-icon/emoticons/${folder}/${encodeURIComponent(file)}`;
  }

  function avatarArtwork(character, pack = "new") {
    const folder = emoticonFolder(character);
    if (!folder) return null;
    const crop = pack === "classic" ? "" : avatarCrops[folder] || "";
    return { src: crop ? emoticonUrl(folder, "검토완료.png", pack) : `./chat-assets/${folder}.png`, crop };
  }

  return { localCharacter, characterFor, emoticonFolder, emoticonUrl, avatarArtwork };
});
