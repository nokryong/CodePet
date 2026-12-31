const MENTION_PATTERN = /@([\p{L}\p{N}_-]+)/gu;
const { maskInlineCode, maskLinks, openFence, closesFence } = require("../chat-markdown");

function maskNonCallingText(text) {
  let fence = "";
  const maskedText = String(text || "")
    .split(/(\r?\n)/)
    .map((line, index) => {
      if (index % 2) return line;
      // Keep the same fence boundaries as the renderer and preserve offsets.
      const opening = fence ? null : openFence(line);
      const masked = fence || opening;
      if (opening) fence = opening[1];
      else if (fence && closesFence(line, fence)) fence = "";
      return masked ? " ".repeat(line.length) : line;
    })
    .join("");
  return maskInlineCode(maskedText);
}

// "@codex야" 처럼 한국어 조사가 붙어도 별칭을 인식합니다.
// 별칭 뒤에 영문/숫자가 이어지면(@claudette) 다른 이름으로 보고 제외합니다.
function tokenMatchesAlias(token, alias) {
  const lowered = token.toLowerCase();
  if (!lowered.startsWith(alias.toLowerCase())) return false;
  const rest = token.slice(alias.length);
  return rest === "" || !/^[a-z0-9_-]/i.test(rest);
}

function parseMentionRouting(text, agents, groupAliases = []) {
  const source = maskLinks(maskNonCallingText(text)).normalize("NFC");
  const mentioned = [];
  const seen = new Set();
  let explicit = false;
  let group = false;
  const directIds = new Set();
  // Exact names win over Korean particle matching; longer names win over prefixes.
  const aliases = [
    ...groupAliases.map((alias) => ({ alias, group: true })),
    ...agents.flatMap((agent) => (agent.aliases || [agent.id]).map((alias) => ({ alias, agent }))),
  ].sort((left, right) => right.alias.length - left.alias.length);

  const add = (agent) => {
    if (!seen.has(agent.id)) {
      seen.add(agent.id);
      mentioned.push(agent.id);
    }
  };

  for (const match of source.matchAll(MENTION_PATTERN)) {
    const previous = match.index > 0 ? source[match.index - 1] : "";
    // 이메일/식별자 안의 @는 호출이 아닙니다. 독립된 @멘션만 허용합니다.
    if (previous && /[\p{L}\p{N}_@-]/u.test(previous)) continue;
    const token = match[1];
    const target = aliases.find(({ alias }) => token.toLowerCase() === alias.toLowerCase())
      || aliases.find(({ alias }) => tokenMatchesAlias(token, alias));
    if (target?.group) {
      explicit = true;
      group = true;
      for (const agent of agents) {
        if (agent.available !== false && agent.enabled !== false && agent.includeInGroup !== false) add(agent);
      }
      continue;
    }
    if (target?.agent) { explicit = true; directIds.add(target.agent.id); add(target.agent); }
  }
  return { mentionedIds: mentioned, explicit, group, directIds: [...directIds] };
}

function parseMentions(text, agents, groupAliases = []) {
  return parseMentionRouting(text, agents, groupAliases).mentionedIds;
}

module.exports = { parseMentions, parseMentionRouting, tokenMatchesAlias, maskNonCallingText };
