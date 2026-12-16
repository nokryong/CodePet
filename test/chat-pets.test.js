const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { fileURLToPath } = require("node:url");
const { listPetAssets, migrateArtworkSettings } = require("../src/pet-assets");
const { chatPetSprites, updateChatPetKeys } = require("../src/chat/chat-pets");

test("CLI assignments update independently, accept registered pets, and clear explicitly", () => {
  const pets = [{ key: "builtin" }, { key: "codex:등록된 펫" }];
  const saved = { codex: "unavailable", agy: "builtin", claude: "builtin", grok: "builtin" };
  const updates = { codex: "unknown", agy: "codex:등록된 펫", claude: "", unknownProvider: "builtin" };
  assert.deepEqual(updateChatPetKeys(saved, updates, pets), { codex: "unavailable", agy: "codex:등록된 펫", grok: "builtin" });
  assert.deepEqual(saved, { codex: "unavailable", agy: "builtin", claude: "builtin", grok: "builtin" });
});

test("chat resolves only current files from the desktop pet inventory", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-chat-pets-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const builtinDir = path.join(root, "bundled");
  const classic = path.join(builtinDir, "spritesheet-classic.webp");
  fs.mkdirSync(builtinDir);
  const codexPetsDir = path.join(root, "pets");
  const registered = path.join(codexPetsDir, "시험 #1", "spritesheet.webp");
  fs.mkdirSync(path.dirname(registered), { recursive: true });
  fs.writeFileSync(registered, "");
  fs.writeFileSync(path.join(builtinDir, "spritesheet.webp"), "");
  fs.writeFileSync(classic, "");
  const pets = listPetAssets({ baseDir: root, codexPetsDir, builtinDir });
  assert.equal(pets[0].key, "builtin:new");
  assert.equal(pets[0].spritePath, path.join(builtinDir, "spritesheet.webp"));
  assert.deepEqual(pets.map(pet => pet.key), ["builtin:new", "codex:시험 #1"]);
  const settings = migrateArtworkSettings({
    petKey: "builtin", liveCharacter: "classic", emoticonPack: "classic",
    chatPetKeys: { codex: "builtin", agy: "codex:시험 #1", claude: "custom" },
  });
  const keys = settings.chatPetKeys;
  assert.deepEqual(settings, { petKey: "builtin:new", chatPetKeys: { codex: "builtin:new", agy: "codex:시험 #1", claude: "custom" } });
  assert.deepEqual(chatPetSprites(undefined, pets), {});
  const sprites = chatPetSprites(keys, pets);
  assert.deepEqual(Object.keys(sprites), ["codex", "agy"]);
  assert.equal(fileURLToPath(sprites.codex.url), pets[0].spritePath);
  assert.equal(fileURLToPath(sprites.agy.url), registered);
  assert.equal(sprites.codex.spriteVersionNumber, 2);
  fs.writeFileSync(registered, "replacement");
  assert.notEqual(chatPetSprites(keys, pets).agy.url, sprites.agy.url);
  fs.unlinkSync(registered);
  assert.deepEqual(chatPetSprites(keys, pets), { codex: sprites.codex });
});
