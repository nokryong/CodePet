const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { readJsonlTolerant } = require("./chat-store");
const { repairAppendBoundary } = require("./chat-history");

// 공유 기억 저장소.
// 기억은 범위 키(scope key)별 폴더에 기기마다 따로 쌓는 추가 전용 로그로 저장합니다.
//   memory/<key>/<deviceId>.jsonl
// 각 기기는 자기 로그에만 쓰므로 폴더를 여러 PC가 동기화해도 같은 파일을 두 곳에서
// 고치는 충돌이 생기지 않습니다. 읽을 때는 모든 기기의 로그를 합쳐 현재 상태를 계산합니다.
//
// 범위 키:
//   user           어디서나 쓰는 개인 기억
//   git-<sha>      정규화된 origin이 같은 저장소의 클론과 worktree에서 공유하는 기억
//   local-<id>     git이 아니거나 아직 커밋이 없는 프로젝트. 그 PC에서만 의미가 있습니다.
//
// API는 projectId를 그대로 받고, 내부에서 범위 키로 바꿉니다.

const MEMORY_SCHEMA_VERSION = 2;
const LEGACY_SCHEMA_VERSION = 1;
const MEMORY_TYPES = Object.freeze(["fact", "decision", "error", "procedure", "preference"]);
const TRUST_LEVELS = Object.freeze(["conversation", "external"]);
const USER_SCOPE = "user";
const MAX_TEXT_LENGTH = 300;
const MAX_REASON_LENGTH = 200;
const MAX_SOURCE_FIELD_LENGTH = 200;
const DEFAULT_SEARCH_LIMIT = 8;
const DEFAULT_SNAPSHOT_LIMIT = 12;
const DEFAULT_SNAPSHOT_CHARS = 2400;
const LOCAL_KEY_RETRY_MS = 60_000;
const PROJECT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const SCOPE_KEY = /^(?:user|git-[0-9a-f]{40,64}|local-[A-Za-z0-9][A-Za-z0-9_-]{0,127})$/;
const DEVICE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const STATUS_RANK = Object.freeze({ active: 0, superseded: 1, deleted: 2 });
// 검색어 끝에 붙은 한국어 조사를 떼어 "테스트는"으로도 "테스트"를 찾습니다.
const KOREAN_PARTICLE = /(으로|에서|에게|까지|부터|은|는|이|가|을|를|에|의|도|로|와|과|랑)$/;
const QUERY_FILLERS = new Set(["어떻게", "뭐", "뭐야", "뭐였지", "뭐였더라", "해", "해요", "하죠"]);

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
    if (!term || QUERY_FILLERS.has(term)) continue;
    const stem = term.length > 2 ? term.replace(KOREAN_PARTICLE, "") : term;
    if (stem.length >= 2 || /\p{Script=Hangul}|\p{N}/u.test(stem)) terms.add(stem);
  }
  return [...terms];
}

// 공백, 따옴표, 끝맺음 부호, 대소문자만 다른 기억을 같은 기억으로 봅니다.
// "3.0"과 "30"처럼 뜻이 바뀌는 문장 안쪽 부호는 그대로 둡니다.
function normalizeForMatch(value) {
  return String(value || "").normalize("NFKC").toLowerCase()
    .replace(/["'`‘’“”]/gu, "")
    .replace(/[\s.!?。！？…~]+$/u, "")
    .replace(/\s+/gu, "");
}

// 지운 기억의 흔적에는 본문 대신 짧은 지문만 남깁니다.
function fingerprint(value) {
  const normalized = normalizeForMatch(value);
  return normalized ? createHash("sha256").update(normalized, "utf8").digest("hex").slice(0, 24) : null;
}

const isManual = record => record?.origin === "manual";
// 사용자가 직접 고쳤거나 사용자 발언을 근거로 남긴 기억은 에이전트 추론보다 앞섭니다.
const isUserBacked = record => isManual(record) || record?.source?.author === "user";

function publicMemory(record) {
  return {
    id: record.id,
    ...(isManual(record) ? { origin: "manual" } : {}),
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

function redacted(record, deletedAt = record.deletedAt ?? record.updatedAt) {
  return {
    ...record, status: "deleted", key: null, text: "", source: null, reason: null,
    keyHash: record.key ? fingerprint(record.key) : record.keyHash ?? null,
    textHash: record.text ? fingerprint(record.text) : record.textHash ?? null,
    deletedAt,
  };
}

function sourceTs(record) {
  return Number.isFinite(record?.source?.ts) ? record.source.ts : record?.createdAt || 0;
}

// 같은 기록의 여러 버전 중 하나를 고릅니다. 상태는 active → superseded → deleted
// 방향으로만 진행하므로, 더 진행된 상태가 늘 이깁니다. 같은 상태면 나중에 고친 쪽입니다.
function newerVersion(a, b) {
  const rank = STATUS_RANK[b.status] - STATUS_RANK[a.status];
  if (rank) return rank > 0 ? b : a;
  if (b.rev !== a.rev) return b.rev > a.rev ? b : a;
  if (b.updatedAt !== a.updatedAt) return b.updatedAt > a.updatedAt ? b : a;
  return a;
}

function validRecord(record) {
  return record && typeof record === "object" && typeof record.id === "string" && record.id &&
    Object.hasOwn(STATUS_RANK, record.status) && Number.isFinite(record.rev) &&
    (record.status === "deleted" || (MEMORY_TYPES.includes(record.type) && typeof record.text === "string"));
}

// 모든 기기의 기록 버전을 합쳐 결정적인 현재 상태를 만듭니다.
// 어느 기기에서 계산해도 같은 입력이면 같은 결과가 나옵니다.
function materialize(events) {
  const byId = new Map();
  for (const event of events) {
    const record = event.record;
    const known = byId.get(record.id);
    byId.set(record.id, known ? newerVersion(known, record) : record);
  }
  const records = new Map([...byId].map(([id, record]) => [id, { ...record }]));

  // 지운 기억과 같은 key나 같은 문장을, 지우기 전에 한 말로 다른 기기가 다시 저장했으면 지운 결정이 이깁니다.
  // 지운 뒤에 사용자가 다시 말했거나 직접 고친 기억은 살립니다.
  const tombstones = new Map();
  for (const record of records.values()) {
    if (record.status !== "deleted") continue;
    const at = record.deletedAt ?? record.updatedAt;
    for (const hash of [record.keyHash && `k:${record.keyHash}`, record.textHash && `t:${record.textHash}`]) {
      if (hash) tombstones.set(hash, Math.max(tombstones.get(hash) ?? -Infinity, at));
    }
  }
  if (tombstones.size) {
    for (const record of records.values()) {
      if (record.status === "deleted" || isManual(record)) continue;
      const deletedAt = Math.max(
        tombstones.get(record.key ? `k:${fingerprint(record.key)}` : "") ?? -Infinity,
        tombstones.get(`t:${fingerprint(record.text)}`) ?? -Infinity,
      );
      if (sourceTs(record) <= deletedAt) records.set(record.id, redacted(record, deletedAt));
    }
  }

  // 지운 기억을 이어서 고친 기록은 함께 지웁니다. 다른 기기가 지운 사실을 모른 채 고쳤더라도
  // 지운 결정이 이깁니다.
  let changed = true;
  while (changed) {
    changed = false;
    for (const record of records.values()) {
      if (record.status === "deleted") continue;
      const parent = record.supersedes && records.get(record.supersedes);
      if (parent?.status === "deleted") {
        records.set(record.id, redacted(record, parent.deletedAt ?? parent.updatedAt));
        changed = true;
      }
    }
  }

  // 두 기기가 같은 기억을 동시에 고쳤거나 같은 key로 따로 기억했으면 활성 기억이 여럿이 됩니다.
  // 사용자가 직접 고치거나 말한 값이 에이전트 추론보다 앞서고, 그 안에서는 더 나중에 한 말이
  // 현재 값이 됩니다. 나머지는 그 값의 이력이 됩니다.
  const groups = new Map();
  for (const record of records.values()) {
    if (record.status !== "active") continue;
    const parent = record.supersedes && records.get(record.supersedes);
    const group = record.key ? `key:${record.key}` : parent ? `parent:${parent.id}` : null;
    if (!group) continue;
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(record);
  }
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    members.sort((a, b) => Number(isUserBacked(b)) - Number(isUserBacked(a))
      || sourceTs(b) - sourceTs(a) || b.createdAt - a.createdAt || (a.id < b.id ? -1 : 1));
    const [winner, ...losers] = members;
    for (const loser of losers) records.set(loser.id, { ...loser, status: "superseded", supersededBy: winner.id });
  }

  // 같은 문장을 두 기기가 따로 기억했으면 하나만 남깁니다. 사용자가 직접 고친 쪽을 먼저,
  // 그다음 먼저 기억한 쪽을 남깁니다.
  const byText = new Map();
  for (const record of [...records.values()].sort((a, b) => Number(isManual(b)) - Number(isManual(a))
    || a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1))) {
    if (record.status !== "active") continue;
    const folded = normalizeForMatch(record.text);
    const first = byText.get(folded);
    if (first) records.set(record.id, { ...record, status: "superseded", supersededBy: first.id });
    else byText.set(folded, record);
  }

  // 대체된 기억의 supersededBy가 다른 기기의 판정과 엇갈리면 실제 후속 기록을 가리키게 맞춥니다.
  for (const record of records.values()) {
    if (record.status !== "superseded") continue;
    const next = record.supersededBy && records.get(record.supersededBy);
    if (next && next.status !== "deleted") continue;
    const follower = [...records.values()].find(candidate => candidate.supersedes === record.id && candidate.status !== "deleted");
    if (follower) records.set(record.id, { ...record, supersededBy: follower.id });
  }

  return [...records.values()].sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
}

function canonicalGitOrigin(value) {
  if (typeof value !== "string" || !value || path.win32.isAbsolute(value) || value.includes("\\")) return null;
  const ssh = !value.includes("://") && value.match(/^(?:[^/@:\s]+@)?([^/:\s]+):([^\s]+)$/u);
  let origin;
  try { origin = new URL(ssh ? `ssh://${ssh[1]}/${ssh[2].replace(/^\/+/, "")}` : value); } catch { return null; }
  if (!["https:", "http:", "ssh:", "git:"].includes(origin.protocol) || !origin.hostname || origin.search || origin.hash) return null;
  let repo = origin.pathname.replace(/^\/+|\/+$/gu, "").replace(/\.git$/iu, "");
  if (!repo || !repo.includes("/")) return null;
  if (origin.hostname === "github.com") repo = repo.toLowerCase();
  return `${origin.host.toLowerCase()}/${repo}`;
}

function gitRepositoryKey(workspace) {
  if (typeof workspace !== "string" || !workspace) return null;
  try {
    const options = {
      cwd: workspace, encoding: "utf8", timeout: 3000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"],
    };
    const origin = canonicalGitOrigin(execFileSync("git", ["config", "--local", "--get", "remote.origin.url"], options).trim());
    if (!origin) return null;
    execFileSync("git", ["rev-parse", "--verify", "HEAD"], options);
    return createHash("sha256").update(origin).digest("hex");
  } catch {
    return null;
  }
}

class ChatMemoryStore {
  constructor({ root, now = Date.now, readOnly = () => false, resolveWorkspace = () => null, rootCommit = gitRepositoryKey, deviceId } = {}) {
    if (typeof root !== "string" || !root) throw new Error("ChatMemoryStore requires a root directory");
    this.root = root;
    this.now = now;
    this.isStoreReadOnly = readOnly;
    this.resolveWorkspace = resolveWorkspace;
    this.rootCommit = rootCommit;
    this.fixedDeviceId = deviceId && DEVICE_ID.test(deviceId) ? deviceId : null;
    this.scopes = new Map();
    this.keyCache = new Map();
  }

  static forChatStore(store) {
    return new ChatMemoryStore({
      root: store.root,
      now: () => store.now(),
      readOnly: () => Boolean(store.readOnly),
      resolveWorkspace: (projectId) => store.projectsById?.get(projectId)?.path || null,
    });
  }

  memoryRoot() {
    return path.join(this.root, "memory");
  }

  scopeDir(key) {
    return path.join(this.memoryRoot(), key);
  }

  deviceId() {
    if (this.fixedDeviceId) return this.fixedDeviceId;
    const file = path.join(this.memoryRoot(), "device-id");
    let id = null;
    try { id = fs.readFileSync(file, "utf8").trim(); } catch {}
    if (!id || !DEVICE_ID.test(id)) {
      id = randomUUID();
      if (!this.isStoreReadOnly()) {
        fs.mkdirSync(this.memoryRoot(), { recursive: true });
        fs.writeFileSync(file, id, "utf8");
      }
    }
    this.fixedDeviceId = id;
    return id;
  }

  validProject(projectId) {
    return typeof projectId === "string" && PROJECT_ID.test(projectId);
  }

  // 다른 PC의 클론은 공유하고, 같은 커밋에서 갈라진 별도 origin은 구분합니다.
  scopeKey(projectId) {
    if (projectId === USER_SCOPE) return USER_SCOPE;
    if (!this.validProject(projectId)) return null;
    const workspace = this.resolveWorkspace(projectId);
    const cached = this.keyCache.get(projectId);
    if (cached?.workspace === workspace && this.now() - cached.at < LOCAL_KEY_RETRY_MS) return cached.key;
    const root = this.rootCommit(workspace);
    const key = root ? `git-${root}` : `local-${projectId}`;
    this.keyCache.set(projectId, { key, at: this.now(), workspace });
    if (cached && cached.key !== key) this.scopes.delete(cached.key);
    return key;
  }

  logPath(key, device = this.deviceId()) {
    return path.join(this.scopeDir(key), `${device}.jsonl`);
  }

  readEvents(key) {
    const events = [];
    let newer = false;
    let names = [];
    try { names = fs.readdirSync(this.scopeDir(key)); } catch (error) { if (error.code !== "ENOENT") throw error; }
    for (const name of names.sort()) {
      if (!name.endsWith(".jsonl")) continue;
      const device = name.slice(0, -".jsonl".length);
      if (!DEVICE_ID.test(device)) continue;
      for (const event of readJsonlTolerant(path.join(this.scopeDir(key), name))) {
        if (!event || typeof event !== "object") continue;
        if (Number(event.v) > MEMORY_SCHEMA_VERSION) { newer = true; continue; }
        if (!validRecord(event.record)) continue;
        events.push({ ...event, device });
      }
    }
    return { events, newer };
  }

  // 예전 형식(memory/<projectId>.json)과 커밋 전 local 범위 기억을 새 범위로 옮깁니다.
  importLegacy(key, projectId, state) {
    if (!projectId || projectId === USER_SCOPE || !this.writable(state)) return;
    const imported = [];
    const legacyFile = path.join(this.memoryRoot(), `${projectId}.json`);
    let legacy = null;
    try { legacy = JSON.parse(fs.readFileSync(legacyFile, "utf8")); } catch (error) {
      if (error.code !== "ENOENT" && fs.existsSync(legacyFile)) fs.renameSync(legacyFile, `${legacyFile}.corrupt-${this.now()}`);
    }
    if (legacy && Number(legacy.schemaVersion) <= LEGACY_SCHEMA_VERSION && Array.isArray(legacy.memories)) {
      imported.push(...legacy.memories.filter(record => validRecord(record) && record.status !== "deleted"));
    }
    const localKey = `local-${projectId}`;
    const localEvents = key !== localKey ? this.readEvents(localKey) : { events: [] };
    imported.push(...localEvents.events.map(event => event.record).filter(record => record.status !== "deleted"));
    if (imported.length) this.append(key, state, imported);
    if (legacy) fs.renameSync(legacyFile, `${legacyFile}.migrated-${this.now()}`);
    if (localEvents.events.length) fs.renameSync(this.scopeDir(localKey), `${this.scopeDir(localKey)}.migrated-${this.now()}`);
  }

  load(projectId) {
    const key = this.scopeKey(projectId);
    if (!key) return null;
    const cached = this.scopes.get(key);
    if (cached) return cached;
    const { events, newer } = this.readEvents(key);
    const state = { key, projectId, events, readOnly: newer, data: null };
    state.data = { revision: events.length, memories: materialize(events) };
    this.scopes.set(key, state);
    this.importLegacy(key, projectId, state);
    this.redactOwnLog(state);
    return state;
  }

  // 동기화로 다른 기기의 로그가 바뀌었을 때 다시 읽게 합니다.
  reload(projectId) {
    if (projectId == null) { this.scopes.clear(); this.keyCache.clear(); return; }
    const key = this.scopeKey(projectId);
    if (key) this.scopes.delete(key);
  }

  writable(state) {
    return Boolean(state) && !state.readOnly && !this.isStoreReadOnly();
  }

  canWrite(projectId) {
    return this.writable(this.load(projectId));
  }

  append(key, state, records) {
    if (!records.length) return;
    const device = this.deviceId();
    const file = this.logPath(key, device);
    fs.mkdirSync(this.scopeDir(key), { recursive: true });
    repairAppendBoundary(file);
    const at = this.now();
    const events = records.map(record => ({ v: MEMORY_SCHEMA_VERSION, at, record }));
    fs.appendFileSync(file, events.map(event => `${JSON.stringify(event)}\n`).join(""), "utf8");
    state.events.push(...events.map(event => ({ ...event, device })));
    state.data = { revision: state.events.length, memories: materialize(state.events) };
  }

  // 바뀐 기록만 내 로그에 덧붙입니다.
  persist(state, memories) {
    const before = new Map(state.data.memories.map(record => [record.id, record]));
    const changed = memories.filter(record => before.get(record.id) !== record);
    this.append(state.key, state, changed);
    this.redactOwnLog(state);
  }

  // 지운 기억의 본문이 내 로그에 남아 있으면 지웁니다. 다른 기기의 로그는
  // 그 기기가 같은 판정을 내릴 때 스스로 지웁니다.
  redactOwnLog(state) {
    if (!this.writable(state)) return;
    const deleted = new Set(state.data.memories.filter(record => record.status === "deleted").map(record => record.id));
    if (!deleted.size) return;
    const device = this.deviceId();
    const own = state.events.filter(event => event.device === device);
    if (!own.some(event => deleted.has(event.record.id) && event.record.text)) return;
    const rewritten = own.map(event => deleted.has(event.record.id) && event.record.text
      ? { v: event.v, at: event.at, record: redacted(event.record) } : { v: event.v, at: event.at, record: event.record });
    const file = this.logPath(state.key, device);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, rewritten.map(event => `${JSON.stringify(event)}\n`).join(""), "utf8");
    fs.renameSync(tmp, file);
    const others = state.events.filter(event => event.device !== device);
    state.events = [...others, ...rewritten.map(event => ({ ...event, device }))];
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
    return this.load(projectId)?.data.revision || 0;
  }

  latestDeletionAt(projectId, input) {
    return this.deletedSince(this.load(projectId)?.data, input, { includeLegacy: true });
  }

  // 같은 key나 같은 문장의 기억이 마지막으로 지워진 시각입니다. 없으면 -Infinity.
  deletedSince(data, { key, text }, { includeLegacy = false } = {}) {
    const keyHash = key ? fingerprint(key) : null;
    const textHash = fingerprint(text);
    return (data?.memories || []).reduce((latest, record) => {
      if (record.status !== "deleted") return latest;
      const matches = (keyHash && record.keyHash === keyHash) || (textHash && record.textHash === textHash);
      // Old logs lack fingerprints. Avoid restoring their deleted content from past evidence.
      const legacy = includeLegacy && !record.keyHash && !record.textHash;
      return matches || legacy ? Math.max(latest, record.deletedAt ?? record.updatedAt) : latest;
    }, -Infinity);
  }

  // 새 기억을 저장합니다. 같은 내용의 활성 기억이 있으면 그것을 돌려줍니다.
  remember(projectId, input = {}) {
    const state = this.load(projectId);
    if (!state) return { ok: false, code: "invalid_project" };
    const type = MEMORY_TYPES.includes(input.type) ? input.type : null;
    const text = cleanText(input.text, MAX_TEXT_LENGTH);
    if (!type) return { ok: false, code: "invalid_type" };
    if (!text) return { ok: false, code: "empty_text" };
    if (!this.writable(state)) return { ok: false, code: "read_only" };
    const folded = normalizeForMatch(text);
    const duplicate = state.data.memories.find((record) => record.status === "active" && normalizeForMatch(record.text) === folded);
    if (duplicate) return { ok: true, deduped: true, memory: publicMemory(duplicate) };
    const key = cleanText(input.key, 100);
    const manual = input.origin === "manual";
    const now = this.now();
    const source = cleanSource(input.source, now);
    // 지우기 전에 한 말로 같은 기억을 다시 만들면 지운 결정을 되돌리게 되므로 막습니다.
    if (!manual && this.deletedSince(state.data, { key, text }) >= source.ts) return { ok: false, code: "deleted" };
    const current = key && state.data.memories.find(record => record.status === "active" && record.key === key);
    if (current) return { ok: false, code: "conflict", current: publicMemory(current) };
    const record = {
      id: randomUUID(),
      ...(key ? { key } : {}),
      ...(manual ? { origin: "manual" } : {}),
      type,
      text,
      status: "active",
      trust: TRUST_LEVELS.includes(input.trust) ? input.trust : "conversation",
      rev: 1,
      createdAt: now,
      updatedAt: now,
      source,
      supersedes: null,
      supersededBy: null,
      reason: null,
    };
    this.persist(state, [...state.data.memories, record]);
    return { ok: true, memory: publicMemory(this.find(state.data, record.id)) };
  }

  // 기존 기억을 새 내용으로 대체합니다. 대상이 이미 바뀌었거나
  // 더 나중에 한 말로 저장돼 있으면 덮어쓰지 않고 현재 값을 돌려줍니다.
  correct(projectId, id, input = {}) {
    const state = this.load(projectId);
    if (!state) return { ok: false, code: "invalid_project" };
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
    if (source.ts < sourceTs(target)) return { ok: false, code: "stale", current: publicMemory(target) };
    const type = input.type || target.type;
    if (foldText(text) === foldText(target.text) && type === target.type) {
      return { ok: true, unchanged: true, memory: publicMemory(target) };
    }
    const record = {
      id: randomUUID(),
      ...(target.key ? { key: target.key } : {}),
      ...(input.origin === "manual" ? { origin: "manual" } : {}),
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
    return { ok: true, memory: publicMemory(this.find(state.data, record.id)), previous: publicMemory(this.find(state.data, target.id)) };
  }

  // 기억과 그 이력 전체를 지웁니다. 본문과 출처는 남기지 않습니다.
  forget(projectId, id, input = {}) {
    const state = this.load(projectId);
    if (!state) return { ok: false, code: "invalid_project" };
    const target = typeof id === "string" ? this.find(state.data, id) : null;
    if (!target || target.status === "deleted") return { ok: false, code: "not_found" };
    const current = this.head(state.data, target);
    if (input.baseRev != null && (current.id !== target.id || input.baseRev !== target.rev)) {
      return { ok: false, code: "conflict", current: current.status === "active" ? publicMemory(current) : null };
    }
    if (!this.writable(state)) return { ok: false, code: "read_only" };
    const now = this.now();
    const deleted = new Set(this.chain(state.data, current).map(record => record.id));
    // 같은 기억의 다른 기기 갈래(동시 정정으로 이력이 된 값)도 함께 지웁니다.
    for (const record of state.data.memories) {
      if (record.supersededBy && deleted.has(record.supersededBy)) deleted.add(record.id);
    }
    const memories = state.data.memories.map(record => deleted.has(record.id)
      ? { ...redacted(record, now), rev: record.rev + 1, updatedAt: now } : record);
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
    const state = this.load(projectId);
    if (!state || typeof id !== "string") return null;
    const record = this.find(state.data, id);
    return record && record.status !== "deleted" ? publicMemory(record) : null;
  }

  // 오래된 값부터 최신 값 순서의 정정 이력입니다.
  history(projectId, id) {
    const state = this.load(projectId);
    if (!state || typeof id !== "string") return [];
    const record = this.find(state.data, id);
    if (!record || record.status === "deleted") return [];
    return this.chain(state.data, this.head(state.data, record)).map(publicMemory);
  }

  list(projectId, { includeHistory = false, type } = {}) {
    const state = this.load(projectId);
    if (!state) return [];
    return state.data.memories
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
    const state = terms.length ? this.load(projectId) : null;
    if (!state) return empty;
    const scored = [];
    for (const record of state.data.memories) {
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
    const state = this.load(projectId);
    if (!state) return { projectId, revision: 0, ids: [], memories: [] };
    const data = state.data;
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
      scopeKey: state.key,
      revision: data.revision,
      ids: picked.map((record) => record.id),
      memories: picked.map(publicMemory),
    };
  }

  // 동기화할 수 있는 범위 키 목록입니다. local 범위는 그 PC에서만 의미가 있어 빠집니다.
  syncableScopes() {
    let names = [];
    try { names = fs.readdirSync(this.memoryRoot(), { withFileTypes: true }); } catch {}
    return names.filter(entry => entry.isDirectory() && SCOPE_KEY.test(entry.name) && !entry.name.startsWith("local-"))
      .map(entry => entry.name).sort();
  }

  // 프로젝트를 지울 때 이 PC에만 있는 기억을 지웁니다.
  // git 저장소 기억은 다른 PC와 공유하는 기억이라 남겨 둡니다.
  dropProject(projectId) {
    const key = this.scopeKey(projectId);
    if (!key || !key.startsWith("local-") || this.isStoreReadOnly()) return false;
    this.scopes.delete(key);
    this.keyCache.delete(projectId);
    fs.rmSync(this.scopeDir(key), { recursive: true, force: true });
    return true;
  }
}

module.exports = {
  ChatMemoryStore,
  MEMORY_SCHEMA_VERSION,
  MEMORY_TYPES,
  MAX_TEXT_LENGTH,
  USER_SCOPE,
  canonicalGitOrigin,
  materialize,
  queryTerms,
};
