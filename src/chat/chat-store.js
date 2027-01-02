const { t: uiText } = require("../ui-i18n");
const fs = require("node:fs");
const { writeJsonAtomic, retryFileOperation } = require("../atomic-json");
const { randomUUID } = require("node:crypto");
const os = require("node:os");
const path = require("node:path");
const { readMessagePage, repairAppendBoundary } = require("./chat-history");
const { normalizeLayout, updateLayout } = require("../chat-sidebar-layout");

// .code-pet 저장소 스키마 버전. 더 새로운 버전이 만든 데이터를 만나면
// 데이터를 깨뜨리지 않도록 읽기 전용으로 동작합니다.
const STORE_SCHEMA_VERSION = 1;
const TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const AUTO_TITLE_MAX_LENGTH = 30;
const DEFAULT_SESSION_TITLE = uiText("새 스레드");
const ATTENTION_KINDS = new Set(["done", "failed", "approval"]);
const SEARCH_RESULT_LIMIT = 50;
const SEARCH_RESULTS_PER_SESSION = 3;
const SEARCH_CONTEXT_LENGTH = 40;

let idSeq = 0;

function defaultRoot(env = process.env) {
  const override = env.CODE_PET_HOME;
  if (override && String(override).trim()) return path.resolve(String(override).trim());
  return path.join(os.homedir(), ".code-pet");
}

function readJsonSafe(file) {
  try {
    return JSON.parse(retryFileOperation(() => fs.readFileSync(file, "utf8")));
  } catch {
    return null;
  }
}

// 마지막 줄이 찢겨 있어도(쓰던 중 종료) 나머지 이벤트는 살립니다.
function readJsonlTolerant(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const events = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      events.push(JSON.parse(trimmed));
    } catch {
      // 손상 라인은 건너뜁니다. (정상 경로에서는 마지막 한 줄뿐입니다.)
    }
  }
  return events;
}

function newSessionId(now) {
  idSeq += 1;
  const rand = Math.random().toString(36).slice(2, 8);
  return `s${now.toString(36)}${String(idSeq % 1296).padStart(2, "0")}-${rand}`;
}

function sanitizeTitle(title) {
  const text = String(title || "").replace(/\s+/g, " ").trim();
  return text.slice(0, 80);
}

function forkTitleFrom(title) {
  const suffix = uiText(" (분기)");
  const base = sanitizeTitle(title) || DEFAULT_SESSION_TITLE;
  const maxBase = 80 - suffix.length;
  const trimmed = base.length > maxBase ? base.slice(0, maxBase).trimEnd() : base;
  return `${trimmed || DEFAULT_SESSION_TITLE}${suffix}`;
}

function safeAttachmentFileName(fileName) {
  const name = typeof fileName === "string" ? fileName : "";
  if (!name || name === "." || name === ".." || name.includes("/") || name.includes("\\") || name.includes("\0")) {
    return null;
  }
  return name;
}

function workspaceKey(workspace) {
  const normalized = path.resolve(workspace);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function workspaceName(workspace) {
  return path.basename(path.resolve(workspace)) || workspace;
}

function autoTitleFrom(text) {
  const compact = String(text || "").replace(/\s+/g, " ").trim();
  if (!compact) return "";
  return compact.length > AUTO_TITLE_MAX_LENGTH
    ? `${compact.slice(0, AUTO_TITLE_MAX_LENGTH)}…`
    : compact;
}

function previewFrom(text) {
  const compact = String(text || "").replace(/\s+/g, " ").trim();
  return compact.slice(0, 60);
}

function normalizeSearchText(text) {
  return String(text || "").replace(/\s+/gu, " ").trim();
}

function searchSnippet(text, matchIndex, matchLength) {
  const start = Math.max(0, matchIndex - SEARCH_CONTEXT_LENGTH);
  const end = Math.min(text.length, matchIndex + matchLength + SEARCH_CONTEXT_LENGTH);
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

class ChatStore {
  constructor(options = {}) {
    this.root = options.root || defaultRoot(options.env);
    this.now = options.now || (() => Date.now());
    this.trashRetentionMs = Number.isFinite(options.trashRetentionMs)
      ? options.trashRetentionMs
      : TRASH_RETENTION_MS;
    this.readOnly = false;
    this.index = { schemaVersion: STORE_SCHEMA_VERSION, projects: [], sessions: [] };
    this.projectsById = new Map();
    this.config = { schemaVersion: STORE_SCHEMA_VERSION };
    this.initialized = false;
  }

  sessionsRoot() {
    return path.join(this.root, "sessions");
  }

  trashRoot() {
    return path.join(this.root, "trash");
  }

  sessionDir(id) {
    return path.join(this.sessionsRoot(), id);
  }

  attachmentsDir(id) {
    return path.join(this.sessionDir(id), "attachments");
  }

  transcriptPath(id) {
    return path.join(this.sessionDir(id), "transcript.jsonl");
  }

  metaPath(id) {
    return path.join(this.sessionDir(id), "meta.json");
  }

  configPath() {
    return path.join(this.root, "config.json");
  }

  indexPath() {
    return path.join(this.root, "index.json");
  }

  // 채팅 전용(권한 chat) 모드에서 프로바이더 프로세스의 cwd로 쓰는 빈 디렉터리.
  // 홈 디렉터리를 노출하지 않기 위해 존재합니다.
  runtimeChatDir() {
    return path.join(this.root, "runtime", "chat");
  }

  init() {
    if (this.initialized) return this;
    this.releaseWriter = require("./chat-writer-lock").acquireWriter(this.root);
    try {
    fs.mkdirSync(this.sessionsRoot(), { recursive: true });
    fs.mkdirSync(this.trashRoot(), { recursive: true });
    fs.mkdirSync(this.runtimeChatDir(), { recursive: true });

    const config = readJsonSafe(this.configPath());
    if (config && typeof config === "object") {
      this.config = config;
      if (Number(config.schemaVersion) > STORE_SCHEMA_VERSION) {
        // 더 새로운 앱이 만든 저장소: 손대지 않고 읽기만 합니다.
        this.readOnly = true;
      }
    } else {
      this.config = { schemaVersion: STORE_SCHEMA_VERSION };
      this.persistConfig();
    }

    this.loadIndex();
    this.markInterruptedSessions();
    this.purgeTrash();
    this.initialized = true;
    return this;
    } catch (error) { this.close(); throw error; }
  }

  close() {
    this.releaseWriter?.();
    this.releaseWriter = null;
    this.readOnly = true;
  }

  persistConfig() {
    if (this.readOnly) return;
    writeJsonAtomic(this.configPath(), this.config);
  }

  getConfig() {
    return this.config;
  }

  getSidebarLayout() {
    return normalizeLayout(this.config.sidebarLayout);
  }

  updateSidebarLayout(action) {
    if (this.readOnly) throw new Error(uiText("읽기 전용 저장소입니다."));
    const sidebarLayout = updateLayout(this.config.sidebarLayout, action, this.listSessions(), this.listProjects());
    const config = { ...this.config, sidebarLayout };
    writeJsonAtomic(this.configPath(), config);
    this.config = config;
    return sidebarLayout;
  }

  patchConfig(patch) {
    this.config = { ...this.config, ...patch, schemaVersion: STORE_SCHEMA_VERSION };
    this.persistConfig();
    return this.config;
  }

  loadIndex() {
    const index = readJsonSafe(this.indexPath());
    if (Number(index?.schemaVersion) > STORE_SCHEMA_VERSION) this.readOnly = true;
    const savedProjects = this.config.projects ?? index?.projects;
    const projects = Array.isArray(savedProjects) ? savedProjects.filter((project) => (
      typeof project?.id === "string" && project.id && typeof project.path === "string" && project.path
    )) : [];
    this.rebuildIndex(projects);
  }

  // 프로젝트 목록은 config에서, 스레드 목록은 세션 메타에서 인덱스로 복구합니다.
  rebuildIndex(projects) {
    this.setProjects(projects, false);
    const sessions = [];
    const migrationEdits = [];
    const byWorkspace = new Map(projects.map((project) => [workspaceKey(project.path), project]));
    let catalogChanged = !Array.isArray(this.config.projects) && projects.length > 0;
    let ids = [];
    try {
      ids = fs.readdirSync(this.sessionsRoot());
    } catch {
      ids = [];
    }
    for (const id of ids) {
      if (fs.existsSync(path.join(this.sessionDir(id), "trash.json"))) continue;
      const meta = readJsonSafe(this.metaPath(id));
      if (!meta || meta.id !== id) continue;
      const writable = !this.readOnly && !(Number(meta.schemaVersion) > STORE_SCHEMA_VERSION);
      let next = meta;
      if (writable && !Object.hasOwn(meta, "projectId") && typeof meta.workspace === "string" && meta.workspace) {
        const key = workspaceKey(meta.workspace);
        let project = byWorkspace.get(key);
        if (!project) {
          project = this.newProject(meta.workspace, meta.createdAt);
          projects.push(project);
          this.projectsById.set(project.id, project);
          byWorkspace.set(key, project);
          catalogChanged = true;
        }
        next = { ...meta, projectId: project.id };
      }
      const resolved = this.withProject(next);
      if (writable && (resolved.projectId !== meta.projectId || resolved.workspace !== meta.workspace
        || resolved.folderId !== meta.folderId)) {
        migrationEdits.push(resolved);
      }
      sessions.push(this.indexEntryFrom(resolved));
    }

    // Save the catalog first so an interrupted migration can reuse the same project IDs.
    if (catalogChanged && !this.readOnly) this.setProjects(projects, true);
    for (const meta of migrationEdits) writeJsonAtomic(this.metaPath(meta.id), meta);
    this.index.sessions = sessions;
    this.persistIndex();
  }

  newProject(workspace, createdAt = this.now()) {
    return { id: randomUUID(), name: workspaceName(workspace), path: workspace, createdAt, collapsed: false };
  }

  setProjects(projects, persist) {
    if (persist) {
      const config = { ...this.config, projects };
      writeJsonAtomic(this.configPath(), config);
      this.config = config;
    }
    this.index.projects = projects;
    this.projectsById = new Map(projects.map((project) => [project.id, project]));
  }

  withProject(meta) {
    const project = this.projectsById.get(meta.projectId);
    const projectId = project?.id ?? null;
    const workspace = meta.worktree?.path ?? project?.path ?? meta.workspace ?? null;
    // 프로젝트가 바뀌거나 폴더가 사라졌다면 폴더 소속은 프로젝트 루트로 되돌립니다.
    const folderId = project?.folders?.some((folder) => folder.id === meta.folderId) ? meta.folderId : null;
    return projectId === meta.projectId && workspace === meta.workspace && folderId === (meta.folderId ?? null)
      ? meta
      : { ...meta, projectId, workspace, folderId };
  }

  listProjects() {
    return this.index.projects;
  }

  createProject(workspace) {
    if (this.readOnly) throw new Error(uiText("저장소가 읽기 전용 상태입니다."));
    if (typeof workspace !== "string" || !workspace) throw new Error(uiText("프로젝트 폴더를 선택해 주세요."));
    const key = workspaceKey(workspace);
    const existing = this.index.projects.find((project) => workspaceKey(project.path) === key);
    if (existing) return existing;
    const project = this.newProject(workspace);
    this.setProjects([...this.index.projects, project], true);
    this.persistIndex();
    return project;
  }

  updateProject(id, patch) {
    if (this.readOnly) throw new Error(uiText("저장소가 읽기 전용 상태입니다."));
    const project = this.projectsById.get(id);
    if (!project) throw new Error(uiText("프로젝트를 찾을 수 없습니다."));
    const next = { ...project };
    if (Object.hasOwn(patch, "name")) {
      next.name = typeof patch.name === "string" ? sanitizeTitle(patch.name) : "";
      if (!next.name) throw new Error(uiText("프로젝트 이름을 입력해 주세요."));
    }
    if (Object.hasOwn(patch, "path")) {
      if (typeof patch.path !== "string" || !patch.path) throw new Error(uiText("프로젝트 폴더를 선택해 주세요."));
      const key = workspaceKey(patch.path);
      const duplicate = this.index.projects.find((entry) => entry.id !== id && workspaceKey(entry.path) === key);
      if (duplicate) throw new Error(uiText`이미 ‘${duplicate.name}’ 프로젝트에 연결된 폴더입니다.`);
      next.path = patch.path;
    }
    if (typeof patch.collapsed === "boolean") next.collapsed = patch.collapsed;
    if (next.name === project.name && next.collapsed === project.collapsed && next.path === project.path) return project;
    const pathChanged = next.path !== project.path;
    this.setProjects(this.index.projects.map((entry) => entry.id === id ? next : entry), true);
    if (pathChanged) {
      this.index.sessions = this.index.sessions.map((entry) => {
        if (entry.projectId !== id) return entry;
        const raw = readJsonSafe(this.metaPath(entry.id));
        if (!raw || raw.id !== entry.id) return entry;
        const resolved = this.withProject(raw);
        if (!(Number(raw.schemaVersion) > STORE_SCHEMA_VERSION) && resolved.workspace !== raw.workspace) {
          writeJsonAtomic(this.metaPath(entry.id), resolved);
        }
        return resolved.workspace === entry.workspace ? entry : { ...entry, workspace: resolved.workspace };
      });
    }
    this.persistIndex();
    return next;
  }

  deleteProject(id) {
    if (this.readOnly) throw new Error(uiText("저장소가 읽기 전용 상태입니다."));
    if (!this.projectsById.has(id)) return;
    this.setProjects(this.index.projects.filter((project) => project.id !== id), true);
    // Clearing membership through the catalog detaches every thread in one write.
    // Keep its workspace and transcript, including when a thread returns from the trash.
    this.index.sessions = this.index.sessions.map((entry) => (
      entry.projectId === id ? { ...entry, projectId: null, folderId: null } : entry
    ));
    this.persistIndex();
  }

  updateProjectFolders(projectId, mutate) {
    if (this.readOnly) throw new Error(uiText("저장소가 읽기 전용 상태입니다."));
    const project = this.projectsById.get(projectId);
    if (!project) throw new Error(uiText("프로젝트를 찾을 수 없습니다."));
    const next = { ...project, folders: mutate(Array.isArray(project.folders) ? project.folders : []) };
    this.setProjects(this.index.projects.map((entry) => entry.id === projectId ? next : entry), true);
    this.persistIndex();
    return next;
  }

  requireFolderName(project, name, exceptId = null) {
    const clean = typeof name === "string" ? sanitizeTitle(name) : "";
    if (!clean) throw new Error(uiText("폴더 이름을 입력해 주세요."));
    const key = clean.toLowerCase();
    if ((project.folders || []).some((folder) => folder.id !== exceptId && folder.name.toLowerCase() === key)) {
      throw new Error(uiText("같은 이름의 폴더가 이미 있습니다."));
    }
    return clean;
  }

  createFolder(projectId, name) {
    const project = this.projectsById.get(projectId);
    if (!project) throw new Error(uiText("프로젝트를 찾을 수 없습니다."));
    const clean = this.requireFolderName(project, name);
    const folder = { id: randomUUID(), name: clean, collapsed: false, createdAt: this.now() };
    this.updateProjectFolders(projectId, (folders) => [...folders, folder]);
    return folder;
  }

  requireFolder(projectId, folderId) {
    const project = this.projectsById.get(projectId);
    if (!project) throw new Error(uiText("프로젝트를 찾을 수 없습니다."));
    const folder = (project.folders || []).find((entry) => entry.id === folderId);
    if (!folder) throw new Error(uiText("폴더를 찾을 수 없습니다."));
    return { project, folder };
  }

  renameFolder(projectId, folderId, name) {
    const { project } = this.requireFolder(projectId, folderId);
    const clean = this.requireFolderName(project, name, folderId);
    this.updateProjectFolders(projectId, (folders) => folders.map((folder) => (
      folder.id === folderId ? { ...folder, name: clean } : folder
    )));
  }

  setFolderCollapsed(projectId, folderId, collapsed) {
    if (typeof collapsed !== "boolean") throw new Error(uiText("폴더 접기 상태가 올바르지 않습니다."));
    this.requireFolder(projectId, folderId);
    this.updateProjectFolders(projectId, (folders) => folders.map((folder) => (
      folder.id === folderId ? { ...folder, collapsed } : folder
    )));
  }

  // 폴더만 지웁니다. 안에 있던 스레드는 프로젝트 루트로 옮겨집니다.
  deleteFolder(projectId, folderId) {
    if (this.readOnly) throw new Error(uiText("저장소가 읽기 전용 상태입니다."));
    const { project } = this.requireFolder(projectId, folderId);
    const members = this.index.sessions.filter(entry => entry.projectId === projectId && entry.folderId === folderId);
    // Validate every member before committing the catalog change.
    for (const entry of members) {
      if (this.readMeta(entry.id)?.readOnly) throw new Error(uiText("읽기 전용 스레드는 바꿀 수 없습니다."));
    }
    const next = { ...project, folders: project.folders.filter(folder => folder.id !== folderId) };
    this.setProjects(this.index.projects.map(entry => entry.id === projectId ? next : entry), true);
    // 카탈로그에서 소속을 해제합니다. 인덱스 저장이 실패해도 재열기 시 같은 상태로 복구됩니다.
    this.index.sessions = this.index.sessions.map(entry => (
      entry.projectId === projectId && entry.folderId === folderId ? { ...entry, folderId: null } : entry
    ));
    let indexWarning = null;
    try {
      this.persistIndex();
    } catch {
      indexWarning = uiText("폴더를 삭제했지만 인덱스 저장에 실패했습니다. 앱을 다시 열면 자동으로 복구됩니다.");
    }
    return { deleted: true, indexWarning };
  }

  // 정리용 메타(폴더/보관)만 바꿉니다. 정렬 기준인 updatedAt은 건드리지 않습니다.
  patchSessionOrganization(id, patch) {
    if (this.readOnly) throw new Error(uiText("저장소가 읽기 전용 상태입니다."));
    const meta = this.readMeta(id);
    if (!meta) throw new Error(uiText("스레드를 찾을 수 없습니다."));
    if (meta.readOnly) throw new Error(uiText("읽기 전용 스레드는 바꿀 수 없습니다."));
    const { readOnly, ...stored } = meta;
    const next = this.withProject({ ...stored, ...patch });
    writeJsonAtomic(this.metaPath(id), next);
    const entryIndex = this.index.sessions.findIndex((entry) => entry.id === id);
    if (entryIndex >= 0) this.index.sessions[entryIndex] = this.indexEntryFrom(next);
    else this.index.sessions.push(this.indexEntryFrom(next));
    this.persistIndex();
    return next;
  }

  setSessionFolder(id, folderId) {
    const meta = this.readMeta(id);
    if (!meta) throw new Error(uiText("스레드를 찾을 수 없습니다."));
    if (folderId == null) return this.patchSessionOrganization(id, { folderId: null });
    if (!meta.projectId) throw new Error(uiText("프로젝트에 속한 스레드만 폴더로 옮길 수 있습니다."));
    this.requireFolder(meta.projectId, folderId);
    return this.patchSessionOrganization(id, { folderId });
  }

  // 보관한 스레드는 사이드바 기본 목록에서 빠지고 '보관됨' 영역에서만 보입니다. 고정은 함께 풀립니다.
  setSessionArchived(id, archived) {
    if (typeof archived !== "boolean") throw new Error(uiText("보관 상태가 올바르지 않습니다."));
    const meta = this.patchSessionOrganization(id, archived ? { archived: true } : { archived: false });
    if (archived && this.getSidebarLayout().pinned.includes(id)) {
      this.updateSidebarLayout({ type: "pin", id, pinned: false });
    }
    return meta;
  }

  indexEntryFrom(meta) {
    return {
      id: meta.id,
      title: meta.title || DEFAULT_SESSION_TITLE,
      createdAt: meta.createdAt || 0,
      updatedAt: meta.updatedAt || 0,
      preview: meta.preview || "",
      workspace: meta.workspace || null,
      projectId: meta.projectId ?? null,
      folderId: meta.folderId ?? null,
      archived: meta.archived === true,
      permissionMode: meta.permissionMode || "chat",
      status: meta.status || "idle",
      ...(ATTENTION_KINDS.has(meta.attention) ? { attention: meta.attention } : {}),
    };
  }

  persistIndex() {
    if (this.readOnly) return;
    writeJsonAtomic(this.indexPath(), this.index);
  }

  listSessions() {
    return [...this.index.sessions].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  searchSessions(query) {
    if (typeof query !== "string") return [];
    const needle = normalizeSearchText(query);
    if (!needle) return [];
    const foldedNeedle = needle.toLowerCase();
    const results = [];

    for (const session of this.listSessions()) {
      let sessionMatches = 0;
      for (const message of require("./chat-history").reverseMessages(this.transcriptPath(session.id))) {
        if (!message || message.authorType === "system") continue;
        const text = normalizeSearchText(message.text);
        if (!text) continue;
        const matchIndex = text.toLowerCase().indexOf(foldedNeedle);
        if (matchIndex < 0) continue;

        results.push({
          sessionId: session.id,
          title: session.title || DEFAULT_SESSION_TITLE,
          snippet: searchSnippet(text, matchIndex, needle.length),
          messageId: typeof message.id === "string" ? message.id : "",
          ts: Number.isFinite(message.ts) ? message.ts : 0,
        });
        sessionMatches += 1;
        if (results.length >= SEARCH_RESULT_LIMIT) return results;
        if (sessionMatches >= SEARCH_RESULTS_PER_SESSION) break;
      }
    }
    return results;
  }

  searchSessionsAsync(query, sessions = this.listSessions()) {
    if (typeof query !== "string" || !query.trim()) return Promise.resolve([]);
    const { Worker } = require("node:worker_threads");
    return new Promise((resolve, reject) => {
      const worker = new Worker(path.join(__dirname, "chat-search-worker.js"), {
        workerData: { root: this.root, sessions, query },
      });
      worker.once("message", resolve);
      worker.once("error", reject);
      worker.once("exit", code => { if (code !== 0) reject(new Error(`Search worker exited ${code}`)); });
    });
  }

  hasSession(id) {
    return this.index.sessions.some((entry) => entry.id === id);
  }

  createSession(input = {}) {
    if (this.readOnly) throw new Error(uiText("저장소가 읽기 전용 상태입니다."));
    const project = this.projectsById.get(input.projectId);
    if (input.projectId != null && !project) throw new Error(uiText("프로젝트를 찾을 수 없습니다."));
    const now = this.now();
    const id = newSessionId(now);
    const meta = {
      schemaVersion: STORE_SCHEMA_VERSION,
      id,
      title: sanitizeTitle(input.title) || DEFAULT_SESSION_TITLE,
      autoTitle: !sanitizeTitle(input.title),
      createdAt: now,
      updatedAt: now,
      preview: "",
      workspace: project?.path ?? (input.workspace || null),
      projectId: project?.id ?? null,
      permissionMode: input.permissionMode || "chat",
      agents: input.agents || {},
      ...(input.inheritToolApproval === true ? { inheritToolApproval: true } : {}),
      ...(Object.hasOwn(input, "mainAgentId") ? { mainAgentId: input.mainAgentId } : {}),
      discussion: { ...(input.discussion || {}) },
      status: "idle",
    };
    fs.mkdirSync(this.attachmentsDir(id), { recursive: true });
    writeJsonAtomic(this.metaPath(id), meta);
    this.index.sessions.push(this.indexEntryFrom(meta));
    this.persistIndex();
    return meta;
  }

  forkSession(sourceId, options = {}) {
    if (this.readOnly) throw new Error(uiText("저장소가 읽기 전용 상태입니다."));
    const sourceMeta = this.readMeta(sourceId);
    if (!sourceMeta) throw new Error(uiText("분기할 스레드를 찾을 수 없습니다."));

    const untilMessageId = typeof options?.untilMessageId === "string" && options.untilMessageId.trim()
      ? options.untilMessageId.trim()
      : null;

    // CLI 대화 연결 이벤트(cli-session 등)는 제외하고 메시지 이벤트만 복사합니다.
    const messageEvents = this.readTranscript(sourceId).filter(
      (event) => event && event.kind === "message" && event.message
    );
    let selectedEvents = messageEvents;
    if (untilMessageId) {
      const cutIndex = messageEvents.findIndex((event) => event.message?.id === untilMessageId);
      if (cutIndex < 0) throw new Error(uiText("분기할 메시지를 찾을 수 없습니다."));
      selectedEvents = messageEvents.slice(0, cutIndex + 1);
    }

    const now = this.now();
    const id = newSessionId(now);
    const project = this.projectsById.get(sourceMeta.projectId);
    const lastPreviewMessage = [...selectedEvents]
      .reverse()
      .map((event) => event.message)
      .find((message) => message && !message.error && message.authorType !== "system");
    const lastCopiedMessage = selectedEvents.at(-1)?.message || null;

    const meta = {
      schemaVersion: STORE_SCHEMA_VERSION,
      id,
      title: forkTitleFrom(sourceMeta.title),
      autoTitle: false,
      createdAt: now,
      updatedAt: now,
      preview: lastPreviewMessage ? previewFrom(lastPreviewMessage.text) : "",
      workspace: project?.path ?? (sourceMeta.worktree ? null : (sourceMeta.workspace || null)),
      projectId: project?.id ?? null,
      permissionMode: sourceMeta.permissionMode || "chat",
      agents: structuredClone(sourceMeta.agents || {}),
      ...(sourceMeta.inheritToolApproval === true ? { inheritToolApproval: true } : {}),
      ...(Object.hasOwn(sourceMeta, "mainAgentId") ? { mainAgentId: sourceMeta.mainAgentId } : {}),
      ...(sourceMeta.nextAccountAgentIndex ? { nextAccountAgentIndex: { ...sourceMeta.nextAccountAgentIndex } } : {}),
      ...(sourceMeta.nextCodexAgentIndex ? { nextCodexAgentIndex: sourceMeta.nextCodexAgentIndex } : {}),
      ...(typeof sourceMeta.fastMode === "boolean" ? { fastMode: sourceMeta.fastMode } : {}),
      discussion: {},
      forkedFrom: {
        sessionId: sourceMeta.id,
        messageId: lastCopiedMessage?.id || null,
      },
      status: "idle",
    };

    const targetDir = this.sessionDir(id);
    const sourceAttachmentsDir = this.attachmentsDir(sourceId);
    const targetAttachmentsDir = this.attachmentsDir(id);
    try {
      fs.mkdirSync(targetAttachmentsDir, { recursive: true });
      const copiedFiles = new Set();
      for (const event of selectedEvents) {
        for (const attachment of event.message?.attachments || []) {
          const safeName = safeAttachmentFileName(attachment?.fileName);
          if (!safeName || copiedFiles.has(safeName)) continue;
          const srcPath = path.join(sourceAttachmentsDir, safeName);
          if (fs.existsSync(srcPath)) {
            fs.copyFileSync(srcPath, path.join(targetAttachmentsDir, safeName));
            copiedFiles.add(safeName);
          }
        }
      }
      if (selectedEvents.length > 0) {
        const payload = selectedEvents.map((event) => JSON.stringify(event)).join("\n") + "\n";
        fs.writeFileSync(this.transcriptPath(id), payload, "utf8");
      }
      writeJsonAtomic(this.metaPath(id), meta);
      this.index.sessions.push(this.indexEntryFrom(meta));
      this.persistIndex();
      return meta;
    } catch (error) {
      fs.rmSync(targetDir, { recursive: true, force: true });
      throw error;
    }
  }

  readMeta(id) {
    const meta = readJsonSafe(this.metaPath(id));
    if (!meta || meta.id !== id) return null;
    const resolved = this.withProject(meta);
    if (Number(meta.schemaVersion) > STORE_SCHEMA_VERSION) {
      return { ...resolved, readOnly: true };
    }
    return resolved;
  }

  // Initial discovery and legacy migration do not change the thread's sort order.
  initializeParticipants(meta, agents, mainAgentId) {
    const next = { ...meta, agents, mainAgentId };
    if (!this.readOnly && !meta.readOnly) writeJsonAtomic(this.metaPath(meta.id), next);
    return next;
  }

  updateMeta(id, patch) {
    const meta = this.readMeta(id);
    if (!meta) return null;
    if (this.readOnly || meta.readOnly) return meta;
    const next = this.withProject({ ...meta, ...patch, id, updatedAt: this.now() });
    writeJsonAtomic(this.metaPath(id), next);
    const entryIndex = this.index.sessions.findIndex((entry) => entry.id === id);
    if (entryIndex >= 0) this.index.sessions[entryIndex] = this.indexEntryFrom(next);
    else this.index.sessions.push(this.indexEntryFrom(next));
    this.persistIndex();
    return next;
  }

  renameSession(id, title) {
    const clean = sanitizeTitle(title);
    if (!clean) return this.readMeta(id);
    return this.updateMeta(id, { title: clean, autoTitle: false });
  }

  appendEvent(id, event) {
    const meta = this.readMeta(id);
    if (!meta) return null;
    if (this.readOnly || meta.readOnly) return null;
    const entry = { v: 1, ts: this.now(), ...event };
    repairAppendBoundary(this.transcriptPath(id));
    fs.appendFileSync(this.transcriptPath(id), `${JSON.stringify(entry)}\n`, "utf8");

    const patch = {};
    if (entry.kind === "message" && entry.message && !entry.message.error) {
      const message = entry.message;
      if (message.authorType !== "system") patch.preview = previewFrom(message.text);
      if (message.authorType === "user" && meta.autoTitle) {
        const title = autoTitleFrom(message.text);
        if (title) {
          patch.title = title;
          patch.autoTitle = false;
        }
      }
    }
    // The transcript is already durable. Do not make callers retry the event
    // or skip delivery when only derived metadata/index persistence failed.
    try { this.updateMeta(id, patch); }
    catch (error) { console.warn("[chat-store] Event saved; metadata update failed.", error?.code || error?.name); }
    return entry;
  }

  readTranscript(id) {
    return readJsonlTolerant(this.transcriptPath(id));
  }

  readMessages(id) {
    return this.readTranscript(id)
      .filter((event) => event && event.kind === "message" && event.message)
      .map((event) => event.message);
  }

  readMessagesPage(id, options) {
    return readMessagePage(this.transcriptPath(id), options);
  }

  getSession(id) {
    const meta = this.readMeta(id);
    if (!meta) return null;
    return { meta, messages: this.readMessages(id) };
  }

  setSessionStatus(id, status) {
    return this.updateMeta(id, { status });
  }

  // What the user has not looked at yet: a finished turn, a failed one, or an approval request.
  // Seeing or clearing it is not activity, so updatedAt (the sidebar order) stays as it was.
  setSessionAttention(id, attention) {
    const value = ATTENTION_KINDS.has(attention) ? attention : null;
    const meta = this.readMeta(id);
    if (!meta || this.readOnly || meta.readOnly) return false;
    if ((meta.attention || null) === value) return false;
    const next = { ...meta };
    if (value) next.attention = value;
    else delete next.attention;
    writeJsonAtomic(this.metaPath(id), next);
    const entryIndex = this.index.sessions.findIndex((entry) => entry.id === id);
    if (entryIndex >= 0) this.index.sessions[entryIndex] = this.indexEntryFrom(next);
    this.persistIndex();
    return true;
  }

  // 앱이 실행 중 종료되면 status가 "running"으로 남습니다.
  // 다음 시작 때 중단됨으로 표시하고 시스템 메시지를 남깁니다.
  markInterruptedSessions() {
    if (this.readOnly) return;
    for (const entry of this.index.sessions) {
      if (entry.status !== "running") continue;
      const meta = this.readMeta(entry.id);
      if (!meta || meta.readOnly || meta.status !== "running") continue;
      this.appendEvent(entry.id, {
        kind: "message",
        message: {
          id: `interrupt-${entry.id}-${this.now()}`,
          ts: this.now(),
          authorType: "system",
          author: "system",
          text: uiText("이전 실행이 앱 종료로 중단되었습니다."),
        },
      });
      this.updateMeta(entry.id, { status: "interrupted", attention: "failed" });
    }
  }

  deleteSession(id) {
    if (this.readOnly || this.readMeta(id)?.readOnly) return false;
    const source = this.sessionDir(id);
    if (!fs.existsSync(source)) {
      this.index.sessions = this.index.sessions.filter((entry) => entry.id !== id);
      this.persistIndex();
      return false;
    }
    const target = path.join(this.trashRoot(), id);
    writeJsonAtomic(path.join(source, "trash.json"), { deletedAt: this.now() });
    fs.rmSync(target, { recursive: true, force: true });
    try {
      fs.renameSync(source, target);
    } catch {
      // Windows에서 파일이 잠겨 rename이 실패하면 복사 후 삭제로 대체합니다.
      fs.cpSync(source, target, { recursive: true });
      fs.rmSync(source, { recursive: true, force: true });
    }
    try {
      writeJsonAtomic(path.join(target, "trash.json"), { deletedAt: this.now() });
    } catch {}
    this.index.sessions = this.index.sessions.filter((entry) => entry.id !== id);
    this.persistIndex();
    return true;
  }

  listTrash() {
    let ids = [];
    try {
      ids = fs.readdirSync(this.trashRoot());
    } catch {
      return [];
    }
    const entries = [];
    for (const id of ids) {
      const meta = readJsonSafe(path.join(this.trashRoot(), id, "meta.json"));
      const trashInfo = readJsonSafe(path.join(this.trashRoot(), id, "trash.json"));
      if (!meta) continue;
      entries.push({
        id,
        title: meta.title || DEFAULT_SESSION_TITLE,
        deletedAt: trashInfo?.deletedAt || 0,
      });
    }
    return entries.sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0));
  }

  restoreSession(id) {
    if (this.readOnly) return null;
    const source = path.join(this.trashRoot(), id);
    const target = this.sessionDir(id);
    if (!fs.existsSync(source) || fs.existsSync(target)) return null;
    if (Number(readJsonSafe(path.join(source, "meta.json"))?.schemaVersion) > STORE_SCHEMA_VERSION) return null;
    try {
      fs.renameSync(source, target);
    } catch {
      fs.cpSync(source, target, { recursive: true });
      fs.rmSync(source, { recursive: true, force: true });
    }
    fs.rmSync(path.join(target, "trash.json"), { force: true });
    const meta = this.readMeta(id);
    if (!meta) return null;
    writeJsonAtomic(this.metaPath(id), meta);
    this.index.sessions.push(this.indexEntryFrom(meta));
    this.persistIndex();
    return meta;
  }

  purgeTrash() {
    if (this.readOnly) return;
    const cutoff = this.now() - this.trashRetentionMs;
    for (const entry of this.listTrash()) {
      if ((entry.deletedAt || 0) < cutoff) {
        fs.rmSync(path.join(this.trashRoot(), entry.id), { recursive: true, force: true });
      }
    }
  }

  sessionAttachmentsSize(id) {
    let total = 0;
    let files = [];
    try {
      files = fs.readdirSync(this.attachmentsDir(id));
    } catch {
      return 0;
    }
    for (const name of files) {
      try {
        const stat = fs.statSync(path.join(this.attachmentsDir(id), name));
        if (stat.isFile()) total += stat.size;
      } catch {}
    }
    return total;
  }
}

module.exports = {
  ChatStore,
  STORE_SCHEMA_VERSION,
  DEFAULT_SESSION_TITLE,
  defaultRoot,
  writeJsonAtomic,
  readJsonlTolerant,
};
