// 같은 주제로 보이는 기억을 찾아 통합 후보로 묶습니다.
// 실제 병합 문장은 에이전트가 쓰고, 여기서는 후보만 고릅니다.

const MIN_OVERLAP = 0.4;
const MAX_GROUPS = 3;
const MAX_GROUP_SIZE = 6;

function bigrams(value) {
  const text = String(value || "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  const grams = new Set();
  for (let index = 0; index < text.length - 1; index += 1) grams.add(text.slice(index, index + 2));
  return grams;
}

// 같은 발언에서 나온 기억은 표현이 달라도 먼저 비교합니다. 셋이 같은 말을 각자 저장하면 여기서 묶입니다.
function sameUtterance(a, b) {
  const left = a?.source;
  const right = b?.source;
  return Boolean(left?.sessionId && left.messageId && left.sessionId === right?.sessionId && left.messageId === right?.messageId);
}

// 짧은 쪽 기준으로 얼마나 겹치는지 봅니다. 한쪽이 다른 쪽을 요약한 경우도 잡힙니다.
function overlap(a, b) {
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const gram of a) if (b.has(gram)) shared += 1;
  return shared / Math.min(a.size, b.size);
}

const VERSION = /(?<![\d.])v?(\d+\.\d+\.\d+)(?!\d|\.\d)/iu;
const SUBJECT = /[a-z0-9]+(?:[-_][a-z0-9]+)+/giu;

// 배포 기록처럼 문장 틀이 같아도 버전·PR 번호·컴퓨터가 다르면 다른 사건입니다.
// 본문에는 지나가는 언급이 많으므로 주제(key)를 먼저 보고, 버전만 작업 기록 본문의 첫 값을 씁니다.
function subjectOf(entry) {
  const key = String(entry.key || "").normalize("NFKC").toLowerCase();
  const inText = ["fact", "error"].includes(entry.type) ? VERSION.exec(String(entry.text).normalize("NFKC")) : null;
  return {
    version: (VERSION.exec(key) || inText)?.[1] || null,
    issue: /#(\d+)/u.exec(key)?.[1] || null,
    device: ["fact", "error"].includes(entry.type) ? entry.source?.device?.toLowerCase() : null,
    names: new Set((key.match(SUBJECT) || []).map(name => name.replaceAll("_", "-"))),
  };
}

function differentEvents(a, b) {
  if (a.version && b.version && a.version !== b.version) return true;
  if (a.issue && b.issue && a.issue !== b.issue) return true;
  if (a.device && b.device && a.device !== b.device) return true;
  return a.names.size > 0 && b.names.size > 0 && ![...a.names].some(name => b.names.has(name));
}

function findMergeCandidates(entries, { minOverlap = MIN_OVERLAP, maxGroups = MAX_GROUPS } = {}) {
  const items = (Array.isArray(entries) ? entries : [])
    .filter(entry => entry && typeof entry.id === "string" && typeof entry.text === "string")
    .map(entry => ({ entry, scope: entry.scope || "project", grams: bigrams(`${entry.key || ""} ${entry.text}`), subject: subjectOf(entry) }));
  const parent = items.map((_, index) => index);
  const root = index => (parent[index] === index ? index : (parent[index] = root(parent[index])));
  const members = items.map((_, index) => [index]);
  const join = (i, j) => {
    const [to, from] = [root(i), root(j)];
    if (to === from) return;
    parent[from] = to;
    members[to].push(...members[from]);
  };
  // 버전이 없는 기억이 다리가 되어 서로 다른 사건이 한 묶음이 되지 않도록 묶음 전체를 비교합니다.
  const compatible = (i, j) => members[root(i)].every(a => members[root(j)].every(b => !differentEvents(items[a].subject, items[b].subject)));
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      if (items[i].scope !== items[j].scope) continue;
      if (root(i) === root(j)) continue;
      if ((sameUtterance(items[i].entry, items[j].entry) || overlap(items[i].grams, items[j].grams) >= minOverlap)
        && compatible(i, j)) join(i, j);
    }
  }
  const groups = new Map();
  items.forEach((item, index) => {
    const key = root(index);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item.entry);
  });
  return [...groups.values()]
    .filter(group => group.length > 1)
    .map(group => group.slice(0, MAX_GROUP_SIZE))
    .slice(0, maxGroups)
    .map(group => ({ scope: group[0].scope || "project", ids: group.map(entry => entry.id) }));
}

function consolidationHint(entries) {
  const groups = findMergeCandidates(entries);
  if (!groups.length) return "";
  return [
    "통합 후보: 아래 묶음은 같은 주제이거나 같은 발언에서 나온 기억입니다. 종류(type)가 달라도 실제로 같은 내용이면 이번 답변 끝에 merge로 한 문장에 합치고, 서로 다른 결정이면 그대로 두세요.",
    ...groups.map(group => `- ${JSON.stringify(group.ids)}`),
  ].join("\n");
}

module.exports = { consolidationHint, findMergeCandidates, sameUtterance };
