// Keep lexical matches authoritative. These terms only generate extra candidates.
const aliases = new Map();
for (const group of [
  ["windows", "윈도우", "윈도"], ["linux", "리눅스"], ["macos", "맥os", "맥오에스"],
  ["android", "안드로이드"], ["release", "deploy", "배포", "릴리스", "릴리즈"],
  ["build", "빌드"], ["test", "테스트"], ["smoke", "스모크"], ["commit", "커밋"],
  ["branch", "브랜치"], ["merge", "병합", "머지"], ["sync", "동기화"], ["cache", "캐시"],
]) for (const term of group) aliases.set(term, group);

const stop = new Set("전에 직전 에서 에는 해요 한다 했어 했다 했지 하는 하고 뭘해 습니 니다 으로".split(" "));
function grams(text) {
  const result = new Map();
  for (const run of text.replace(/(?<=[가-힣])\s+(?=[가-힣])/gu, "").match(/[가-힣]{2,}/gu) || []) {
    for (let i = 1; i < run.length; i++) {
      const key = run.slice(i - 1, i + 1);
      if (!stop.has(key)) result.set(key, (result.get(key) || 0) + 1);
    }
  }
  return result;
}

function expansion(records, terms) {
  const wanted = new Set(terms.filter(t => /^[가-힣]+$/u.test(t)).flatMap(t => [...grams(t).keys()]));
  const docs = new Map();
  const df = new Map();
  let length = 0;
  if (wanted.size) for (const record of records) {
    const tf = grams([record.key, record.text].join(" · "));
    const size = [...tf.values()].reduce((n, f) => n + f, 0);
    length += size;
    for (const gram of tf.keys()) if (wanted.has(gram)) df.set(gram, (df.get(gram) || 0) + 1);
    docs.set(record, { tf, size });
  }
  const avg = length / docs.size || 1;
  return (record, words) => {
    const alias = terms.some(t => !words.has(t) && aliases.get(t)?.some(a => words.has(a)));
    const doc = docs.get(record);
    let bm25 = 0;
    let count = 0;
    if (doc) for (const [gram, tf] of doc.tf) {
      if (!wanted.has(gram)) continue;
      const n = df.get(gram);
      const idf = Math.log(1 + (docs.size - n + 0.5) / (n + 0.5));
      bm25 += idf * tf * 2.2 / (tf + 1.2 * (0.25 + 0.75 * doc.size / avg));
      count++;
    }
    if (count < Math.min(wanted.size, 2) && !alias) return 0;
    return Number(alias) + bm25 / (1 + bm25);
  };
}

module.exports = { expansion };
