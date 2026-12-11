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
  store.deleteFolder(p.id, f.id);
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
