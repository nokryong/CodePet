// 답변이 기억을 실제로 활용했는지 판정합니다.
// 프롬프트에 넣은 것(노출)이나 질문과 맞은 것(관련)은 활용으로 세지 않습니다. 에이전트의 자기 신고도 받지 않습니다.
const { tokens } = require("./chat-memory-finish");
const { workPaths } = require("./chat-memory-evidence");

// 버전·커밋·파일명처럼 하나만 맞아도 출처가 분명한 표현입니다. "v1.8.25예요"처럼 한글이 붙어도 찾습니다.
const IDENTIFIER = /(?<![a-z0-9_.-])(?:v?\d+\.\d+\.\d+|(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}|[a-z0-9_-]+\.[a-z]{2,4})(?![a-z0-9_-]|\.[a-z0-9])/gu;
const PLAIN_NUMBER = /^[\d._-]+$/u;
const MIN_SHARED_WORDS = 3;

function identifiers(text) {
  return new Set((text.normalize("NFKC").toLowerCase().match(IDENTIFIER) || []).map(name => name.replace(/^v(?=\d)/u, "")));
}

// entries 가운데 활용한 기억만 돌려줍니다. knownText는 답변 전에 이미 대화에 있던 글입니다.
// 이미 대화에 나온 낱말은 기억에서 온 것인지 알 수 없으므로 근거로 쓰지 않습니다.
function usedMemories(entries, { responseText = "", knownText = "", updates = [], files = [], workspace = null } = {}) {
  const corrected = new Set(updates.filter(update => update.op === "remember" && update.id).map(update => update.id));
  const known = tokens(knownText);
  const said = tokens(responseText);
  const knownNames = identifiers(knownText);
  const saidNames = identifiers(responseText);
  const touched = new Set(workPaths(workspace, files));
  const rows = entries.map(entry => {
    const text = [entry.key, entry.text].filter(Boolean).join(" ");
    return { entry, words: tokens(text), names: identifiers(text) };
  });
  const spread = new Map();
  for (const { words } of rows) for (const word of words) spread.set(word, (spread.get(word) || 0) + 1);
  return rows.filter(({ entry, words, names }) => {
    if (corrected.has(entry.id)) return true;
    if ([...names].some(name => saidNames.has(name) && !knownNames.has(name))) return true;
    // 여러 기억에 함께 나오는 낱말로는 어느 기억을 썼는지 가릴 수 없습니다.
    const distinct = [...words].filter(word => said.has(word) && !known.has(word) && spread.get(word) === 1 && !PLAIN_NUMBER.test(word)).length;
    const sameFile = entry.source?.work?.files?.some(file => touched.has(file));
    return distinct >= (sameFile ? 1 : MIN_SHARED_WORDS);
  }).map(({ entry }) => entry);
}

module.exports = { usedMemories };
