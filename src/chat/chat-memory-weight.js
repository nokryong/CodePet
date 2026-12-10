// 기억마다 0~1 사이의 선명도를 계산합니다.
// 종류별 중요도, 출처 신뢰도, 실제로 쓰인 횟수, 마지막으로 쓰인 뒤 지난 시간을 함께 봅니다.
// 모델 가중치를 바꾸지 않고, 에이전트에게 넘길 기억의 우선순위만 정합니다.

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

// 0~1 사이 점수를 돌려줍니다. 고정한 기억은 항상 1입니다.
function score(record, usage = null, now = Date.now()) {
  if (!record || record.status === "deleted") return 0;
  if (record.pinned === true) return 1;
  const count = Math.max(0, finite(usage?.count));
  const { halfLifeDays } = TYPE_WEIGHT[record.type] || DEFAULT_WEIGHT;
  // 자주 쓰인 기억일수록 천천히 잊습니다.
  const halfLife = halfLifeDays * (1 + Math.log2(1 + count));
  const ageDays = Math.max(0, now - lastTouched(record, usage)) / DAY_MS;
  const freshness = Math.pow(0.5, ageDays / halfLife);
  const reinforcement = 1 - 1 / (1 + count / 3);
  const value = importanceOf(record) * trustOf(record) * (0.35 + 0.65 * freshness) * (0.75 + 0.25 * reinforcement);
  return Math.round(Math.min(1, Math.max(0, value)) * 1000) / 1000;
}

function shouldArchive(record, usage, now = Date.now()) {
  return record?.status === "active" && !record.archivedAt && record.pinned !== true && score(record, usage, now) < ARCHIVE_THRESHOLD;
}

// 잠든 뒤에 다시 쓰였으면 깨웁니다.
function shouldRestore(record, usage) {
  return record?.status === "active" && Boolean(record.archivedAt) && finite(usage?.lastUsedAt) > record.archivedAt;
}

// 질문과 상관없이 늘 넘길 핵심 기억입니다. 막 저장된 기억이 최신이라는 이유만으로 끼어들지 않도록
// 주인님이 직접 말한 기억이거나, 질문에 맞아 실제로 여러 번 쓰인 기억만 고릅니다.
const CORE_MIN_USES = 3;

function isCore(record, value, usage = null) {
  if (!CORE_TYPES.includes(record?.type) || value < CORE_THRESHOLD) return false;
  return trustOf(record) === 1 || finite(usage?.count) >= CORE_MIN_USES;
}

module.exports = { ARCHIVE_THRESHOLD, CORE_THRESHOLD, TYPE_WEIGHT, isCore, score, shouldArchive, shouldRestore, trustOf };
