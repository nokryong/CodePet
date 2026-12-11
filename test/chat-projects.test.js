const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { ChatStore, STORE_SCHEMA_VERSION } = require("../src/chat/chat-store");
const capabilities = require("../src/providers/provider-capabilities");

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-projects-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // mkdirSync's return value is not a reliable path on every Windows runner; resolve the path itself.
  const workspaceDir = path.join(root, "workspace");
  fs.mkdirSync(workspaceDir, { recursive: true });
  const workspace = fs.realpathSync(workspaceDir);
  const storeRoot = path.join(root, "store");
  return { workspace, storeRoot };
}

function projectIpc(t, storeRoot, dialog, getGeneralSettings) {
  t.mock.method(capabilities, "createCapabilityService", () => ({
    defs: [], getRecord: () => null, discover: async () => [],
  }));
  const ipcModule = require.resolve("../src/chat/chat-ipc");
  const { createChatFeature } = require(ipcModule);
  const handlers = new Map();
  const feature = createChatFeature({ storeRoot, getGeneralSettings, electron: {
    ipcMain: { handle: (name, handler) => handlers.set(name, handler), on() {} },
    dialog, BrowserWindow: class {}, shell: {},
  } });
  t.after(() => {
    feature.shutdown();
    delete require.cache[ipcModule];
  });
  feature.registerIpcHandlers();
  return (channel, data) => handlers.get(`chat:${channel}`)({}, data);
}

test('folder IPC persists collapse states, validates creation before side effects, and archives without changing recency', async t => {
  const { workspace, storeRoot } = fixture(t);
  const invoke = projectIpc(t, storeRoot, { async showOpenDialog() { return { filePaths: [workspace] }; } });
  const { project } = await invoke('projects:create');
  const { folder: a } = await invoke('folders:create', { projectId: project.id, name: 'A' });
  const { folder: b } = await invoke('folders:create', { projectId: project.id, name: 'B' });
  await invoke('folders:set-collapsed', { projectId: project.id, folderId: a.id, collapsed: true });
  await invoke('folders:set-collapsed', { projectId: project.id, folderId: b.id, collapsed: false });
  await invoke('folders:rename', { projectId: project.id, folderId: b.id, name: 'Renamed' });
  const saved = JSON.parse(fs.readFileSync(path.join(storeRoot, 'config.json'), 'utf8')).projects[0].folders;
  assert.deepEqual(saved.map(f => f.collapsed), [true, false]);
  assert.equal((await invoke('folders:set-collapsed', { projectId: project.id, folderId: a.id, collapsed: 'false' })).ok, false);
  const before = (await invoke('state')).sessions.length;
  assert.equal((await invoke('sessions:create', { projectId: project.id, folderId: 'missing' })).ok, false);
  assert.equal((await invoke('state')).sessions.length, before, 'invalid folder creates no orphan thread');
  const created = await invoke('sessions:create', { projectId: project.id, folderId: a.id });
  const id = created.activeSessionId;
  assert.equal(created.session.meta.folderId, a.id);
  await invoke('sidebar:update', { type: 'pin', id, pinned: true });
  const updatedAt = created.sessions.find(s => s.id === id).updatedAt;
  await invoke('sessions:set-archived', { sessionId: id, archived: true });
  const selected = await invoke('sessions:select', { sessionId: id });
  assert.equal(selected.session.meta.archived, true);
  assert.equal(selected.sessions.find(s => s.id === id).updatedAt, updatedAt);
  assert.deepEqual(selected.sidebarLayout.pinned, []);
  assert.equal(selected.projects[0].folders[0].collapsed, true, 'selecting a thread never opens its folder');
  await invoke('sessions:set-folder', { sessionId: id, folderId: b.id });
  await invoke('folders:delete', { projectId: project.id, folderId: b.id });
  const final = (await invoke('state')).sessions.find(s => s.id === id);
  assert.equal(final.folderId, null); assert.equal(final.archived, true);
});

test("folder deletion IPC returns committed state and a warning when index persistence fails", async t => {
  const { workspace, storeRoot } = fixture(t);
  const invoke = projectIpc(t, storeRoot, { async showOpenDialog() { return { filePaths: [workspace] }; } });
  const { project } = await invoke("projects:create");
  const { folder } = await invoke("folders:create", { projectId: project.id, name: "Delete" });
  const created = await invoke("sessions:create", { projectId: project.id, folderId: folder.id });
  const id = created.activeSessionId;
  const updatedAt = created.sessions.find(entry => entry.id === id).updatedAt;
  const indexPath = path.join(storeRoot, "index.json");
  const index = fs.readFileSync(indexPath, "utf8");
  const rename = fs.renameSync;
  const mock = t.mock.method(fs, "renameSync", (from, to) => {
    if (to === indexPath) throw new Error("fixture index write failure");
    return rename(from, to);
  });
  const result = await invoke("folders:delete", { projectId: project.id, folderId: folder.id });
  assert.equal(result.ok, true);
  assert.equal(result.indexWarning, "폴더를 삭제했지만 인덱스 저장에 실패했습니다. 앱을 다시 열면 자동으로 복구됩니다.");
  assert.equal(Object.hasOwn(result, "error"), false);
  assert.deepEqual(result.projects.find(entry => entry.id === project.id).folders, []);
  assert.equal(result.sessions.find(entry => entry.id === id).folderId, null);
  assert.equal(result.sessions.find(entry => entry.id === id).updatedAt, updatedAt);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(storeRoot, "config.json"), "utf8")).projects[0].folders, []);
  assert.equal(fs.readFileSync(indexPath, "utf8"), index);
  mock.mock.restore();
});

test("folder deletion IPC still returns failure and unchanged state when catalog persistence fails", async t => {
  const { workspace, storeRoot } = fixture(t);
  const invoke = projectIpc(t, storeRoot, { async showOpenDialog() { return { filePaths: [workspace] }; } });
  const { project } = await invoke("projects:create");
  const { folder } = await invoke("folders:create", { projectId: project.id, name: "Keep" });
  const configPath = path.join(storeRoot, "config.json");
  const config = fs.readFileSync(configPath, "utf8");
  const rename = fs.renameSync;
  const mock = t.mock.method(fs, "renameSync", (from, to) => {
    if (to === configPath) throw new Error("fixture catalog write failure");
    return rename(from, to);
  });
  const result = await invoke("folders:delete", { projectId: project.id, folderId: folder.id });
  assert.equal(result.ok, false);
  assert.match(result.error, /fixture catalog write failure/);
  assert.equal(Object.hasOwn(result, "indexWarning"), false);
  assert.equal(fs.readFileSync(configPath, "utf8"), config);
  mock.mock.restore();
  assert.equal((await invoke("state")).projects[0].folders[0].id, folder.id);
});

test("new threads use live permission and Worktree defaults when a Git project is selected", async (t) => {
  const { workspace, storeRoot } = fixture(t);
  const git = (...args) => execFileSync("git", args, { cwd: workspace, stdio: "pipe" });
  git("init", "-q");
  const settings = { defaultPermissionMode: "workspace-write", defaultWorkspaceMode: "worktree" };
  const invoke = projectIpc(t, storeRoot, { async showOpenDialog() { return { filePaths: [workspace] }; } }, () => settings);
  const { project } = await invoke("projects:create");
  const unborn = await invoke("sessions:create", { projectId: project.id });
  assert.match(unborn.worktreeNotice, /첫 커밋/);
  assert.equal(unborn.session.meta.permissionMode, "chat");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-qm", "Initial");

  const blank = await invoke("sessions:create");
  assert.equal(blank.session.meta.permissionMode, "chat");
  const assigned = await invoke("sessions:set-project", { sessionId: blank.activeSessionId, projectId: project.id });
  assert.equal(assigned.meta.permissionMode, "workspace-write");
  assert.equal(path.basename(assigned.meta.workspace), blank.activeSessionId);
  assert.ok(fs.existsSync(path.join(assigned.meta.workspace, ".git")));

  settings.defaultPermissionMode = "workspace-read";
  const nested = await invoke("sessions:create", { inheritProject: true });
  assert.equal(nested.session.meta.permissionMode, "workspace-read");
  assert.notEqual(nested.session.meta.worktree.branch, assigned.meta.worktree.branch);
  const older = await invoke("sessions:select", { sessionId: blank.activeSessionId });
  assert.equal(older.session.meta.permissionMode, "workspace-write");
});

test("legacy workspaces migrate once by normalized path and survive index rebuild", (t) => {
  const { workspace, storeRoot } = fixture(t);
  let store = new ChatStore({ root: storeRoot }).init();
  t.after(() => store.close());
  const alternate = process.platform === "win32" ? workspace.toUpperCase() : workspace;
  const first = store.createSession({ workspace, permissionMode: "workspace-read" });
  const second = store.createSession({ workspace: `${alternate}${path.sep}.` });
  const independent = store.createSession({ workspace, projectId: null });
  for (const { projectId: _projectId, ...legacy } of [first, second]) {
    fs.writeFileSync(store.metaPath(legacy.id), JSON.stringify(legacy));
  }

  store.close();
  store = new ChatStore({ root: storeRoot }).init();
  const [project] = store.listProjects();
  assert.equal(store.listProjects().length, 1);
  assert.equal(project.name, "workspace");
  assert.equal(store.readMeta(first.id).projectId, project.id);
  assert.equal(store.readMeta(second.id).projectId, project.id);
  assert.equal(store.readMeta(second.id).workspace, workspace);
  assert.equal(store.readMeta(second.id).updatedAt, second.updatedAt);
  assert.equal(store.readMeta(first.id).permissionMode, "workspace-read");
  assert.equal(store.readMeta(independent.id).projectId, null);
  assert.equal(store.createProject(workspace).id, project.id);

  const renamed = store.updateProject(project.id, { name: " 새   이름 ", collapsed: true });
  assert.equal(renamed.name, "새 이름");
  store.close();
  fs.writeFileSync(store.indexPath(), "bad index");
  store = new ChatStore({ root: storeRoot }).init();
  assert.deepEqual(store.listProjects(), [renamed]);
  assert.deepEqual(JSON.parse(fs.readFileSync(store.indexPath(), "utf8")).projects, [renamed]);
  assert.equal(store.readMeta(second.id).projectId, project.id);
});

test("removing a project detaches threads and preserves their data and workspace", (t) => {
  const { workspace, storeRoot } = fixture(t);
  let store = new ChatStore({ root: storeRoot }).init();
  t.after(() => store.close());
  const project = store.createProject(workspace);
  const current = store.createSession({ projectId: project.id, workspace: "ignored", permissionMode: "workspace-read" });
  const trashed = store.createSession({ projectId: project.id });
  store.appendEvent(current.id, { kind: "message", message: { id: "m1", authorType: "user", text: "keep me" } });
  store.deleteSession(trashed.id);
  assert.throws(() => store.createSession({ projectId: "missing" }), /프로젝트를 찾을 수 없습니다/);
  assert.equal(store.updateMeta(current.id, { workspace: "also ignored" }).workspace, workspace);

  store.deleteProject(project.id);
  assert.equal(store.listSessions()[0].projectId, null);
  assert.equal(store.readMeta(current.id).projectId, null);
  assert.equal(store.readMeta(current.id).workspace, workspace);
  assert.equal(store.readMeta(current.id).permissionMode, "workspace-read");
  assert.equal(store.readMessages(current.id)[0].text, "keep me");
  assert.equal(store.restoreSession(trashed.id).projectId, null);

  const replacement = store.createProject(workspace);
  assert.notEqual(replacement.id, project.id);
  store.close();
  store = new ChatStore({ root: storeRoot }).init();
  assert.deepEqual(store.listProjects(), [replacement]);
  assert.ok(store.listSessions().every((thread) => thread.projectId === null && thread.workspace === workspace));
});

test("project IPC drives folder selection, thread creation, group state and removal", async (t) => {
  const { workspace, storeRoot } = fixture(t);
  let selectedPath = null;
  let pickerCalls = 0;
  const invoke = projectIpc(t, storeRoot, {
    async showOpenDialog(options) {
      assert.deepEqual(options.properties, ["openDirectory"]);
      pickerCalls++;
      return selectedPath ? { filePaths: [selectedPath] } : { canceled: true };
    },
  });

  assert.deepEqual(await invoke("projects:create", { path: workspace }), { ok: true, canceled: true });
  selectedPath = workspace;
  const { project } = await invoke("projects:create");
  assert.equal(project.path, workspace);
  const renamed = await invoke("projects:rename", { projectId: project.id, name: "연구" });
  assert.equal(renamed.project.name, "연구");
  const collapsed = await invoke("projects:set-collapsed", { projectId: project.id, collapsed: true });
  assert.equal(collapsed.project.collapsed, true);
  assert.equal((await invoke("projects:set-collapsed", { projectId: project.id, collapsed: "yes" })).ok, false);

  const independent = await invoke("sessions:create");
  assert.equal(independent.session.meta.projectId, null);
  assert.equal((await invoke("sessions:create", { projectId: "missing" })).ok, false);
  const nested = await invoke("sessions:create", { projectId: project.id });
  assert.equal(nested.session.meta.projectId, project.id);
  assert.equal(nested.session.meta.workspace, workspace);
  assert.equal(nested.projects[0].collapsed, false);
  assert.equal((await invoke("workspace:choose", { sessionId: nested.activeSessionId })).ok, false);
  assert.equal((await invoke("workspace:clear", { sessionId: nested.activeSessionId })).ok, false);
  assert.equal(pickerCalls, 2);

  const removed = await invoke("projects:delete", { projectId: project.id });
  assert.deepEqual(removed.projects, []);
  assert.equal(removed.activeSessionId, nested.activeSessionId);
  assert.ok(removed.sessions.every((thread) => thread.projectId === null));
  const cleared = await invoke("workspace:clear", { sessionId: nested.activeSessionId });
  assert.equal(cleared.meta.workspace, null);
});

test("read-only project IPC refuses changes before opening the system picker", async (t) => {
  const { storeRoot } = fixture(t);
  fs.mkdirSync(storeRoot);
  fs.writeFileSync(path.join(storeRoot, "config.json"), JSON.stringify({ schemaVersion: STORE_SCHEMA_VERSION + 1 }));
  let pickerCalls = 0;
  const invoke = projectIpc(t, storeRoot, { showOpenDialog() { pickerCalls++; } });

  for (const action of ["create", "rename", "choose-folder", "set-collapsed", "delete"]) {
    const result = await invoke(`projects:${action}`, { projectId: "p1", name: "test", collapsed: true });
    assert.equal(result.ok, false);
    assert.match(result.error, /읽기 전용/);
  }
  assert.equal(pickerCalls, 0);
});

test("an empty thread can select a project in place, and sending locks its workspace", async (t) => {
  const { workspace, storeRoot } = fixture(t);
  const invoke = projectIpc(t, storeRoot, {
    async showOpenDialog() { return { filePaths: [workspace] }; },
  });
  const { project } = await invoke("projects:create");
  const { activeSessionId: sessionId } = await invoke("sessions:create");
  const assigned = await invoke("sessions:set-project", { sessionId, projectId: project.id });
  assert.equal(assigned.meta.id, sessionId);
  assert.equal(assigned.meta.projectId, project.id);
  assert.equal(assigned.meta.workspace, workspace);
  assert.equal(assigned.sessions.length, 1);
  const inherited = await invoke("sessions:create", { inheritProject: true });
  assert.equal(inherited.session.meta.projectId, project.id);
  await invoke("sessions:select", { sessionId });
  const detached = await invoke("sessions:set-project", { sessionId, projectId: null });
  assert.equal(detached.meta.projectId, null);
  assert.equal(detached.meta.workspace, null);
  assert.equal((await invoke("sessions:set-project", { sessionId, projectId: "missing" })).ok, false);
  const sent = await invoke("send", { sessionId, text: "Hello there" });
  assert.equal(sent.ok, true);
  const locked = await invoke("sessions:set-project", { sessionId, projectId: project.id });
  assert.equal(locked.ok, false);
  assert.match(locked.error, /메시지/);
});

test("changing a project folder updates non-worktree threads, preserves worktrees, and rejects duplicates", async (t) => {
  const { workspace: workspaceA, storeRoot } = fixture(t);
  const parentDir = path.dirname(workspaceA);
  const workspaceBDir = path.join(parentDir, "workspace-b");
  const workspaceOtherDir = path.join(parentDir, "workspace-other");
  fs.mkdirSync(workspaceBDir, { recursive: true });
  fs.mkdirSync(workspaceOtherDir, { recursive: true });
  const workspaceB = fs.realpathSync(workspaceBDir);
  const workspaceOther = fs.realpathSync(workspaceOtherDir);

  const git = (...args) => execFileSync("git", args, { cwd: workspaceA, stdio: "pipe" });
  git("init", "-q");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-qm", "Initial");

  let nextPick = workspaceA;
  let lastDialogOptions = null;
  const settings = { defaultPermissionMode: "workspace-read", defaultWorkspaceMode: "local" };
  const invoke = projectIpc(t, storeRoot, {
    async showOpenDialog(options) {
      lastDialogOptions = options;
      return nextPick ? { filePaths: [nextPick] } : { canceled: true };
    },
  }, () => settings);

  const { project } = await invoke("projects:create");
  nextPick = workspaceOther;
  const { project: otherProject } = await invoke("projects:create");
  assert.notEqual(otherProject.id, project.id);

  const localThread = await invoke("sessions:create", { projectId: project.id });
  assert.equal(localThread.session.meta.workspace, workspaceA);

  settings.defaultWorkspaceMode = "worktree";
  const wtThread = await invoke("sessions:create", { projectId: project.id });
  const wtWorkspace = wtThread.session.meta.workspace;
  assert.ok(wtThread.session.meta.worktree);
  assert.notEqual(wtWorkspace, workspaceA);

  await invoke("sessions:select", { sessionId: localThread.activeSessionId });

  nextPick = null;
  assert.deepEqual(await invoke("projects:choose-folder", { projectId: project.id }), { ok: true, canceled: true });
  assert.equal(lastDialogOptions.defaultPath, workspaceA);

  nextPick = workspaceOther;
  const duplicate = await invoke("projects:choose-folder", { projectId: project.id });
  assert.equal(duplicate.ok, false);
  assert.match(duplicate.error, /이미 .* 프로젝트에 연결된 폴더/);

  nextPick = workspaceB;
  const moved = await invoke("projects:choose-folder", { projectId: project.id });
  assert.equal(moved.ok, true);
  assert.equal(moved.project.path, workspaceB);
  assert.equal(moved.meta.id, localThread.activeSessionId);
  assert.equal(moved.meta.workspace, workspaceB);
  assert.equal(moved.sessions.find((s) => s.id === localThread.activeSessionId).workspace, workspaceB);
  assert.equal(moved.sessions.find((s) => s.id === wtThread.activeSessionId).workspace, wtWorkspace);

  const reloaded = await invoke("sessions:select", { sessionId: localThread.activeSessionId });
  assert.equal(reloaded.session.meta.workspace, workspaceB);
  const reloadedWt = await invoke("sessions:select", { sessionId: wtThread.activeSessionId });
  assert.equal(reloadedWt.session.meta.workspace, wtWorkspace);
});
