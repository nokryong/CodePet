const fs = require("node:fs");
const { pathToFileURL } = require("node:url");
const { PROVIDER_DEFS } = require("../providers/provider-capabilities");

function updateChatPetKeys(saved, input, pets) {
  const keys = { ...saved };
  const available = new Set(pets.map((pet) => pet.key));
  for (const { id } of PROVIDER_DEFS) {
    if (!Object.hasOwn(input, id)) continue;
    const key = input[id];
    if (key === "") delete keys[id];
    else if (available.has(key)) keys[id] = key;
  }
  return keys;
}

function chatPetSprites(keys, pets) {
  const sprites = {};
  for (const { id } of PROVIDER_DEFS) {
    const key = keys?.[id];
    if (!key) continue;
    const pet = pets.find((entry) => entry.key === key);
    if (!pet) continue;
    try {
      const stat = fs.statSync(pet.spritePath);
      if (!stat.isFile()) continue;
      const url = pathToFileURL(pet.spritePath);
      url.searchParams.set("v", `${stat.mtimeMs}-${stat.size}`);
      sprites[id] = { url: url.href, spriteVersionNumber: pet.spriteVersionNumber };
    } catch {
      // The asset may have been removed since it was listed.
    }
  }
  return sprites;
}

module.exports = { updateChatPetKeys, chatPetSprites };
