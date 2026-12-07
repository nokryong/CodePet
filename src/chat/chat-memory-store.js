const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { writeJsonAtomic } = require("./chat-store");

// 프로젝트별 공유 기억 저장소.
// 에이전트가 대화 중에 남긴 짧은 기억을 projectId 단위로 보관하고,
// 정정은 덮어쓰지 않고 새 항목으로 대체해 이력을 남깁니다.
// 쓰기는 ChatStore의 단일 writer 프로세스 안에서 동기적으로만 일어납니다.

const MEMORY_SCHEMA_VERSION = 1;
const MEMORY_TYPES = Object.freeze(["fact", "decision", "error", "procedure", "preference"]);
const TRUST_LEVELS = Object.freeze(["conversation", "external"]);
const MAX_TEXT_LENGTH = 300;
const MAX_REASON_LENGTH = 200;
const MAX_SOURCE_FIELD_LENGTH = 200;
const MAX_RECORDS = 1000;
const DEFAULT_SEARCH_LIMIT = 8;
const DEFAULT_SNAPSHOT_LIMIT = 12;
const DEFAULT_SNAPSHOT_CHARS = 2400;
const PROJECT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
// 검색어 끝에 붙은 한국어 조사를 떼어 "테스트는"으로도 "테스트"를 찾습니다.
const KOREAN_PARTICLE = /(으로|에서|에게|까지|부터|은|는|이|가|을|를|에|의|도|로|와|과|랑)$/;

function cleanText(value, max) {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().slice(0, max);
}

function foldText(value) {
  return cleanText(value, Number.MAX_SAFE_INTEGER).toLowerCase();
}

function cleanSource(source, now) {
  const input = source && typeof source === "object" ? source : {};
  const field = (value) => cleanText(value, MAX_SOURCE_FIELD_LENGTH) || null;
  const ts = Number.isFinite(input.ts) ? input.ts : now;
  return {
    sessionId: field(input.sessionId),
    messageId: field(input.messageId),
    author: field(input.author),
    ts,
  };
}

function queryTerms(query) {
  const terms = new Set();
  for (const raw of foldText(query).split(/[^\p{L}\p{N}_.-]+/u)) {
    const term = raw.replace(/^[._-]+|[._-]+$/g, "");
    if (!term) continue;
    const stem = term.length > 2 ? term.replace(KOREAN_PARTICLE, "") : term;
    if (stem.length >= 2 || /\p{Script=Hangul}|\p{N}/u.test(stem)) terms.add(stem);
  }
  return [...terms];
}

function publicMemory(record) {
  return {
    id: record.id,
    ...(record.key ? { key: record.key } : {}),
    type: record.type,
    text: record.text,
    status: record.status,
    trust: record.trust,
    rev: record.rev,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    source: record.source ? { ...record.source } : null,
    supersedes: record.supersedes,
    supersededBy: record.supersededBy,
    reason: record.reason,
  };
}

function emptyProject(projectId) {
  return { schemaVersion: MEMORY_SCHEMA_VERSION, projectId, revision: 0, memories: [] };
}

class ChatMemoryStore {
  constructor({ root, now = Date.now, readOnly = () => false } = {}) {
    if (typeof root !== "string" || !root) throw new Error("ChatMemoryStore requires a root directory");
    this.root = root;
    this.now = now;
    this.isStoreReadOnly = readOnly;
    this.projects = new Map();
  }

  static forChatStore(store) {
    return new ChatMemoryStore({ root: store.root, now: () => store.now(), readOnly: () => Boolean(store.readOnly) });
  }

  memoryRoot() {
    return path.join(this.root, "memory");
  }

  projectPath(projectId) {
    return path.join(this.memoryRoot(), `${projectId}.json`);
  }

  validProject(projectId) {
    return typeof projectId === "string" && PROJECT_ID.test(projectId);
  }

  load(projectId) {
    const cached = this.projects.get(projectId);
    if (cached) return cached;
    const file = this.projectPath(projectId);
    let state = { data: emptyProject(projectId), readOnly: false };
    let raw = null;
    try { raw = fs.readFileSync(file, "utf8"); } catch (error) { if (error.code !== "ENOENT") throw error; }
    if (raw != null) {
      let parsed = null;
      try { parsed = JSON.parse(raw); } catch { parsed = null; }
      if (parsed && typeof parsed === "object" && Array.isArray(parsed.memories)) {
        // 더 새로운 앱이 만든 기억 파일은 읽기만 합니다.
        const newer = Number(parsed.schemaVersion) > MEMORY_SCHEMA_VERSION;
        state = { data: { ...emptyProject(projectId), ...parsed, projectId }, readOnly: newer };
      } else if (!this.isStoreReadOnly()) {
        // 손상된 파일은 덮어쓰지 않고 옆으로 옮겨 둡니다.
        fs.renameSync(file, `${file}.corrupt-${this.now()}`);
      } else {
        state.readOnly = true;
      }
    }
    this.projects.set(projectId, state);
    return state;
  }

  writable(state) {
    return !state.readOnly && !this.isStoreReadOnly();
  }

  canWrite(projectId) {
    return this.validProject(projectId) && this.writable(this.load(projectId));
  }

  persist(state, memories) {
    const data = { ...state.data, memories, revision: state.data.revision + 1 };
    this.prune(data);
    fs.mkdirSync(this.memoryRoot(), { recursive: true });
    writeJsonAtomic(this.projectPath(data.projectId), data);
    state.data = data;
  }

  // 오래된 삭제 흔적과 대체된 이력부터 지워 파일 크기를 묶어 둡니다.
  prune(data) {
    const excess = data.memories.length - MAX_RECORDS;
    if (excess <= 0) return;
    const rank = (record) => (record.status === "deleted" ? 0 : record.status === "superseded" ? 1 : 2);
    const removable = data.memories
      .filter((record) => record.status !== "active")
      .sort((a, b) => rank(a) - rank(b) || a.updatedAt - b.updatedAt)
      .slice(0, excess);
    const drop = new Set(removable.map((record) => record.id));
    data.memories = data.memories.filter(record => !drop.has(record.id)).map(record =>
      drop.has(record.supersedes) ? { ...record, supersedes: null } : record);
  }

  find(data, id) {
    return data.memories.find((record) => record.id === id) || null;
  }

  head(data, record) {
    let current = record;
    const seen = new Set([record.id]);
    while (current.supersededBy) {
      const next = this.find(data, current.supersededBy);
      if (!next || seen.has(next.id)) break;
      seen.add(next.id);
      current = next;
    }
    return current;
  }

  revision(projectId) {
    if (!this.validProject(projectId)) return 0;
    return this.load(projectId).data.revision;
  }

  // 새 기억을 저장합니다. 같은 내용의 활성 기억이 있으면 그것을 돌려줍니다.
  remember(projectId, input = {}) {
    if (!this.validProject(projectId)) return { ok: false, code: "invalid_project" };
    const type = MEMORY_TYPES.includes(input.type) ? input.type : null;
    const text = cleanText(input.text, MAX_TEXT_LENGTH);
    if (!type) return { ok: false, code: "invalid_type" };
    if (!text) return { ok: false, code: "empty_text" };
    const state = this.load(projectId);
    if (!this.writable(state)) return { ok: false, code: "read_only" };
    const folded = foldText(text);
    const duplicate = state.data.memories.find((record) => record.status === "active" && foldText(record.text) === folded);
    if (duplicate) return { ok: true, deduped: true, memory: publicMemory(duplicate) };
    const key = cleanText(input.key, 100);
    const current = key && state.data.memories.find(record => record.status === "active" && record.key === key);
    if (current) return { ok: false, code: "conflict", current: publicMemory(current) };
    const now = this.now();
    const record = {
      id: randomUUID(),
      ...(key ? { key } : {}),
      type,
      text,
      status: "active",
      trust: TRUST_LEVELS.includes(input.trust) ? input.trust : "conversation",
      rev: 1,
      createdAt: now,
      updatedAt: now,
      source: cleanSource(input.source, now),
      supersedes: null,
      supersededBy: null,
      reason: null,
    };
    this.persist(state, [...state.data.memories, record]);
    return { ok: true, memory: publicMemory(record) };
  }

  // 기존 기억을 새 내용으로 대체합니다. 대상이 이미 바뀌었거나
  // 더 나중에 한 말로 저장돼 있으면 덮어쓰지 않고 현재 값을 돌려줍니다.
  correct(projectId, id, input = {}) {
    if (!this.validProject(projectId)) return { ok: false, code: "invalid_project" };
    const state = this.load(projectId);
    const target = typeof id === "string" ? this.find(state.data, id) : null;
    if (!target || target.status === "deleted") return { ok: false, code: "not_found" };
    const current = this.head(state.data, target);
    if (target.status !== "active") {
      return { ok: false, code: "conflict", current: current?.status === "active" ? publicMemory(current) : null };
    }
    if (input.baseRev != null && input.baseRev !== target.rev) {
      return { ok: false, code: "conflict", current: publicMemory(target) };
    }
    const text = cleanText(input.text, MAX_TEXT_LENGTH);
    if (!text) return { ok: false, code: "empty_text" };
    if (input.type != null && !MEMORY_TYPES.includes(input.type)) return { ok: false, code: "invalid_type" };
    if (!this.writable(state)) return { ok: false, code: "read_only" };
    const now = this.now();
    const source = cleanSource(input.source, now);
    if (source.ts < target.source.ts) return { ok: false, code: "stale", current: publicMemory(target) };
    const type = input.type || target.type;
    if (foldText(text) === foldText(target.text) && type === target.type) {
      return { ok: true, unchanged: true, memory: publicMemory(target) };
    }
    const record = {
      id: randomUUID(),
      ...(target.key ? { key: target.key } : {}),
      type,
      text,
      status: "active",
      trust: TRUST_LEVELS.includes(input.trust) ? input.trust : "conversation",
      rev: 1,
      createdAt: now,
      updatedAt: now,
      source,
      supersedes: target.id,
      supersededBy: null,
      reason: cleanText(input.reason, MAX_REASON_LENGTH) || null,
    };
    const previous = { ...target, status: "superseded", supersededBy: record.id, rev: target.rev + 1, updatedAt: now };
    this.persist(state, [...state.data.memories.map(entry => entry.id === target.id ? previous : entry), record]);
    return { ok: true, memory: publicMemory(record), previous: publicMemory(previous) };
  }

  // 기억과 그 이력 전체를 지웁니다. 본문과 출처는 남기지 않습니다.
  forget(projectId, id, input = {}) {
    if (!this.validProject(projectId)) return { ok: false, code: "invalid_project" };
    const state = this.load(projectId);
    const target = typeof id === "string" ? this.find(state.data, id) : null;
    if (!target || target.status === "deleted") return { ok: false, code: "not_found" };
    const current = this.head(state.data, target);
    if (input.baseRev != null && (current.id !== target.id || input.baseRev !== target.rev)) {
      return { ok: false, code: "conflict", current: current.status === "active" ? publicMemory(current) : null };
    }
    if (!this.writable(state)) return { ok: false, code: "read_only" };
    const now = this.now();
    const deleted = new Set(this.chain(state.data, current).map(record => record.id));
    const memories = state.data.memories.map(record => deleted.has(record.id) ? {
      ...record, status: "deleted", key: null, text: "", source: null, reason: null, rev: record.rev + 1, updatedAt: now,
    } : record);
    this.persist(state, memories);
    return { ok: true, deleted: [...deleted] };
  }

  chain(data, headRecord) {
    const records = [];
    const seen = new Set();
    let current = headRecord;
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      records.push(current);
      current = current.supersedes ? this.find(data, current.supersedes) : null;
    }
    return records.reverse();
  }

  get(projectId, id) {
    if (!this.validProject(projectId) || typeof id !== "string") return null;
    const record = this.find(this.load(projectId).data, id);
    return record && record.status !== "deleted" ? publicMemory(record) : null;
  }

  // 오래된 값부터 최신 값 순서의 정정 이력입니다.
  history(projectId, id) {
    if (!this.validProject(projectId) || typeof id !== "string") return [];
    const data = this.load(projectId).data;
    const record = this.find(data, id);
    if (!record || record.status === "deleted") return [];
    return this.chain(data, this.head(data, record)).map(publicMemory);
  }

  list(projectId, { includeHistory = false, type } = {}) {
    if (!this.validProject(projectId)) return [];
    return this.load(projectId).data.memories
      .filter((record) => record.status === "active" || (includeHistory && record.status === "superseded"))
      .filter((record) => !type || record.type === type)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map(publicMemory);
  }

  // 활성 기억만 키워드로 찾습니다. 찾은 근거가 없으면 no_evidence,
  // 일부 검색어만 맞으면 partial과 빠진 검색어를 돌려줍니다.
  search(projectId, query, { limit = DEFAULT_SEARCH_LIMIT, type } = {}) {
    const terms = queryTerms(query);
    const empty = { status: "no_evidence", results: [], uncoveredTerms: terms };
    if (!this.validProject(projectId) || !terms.length) return empty;
    const scored = [];
    for (const record of this.load(projectId).data.memories) {
      if (record.status !== "active" || (type && record.type !== type)) continue;
      const text = foldText(`${record.key || ""} ${record.text}`);
      const matched = terms.filter((term) => text.includes(term));
      if (matched.length) scored.push({ record, matched });
    }
    if (!scored.length) return empty;
    scored.sort((a, b) => b.matched.length - a.matched.length || b.record.updatedAt - a.record.updatedAt);
    const top = scored.slice(0, Math.max(1, limit));
    const covered = new Set(top.flatMap((item) => item.matched));
    const uncoveredTerms = terms.filter((term) => !covered.has(term));
    return {
      status: uncoveredTerms.length ? "partial" : "found",
      results: top.map((item) => ({ ...publicMemory(item.record), matchedTerms: item.matched })),
      uncoveredTerms,
    };
  }

  // 한 턴에 세 에이전트가 똑같이 받을 기억 묶음입니다.
  // 질문과 맞는 기억을 먼저, 남는 자리는 최근 기억으로 채웁니다.
  snapshot(projectId, { query = "", limit = DEFAULT_SNAPSHOT_LIMIT, maxChars = DEFAULT_SNAPSHOT_CHARS } = {}) {
    if (!this.validProject(projectId)) return { projectId, revision: 0, ids: [], memories: [] };
    const data = this.load(projectId).data;
    const picked = [];
    const seen = new Set();
    let chars = 0;
    const add = (record) => {
      if (seen.has(record.id) || picked.length >= limit) return;
      if (chars + record.text.length > maxChars) return;
      seen.add(record.id);
      chars += record.text.length;
      picked.push(record);
    };
    const matches = query ? this.search(projectId, query, { limit }).results : [];
    for (const match of matches) add(this.find(data, match.id));
    const recent = data.memories
      .filter((record) => record.status === "active")
      .sort((a, b) => b.updatedAt - a.updatedAt);
    for (const record of recent) add(record);
    return {
      projectId,
      revision: data.revision,
      ids: picked.map((record) => record.id),
      memories: picked.map(publicMemory),
    };
  }

  // 프로젝트를 지울 때 기억 파일도 함께 지웁니다.
  dropProject(projectId) {
    if (!this.validProject(projectId) || this.isStoreReadOnly()) return false;
    this.projects.delete(projectId);
    fs.rmSync(this.projectPath(projectId), { force: true });
    return true;
  }
}

module.exports = {
  ChatMemoryStore,
  MEMORY_SCHEMA_VERSION,
  MEMORY_TYPES,
  MAX_TEXT_LENGTH,
  queryTerms,
};
