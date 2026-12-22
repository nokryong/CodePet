// 결과를 보고했지만 저장에서 빠진 항목만 다음 턴의 점검 후보로 돌려줍니다.
const MAX_TEXT = 20000;
const BLOCKED = /미배포|미검증|미완료|미해결|실패(?:[.!]|$)|하지\s*못|못\s*했|못\s*(?:함|해요|합니다|하고)|안\s*했|되지\s*않았|하지\s*않았|실패(?:했|해|함|로|하여)|막혔|막혀|막힘|보류(?:했|해|함|\s*중)|중단(?:했|됨)|남았|남아\s*있|아직\s*(?:못|안|이다|이에요|입니다)|\b(?:failed|blocked|couldn'?t|not\s+yet)\b/iu;
const FUTURE = /(?:완료|성공|출시|배포)\s*(?:하면|되면|시점|예정|후에|할|되지|하지|전)|(?:할|될|드릴|올릴|낼)\s*(?:게요|거예요|겁니다|예정|계획)|하겠|하려고|해야\s*(?:해|합|함|돼)|다음에|나중에|내일|\b(?:will|going\s+to|plan\s+to)\b/iu;
const DONE = /(?<!미)완료|마쳤|마무리했|끝냈|끝났|성공했|(?:배포|출시|릴리스|릴리즈|게시|업로드|반영|서명|푸시|병합|머지|설치|정리|삭제|제거)(?:했|됐|되었|함|됨)|올렸|\b(?:done|released|shipped|deployed|merged|completed)\b/iu;
const OK_NEG = /(?:실패|오류|에러|문제)(?:가|는)?\s*(?:없이|없었|없고|하지\s*않|0\s*개)|\b0\s+(?:failed|blocked)\b/giu;
const WORK = /임시\s*(?:파일|폴더)|부산물|잔여물|워크트리|배포|빌드|서명|출시|릴리스|릴리즈|푸시|커밋|병합|머지|업로드|설치|테스트|검증|마이그레이션|apk|\b(?:release|build|deploy|publish)\b/iu;
const EXTRA_PENDING = /남은\s*(?:작업|단계|일)|대기\s*중|진행\s*중|예정|미정|해야\s*(?:함|한다|해요|합니다)|\b(?:todo|pending|unfinished|remaining)\b/iu;
// 작업 동사·시간 표현은 주제가 아닙니다. 예: "푸시 완료"는 "APK 배포"와 같은 주제가 아닙니다.
const GENERIC = new Set(["배포", "출시", "릴리스", "릴리즈", "서명", "빌드", "푸시", "커밋", "병합", "머지", "완료", "작업", "테스트",
  "검증", "업로드", "게시", "반영", "설치", "실패", "보류", "구상", "예정", "오늘", "내일", "다시", "아직", "모두", "전부",
  "이번", "다음", "나중", "보고", "기록", "확인", "관련", "상태", "현황", "진행", "프로젝트", "참고", "방식", "변경", "기능",
  "release", "build", "push", "deploy", "commit", "done", "test", "failed", "blocked", "released", "completed"]);

function tokens(text) {
  const out = new Set();
  for (let word of String(text || "").normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}._-]*/gu) || []) {
    word = word.replace(/[._-]+$/u, "")
      .replace(/(?:했어요|했습니다|했다|했고|했지만|했어|하지|해요|했|하기|함|됨|됐어요|됐)$/u, "")
      .replace(/(?:에서|으로|까지|부터|이랑|하고|을|를|이|가|은|는|의|도|에|로|와|과|만)$/u, "");
    if (word.length >= 2 && !GENERIC.has(word) && !/었|았|어요|습니다|게요|니다|없|있/u.test(word)) out.add(word);
  }
  return out;
}

function overlaps(a, b) {
  for (const item of a) if (b.has(item)) return true;
  return false;
}

// 기억 줄, 인용 줄, 코드, 따옴표 안 문장은 이번 작업의 결과로 보지 않습니다.
function strip(text) {
  return String(text || "").slice(0, MAX_TEXT).split(/\r?\n/)
    .filter(line => !line.trimStart().startsWith("[[CODEPET_MEMORY:") && !/^\s*>/.test(line)).join("\n")
    .replace(/```[\s\S]*?(?:```|$)/g, " ").replace(/`[^`\n]*`/g, " ")
    .replace(/"[^"\n]*"|“[^”\n]*”|‘[^’\n]*’|「[^」\n]*」|『[^』\n]*』/gu, " ");
}

function sentences(text) {
  return strip(text).split(/(?<=[.!?。])\s+|\n+/u).map(sentence => sentence.trim()).filter(Boolean);
}

function status(sentence) {
  if (/[?？]\s*$/u.test(sentence)) return null;
  // 같은 문장에서 바로 복구됐다고 한 실패는 새 미완료 작업으로 잡지 않습니다.
  const text = sentence.replace(OK_NEG, " ").replace(/^.*(?:했지만|했으나|했는데|후에|다가|결국)(?=.*(?:성공|완료|해결|통과))/u, "");
  if (/(?:실패|막힘|미완료)(?:하면|할 경우|한다면| 시)|\bif\s+.*(?:failed|blocked)/iu.test(text)) return null;
  if (BLOCKED.test(text)) return "blocked";
  if (FUTURE.test(text)) return null;
  return DONE.test(text) ? "done" : null;
}

function isWorkFollowUp(query) {
  const request = String(query || "").replace(/@\S+/gu, "").trim();
  if (request.length > 60) return false;
  const action = request.replace(/^(?:(?:그럼|좋아|이제|그거|그걸|다시|네|자)[\s,.!]*)+/u, "");
  return /^(?:계속|이어서|진행|마무리|고쳐|해결|푸시|커밋|배포|빌드|서명|릴리즈|릴리스|검증|테스트|완료|올려|끝내|push\b|release\b|continue\b|ship\b)(?:\s*(?:해|하|했|줘|주세요|부탁|가자|좀|만|됐|되|진행|please|now|it)|[.!?~]|$)/iu.test(action);
}

// 저장된 기억에서 남은 일을 찾는 표현입니다. 답변 문장을 보는 BLOCKED보다 좁게 봅니다.
// "main만 남아 있다", "감지하지 못하는 현상", "미완료 작업을 기억하는 지침"처럼 상태나 기능을 설명한 글은 남은 일이 아닙니다.
const TASK = "(?:작업|검증|확인|재확인|배포|릴리[스즈]|출시|서명|빌드|테스트|수정|구현|연결|처리|단계|일|푸시|병합|정리|업데이트|동기화|개발|완성)";
const MEMORY_PENDING = new RegExp([
  "미(?:배포|검증|해결|확인|실시|반영|구현)(?!\\s*(?:기록|기억|항목|목록))",
  "미완료(?!\\s*(?:작업|기록|기억|항목|상태|목록|사항|·))",
  "미완료\\s*(?:작업|항목|사항)\\s*(?:이|은|가|는)?\\s*(?:있|남)",
  `${TASK}(?:이|가|은|는|만|도)?\\s*(?:아직\\s*)?(?:남았|남아\\s*있)`,
  `${TASK}(?:을|를|은|는)?\\s*(?:하지|되지)\\s*(?:않았|못\\s*(?:했|함))`,
  `${TASK}(?:을|를|은|는)?\\s*못\\s*(?:했|함)`,
  "아직\\s*(?:[^.。\\n]{0,30}(?:않|못|미정)|안\\s|이다|이에요|입니다)",
  "실패(?:[.!]|$|했|해서|함|로\\s*(?:중단|보류))",
  "막혔|막혀\\s*있|막힘|보류(?:했|함|\\s*중)|중단(?:했|됨)",
  "\\b(?:failed|blocked|couldn'?t|not\\s+yet)\\b",
].join("|"), "iu");

function isPendingMemory(entry) {
  if (!entry || typeof entry.text !== "string") return false;
  const text = entry.text.normalize("NFKC").replace(OK_NEG, " ");
  if (/구상\s*중/u.test(text)) return true;
  if (!["fact", "error"].includes(entry.type)) return false;
  if (/(?:서명|출시|릴리즈|배포)\s*전(?:[.,\s]|$)|(?:빌드|배포|서명|테스트)\s*실패(?!\s*없이)/u.test(text) || MEMORY_PENDING.test(text)) return true;
  return EXTRA_PENDING.test(text) && !/(?:남은\s*(?:작업|단계|일)(?:이|은)?\s*없|nothing remaining|no pending)/iu.test(text);
}

const FINISHED_WORK = /(?<!미)완료|해결했|해결됨|마쳤|끝냈|수정했|고쳤|(?:커밋|배포|출시|반영|푸시|병합|구현)(?:했|됐|되었|함|됨)|\b(?:completed|fixed|merged|committed|pushed|released|deployed|shipped|resolved)\b/iu;
const REVISION = /\b[0-9a-f]{7,40}\b/giu;
const WORK_STAGES = [
  /푸시|\bpush(?:ed)?\b/iu,
  /릴리[스즈]|배포|출시|\b(?:released?|deploy(?:ed)?|ship(?:ped)?)\b/iu,
  /서명|\bsign(?:ed|ing)?\b/iu,
  /실(?:기기|물|사용)|실제\s*(?:기기|장치|폰|휴대폰|PC)|\b(?:real|physical)[ -]device\b/iu,
];

function revisionRefs(text) {
  return [...new Set(text.match(REVISION) || [])];
}

function preservesWorkResult(targets, summary) {
  const source = targets.map(entry => entry.text).join("\n");
  const refs = new Set(revisionRefs(source.toLowerCase()));
  const kept = revisionRefs(summary.toLowerCase());
  return summary.length < targets.reduce((total, entry) => total + entry.text.length, 0) && !isPendingMemory({ type: "fact", text: summary })
    && refs.size === kept.length && kept.every(hash => refs.has(hash))
    && WORK_STAGES.every(stage => stage.test(source) === stage.test(summary));
}

function completedWork(entry) {
  return ["fact", "error"].includes(entry.type) && !entry.pinned && !(entry.importance >= 4)
    && !isPendingMemory(entry) && !FUTURE.test(entry.text) && FINISHED_WORK.test(entry.text)
    && !/(?:아직|필요|보류|제외|미확인|해야|예외|단,|다만|\b(?:not|except|unless|still|needs?|must|but)\b)/iu.test(entry.text);
}

// Extract whole outcome sentences. The stored text, provenance and revision never change.
function workSummary(entry) {
  if (entry.text.length < 60 || !completedWork(entry)) return null;
  const parts = entry.text.split(/(?<=[.!?。])\s+|(?<=[。！？])|\n+/u);
  const outcome = parts.find(part => FINISHED_WORK.test(part));
  if (!outcome || parts.length < 2) return null;
  const keep = parts.filter(part => part === outcome || WORK_STAGES.some(stage => stage.test(part)));
  if (!entry.key && outcome !== parts[0]) keep.unshift(parts[0]);
  const line = [...new Set(keep)].join(" ");
  const refs = revisionRefs(entry.text).filter(hash => !line.includes(hash));
  const summary = refs.length ? `${line} (${refs.join(", ")})` : line;
  return summary.length <= entry.text.length * 0.75 ? summary : null;
}

function entryTopics(entry) {
  const own = tokens(entry.key);
  return own.size ? own : tokens(entry.text);
}

function checkMemoryFinish({ entries, responseText, userText, sessionId, updates = [] } = {}) {
  const result = { pendingIds: [], blocker: false };
  if (typeof sessionId !== "string" || !sessionId) return result;
  const touched = new Set(updates.flatMap(update => [update.id, ...(Array.isArray(update.ids) ? update.ids : [])])
    .filter(id => typeof id === "string"));
  const saved = updates.filter(update => update.scope !== "user" && update.op !== "forget" && isPendingMemory(update));
  const recorded = tokens(saved.map(update => [update.key, update.text].join(" ")).join(" "));
  const reports = [];
  for (const [text, fromAgent] of [[userText, false], [responseText, true]]) {
    for (const sentence of sentences(text)) {
      const state = status(sentence);
      if (state) reports.push({ sentence, state, fromAgent });
    }
  }
  if (!reports.length) return result;
  const records = typeof entries === "function" ? entries() : entries;
  const byTopic = new Map();
  for (const entry of Array.isArray(records) ? records : []) {
    if (!entry?.id || (entry.scope || "project") !== "project" || !isPendingMemory(entry)) continue;
    for (const topic of entryTopics(entry)) {
      if (!byTopic.has(topic)) byTopic.set(topic, []);
      const matches = byTopic.get(topic);
      if (matches.length < 2 && !touched.has(entry.id)) matches.push(entry.id);
    }
  }
  const ids = new Set();
  for (const { sentence, state, fromAgent } of reports) {
    const topics = tokens(sentence);
    // 같은 막힘을 동료가 먼저 기록했더라도 이번 답변에서 저장했다면 누락 안내를 중복 표시하지 않습니다.
    if (state === "blocked" && fromAgent && (overlaps(topics, recorded) || (!topics.size && saved.length))) continue;
    for (const topic of topics) {
      for (const id of byTopic.get(topic) || []) ids.add(id);
    }
    if (fromAgent && state === "blocked" && WORK.test(sentence) && !overlaps(topics, byTopic)) result.blocker = true;
  }
  result.pendingIds = [...ids].slice(0, 2);
  return result;
}

module.exports = { checkMemoryFinish, completedWork, isPendingMemory, isWorkFollowUp, preservesWorkResult, revisionRefs, tokens, workSummary };
