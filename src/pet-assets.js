const { t: uiText } = require("./ui-i18n");
const fs = require("node:fs");
const path = require("node:path");

function readMetadata(directory) {
  try { return JSON.parse(fs.readFileSync(path.join(directory, "pet.json"), "utf8")) || {}; }
  catch { return {}; }
}

function listPetAssets({ baseDir, codexPetsDir, builtinDir = path.join(__dirname, "default-pet") }) {
  // Preserve the "builtin" key used in saved desktop and per-agent choices.
  const pets = [
    { key: "builtin:new", label: uiText("새 내장 펫 (기본)"), spritePath: path.join(builtinDir, "spritesheet.webp"), spriteVersionNumber: 2 },
    { key: "builtin", label: uiText("기존 내장 펫"), spritePath: path.join(builtinDir, "spritesheet-classic.webp"), spriteVersionNumber: 2 },
  ].filter((pet) => fs.existsSync(pet.spritePath));
  const add = (directory, key, label) => {
    const spritePath = path.join(directory, "spritesheet.webp");
    if (!fs.existsSync(spritePath)) return;
    const meta = readMetadata(directory);
    pets.push({ key, label: key === "custom" ? label : meta.displayName || label,
      spritePath, spriteVersionNumber: Number(meta.spriteVersionNumber) || null });
  };
  add(path.join(baseDir, "pet"), "custom", uiText("커스텀 (pet 폴더)"));

  let names = [];
  try { names = fs.readdirSync(codexPetsDir); } catch { }
  for (const name of names) add(path.join(codexPetsDir, name), `codex:${name}`, name);

  return pets;
}

module.exports = { listPetAssets };
