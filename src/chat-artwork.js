(function attachChatArtwork(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.codepetChatArtwork = api;
})(globalThis, function createChatArtwork() {
  const newOnlyCharacters = Object.freeze({
    deepseek: "DeepSeek", exaone: "EXAONE",
    nokryong: "녹용", pepper: "후추", songyi: "송이",
  });
  const characterNames = Object.freeze({
    codex: "GPT", claude: "Claude", agy: "Gemini", ...newOnlyCharacters,
  });
  const isNewOnly = folder => Object.hasOwn(newOnlyCharacters, folder);
  const folders = Object.freeze({
    ...Object.fromEntries(Object.keys(characterNames).map(id => [id, id])),
    codex: "gpt", agy: "gemini", grok: "grok",
  });
  const avatarFolders = Object.freeze(Object.values(folders));
  const avatarCrops = Object.freeze({
    gpt: "inset(23% 19% 23% 27%)",
    claude: "inset(30% 24% 20% 26%)",
    gemini: "inset(26% 25% 21% 22%)",
  });
  // The three original characters share their other images with the classic pack.
  const newFiles = new Set(["검토완료", "내가볼게", "파일줘봐", "이건웃기네", "수정완료", "몰루", "주인님"]);

  function isCharacter(value) {
    return typeof value === "string" && Object.hasOwn(characterNames, value);
  }

  function localCharacter(value) {
    return isCharacter(value) ? value : "codex";
  }

  function characterFor(providerId, selected, override) {
    if (isCharacter(override)) return override;
    return providerId === "local" ? localCharacter(selected) : providerId;
  }

  function characterSelect(selected, inherited, translate) {
    const select = document.createElement("select");
    select.append(new Option(inherited, ""));
    for (const [id, name] of Object.entries(characterNames)) select.append(new Option(translate(name), id));
    select.value = isCharacter(selected) ? selected : "";
    return select;
  }

  function emoticonFolder(character) {
    return Object.hasOwn(folders, character) ? folders[character] : null;
  }

  function emoticonUrl(folder, file, pack = "new") {
    if (!(folder === "default" || avatarFolders.includes(folder))
        || typeof file !== "string" || file.length > 100 || !/^[^\\/:*?"<>|\x00-\x1f]+\.png$/u.test(file)
        || file.includes("..")) return null;
    const key = file.slice(0, -4);
    if (isNewOnly(folder) || (pack !== "classic" && Object.hasOwn(avatarCrops, folder) && newFiles.has(key))) {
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

  return { characterNames, avatarFolders, isCharacter, isNewOnly, characterSelect, localCharacter, characterFor, emoticonFolder, emoticonUrl, avatarArtwork };
});
