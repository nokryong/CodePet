(function attachChatArtwork(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.codepetChatArtwork = api;
})(globalThis, function createChatArtwork() {
  const characterNames = Object.freeze({
    codex: "GPT", claude: "Claude", agy: "Gemini",
    deepseek: "DeepSeek", exaone: "EXAONE",
    nokryong: "녹용", pepper: "후추", songyi: "송이",
  });
  const folders = Object.freeze({
    ...Object.fromEntries(Object.keys(characterNames).map(id => [id, id])),
    codex: "gpt", agy: "gemini",
  });
  const avatarFolders = Object.freeze(Object.values(folders));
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

  // Saved chats and older clients may still send the previous PNG filename.
  function emoticonFile(folder, file) {
    if (!avatarFolders.includes(folder) || typeof file !== "string"
        || !/^[\p{L}\p{N}_ -]{1,100}\.(?:png|webp)$/u.test(file)) return null;
    return file.replace(/\.png$/u, ".webp");
  }

  function emoticonUrl(folder, file) {
    const name = emoticonFile(folder, file);
    return name ? `./chat-icon/emoticons/new/${folder}/${encodeURIComponent(name)}` : null;
  }

  function avatarArtwork(character) {
    const folder = emoticonFolder(character);
    return folder ? { src: `./chat-assets/${folder}.png` } : null;
  }

  return { characterNames, avatarFolders, isCharacter, emoticonFile, characterSelect, localCharacter, characterFor, emoticonFolder, emoticonUrl, avatarArtwork };
});
