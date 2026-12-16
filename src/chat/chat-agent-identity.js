const { t: uiText } = require("../ui-i18n");
const { isCharacter } = require("../chat-artwork");
const GROUP_ALIASES = Object.freeze(["all", "everyone", "모두", "전원", "얘들아"]);

function agentMention(agent) {
  return agent?.mention || agent?.id || "";
}

function aliasKey(value) {
  return String(value).normalize("NFC").toLowerCase();
}

// Preserve a usable display label without exposing the internal local-N key.
function modelMention(label, occupied) {
  const stem = String(label || "").normalize("NFC").replace(/[^\p{L}\p{N}_-]+/gu, "-")
    .replace(/^-+|-+$/g, "").slice(0, 40).replace(/[\uD800-\uDBFF]$/, "") || "model";
  let mention = stem;
  for (let n = 2; occupied.has(aliasKey(mention)) || GROUP_ALIASES.includes(aliasKey(mention)) || /^local-\d+$/i.test(mention); n++) {
    const suffix = "-" + n;
    mention = stem.slice(0, 40 - suffix.length).replace(/[\uD800-\uDBFF]$/, "") + suffix;
  }
  occupied.add(aliasKey(mention));
  return mention;
}

function identityPatch(patch, agentId, agents) {
  const next = {};
  if (Object.hasOwn(patch || {}, "name")) {
    if (typeof patch.name !== "string") throw new Error(uiText("표시 이름을 입력해 주세요."));
    const name = patch.name.normalize("NFC").trim();
    if (name.length > 40 || /[\p{Cc}\p{Cf}]/u.test(name)) {
      throw new Error(uiText("표시 이름은 줄바꿈 없이 40자 이내로 입력해 주세요."));
    }
    next.name = name;
  }
  if (Object.hasOwn(patch || {}, "mention")) {
    if (typeof patch.mention !== "string") throw new Error(uiText("호출명을 입력해 주세요."));
    const mention = patch.mention.normalize("NFC").trim().replace(/^@/, "");
    if (mention && (mention.length > 40 || !/^[\p{L}\p{N}_-]+$/u.test(mention))) {
      throw new Error(uiText("호출명은 문자·숫자·밑줄·하이픈으로 40자 이내로 입력해 주세요."));
    }
    const key = aliasKey(mention || agentId);
    if (GROUP_ALIASES.some((alias) => aliasKey(alias) === key)
      || agents.some((agent) => agent.id !== agentId
        && [agent.id, ...(agent.aliases || [])].some((alias) => aliasKey(alias) === key))) {
      throw new Error(uiText("이미 사용 중인 호출명입니다."));
    }
    next.mention = mention;
  }
  return next;
}

function updateDefaultIdentities(saved, changes, providers) {
  const defaults = { ...saved };
  for (const { id, name } of providers) {
    if (!Object.hasOwn(changes, id)) continue;
    try {
      const next = { ...defaults[id], ...identityPatch(changes[id], id, providers) };
      if (changes[id]?.hidden === true) next.hidden = true;
      else if (changes[id]?.hidden === false) delete next.hidden;
      if (Object.hasOwn(changes[id] || {}, "character")) {
        const character = changes[id].character;
        if (character === "") delete next.character;
        else if (isCharacter(character)) next.character = character;
        else throw new Error(uiText("캐릭터를 선택해 주세요."));
      }
      if (next.name || next.mention || next.hidden || next.character) defaults[id] = next;
      else delete defaults[id];
    } catch (error) {
      throw new Error(`${name} · ${error.message}`);
    }
  }
  const used = new Set();
  for (const { id } of providers) {
    const mention = defaults[id]?.mention;
    if (!mention) continue;
    const key = aliasKey(mention);
    if (used.has(key)) throw new Error(uiText("이미 사용 중인 호출명입니다. CLI마다 다른 호출명을 입력해 주세요."));
    used.add(key);
  }
  return defaults;
}

module.exports = { GROUP_ALIASES, agentMention, aliasKey, identityPatch, updateDefaultIdentities, modelMention };
