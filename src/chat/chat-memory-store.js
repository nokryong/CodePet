const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { readJsonlTolerant } = require("./chat-store");
const { repairAppendBoundary } = require("./chat-history");
const { cleanWork } = require("./chat-memory-evidence");
const { AGENT_NAMES, expansion, isWeakTerm, termWeights } = require("./chat-memory-search");
const memoryWeight = require("./chat-memory-weight");
const { isPendingMemory, isWorkFollowUp, workSummary } = require("./chat-memory-finish");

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
const DEFAULT_CORE_LIMIT = 3;
// 잠든 기억을 더듬어 꺼내는 칸과 연상으로 함께 붙이는 칸입니다.
const RECALL_LIMIT = 2;
const LINK_LIMIT = 2;
// 같은 방에서 이 시간 안에 생긴 기억은 같은 사건으로 봅니다.
const LINK_WINDOW_MS = 30 * 60 * 1000;
const LOCAL_KEY_RETRY_MS = 60_000;
const PROJECT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const SCOPE_KEY = /^(?:user|git-[0-9a-f]{40,64}|shared-[0-9a-f]{32}|local-[A-Za-z0-9][A-Za-z0-9_-]{0,127})$/;
const SYNC_SCOPE_REF = Symbol("memory sync scope");
// Git이 아닌 프로젝트 폴더에 두는 이름표입니다. 구글 드라이브처럼 폴더를 동기화하면
// 다른 PC도 같은 이름표를 읽고 같은 프로젝트 기억(shared-<id>)을 씁니다.
const FOLDER_TAG = path.join(".codepet", "project.json");
const FOLDER_TAG_FORMAT = "CodePet project";
const SHARED_ID = /^[0-9a-f]{32}$/;
const DEVICE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const STATUS_RANK = Object.freeze({ active: 0, superseded: 1, deleted: 2 });
// 검색어 끝에 붙은 한국어 조사를 떼어 "테스트는"으로도 "테스트"를 찾습니다.
const KOREAN_PARTICLE = /(으로|에서|에게|까지|부터|은|는|이|가|을|를|에|의|도|로|와|과|랑)$/;
const QUERY_FILLERS = new Set(["어떻게", "뭐", "뭐야", "뭐였지", "뭐였더라", "해", "해요", "하죠",
  "그거", "그건", "그걸", "그때", "아까", "방금", "이어서", "계속", "하자", "해줘", "쓰는", "거",
  "및", "등", "같은", "대해", "대한", "모두", "이번", "지금", "이제", "그럼", "좋아", "어때", "나에게", "말해줘", "진행해", "실제로", "다시"]);
// "@클 어때"의 @클은 부르는 말이라 검색어가 아닙니다. @scope/package 같은 이름은 그대로 둡니다.
const MENTION = /(^|\s)@[\p{L}\p{N}_-]+(?=$|[\s,.!?:~])/gu;
const FOLLOW_UP = /(?:^|\s)(?:그거|그건|그걸|그때|아까|방금|이어서|계속)/u;
const DETAIL_REQUEST = /원문|상세|자세히|세부|구체적|\b(?:details?|full text|verbatim)\b/iu;
const QUERY_ALIASES = new Map([["컴", "pc"], ["컴퓨터", "pc"], ["폰", "모바일"], ["휴대폰", "모바일"]]);

function cleanText(value, max) {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().slice(0, max);
}

function foldText(value) {
  return cleanText(value, Number.MAX_SAFE_INTEGER).normalize("NFKC").toLowerCase();
}

// 기억을 저장한 컴퓨터 이름입니다. 파일 위치나 설치된 도구처럼 컴퓨터마다 다른 사실을 구분하는 데 씁니다.
function currentDeviceName() {
  try {
    return cleanText(os.hostname(), MAX_SOURCE_FIELD_LENGTH) || null;
  } catch {
    return null;
  }
}

function cleanSource(source, now) {
  const input = source && typeof source === "object" ? source : {};
  const field = (value) => cleanText(value, MAX_SOURCE_FIELD_LENGTH) || null;
  const ts = Number.isFinite(input.ts) ? input.ts : now;
  const device = field(input.device);
  const work = cleanWork(input.work);
  return {
    sessionId: field(input.sessionId),
    messageId: field(input.messageId),
    author: field(input.author),
    ts,
    ...(device ? { device } : {}),
    ...(work ? { work } : {}),
    ...(field(input.guidanceId) ? { guidanceId: field(input.guidanceId) } : {}),
  };
}

function queryTerms(query) {
  const terms = new Set();
  for (const raw of foldText(query).replace(MENTION, " ").replaceAll("\\", "/").split(/[^\p{L}\p{N}_./:-]+/u)) {
    const term = raw.replace(/^[.:-]+|[.:/-]+$/g, "");
    if (!term || QUERY_FILLERS.has(term)) continue;
    const stem = term.length > 2 || AGENT_NAMES.has(term[0]) ? term.replace(KOREAN_PARTICLE, "") : term;
    if (QUERY_FILLERS.has(stem)) continue;
    if (stem.length >= 2 || /\p{Script=Hangul}|\p{N}/u.test(stem)) terms.add(QUERY_ALIASES.get(stem) || stem);
  }
  return [...terms];
}

function isMemoryImportance(value) {
  return Number.isInteger(value) && value >= 1 && value <= 5;
}

function publicMemory(record) {
  return {
    id: record.id,
    ...(record.key ? { key: record.key } : {}),
    type: record.type,
    ...(isMemoryImportance(record.importance) ? { importance: record.importance } : {}),
    text: record.text,
    status: record.status,
    trust: TRUST_LEVELS.includes(record.trust) ? record.trust : "conversation",
    pinned: record.pinned === true,
    ...(record.archivedAt ? { archived: true, archivedAt: record.archivedAt } : {}),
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

// 같은 사용자 발언에서 나왔거나, 같은 방에서 거의 같은 때 생긴 기억은 서로 연상됩니다.
function linkedMemories(a, b) {
  if (!a || !b || a.id === b.id) return false;
  const left = a.source || {};
  const right = b.source || {};
  if (left.work && right.work) {
    const other = cleanWork(right.work);
    if (other && cleanWork(left.work)?.files.some(file => other.files.includes(file))) return true;
  }
  if (!left.sessionId || left.sessionId !== right.sessionId) return false;
  if (left.messageId && left.messageId === right.messageId) return true;
  return Math.abs(sourceTs(a) - sourceTs(b)) <= LINK_WINDOW_MS;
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

// 폴더가 Git 저장소 안에 있으면 이름표를 만들지 않습니다. origin이 생기면 저장소 기억으로 옮겨 갑니다.
function insideGitRepository(workspace) {
  let current = path.resolve(workspace);
  for (;;) {
    if (fs.existsSync(path.join(current, ".git"))) return true;
    const parent = path.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

function readFolderTag(workspace) {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(workspace, FOLDER_TAG), "utf8"));
    return value?.format === FOLDER_TAG_FORMAT && SHARED_ID.test(value.id) ? value.id : null;
  } catch {
    return null;
  }
}

// Git이 아닌 프로젝트 폴더의 이름표를 읽고, 없으면 만듭니다. 만들 수 없는 폴더면 null입니다.
function folderTag(workspace, { create = true } = {}) {
  if (typeof workspace !== "string" || !workspace || !path.isAbsolute(workspace)) return null;
  try {
    if (!fs.statSync(workspace).isDirectory() || insideGitRepository(workspace)) return null;
  } catch {
    return null;
  }
  const existing = readFolderTag(workspace);
  if (existing || !create) return existing;
  const file = path.join(workspace, FOLDER_TAG);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const id = randomUUID().replace(/-/g, "");
    // 다른 PC가 방금 만든 이름표가 동기화돼 들어왔으면 그것을 씁니다.
    fs.writeFileSync(file, `${JSON.stringify({ format: FOLDER_TAG_FORMAT, version: 1, id })}\n`, { flag: "wx" });
    return id;
  } catch {
    return readFolderTag(workspace);
  }
}

class ChatMemoryStore {
  constructor({ root, now = Date.now, readOnly = () => false, resolveWorkspace = () => null, rootCommit = gitRepositoryKey, deviceId,
    projectTag = folderTag, deviceName = currentDeviceName } = {}) {
    if (typeof root !== "string" || !root) throw new Error("ChatMemoryStore requires a root directory");
    this.root = root;
    this.now = now;
    this.isStoreReadOnly = readOnly;
    this.resolveWorkspace = resolveWorkspace;
    this.rootCommit = rootCommit;
    this.projectTag = projectTag;
    this.fixedDeviceId = deviceId && DEVICE_ID.test(deviceId) ? deviceId : null;
    this.deviceName = typeof deviceName === "function" ? deviceName : () => deviceName || null;
    this.scopes = new Map();
    this.keyCache = new Map();
    this.usageSource = () => null;
  }

  // 새로 저장하는 출처에 이 컴퓨터 이름을 붙입니다. 이미 기기가 적힌 출처는 그대로 둡니다.
  stampDevice(source) {
    const input = source && typeof source === "object" ? source : {};
    if (input.device) return input;
    const device = this.deviceName();
    return device ? { ...input, device } : input;
  }

  // 기억별 사용 횟수(모든 PC 합계)를 { [id]: { count, lastUsedAt } }로 돌려주는 함수를 연결합니다.
  setUsageSource(source) {
    this.usageSource = typeof source === "function" ? source : () => null;
  }

  // 정정·병합으로 이어진 이전 기억의 사용 기록도 함께 셉니다.
  usageFor(data, record, totals = this.usageSource() || {}) {
    let count = 0;
    let lastUsedAt = 0;
    for (const entry of this.chain(data, record)) {
      const usage = totals[entry.id];
      if (!usage) continue;
      count += Number.isFinite(usage.count) ? usage.count : 0;
      lastUsedAt = Math.max(lastUsedAt, Number.isFinite(usage.lastUsedAt) ? usage.lastUsedAt : 0);
    }
    return { count, lastUsedAt };
  }

  episodes(state) {
    return memoryWeight.episodeClock(state.data.memories, { personal: state.key === USER_SCOPE });
  }

  // 화면에 보여 줄 기억에 선명도와 사용 기록을 붙입니다.
  weighted(data, record, totals, now = this.now(), episodes = memoryWeight.episodeClock(data.memories)) {
    const usage = this.usageFor(data, record, totals);
    return { ...publicMemory(record), score: memoryWeight.score(record, usage, now, episodes), usage };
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

  // The scheduler can operate on a synced project even when this PC has no workspace for it.
  resolveScope(key, { includeLocal = false } = {}) {
    if (key === USER_SCOPE) return USER_SCOPE;
    if (typeof key !== "string" || !SCOPE_KEY.test(key)) return null;
    if (key.startsWith("local-") && (!includeLocal || this.scopeKey(key.slice(6)) !== key)) return null;
    try {
      return fs.lstatSync(this.scopeDir(key)).isDirectory() ? { [SYNC_SCOPE_REF]: key } : null;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      return null;
    }
  }

  // 다른 PC의 클론은 공유하고, 같은 커밋에서 갈라진 별도 origin은 구분합니다.
  scopeKey(projectId) {
    if (projectId === USER_SCOPE) return USER_SCOPE;
    if (projectId?.[SYNC_SCOPE_REF]) return projectId[SYNC_SCOPE_REF];
    if (!this.validProject(projectId)) return null;
    const workspace = this.resolveWorkspace(projectId);
    const cached = this.keyCache.get(projectId);
    if (cached?.workspace === workspace && this.now() - cached.at < LOCAL_KEY_RETRY_MS) return cached.key;
    const root = this.rootCommit(workspace);
    const tag = root ? null : this.projectTag(workspace, { create: !this.isStoreReadOnly() });
    const key = root ? `git-${root}` : tag && SHARED_ID.test(tag) ? `shared-${tag}` : `local-${projectId}`;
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
    if (!this.validProject(projectId) || projectId === USER_SCOPE || !this.writable(state)) return;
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
    // 폴더 이름표가 바뀌었거나(두 PC가 동시에 만든 경우) 폴더가 Git 저장소가 되면 예전 이름표의 기억을 가져옵니다.
    // 예전 범위는 다른 PC가 아직 쓰고 있을 수 있어 지우지 않습니다. 같은 기록은 id로 합쳐집니다.
    const tags = this.folderTagIndex();
    const previous = tags[projectId];
    if (previous && previous !== key && SCOPE_KEY.test(previous)) imported.push(...this.readEvents(previous).events.map(event => event.record));
    if (imported.length) this.append(key, state, imported);
    if (legacy) fs.renameSync(legacyFile, `${legacyFile}.migrated-${this.now()}`);
    if (localEvents.events.length) fs.renameSync(this.scopeDir(localKey), `${this.scopeDir(localKey)}.migrated-${this.now()}`);
    const next = key.startsWith("shared-") ? key : null;
    if ((previous || null) !== next) {
      if (next) tags[projectId] = next;
      else delete tags[projectId];
      this.writeFolderTagIndex(tags);
    }
  }

  // 프로젝트마다 마지막으로 쓴 폴더 이름표 범위를 이 PC에만 적어 둡니다.
  folderTagIndex() {
    try {
      const value = JSON.parse(fs.readFileSync(path.join(this.memoryRoot(), "folder-tags.json"), "utf8"));
      return value && typeof value === "object" && !Array.isArray(value) ? value : {};
    } catch {
      return {};
    }
  }

  writeFolderTagIndex(tags) {
    const file = path.join(this.memoryRoot(), "folder-tags.json");
    fs.mkdirSync(this.memoryRoot(), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(tags)}\n`, "utf8");
    fs.renameSync(tmp, file);
  }

  // 이미 등록된 프로젝트도 앱을 켤 때 한 번 열어서, Git이 아닌 폴더에는 이름표를 붙이고
  // 이 PC에만 있던 기억을 공유 범위로 옮깁니다. 열 수 없는 프로젝트는 건너뜁니다.
  adoptProjects(projectIds) {
    const keys = {};
    for (const projectId of Array.isArray(projectIds) ? projectIds : []) {
      try { keys[projectId] = this.load(projectId)?.key || null; } catch { keys[projectId] = null; }
    }
    return keys;
  }

  load(projectId) {
    const key = this.scopeKey(projectId);
    if (!key) return null;
    const cached = this.scopes.get(key);
    if (cached) {
      if (cached.projectId?.[SYNC_SCOPE_REF] && this.validProject(projectId)) {
        this.importLegacy(key, projectId, cached);
        cached.projectId = projectId;
      }
      return cached;
    }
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
  remember(projectId, input = {}, { preserveSource = false } = {}) {
    const state = this.load(projectId);
    if (!state) return { ok: false, code: "invalid_project" };
    const type = MEMORY_TYPES.includes(input.type) ? input.type : null;
    const text = cleanText(input.text, MAX_TEXT_LENGTH);
    if (!type) return { ok: false, code: "invalid_type" };
    if (!text) return { ok: false, code: "empty_text" };
    const importance = input.importance;
    if (importance !== undefined && !isMemoryImportance(importance)) return { ok: false, code: "invalid_importance" };
    if (!this.writable(state)) return { ok: false, code: "read_only" };
    const now = this.now();
    const key = cleanText(input.key, 100);
    const source = cleanSource(preserveSource ? input.source : this.stampDevice(input.source), now);
    if (replayedDeletion(deletionIndex(state.data.memories), { key, text, source })) return { ok: false, code: "forgotten" };
    const folded = foldText(text);
    const duplicate = state.data.memories.find((record) => record.status === "active" && foldText(record.text) === folded);
    if (duplicate?.archivedAt) {
      // 잠든 기억을 다시 말하면 깨웁니다.
      this.append(state.key, state, [{ ...duplicate, archivedAt: null, rev: duplicate.rev + 1, updatedAt: now }]);
      return { ok: true, deduped: true, restored: true, memory: publicMemory(this.find(state.data, duplicate.id)) };
    }
    if (duplicate) return { ok: true, deduped: true, memory: publicMemory(duplicate) };
    const current = key && state.data.memories.find(record => record.status === "active" && foldText(record.key) === foldText(key));
    if (current) return { ok: false, code: "conflict", current: publicMemory(current) };
    const record = {
      id: randomUUID(),
      ...(key ? { key } : {}),
      type,
      ...(importance !== undefined ? { importance } : {}),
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
    if (input.importance !== undefined && !isMemoryImportance(input.importance)) return { ok: false, code: "invalid_importance" };
    if (!this.writable(state)) return { ok: false, code: "read_only" };
    const now = this.now();
    const source = cleanSource(this.stampDevice(input.source), now);
    if (source.ts < sourceTs(target)) return { ok: false, code: "stale", current: publicMemory(target) };
    const type = input.type || target.type;
    const trust = TRUST_LEVELS.includes(input.trust) ? input.trust : "conversation";
    const importance = input.importance ?? target.importance;
    if (foldText(text) === foldText(target.text) && type === target.type && trust === target.trust && importance === target.importance) {
      return { ok: true, unchanged: true, memory: publicMemory(target) };
    }
    if (replayedDeletion(deletionIndex(state.data.memories), { key: target.key, text, source })) {
      return { ok: false, code: "forgotten" };
    }
    const record = {
      id: randomUUID(),
      ...(target.key ? { key: target.key } : {}),
      type,
      ...(isMemoryImportance(importance) ? { importance } : {}),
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
    const record = { ...target, pinned, ...(pinned ? { archivedAt: null } : {}), rev: target.rev + 1, updatedAt: this.now() };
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
    const source = cleanSource(input.source ? this.stampDevice(input.source) : latest.source, sourceTs(latest));
    if (source.ts < sourceTs(latest)) return { ok: false, code: "stale", current: publicMemory(latest) };
    if (replayedDeletion(deletionIndex(state.data.memories), { key, text, source })) return { ok: false, code: "forgotten" };
    const importance = targets.reduce((highest, target) =>
      isMemoryImportance(target.importance) ? Math.max(highest, target.importance) : highest, 0);
    const record = {
      id: randomUUID(),
      ...(key ? { key } : {}),
      type,
      ...(isMemoryImportance(importance) ? { importance } : {}),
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

  // withWeight를 켜면 기억 탭에 보여 줄 선명도(score)와 사용 기록(usage)을 함께 돌려줍니다.
  list(projectId, { includeHistory = false, includeArchived = true, withWeight = false, usage, type } = {}) {
    const state = this.load(projectId);
    if (!state) return [];
    const totals = withWeight ? usage || this.usageSource() || {} : null;
    const now = this.now();
    const episodes = withWeight ? this.episodes(state) : null;
    return state.data.memories
      .filter((record) => record.status === "active" || (includeHistory && record.status === "superseded"))
      .filter((record) => includeArchived || !record.archivedAt)
      .filter((record) => !type || record.type === type)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map(record => withWeight ? this.weighted(state.data, record, totals, now, episodes) : publicMemory(record));
  }

  // 잠든 기억으로 옮기거나 깨웁니다. 상태 값은 active 그대로 두고 archivedAt만 바꿔서
  // 예전 버전 CodePet과 동기화해도 기억이 사라지지 않습니다.
  setArchived(projectId, id, archived, { baseRev } = {}) {
    const state = this.load(projectId);
    if (!state) return { ok: false, code: "invalid_project" };
    if (typeof archived !== "boolean") return { ok: false, code: "invalid_archived" };
    const target = typeof id === "string" ? this.find(state.data, id) : null;
    if (!target || target.status === "deleted") return { ok: false, code: "not_found" };
    if (target.status !== "active" || (baseRev != null && baseRev !== target.rev)) {
      const current = this.head(state.data, target);
      return { ok: false, code: "conflict", current: current.status === "active" ? publicMemory(current) : null };
    }
    if (!this.writable(state)) return { ok: false, code: "read_only" };
    if (archived === Boolean(target.archivedAt)) return { ok: true, unchanged: true, memory: publicMemory(target) };
    if (archived && target.pinned === true) return { ok: false, code: "pinned" };
    const now = this.now();
    const record = { ...target, archivedAt: archived ? now : null, rev: target.rev + 1, updatedAt: now };
    this.append(state.key, state, [record]);
    return { ok: true, memory: publicMemory(this.find(state.data, record.id)) };
  }

  // 수면 정리용입니다. 많이 흐려진 기억은 잠재우고, 잠든 뒤 다시 쓰인 기억은 깨웁니다.
  rebalance(projectId) {
    const state = this.load(projectId);
    if (!state || !this.writable(state)) return { archived: [], restored: [] };
    const totals = this.usageSource() || {};
    const now = this.now();
    const episodes = this.episodes(state);
    const archived = [];
    const restored = [];
    const changed = [];
    for (const record of state.data.memories) {
      const usage = this.usageFor(state.data, record, totals);
      if (memoryWeight.shouldRestore(record, usage)) {
        changed.push({ ...record, archivedAt: null, rev: record.rev + 1, updatedAt: now });
        restored.push(record.id);
      } else if (memoryWeight.shouldArchive(record, usage, now, episodes)) {
        changed.push({ ...record, archivedAt: now, rev: record.rev + 1, updatedAt: now });
        archived.push(record.id);
      }
    }
    this.append(state.key, state, changed);
    return { archived, restored };
  }

  // 활성 기억만 키워드로 찾습니다. 찾은 근거가 없으면 no_evidence,
  // 일부 검색어만 맞으면 partial과 빠진 검색어를 돌려줍니다.
  search(projectId, query, { limit = DEFAULT_SEARCH_LIMIT, type, context = [], excludeKeys = [], includeArchived = true, usage } = {}) {
    const direct = queryTerms(query);
    const recent = queryTerms(context.join(" "));
    const terms = direct.length ? direct : recent;
    const empty = { status: "no_evidence", results: [], uncoveredTerms: terms };
    const state = terms.length && limit > 0 ? this.load(projectId) : null;
    if (!state) return empty;
    const excluded = new Set(excludeKeys.map(foldText));
    const totals = usage || this.usageSource() || {};
    const now = this.now();
    const episodes = this.episodes(state);
    const scored = [];
    const eligible = state.data.memories.filter(r => r.status === "active" && (!type || r.type === type) && !excluded.has(foldText(r.key)));
    const expand = expansion(eligible, terms);
    const frequency = new Map();
    for (const record of eligible) {
      const used = this.usageFor(state.data, record, totals);
      const dormant = memoryWeight.isDormant(record, used, now, episodes);
      if (!includeArchived && dormant) continue;
      const text = foldText(`${record.key || ""} ${record.text}`);
      const words = new Set(queryTerms(text));
      const matches = term => words.has(term) || (/^[가-힣]{3,}$/u.test(term) && text.includes(term));
      let matched = terms.filter(matches);
      let detail;
      // Follow summary links only, never corrections. Keep the active id for edits.
      if (record.reason === "sleep-work-summary" && Array.isArray(record.mergedFrom)) {
        const explicit = DETAIL_REQUEST.test(query);
        const sources = record.mergedFrom.map(id => ({ id, child: record.id }));
        const visited = new Set([record.id]);
        for (const { id, child } of sources) {
          if (visited.has(id)) continue;
          const parent = this.find(state.data, id);
          if (parent?.status !== "superseded" || parent.supersededBy !== child) continue;
          visited.add(id);
          if (parent.reason === "sleep-work-summary" && Array.isArray(parent.mergedFrom)) {
            for (const sourceId of parent.mergedFrom) sources.push({ id: sourceId, child: id });
          }
          const original = foldText([parent.key, parent.text].join(" "));
          const tokens = new Set(queryTerms(original));
          const hits = terms.filter(term => tokens.has(term) || (/^[가-힣]{3,}$/u.test(term) && original.includes(term)));
          if (!hits.length || (!explicit && hits.every(matches))) continue;
          if (!detail || hits.length > detail.hits.length) detail = { hits, text: parent.text };
        }
        if (detail) matched = [...new Set([...matched, ...detail.hits])];
      }
      for (const term of matched) frequency.set(term, (frequency.get(term) || 0) + 1);
      const keyWords = new Set(queryTerms(record.key || ""));
      const weak = matched.length > 0 && matched.every(term => isWeakTerm(term) && !(AGENT_NAMES.has(term) && keyWords.has(term)));
      const contextScore = recent.filter(matches).length;
      const extra = dormant ? 0 : expand(record, words);
      if (matched.length || extra || (contextScore && FOLLOW_UP.test(query))) {
        scored.push({ record, extra, matched, weak, contextScore, dormant, detail, weight: memoryWeight.score(record, used, now, episodes) });
      }
    }
    if (!scored.length) return empty;
    // 맞은 검색어의 드문 정도를 더하고 선명도를 곱해 순서를 정합니다. 흔한 말 여러 개보다 고유한 말 하나가 앞섭니다.
    const weights = termWeights(terms, eligible.length, frequency);
    const relevance = item => item.matched.reduce((sum, term) => sum + weights.get(term), 0) * (0.5 + item.weight);
    scored.sort((a, b) => relevance(b) - relevance(a) || b.extra - a.extra || b.contextScore - a.contextScore ||
      b.weight - a.weight || b.record.updatedAt - a.record.updatedAt);
    const top = scored.slice(0, limit);
    const covered = new Set(top.flatMap((item) => item.matched));
    const uncoveredTerms = terms.filter((term) => !covered.has(term));
    return {
      status: uncoveredTerms.length ? "partial" : "found",
      results: top.map((item) => ({ ...publicMemory(item.record), score: item.weight, matchedTerms: item.matched,
        ...(item.detail ? { originalDetail: item.detail.text } : {}),
        ...(item.weak ? { weak: true } : {}),
        ...(item.dormant ? { dormant: true } : {}) })),
      uncoveredTerms,
    };
  }

  // 한 턴에 세 에이전트가 똑같이 받을 기억 묶음입니다.
  // 고정한 기억, 질문 또는 최근 대화에 연결된 기억, 남는 칸에는 아주 선명한 핵심 기억을 넣습니다.
  // 잠든 기억은 넣지 않습니다. selectedBy는 들어간 이유일 뿐이며, 사용 횟수는 답변이 실제로 활용했을 때만 셉니다.
  snapshot(projectId, { query = "", context = [], excludeKeys = [], limit = DEFAULT_SNAPSHOT_LIMIT, maxChars = DEFAULT_SNAPSHOT_CHARS,
    usage, sessionId, reviewIds = [], files = [], semantic = [], fullReview = false } = {}) {
    const state = this.load(projectId);
    if (!state) return { projectId, revision: 0, ids: [], memories: [] };
    const data = state.data;
    if (fullReview) {
      // Include sleeping memories and original text, but never superseded or deleted records.
      const memories = this.list(projectId, { includeArchived: true });
      return { projectId, scopeKey: state.key, revision: data.revision, ids: memories.map(m => m.id), memories };
    }
    const picked = [];
    const seen = new Set(excludeKeys.map(key => `key:${foldText(key)}`));
    let chars = 0;
    const add = (record, selectedBy) => {
      const identity = record.key ? `key:${foldText(record.key)}` : `id:${record.id}`;
      if (seen.has(identity) || picked.length >= limit) return;
      if (chars + record.text.length > maxChars) return;
      seen.add(identity);
      chars += record.text.length;
      picked.push({ record, selectedBy });
    };
    const pinned = data.memories
      .filter(record => record.status === "active" && record.pinned === true)
      .sort((a, b) => b.updatedAt - a.updatedAt);
    for (const record of pinned) add(record, "pinned");
    const found = this.search(projectId, query, { context, excludeKeys, limit: limit + pinned.length + RECALL_LIMIT, usage }).results
      .filter(result => !result.weak);
    const totals = usage || this.usageSource() || {};
    const now = this.now();
    const episodes = this.episodes(state);
    // Reserve one place within the existing budget. Exposure alone never counts as use.
    const priority = new Set(data.memories.filter(r => r.status === "active" && !r.archivedAt &&
      r.source?.author === "user" && r.source.guidanceId).map(r => r.source.guidanceId));
    const ranks = new Map(found.filter(r => !r.dormant && r.matchedTerms.length).map((r, i) => [r.id, i]));
    const guides = data.memories.filter(r => r.status === "active" && !r.archivedAt && !r.pinned &&
      ["preference", "procedure", "decision"].includes(r.type) && memoryWeight.trustOf(r) === 1 &&
      (r.importance === 5 || priority.has(r.id)));
    guides.sort((a, b) => Number(ranks.has(b.id)) - Number(ranks.has(a.id)) ||
      Number(priority.has(b.id)) - Number(priority.has(a.id)) ||
      (ranks.get(a.id) ?? Infinity) - (ranks.get(b.id) ?? Infinity) || b.updatedAt - a.updatedAt);
    for (const guide of guides) {
      const before = picked.length;
      add(guide, ranks.has(guide.id) ? "match" : "core");
      if (picked.length > before) break;
    }
    // 짧은 후속 요청에도 같은 방의 미완료 항목을 최대 두 칸까지 돌려줍니다.
    // 이전 응답에서 갱신을 놓친 대상은 현재 활성 버전일 때만 다시 보여 줍니다.
    if (sessionId && projectId !== USER_SCOPE && (reviewIds.length || isWorkFollowUp(query))) {
      const followUp = isWorkFollowUp(query);
      const pending = data.memories.filter(record => record.status === "active" && !record.archivedAt && !record.pinned &&
        (reviewIds.includes(record.id) || (followUp && record.source?.sessionId === sessionId)) && isPendingMemory(record))
        .sort((a, b) => Number(reviewIds.includes(b.id)) - Number(reviewIds.includes(a.id)) || b.updatedAt - a.updatedAt);
      const before = picked.length;
      for (const record of pending) {
        if (picked.length - before >= 2) break;
        add(record, "pending");
      }
    }
    const detail = DETAIL_REQUEST.test(query);
    for (const match of found.filter(result => !result.dormant && result.matchedTerms.length)) {
      const record = this.find(data, match.id) || match;
      if (match.originalDetail) {
        add({ ...record, text: match.originalDetail, summarized: true }, "match");
        continue;
      }
      const touched = Math.max(record.updatedAt, record.createdAt, sourceTs(record), this.usageFor(data, record, totals).lastUsedAt);
      const older = episodes.at(-1) > touched || now - touched >= 7 * 86_400_000;
      const summary = !detail && older && workSummary(record);
      // A query about an omitted detail gets the complete original instead.
      const brief = summary && foldText([record.key, summary].join(" "));
      if (brief && match.matchedTerms.every(term => brief.includes(term) || queryTerms(brief).includes(term))) {
        add({ ...record, text: summary, summarized: true }, "match");
      } else add(record, "match");
    }
    // Additional evidence is not a lexical recall and never increments usage.
    const related = new Set(files);
    const extra = related.size || semantic.length ? data.memories.filter(r => r.status === "active" && !r.archivedAt &&
      !memoryWeight.isDormant(r, this.usageFor(data, r, totals), now, episodes)) : [];
    if (related.size) for (const r of extra) {
      if (cleanWork(r.source?.work)?.files.some(file => related.has(file))) add(r, "file");
    }
    for (const match of found.filter(r => !r.dormant && !r.matchedTerms.length)) {
      add(this.find(data, match.id), "related");
    }
    for (const id of semantic) {
      const r = extra.find(entry => entry.id === id);
      if (r) add(r, "semantic");
    }
    // 잠든 기억도 질문과 아주 잘 맞으면 더듬어 꺼냅니다. 사용 횟수는 세지 않아 저절로 깨어나지는 않습니다.
    const best = Math.max(0, ...found.map(result => result.matchedTerms.length));
    found.filter(result => result.dormant && result.matchedTerms.length === best && (best >= 2 ||
      (best === 1 && (detail || result.matchedTerms.some(term => /^[0-9a-f]{7,40}$/iu.test(term))))))
      .slice(0, RECALL_LIMIT).forEach(result => {
        const record = this.find(data, result.id);
        add(result.originalDetail ? { ...record, text: result.originalDetail, summarized: true } : record, "recall");
      });
    // 꺼낸 기억과 같은 발언·같은 자리에서 생긴 잠든 기억을 연상으로 함께 붙입니다.
    // 평소엔 잊힌 세부도 중요한 사건이 떠오르면 같이 떠오르게 하려는 것입니다.
    const anchors = picked.filter(({ selectedBy }) => selectedBy === "match" || selectedBy === "recall").map(({ record }) => record);
    data.memories
      .filter(record => !picked.some(item => item.record.id === record.id) && anchors.some(anchor => linkedMemories(anchor, record)) &&
        memoryWeight.isDormant(record, this.usageFor(data, record, totals), now, episodes))
      .sort((a, b) => sourceTs(b) - sourceTs(a))
      .slice(0, LINK_LIMIT)
      .forEach(record => add(record, "linked"));
    const core = data.memories
      .filter(record => record.status === "active" && !record.archivedAt && record.pinned !== true)
      .map(record => {
        const used = this.usageFor(data, record, totals);
        return { record, used, weight: memoryWeight.score(record, used, now, episodes) };
      })
      .filter(({ record, used, weight }) => memoryWeight.isCore(record, weight, used))
      .sort((a, b) => b.weight - a.weight || b.record.updatedAt - a.record.updatedAt)
      .slice(0, DEFAULT_CORE_LIMIT);
    for (const { record } of core) add(record, "core");
    return {
      projectId,
      scopeKey: state.key,
      revision: data.revision,
      ids: picked.map(({ record }) => record.id),
      memories: picked.map(({ record, selectedBy }) => ({ ...publicMemory(record), selectedBy,
        ...(record.summarized ? { summarized: true } : {}) })),
    };
  }

  // 내 로그에서 같은 기억의 옛 버전을 지우고 현재 버전 한 줄씩만 남깁니다.
  // 모든 기기를 합친 결과는 기억마다 가장 진행된 버전으로 정해지므로, 내 로그의 옛 버전을 지워도 결과는 같습니다.
  // 삭제 흔적(본문 없이 지문만 남은 기록)은 남기고, 다른 기기의 로그는 건드리지 않습니다.
  compactScope(key) {
    if (typeof key !== "string" || !SCOPE_KEY.test(key) || this.isStoreReadOnly()) return { before: 0, after: 0 };
    const file = this.logPath(key, this.deviceId());
    const events = [];
    for (const event of readJsonlTolerant(file)) {
      if (!event || typeof event !== "object") continue;
      // 이 PC가 모르는 새 형식이 섞여 있으면 손대지 않습니다.
      if (Number(event.v) > MEMORY_SCHEMA_VERSION) return { before: 0, after: 0, skipped: "newer" };
      if (validRecord(event.record)) events.push(event);
    }
    const latest = new Map();
    for (const event of events) {
      const known = latest.get(event.record.id);
      if (!known || newerVersion(known.record, event.record) !== known.record) latest.set(event.record.id, event);
    }
    const kept = events.filter(event => latest.get(event.record.id) === event);
    if (kept.length === events.length) return { before: events.length, after: kept.length };
    const tmp = `${file}.${process.pid}.compact-tmp`;
    try {
      fs.writeFileSync(tmp, kept.map(event => `${JSON.stringify(event)}\n`).join(""), "utf8");
      fs.renameSync(tmp, file);
    } finally { fs.rmSync(tmp, { force: true }); }
    this.scopes.delete(key);
    return { before: events.length, after: kept.length };
  }

  compactAll() {
    let names = [];
    try { names = fs.readdirSync(this.memoryRoot(), { withFileTypes: true }); } catch {}
    const result = {};
    for (const entry of names) {
      if (entry.isDirectory() && SCOPE_KEY.test(entry.name)) result[entry.name] = this.compactScope(entry.name);
    }
    return result;
  }

  memoryScopes() {
    let names = [];
    try { names = fs.readdirSync(this.memoryRoot(), { withFileTypes: true }); } catch {}
    return names.filter(entry => entry.isDirectory() && SCOPE_KEY.test(entry.name))
      .map(entry => entry.name).sort();
  }

  syncableScopes() {
    return this.memoryScopes().filter(key => !key.startsWith("local-"));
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
  currentDeviceName,
  MEMORY_SCHEMA_VERSION,
  MEMORY_TYPES,
  MAX_TEXT_LENGTH,
  USER_SCOPE,
  canonicalGitOrigin,
  folderTag,
  isMemoryImportance,
  materialize,
  queryTerms,
  redacted,
};
