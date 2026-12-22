// 기억마다 0~1 사이의 선명도를 계산합니다.
// 종류별 중요도, 출처 신뢰도, 실제로 쓰인 횟수, 마지막으로 쓰인 뒤 지난 시간을 함께 봅니다.
// 모델 가중치를 바꾸지 않고, 에이전트에게 넘길 기억의 우선순위만 정합니다.

const { isPendingMemory } = require("./chat-memory-finish");

const DAY_MS = 24 * 60 * 60 * 1000;

// 종류별 기본 중요도와 반감기(일)입니다. 선호와 결정은 오래 남고, 오류 기록은 빨리 흐려집니다.
const TYPE_WEIGHT = Object.freeze({
  preference: { importance: 1, halfLifeDays: 180 },
  decision: { importance: 0.9, halfLifeDays: 120 },
  procedure: { importance: 0.8, halfLifeDays: 90 },
  fact: { importance: 0.65, halfLifeDays: 60 },
  error: { importance: 0.55, halfLifeDays: 30 },
});
const DEFAULT_WEIGHT = Object.freeze({ importance: 0.6, halfLifeDays: 60 });

// 이 값보다 흐려진 기억은 수면 정리 때 잠든 기억으로 옮깁니다. 지우지는 않습니다.
const ARCHIVE_THRESHOLD = 0.12;
// 질문과 직접 맞지 않아도 늘 함께 넘길 만큼 선명한 핵심 기억의 기준입니다.
const CORE_THRESHOLD = 0.55;
const CORE_TYPES = Object.freeze(["preference", "decision", "procedure"]);
// 작업 결과·오류 같은 일화 기억입니다. 시간뿐 아니라 뒤이어 쌓인 다른 일화 수만큼도 흐려집니다.
// a 작업을 끝낸 뒤 b, c 작업이 이어지면 a의 세부는 덜 중요해집니다.
const EPISODIC_TYPES = Object.freeze(["fact", "error"]);
const EPISODE_HALF_LIFE = 12;
// 주인님이 직접 말한 선호·결정·절차와 아주 중요한 기억만 오래 지나도 잠들지 않는 바닥값을 가집니다.
const LASTING_FLOOR = 0.35;
// 일상이나 취향 이야기는 작업 결과처럼 활용 흔적이 남지 않으므로, 주인님이 직접 말한 개인 기억은 더 천천히 흐려집니다.
const PERSONAL_HALF_LIFE_DAYS = 180;
// 예전에는 프롬프트에 넣기만 해도 횟수가 올랐습니다. 그렇게 부풀려진 횟수가 계속 앞서지 않도록 상한을 둡니다.
const MAX_COUNTED_USES = 8;

function finite(value, fallback = 0) {
  return Number.isFinite(value) ? value : fallback;
}

function trustOf(record) {
  if (record?.origin === "manual" || record?.source?.author === "user") return 1;
  if (record?.trust === "inferred" || record?.inferred === true) return 0.6;
  if (record?.trust === "external") return 0.7;
  return 0.85;
}

function importanceOf(record) {
  // 기억에 따로 정한 중요도(1~5)가 있으면 종류별 기본값보다 우선합니다.
  if (Number.isFinite(record?.importance)) return Math.min(1, Math.max(0.2, record.importance / 5));
  return (TYPE_WEIGHT[record?.type] || DEFAULT_WEIGHT).importance;
}

function lastTouched(record, usage) {
  return Math.max(finite(usage?.lastUsedAt), finite(record?.source?.ts), finite(record?.updatedAt), finite(record?.createdAt));
}

// 뒤에 쌓인 일화를 세기 위한 시각 목록입니다. 범위 안의 활성 일화 기억 시각을 오름차순으로 둡니다.
function episodeClock(records, { personal = false } = {}) {
  const clock = (Array.isArray(records) ? records : [])
    .filter(record => record?.status === "active" && EPISODIC_TYPES.includes(record.type))
    .map(record => Math.max(finite(record.source?.ts), finite(record.createdAt)))
    .sort((a, b) => a - b);
  return Object.assign(clock, { personal });
}

function countAfter(clock, ts) {
  let low = 0;
  let high = clock.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (clock[mid] <= ts) low = mid + 1;
    else high = mid;
  }
  return clock.length - low;
}

function lasting(record) {
  return (CORE_TYPES.includes(record?.type) && trustOf(record) === 1) || (Number.isFinite(record?.importance) && record.importance >= 5);
}

// 0~1 사이 점수를 돌려줍니다. 고정한 기억은 항상 1입니다.
// episodes를 주면 이 기억을 마지막으로 쓴 뒤 쌓인 다른 일화 수만큼 일화 기억이 더 흐려집니다.
// 미완료·막힌 작업 기억은 끝날 때까지 이 추가 망각을 받지 않습니다.
function score(record, usage = null, now = Date.now(), episodes = null) {
  if (!record || record.status === "deleted") return 0;
  if (record.pinned === true) return 1;
  const count = Math.min(MAX_COUNTED_USES, Math.max(0, finite(usage?.count)));
  const personal = Boolean(episodes?.personal) && record.type === "fact" && trustOf(record) === 1;
  const halfLifeDays = personal ? PERSONAL_HALF_LIFE_DAYS : (TYPE_WEIGHT[record.type] || DEFAULT_WEIGHT).halfLifeDays;
  // 자주 쓰인 기억일수록 천천히 잊습니다.
  const halfLife = halfLifeDays * (1 + Math.log2(1 + count));
  const touched = lastTouched(record, usage);
  const ageDays = Math.max(0, now - touched) / DAY_MS;
  let freshness = Math.pow(0.5, ageDays / halfLife);
  if (episodes && !personal && EPISODIC_TYPES.includes(record.type) && !isPendingMemory(record)) {
    freshness *= Math.pow(0.5, countAfter(episodes, touched) / (EPISODE_HALF_LIFE * (1 + Math.log2(1 + count))));
  }
  const floor = lasting(record) ? LASTING_FLOOR : 0;
  const reinforcement = 1 - 1 / (1 + count / 3);
  const value = importanceOf(record) * trustOf(record) * (floor + (1 - floor) * freshness) * (0.75 + 0.25 * reinforcement);
  return Math.round(Math.min(1, Math.max(0, value)) * 1000) / 1000;
}

function shouldArchive(record, usage, now = Date.now(), episodes = null) {
  return record?.status === "active" && !record.archivedAt && record.pinned !== true && !isPendingMemory(record)
    && score(record, usage, now, episodes) < ARCHIVE_THRESHOLD;
}

// 잠든 뒤에 다시 쓰였으면 깨웁니다.
function shouldRestore(record, usage) {
  return record?.status === "active" && Boolean(record.archivedAt) && finite(usage?.lastUsedAt) > record.archivedAt;
}

// 평소 대화에 넘기지 않는 잠든 기억인지 봅니다. 수면 정리가 아직 돌지 않았거나 GitHub 동기화가 꺼져 있어도
// 흐려진 기억은 잠든 것으로 취급합니다. 잠든 뒤 다시 쓰였으면 깨어 있는 것으로 봅니다.
function isDormant(record, usage, now = Date.now(), episodes = null) {
  if (record?.status !== "active" || record.pinned === true) return false;
  if (record.archivedAt) return !shouldRestore(record, usage);
  return shouldArchive(record, usage, now, episodes);
}

// 질문과 상관없이 늘 넘길 핵심 기억입니다. 막 저장된 기억이 최신이라는 이유만으로 끼어들지 않도록
// 주인님이 직접 말한 기억이거나, 질문에 맞아 실제로 여러 번 쓰인 기억만 고릅니다.
const CORE_MIN_USES = 3;

function isCore(record, value, usage = null) {
  if (!CORE_TYPES.includes(record?.type) || value < CORE_THRESHOLD) return false;
  return trustOf(record) === 1 || finite(usage?.count) >= CORE_MIN_USES;
}

module.exports = { ARCHIVE_THRESHOLD, CORE_THRESHOLD, EPISODIC_TYPES, TYPE_WEIGHT, episodeClock, isCore, isDormant, score, shouldArchive,
  shouldRestore, trustOf };
