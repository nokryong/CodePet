const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { ChatStore } = require("../src/chat/chat-store");
const { threadGroup } = require("../src/chat-sidebar-layout");

function makeStore(options = {}) {
  const root = options.root || fs.mkdtempSync(path.join(os.tmpdir(), "codepet-folders-"));
  return new ChatStore({ root, ...options }).init();
}

test("folders live inside a project and survive restart", () => {
  const store = makeStore();
  const root = store.root;
  const project = store.createProject(path.join(root, "project-a"));
  const folder = store.createFolder(project.id, "  Old work ");
  assert.equal(folder.name, "Old work");
  assert.throws(() => store.createFolder(project.id, "old WORK"), /./);
  assert.throws(() => store.createFolder(project.id, "   "), /./);
  store.renameFolder(project.id, folder.id, "Archive 2025");
  store.setFolderCollapsed(project.id, folder.id, true);
  store.close();

  const reopened = makeStore({ root });
  const [saved] = reopened.listProjects();
  assert.deepEqual(saved.folders.map(({ name, collapsed }) => ({ name, collapsed })), [{ name: "Archive 2025", collapsed: true }]);
  reopened.close();
});

test("threads move between folders without touching recency and fall back to the root", () => {
  let time = 1000;
  const store = makeStore({ now: () => ++time });
  const project = store.createProject(path.join(store.root, "project-a"));
  const other = store.createProject(path.join(store.root, "project-b"));
  const folder = store.createFolder(project.id, "Docs");
  const thread = store.createSession({ title: "t", projectId: project.id });
  const standalone = store.createSession({ title: "s" });
  const before = store.readMeta(thread.id).updatedAt;

  store.setSessionFolder(thread.id, folder.id);
  assert.equal(store.readMeta(thread.id).folderId, folder.id);
  assert.equal(store.readMeta(thread.id).updatedAt, before);
  assert.equal(store.listSessions().find(({ id }) => id === thread.id).folderId, folder.id);
  assert.throws(() => store.setSessionFolder(standalone.id, folder.id), /./);
  assert.throws(() => store.setSessionFolder(thread.id, "missing"), /./);

  // A folder belongs to one project; switching projects drops it.
  store.updateMeta(thread.id, { projectId: other.id });
  assert.equal(store.readMeta(thread.id).folderId, null);

  store.updateMeta(thread.id, { projectId: project.id });
  store.setSessionFolder(thread.id, folder.id);
  store.deleteFolder(project.id, folder.id);
  assert.equal(store.readMeta(thread.id).folderId, null);
  assert.equal(store.listSessions().find(({ id }) => id === thread.id).folderId, null);
  assert.equal(store.listProjects()[0].folders.length, 0);
  store.close();
});

test("archiving hides state but keeps data, unpins and survives restart", () => {
  const store = makeStore();
  const root = store.root;
  const project = store.createProject(path.join(root, "project-a"));
  const thread = store.createSession({ title: "t", projectId: project.id });
  store.updateSidebarLayout({ type: "pin", id: thread.id, pinned: true });
  store.appendEvent(thread.id, { kind: "message", message: { id: "m1", authorType: "user", text: "hello" } });

  store.setSessionArchived(thread.id, true);
  assert.equal(store.listSessions()[0].archived, true);
  assert.deepEqual(store.getSidebarLayout().pinned, []);
  assert.equal(store.readMessages(thread.id).length, 1);

  // New activity must not silently un-archive the thread.
  store.appendEvent(thread.id, { kind: "message", message: { id: "m2", authorType: "user", text: "again" } });
  assert.equal(store.readMeta(thread.id).archived, true);
  store.close();

  const reopened = makeStore({ root });
  assert.equal(reopened.listSessions()[0].archived, true);
  reopened.setSessionArchived(thread.id, false);
  assert.equal(reopened.listSessions()[0].archived, false);
  assert.throws(() => reopened.setSessionArchived(thread.id, "yes"), /./);
  reopened.close();
});

test("threads in a folder reorder as their own group", () => {
  const projects = new Set(["p"]);
  assert.equal(threadGroup({ projectId: "p" }, projects), "p");
  assert.equal(threadGroup({ projectId: "p", folderId: "f" }, projects), "p:f");
  assert.equal(threadGroup({ projectId: "gone", folderId: "f" }, projects), "standalone");
});

test('collapsed and expanded folders persist immediately through edits, rebuild, and multiple restarts', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codepet-folder-restart-'));
  let store = makeStore({ root });
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const p = store.createProject(path.join(root, 'project'));
  const a = store.createFolder(p.id, 'A'), b = store.createFolder(p.id, 'B');
  for (const collapsed of [true, false, true, false]) {
    store.setFolderCollapsed(p.id, a.id, collapsed);
    store.setFolderCollapsed(p.id, b.id, !collapsed);
    const saved = JSON.parse(fs.readFileSync(store.configPath(), 'utf8')).projects[0].folders;
    assert.deepEqual(saved.map(folder => folder.collapsed), [collapsed, !collapsed]);
    store.renameFolder(p.id, b.id, `B ${collapsed}`);
    store.updateProject(p.id, { name: `Project ${collapsed}`, path: path.join(root, `moved-${collapsed}`) });
    store.rebuildIndex(store.listProjects());
    store.close(); store = makeStore({ root });
    assert.deepEqual(store.listProjects()[0].folders.map(folder => folder.collapsed), [collapsed, !collapsed]);
  }
  assert.throws(() => store.setFolderCollapsed(p.id, a.id, 'false'), /올바르지/);
});

test('failed atomic config writes preserve both saved and in-memory collapse states', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codepet-folder-write-fail-'));
  const store = makeStore({ root });
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const p = store.createProject(path.join(root, 'project')), f = store.createFolder(p.id, 'A');
  const before = fs.readFileSync(store.configPath(), 'utf8');
  const rename = fs.renameSync;
  const mock = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === store.configPath()) throw new Error('fixture write failure');
    return rename(from, to);
  });
  assert.throws(() => store.setFolderCollapsed(p.id, f.id, true), /fixture write failure/);
  assert.equal(store.listProjects()[0].folders[0].collapsed, false);
  assert.equal(fs.readFileSync(store.configPath(), 'utf8'), before);
  mock.mock.restore();
});

test('deleting a folder moves active and archived threads to the root without changing recency or content', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codepet-folder-delete-'));
  const store = makeStore({ root });
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const p = store.createProject(path.join(root, 'project')), f = store.createFolder(p.id, 'A');
  const ids = [false, true].map(archived => {
    const thread = store.createSession({ projectId: p.id });
    store.setSessionFolder(thread.id, f.id); store.setSessionArchived(thread.id, archived);
    return { id: thread.id, archived, updatedAt: store.readMeta(thread.id).updatedAt };
  });
  assert.deepEqual(store.deleteFolder(p.id, f.id), { deleted: true, indexWarning: null });
  for (const { id, archived, updatedAt } of ids) {
    const meta = store.readMeta(id);
    assert.equal(meta.folderId, null); assert.equal(meta.archived, archived); assert.equal(meta.updatedAt, updatedAt);
  }
});

test('folder deletion validates read-only future-schema members before changing the project catalog', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codepet-folder-future-'));
  const store = makeStore({ root });
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const p = store.createProject(path.join(root, 'project')), f = store.createFolder(p.id, 'A');
  const thread = store.createSession({ projectId: p.id }); store.setSessionFolder(thread.id, f.id);
  const raw = JSON.parse(fs.readFileSync(store.metaPath(thread.id), 'utf8'));
  fs.writeFileSync(store.metaPath(thread.id), JSON.stringify({ ...raw, schemaVersion: 999 }));
  const config = fs.readFileSync(store.configPath(), 'utf8'), meta = fs.readFileSync(store.metaPath(thread.id), 'utf8');
  assert.throws(() => store.deleteFolder(p.id, f.id), /읽기 전용/);
  assert.equal(fs.readFileSync(store.configPath(), 'utf8'), config);
  assert.equal(fs.readFileSync(store.metaPath(thread.id), 'utf8'), meta);
  assert.equal(store.listProjects()[0].folders[0].id, f.id);
});

function folderDeletionFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-folder-delete-failure-"));
  let store = makeStore({ root });
  t.after(() => {
    store.close();
    assert.ok(fs.realpathSync(root).startsWith(fs.realpathSync(os.tmpdir()) + path.sep));
    fs.rmSync(root, { recursive: true, force: true });
  });
  const project = store.createProject(path.join(root, "project"));
  const folder = store.createFolder(project.id, "Delete");
  const otherFolder = store.createFolder(project.id, "Keep");
  const members = [false, true].map(archived => {
    const { id } = store.createSession({ projectId: project.id });
    store.setSessionFolder(id, folder.id);
    store.setSessionArchived(id, archived);
    store.appendEvent(id, { kind: "message", message: { id: "m1", authorType: "user", text: "keep this message" } });
    return { id, archived, updatedAt: store.readMeta(id).updatedAt,
      rawMeta: fs.readFileSync(store.metaPath(id), "utf8"),
      transcript: fs.readFileSync(store.transcriptPath(id), "utf8") };
  });
  const other = store.createSession({ projectId: project.id });
  store.setSessionFolder(other.id, otherFolder.id);
  return { store, project, folder, otherFolder, other, members,
    reopen() { store.close(); store = makeStore({ root }); return store; } };
}

test("failed folder catalog deletion leaves memory, files and reopened membership unchanged", t => {
  const { store, project, folder, otherFolder, members, reopen } = folderDeletionFixture(t);
  const config = fs.readFileSync(store.configPath(), "utf8");
  const index = fs.readFileSync(store.indexPath(), "utf8");
  const memory = JSON.stringify({ config: store.config, index: store.index });
  const rename = fs.renameSync;
  const mock = t.mock.method(fs, "renameSync", (from, to) => {
    if (to === store.configPath()) throw new Error("fixture catalog write failure");
    return rename(from, to);
  });
  assert.throws(() => store.deleteFolder(project.id, folder.id), /fixture catalog write failure/);
  assert.equal(JSON.stringify({ config: store.config, index: store.index }), memory);
  assert.equal(fs.readFileSync(store.configPath(), "utf8"), config);
  assert.equal(fs.readFileSync(store.indexPath(), "utf8"), index);
  for (const member of members) {
    assert.equal(fs.readFileSync(store.metaPath(member.id), "utf8"), member.rawMeta);
    assert.equal(fs.readFileSync(store.transcriptPath(member.id), "utf8"), member.transcript);
  }
  mock.mock.restore();
  const reopened = reopen();
  assert.deepEqual(reopened.listProjects()[0].folders.map(entry => entry.id), [folder.id, otherFolder.id]);
  for (const member of members) {
    assert.equal(reopened.readMeta(member.id).folderId, folder.id);
    assert.equal(reopened.listSessions().find(entry => entry.id === member.id).folderId, folder.id);
    assert.equal(reopened.readMeta(member.id).updatedAt, member.updatedAt);
    assert.equal(reopened.readMeta(member.id).archived, member.archived);
    assert.equal(fs.readFileSync(reopened.transcriptPath(member.id), "utf8"), member.transcript);
  }
});

test("folder catalog deletion detaches memory before an index failure and recovers on reopening", t => {
  const { store, project, folder, otherFolder, other, members, reopen } = folderDeletionFixture(t);
  const oldIndex = fs.readFileSync(store.indexPath(), "utf8");
  const rename = fs.renameSync;
  const writes = [];
  const mock = t.mock.method(fs, "renameSync", (from, to) => {
    writes.push(to);
    if (to === store.indexPath()) throw new Error("fixture index write failure");
    return rename(from, to);
  });
  assert.deepEqual(store.deleteFolder(project.id, folder.id), { deleted: true,
    indexWarning: "폴더를 삭제했지만 인덱스 저장에 실패했습니다. 앱을 다시 열면 자동으로 복구됩니다." });
  assert.deepEqual(writes, [store.configPath(), store.indexPath()]);
  assert.deepEqual(JSON.parse(fs.readFileSync(store.configPath(), "utf8")).projects[0].folders.map(entry => entry.id), [otherFolder.id]);
  assert.equal(fs.readFileSync(store.indexPath(), "utf8"), oldIndex, "the index may lag the authoritative catalog");
  for (const member of members) {
    assert.equal(store.listSessions().find(entry => entry.id === member.id).folderId, null);
    assert.equal(store.readMeta(member.id).folderId, null);
    assert.equal(fs.readFileSync(store.metaPath(member.id), "utf8"), member.rawMeta, "deletion does not rewrite member metadata");
    assert.equal(fs.readFileSync(store.transcriptPath(member.id), "utf8"), member.transcript);
  }
  mock.mock.restore();
  const reopened = reopen();
  assert.deepEqual(reopened.listProjects()[0].folders.map(entry => entry.id), [otherFolder.id]);
  assert.equal(reopened.readMeta(other.id).folderId, otherFolder.id);
  for (const member of members) {
    const meta = reopened.readMeta(member.id);
    assert.equal(meta.folderId, null);
    assert.equal(reopened.listSessions().find(entry => entry.id === member.id).folderId, null);
    assert.equal(meta.updatedAt, member.updatedAt);
    assert.equal(meta.archived, member.archived);
    assert.equal(fs.readFileSync(reopened.transcriptPath(member.id), "utf8"), member.transcript);
  }
  assert.ok(JSON.parse(fs.readFileSync(reopened.indexPath(), "utf8")).sessions
    .filter(entry => members.some(member => member.id === entry.id)).every(entry => entry.folderId === null));
});
