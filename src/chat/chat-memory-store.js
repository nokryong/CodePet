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
const TRUST_LEVELS = Object.freeze(["conversation", "external", "inferred"]);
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
const QUERY_FILLERS = new Set(["어떻게", "뭐", "뭐야", "뭐였지", "뭐였더라", "해", "해요", "하죠",
  "그거", "그건", "그걸", "그때", "아까", "방금", "이어서", "계속", "하자", "해줘", "쓰는", "거"]);
const FOLLOW_UP = /(?:^|\s)(?:그거|그건|그걸|그때|아까|방금|이어서|계속)/u;
const QUERY_ALIASES = new Map([["컴", "pc"], ["컴퓨터", "pc"], ["폰", "모바일"], ["휴대폰", "모바일"]]);

function cleanText(value, max) {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().slice(0, max);
}

function foldText(value) {
  return cleanText(value, Number.MAX_SAFE_INTEGER).normalize("NFKC").toLowerCase();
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
    if (QUERY_FILLERS.has(stem)) continue;
    if (stem.length >= 2 || /\p{Script=Hangul}|\p{N}/u.test(stem)) terms.add(QUERY_ALIASES.get(stem) || stem);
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
    trust: TRUST_LEVELS.includes(record.trust) ? record.trust : "conversation",
    pinned: record.pinned === true,
    rev: record.rev,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    source: record.source ? { ...record.source } : null,
    supersedes: record.supersedes,
    supersededBy: record.supersededBy,
    reason: record.reason,
  };
}

function memoryFingerprint(kind, value) {
  return createHash("sha256").update(`${kind}:${foldText(value)}`).digest("hex");
}

function memoryFingerprints({ key, text }) {
  return [["key", key], ["text", text]].filter(([, value]) => value).map(([kind, value]) => memoryFingerprint(kind, value));
}

function redacted(record, deletion) {
  return { ...record, status: "deleted", key: null, text: "", source: null, reason: null, pinned: false,
    forgottenAt: deletion.forgottenAt ?? deletion.updatedAt,
    fingerprints: deletion.fingerprints ?? memoryFingerprints(record) };
}

function deletionIndex(records) {
  const byFingerprint = new Map();
  for (const record of records) {
    if (record.status !== "deleted" || !Array.isArray(record.fingerprints)) continue;
    for (const fingerprint of record.fingerprints) {
      const previous = byFingerprint.get(fingerprint);
      if (!previous || previous.forgottenAt < record.forgottenAt) byFingerprint.set(fingerprint, record);
    }
  }
  return byFingerprint;
}

function replayedDeletion(index, record) {
  if (!index.size) return undefined;
  const key = record.key ? index.get(memoryFingerprint("key", record.key)) : null;
  const text = record.text ? index.get(memoryFingerprint("text", record.text)) : null;
  if (text && (record.source?.author !== "user" || sourceTs(record) <= text.forgottenAt)) return text;
  return key && sourceTs(record) <= key.forgottenAt ? key : undefined;
}

function parentIds(record) {
  return Array.isArray(record.mergedFrom) ? record.mergedFrom : record.supersedes ? [record.supersedes] : [];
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

function supersedeConcurrent(records, groupFor) {
  const groups = new Map();
  for (const record of records.values()) {
    if (record.status !== "active") continue;
    const group = groupFor(record);
    if (!group) continue;
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(record);
  }
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    members.sort((a, b) => sourceTs(b) - sourceTs(a) || b.createdAt - a.createdAt || (a.id < b.id ? -1 : 1));
    const [winner, ...losers] = members;
    for (const loser of losers) records.set(loser.id, { ...loser, status: "superseded", supersededBy: winner.id });
  }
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

  // 삭제 전에 나온 같은 기억과 그 기억을 바탕으로 한 정정·병합은 함께 지웁니다.
  const deletions = deletionIndex(records.values());
  let changed = true;
  while (changed) {
    changed = false;
    for (const record of records.values()) {
      if (record.status === "deleted") continue;
      const deletion = parentIds(record).map(id => records.get(id)).find(parent => parent?.status === "deleted") ||
        replayedDeletion(deletions, record);
      if (deletion) {
        records.set(record.id, redacted(record, { forgottenAt: deletion.forgottenAt ?? deletion.updatedAt }));
        changed = true;
      }
    }
  }

  // 병합은 새 기록 한 줄로 저장하고 원본의 상태는 그 기록에서 계산합니다.
  for (const merged of records.values()) {
    if (merged.status === "deleted" || !Array.isArray(merged.mergedFrom)) continue;
    for (const id of merged.mergedFrom) {
      const parent = records.get(id);
      if (parent?.status === "active" && parent.id !== merged.id) {
        records.set(id, { ...parent, status: "superseded", supersededBy: merged.id });
      }
    }
  }

  // 두 기기가 같은 기억을 동시에 고쳤거나 같은 key로 따로 기억했으면 활성 기억이 여럿이 됩니다.
  // 더 나중에 한 말이 현재 값이 되고, 나머지는 그 값의 이력이 됩니다.
  supersedeConcurrent(records, record => Array.isArray(record.mergedFrom) ? JSON.stringify([...record.mergedFrom].sort()) : null);
  supersedeConcurrent(records, record => {
    const parent = record.supersedes && records.get(record.supersedes);
    return record.key ? `key:${foldText(record.key)}` : parent ? `parent:${parent.id}` : null;
  });

  // 같은 문장을 두 기기가 따로 기억했으면 먼저 기억한 쪽 하나만 남깁니다.
  const byText = new Map();
  for (const record of [...records.values()].sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1))) {
    if (record.status !== "active") continue;
    const folded = foldText(record.text);
    const first = byText.get(folded);
    if (first) records.set(record.id, { ...record, status: "superseded", supersededBy: first.id });
    else byText.set(folded, record);
  }

  // 대체된 기억의 supersededBy가 다른 기기의 판정과 엇갈리면 실제 후속 기록을 가리키게 맞춥니다.
  for (const record of records.values()) {
    if (record.status !== "superseded") continue;
    const next = record.supersededBy && records.get(record.supersededBy);
    if (next && next.status !== "deleted") continue;
    const follower = [...records.values()].find(candidate => candidate.status !== "deleted" && parentIds(candidate).includes(record.id));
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
    imported.push(...localEvents.events.map(event => event.record));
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
    const deleted = new Map(state.data.memories.filter(record => record.status === "deleted").map(record => [record.id, record]));
    if (!deleted.size) return;
    const device = this.deviceId();
    const own = state.events.filter(event => event.device === device);
    if (!own.some(event => deleted.has(event.record.id) && event.record.text)) return;
    const rewritten = own.map(({ v, at, record }) => ({ v, at, record: deleted.has(record.id)
      ? redacted(record, deleted.get(record.id)) : record }));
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

  // 새 기억을 저장합니다. 같은 내용의 활성 기억이 있으면 그것을 돌려줍니다.
  remember(projectId, input = {}) {
    const state = this.load(projectId);
    if (!state) return { ok: false, code: "invalid_project" };
    const type = MEMORY_TYPES.includes(input.type) ? input.type : null;
    const text = cleanText(input.text, MAX_TEXT_LENGTH);
    if (!type) return { ok: false, code: "invalid_type" };
    if (!text) return { ok: false, code: "empty_text" };
    if (!this.writable(state)) return { ok: false, code: "read_only" };
    const now = this.now();
    const key = cleanText(input.key, 100);
    const source = cleanSource(input.source, now);
    if (replayedDeletion(deletionIndex(state.data.memories), { key, text, source })) return { ok: false, code: "forgotten" };
    const folded = foldText(text);
    const duplicate = state.data.memories.find((record) => record.status === "active" && foldText(record.text) === folded);
    if (duplicate) return { ok: true, deduped: true, memory: publicMemory(duplicate) };
    const current = key && state.data.memories.find(record => record.status === "active" && foldText(record.key) === foldText(key));
    if (current) return { ok: false, code: "conflict", current: publicMemory(current) };
    const record = {
      id: randomUUID(),
      ...(key ? { key } : {}),
      type,
      text,
      status: "active",
      trust: TRUST_LEVELS.includes(input.trust) ? input.trust : "conversation",
      pinned: input.pinned === true,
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
    const trust = TRUST_LEVELS.includes(input.trust) ? input.trust : "conversation";
    if (foldText(text) === foldText(target.text) && type === target.type && trust === target.trust) {
      return { ok: true, unchanged: true, memory: publicMemory(target) };
    }
    if (replayedDeletion(deletionIndex(state.data.memories), { key: target.key, text, source })) {
      return { ok: false, code: "forgotten" };
    }
    const record = {
      id: randomUUID(),
      ...(target.key ? { key: target.key } : {}),
      type,
      text,
      status: "active",
      trust,
      pinned: target.pinned === true,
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

  setPinned(projectId, id, pinned, { baseRev } = {}) {
    const state = this.load(projectId);
    if (!state) return { ok: false, code: "invalid_project" };
    if (typeof pinned !== "boolean") return { ok: false, code: "invalid_pinned" };
    const target = typeof id === "string" ? this.find(state.data, id) : null;
    if (!target || target.status === "deleted") return { ok: false, code: "not_found" };
    const current = this.head(state.data, target);
    if (target.status !== "active" || (baseRev != null && baseRev !== target.rev)) {
      return { ok: false, code: "conflict", current: current.status === "active" ? publicMemory(current) : null };
    }
    if (!this.writable(state)) return { ok: false, code: "read_only" };
    if (pinned === (target.pinned === true)) return { ok: true, unchanged: true, memory: publicMemory(target) };
    const record = { ...target, pinned, rev: target.rev + 1, updatedAt: this.now() };
    this.append(state.key, state, [record]);
    return { ok: true, memory: publicMemory(record) };
  }

  merge(projectId, ids, input = {}) {
    const state = this.load(projectId);
    if (!state) return { ok: false, code: "invalid_project" };
    if (!Array.isArray(ids) || ids.length < 2 || new Set(ids).size !== ids.length || ids.some(id => typeof id !== "string")) {
      return { ok: false, code: "invalid_ids" };
    }
    if (!this.writable(state)) return { ok: false, code: "read_only" };
    const targets = ids.map(id => this.find(state.data, id));
    for (const target of targets) {
      if (!target || target.status === "deleted") return { ok: false, code: "not_found" };
      const expected = input.baseRevs?.[target.id];
      if (target.status !== "active" || (expected != null && expected !== target.rev)) {
        const current = this.head(state.data, target);
        return { ok: false, code: "conflict", current: current.status === "active" ? publicMemory(current) : null };
      }
    }
    const first = targets[0];
    const type = input.type ?? first.type;
    const text = cleanText(input.text, MAX_TEXT_LENGTH);
    if (!MEMORY_TYPES.includes(type)) return { ok: false, code: "invalid_type" };
    if (!text) return { ok: false, code: "empty_text" };
    const key = cleanText(input.key ?? first.key, 100);
    const idSet = new Set(ids);
    const folded = foldText(text);
    const conflict = state.data.memories.find(record => record.status === "active" && !idSet.has(record.id) &&
      ((key && foldText(record.key) === foldText(key)) || foldText(record.text) === folded));
    if (conflict) return { ok: false, code: "conflict", current: publicMemory(conflict) };
    const latest = targets.reduce((a, b) => sourceTs(a) >= sourceTs(b) ? a : b);
    const now = this.now();
    const source = cleanSource(input.source ?? latest.source, sourceTs(latest));
    if (source.ts < sourceTs(latest)) return { ok: false, code: "stale", current: publicMemory(latest) };
    if (replayedDeletion(deletionIndex(state.data.memories), { key, text, source })) return { ok: false, code: "forgotten" };
    const record = {
      id: randomUUID(),
      ...(key ? { key } : {}),
      type,
      text,
      status: "active",
      trust: TRUST_LEVELS.includes(input.trust) ? input.trust : first.trust,
      pinned: typeof input.pinned === "boolean" ? input.pinned : targets.some(target => target.pinned === true),
      rev: 1,
      createdAt: now,
      updatedAt: now,
      source,
      supersedes: null,
      supersededBy: null,
      mergedFrom: [...ids],
      reason: cleanText(input.reason, MAX_REASON_LENGTH) || null,
    };
    this.append(state.key, state, [record]);
    return { ok: true, memory: publicMemory(this.find(state.data, record.id)), mergedIds: [...ids] };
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
    const pending = this.chain(state.data, current);
    const deleted = new Set();
    const supersededBy = new Map();
    for (const record of state.data.memories) {
      if (!record.supersededBy) continue;
      if (!supersededBy.has(record.supersededBy)) supersededBy.set(record.supersededBy, []);
      supersededBy.get(record.supersededBy).push(record);
    }
    for (const record of pending) {
      if (!record || deleted.has(record.id) || record.status === "deleted") continue;
      deleted.add(record.id);
      pending.push(...parentIds(record).map(parent => this.find(state.data, parent)), ...(supersededBy.get(record.id) || []));
    }
    const ids = [...deleted];
    const changed = ids.map(id => this.find(state.data, id)).map(record =>
      ({ ...redacted(record, { forgottenAt: now }), rev: record.rev + 1, updatedAt: now }));
    this.append(state.key, state, changed);
    this.redactOwnLog(state);
    return { ok: true, deleted: ids };
  }

  chain(data, headRecord) {
    const records = [];
    const seen = new Set();
    const pending = [headRecord];
    while (pending.length) {
      const record = pending.pop();
      if (!record || seen.has(record.id)) continue;
      seen.add(record.id);
      records.push(record);
      pending.push(...parentIds(record).map(id => this.find(data, id)));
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
  search(projectId, query, { limit = DEFAULT_SEARCH_LIMIT, type, context = [], excludeKeys = [] } = {}) {
    const direct = queryTerms(query);
    const recent = queryTerms(context.join(" "));
    const terms = direct.length ? direct : recent;
    const empty = { status: "no_evidence", results: [], uncoveredTerms: terms };
    const state = terms.length && limit > 0 ? this.load(projectId) : null;
    if (!state) return empty;
    const excluded = new Set(excludeKeys.map(foldText));
    const scored = [];
    for (const record of state.data.memories) {
      if (record.status !== "active" || (type && record.type !== type) || excluded.has(foldText(record.key))) continue;
      const text = foldText(`${record.key || ""} ${record.text}`);
      const words = new Set(queryTerms(text));
      const matches = term => words.has(term) || (term.length >= 3 && text.includes(term));
      const matched = terms.filter(matches);
      const contextScore = recent.filter(matches).length;
      if (matched.length || (contextScore && FOLLOW_UP.test(query))) scored.push({ record, matched, contextScore });
    }
    if (!scored.length) return empty;
    scored.sort((a, b) => b.matched.length - a.matched.length || b.contextScore - a.contextScore || b.record.updatedAt - a.record.updatedAt);
    const top = scored.slice(0, limit);
    const covered = new Set(top.flatMap((item) => item.matched));
    const uncoveredTerms = terms.filter((term) => !covered.has(term));
    return {
      status: uncoveredTerms.length ? "partial" : "found",
      results: top.map((item) => ({ ...publicMemory(item.record), matchedTerms: item.matched })),
      uncoveredTerms,
    };
  }

  // 한 턴에 세 에이전트가 똑같이 받을 기억 묶음입니다.
  // 고정한 기억과 질문 또는 최근 대화에 연결된 기억만 주입합니다.
  snapshot(projectId, { query = "", context = [], excludeKeys = [], limit = DEFAULT_SNAPSHOT_LIMIT, maxChars = DEFAULT_SNAPSHOT_CHARS } = {}) {
    const state = this.load(projectId);
    if (!state) return { projectId, revision: 0, ids: [], memories: [] };
    const data = state.data;
    const picked = [];
    const seen = new Set(excludeKeys.map(key => `key:${foldText(key)}`));
    let chars = 0;
    const add = (record) => {
      const identity = record.key ? `key:${foldText(record.key)}` : `id:${record.id}`;
      if (seen.has(identity) || picked.length >= limit) return;
      if (chars + record.text.length > maxChars) return;
      seen.add(identity);
      chars += record.text.length;
      picked.push(record);
    };
    const pinned = data.memories
      .filter(record => record.status === "active" && record.pinned === true)
      .sort((a, b) => b.updatedAt - a.updatedAt);
    for (const record of pinned) add(record);
    const matches = this.search(projectId, query, { context, excludeKeys, limit: limit + pinned.length }).results;
    for (const match of matches) add(match);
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
  redacted,
};
