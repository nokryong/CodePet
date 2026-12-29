const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { execFileSync } = require("node:child_process");
const { ChatMemoryStore } = require("../src/chat/chat-memory-store");
const { remoteSettingsFixture } = require("./helpers/remote-settings");
const { createRemoteClient } = require("../src/remote-web/protocol-client");

// These follow the calls the phone app makes: select the thread for this device first, then act.
async function phone(t, fixture) {
  const client = createRemoteClient(await fixture.pair("Phone"));
  const call = (method, args = {}) => client.invoke(method, args);
  return { client, call };
}

test("new phone and mirrored threads and participants follow the host default just like desktop", async t => {
  const general = { defaultPermissionMode: "workspace-write", defaultToolApproval: "full" };
  const fixture = await remoteSettingsFixture(t, { participants: true, general });
  const { store, root } = fixture;
  const { id: projectId } = store.createProject(root);
  const { client, call } = await phone(t, fixture);
  const mobile = await client.createRoom({ projectId });
  const desktop = await call("sessionsCreate", { projectId });
  for (const sessionId of [mobile.room.id, desktop.activeSessionId]) {
    assert.equal(store.readMeta(sessionId).agents.codex.toolApproval, "default");
    await call("sessionsSelect", { sessionId });
    await call("agentAdd", { sessionId, providerId: "claude", profileKey: "" });
    assert.equal(store.readMeta(sessionId).agents.claude.toolApproval, "default");
    const agents = (await client.getRoom(sessionId)).room.agents;
    assert.equal(agents.find(a => a.id === "codex").toolApproval, "full");
    assert.equal(agents.find(a => a.id === "claude").toolApproval, "full");
  }
});

test("an explicitly restricted device cannot inherit or reactivate a stronger host default", async t => {
  const fixture = await remoteSettingsFixture(t, { participants: true,
    general: { defaultPermissionMode: "workspace-write", defaultToolAutoApprove: true } });
  const { store, root, ipc } = fixture;
  const { id: projectId } = store.createProject(root);
  const device = await fixture.pair("Restricted");
  await device.grant(false);
  const client = createRemoteClient(device);
  const call = (method, args = {}) => client.invoke(method, args);
  const local = await ipc("sessions:create", { projectId });
  assert.equal(local.session.agents.find(a => a.id === "codex").toolApproval, "auto");
  const legacy = await client.createRoom({ projectId });
  const desktop = await call("sessionsCreate", { projectId });
  const blank = await call("sessionsCreate");
  await call("sessionSetProject", { sessionId: blank.activeSessionId, projectId });
  for (const id of [legacy.room.id, desktop.activeSessionId, blank.activeSessionId]) {
    const meta = store.readMeta(id);
    assert.equal(meta.permissionMode, "workspace-write");
    assert.ok(!meta.agents.codex.autoApprove);
    assert.notEqual(meta.agents.codex.toolApproval, "default");
  }
  await call("sessionsSelect", { sessionId: local.activeSessionId });
  await call("agentAdd", { sessionId: local.activeSessionId, providerId: "claude", profileKey: "" });
  assert.ok(!store.readMeta(local.activeSessionId).agents.claude.autoApprove);
  const sessionId = local.activeSessionId;
  await call("sessionSetProject", { sessionId, projectId: null });
  await assert.rejects(call("sessionSetProject", { sessionId, projectId }), /자동 승인/);
  assert.equal(store.readMeta(sessionId).permissionMode, "chat");
  await call("agentConfigure", { sessionId, agentId: "codex", patch: { autoApprove: false } });
  await call("sessionSetProject", { sessionId, projectId });
  assert.equal(store.readMeta(sessionId).permissionMode, "workspace-write");
});

test("phone corrects and pins personal and project memories through the thread it selected", async t => {
  const fixture = await remoteSettingsFixture(t);
  const { store, root, sessionId, local } = fixture;
  const { id: projectId } = store.createProject(root);
  store.updateMeta(sessionId, { projectId });
  const memories = ChatMemoryStore.forChatStore(store);
  const personal = memories.remember("user", { type: "preference", text: "답변은 짧게" }).memory;
  const project = memories.remember(projectId, { type: "procedure", text: "배포 전 스모크" }).memory;
  const { client, call } = await phone(t, fixture);
  await call("sessionsSelect", { sessionId });

  await call("memoriesPin", { sessionId, projectId: null, scope: "user", id: personal.id, rev: personal.rev, pinned: true });
  const pinned = (await client.listMemories({ scope: "user" })).memories.find(m => m.id === personal.id);
  assert.equal(pinned.pinned, true);
  // A correction may supersede the record, so follow the id the PC returns.
  const corrected = await call("memoriesCorrect", { sessionId, projectId: null, scope: "user", id: personal.id, rev: pinned.rev,
    text: "답변은 짧고 정확하게", type: "preference" });
  const personalNow = (await client.listMemories({ scope: "user" })).memories.find(m => m.id === corrected.memory.id);
  assert.equal(personalNow.text, "답변은 짧고 정확하게");

  const projectFix = await call("memoriesCorrect", { sessionId, projectId, scope: "project", id: project.id, rev: project.rev,
    text: "배포 전 Windows 스모크", type: "procedure" });
  const updated = (await client.listMemories({ scope: "project", projectId })).memories.find(m => m.id === projectFix.memory.id);
  assert.equal(updated.text, "배포 전 Windows 스모크");
  // A project memory cannot be edited through a thread of another project.
  await assert.rejects(call("memoriesPin", { sessionId, projectId: null, scope: "project", id: project.id, pinned: true }));
  assert.equal(store.getConfig().activeSessionId, local, "the PC user's thread must not move");
});

test("phone forks at a message and archives a thread without moving the PC's selection", async t => {
  const fixture = await remoteSettingsFixture(t);
  const { store, sessionId, local } = fixture;
  for (const [index, text] of ["first", "second"].entries()) {
    store.appendEvent(sessionId, { kind: "message", message: { id: "m" + index, ts: 10 + index, authorType: "user", author: "user", text } });
  }
  const [first] = store.readMessagesPage(sessionId).messages;
  const { client, call } = await phone(t, fixture);

  const fork = await call("sessionsFork", { sessionId, untilMessageId: first.id });
  const forkId = fork.session.meta.id;
  assert.notEqual(forkId, sessionId);
  assert.deepEqual((await client.listMessages(forkId)).messages.map(m => m.text), ["first"]);
  const checkArchive = async expected => {
    const { rooms } = await client.listRooms();
    assert.equal(rooms.find(room => room.id === forkId)?.archived, expected);
    assert.equal((await client.getRoom(forkId)).room.archived, expected);
  };
  await checkArchive(false);
  for (const archived of [true, false]) {
    await call("sessionsSetArchived", { sessionId: forkId, archived });
    assert.equal(store.readMeta(forkId).archived, archived);
    await checkArchive(archived);
  }
  assert.equal(store.getConfig().activeSessionId, local);
});

test("phone hands the selected thread's Markdown to Android without opening a host picker", async t => {
  const fixture = await remoteSettingsFixture(t);
  const { store, sessionId, local } = fixture;
  for (const [id, text] of [[sessionId, "휴대폰 대화"], [local, "PC 대화"]]) {
    store.appendEvent(id, { kind: "message", message: { id: "m1", ts: 10, authorType: "user", author: "user", text } });
  }
  const { call } = await phone(t, fixture);
  const saved = [];
  const page = { CodePetAndroid: { saveMarkdown: (...args) => saved.push(args) } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../src/remote-web/host-tools.js"), "utf8"), page);
  page.codepetHostTools.save(await call("sessionExport", { sessionId }));
  assert.equal(saved.length, 1);
  const [name, markdown] = saved[0];
  assert.match(name, /\.md$/i);
  assert.match(markdown, /휴대폰 대화/);
  assert.doesNotMatch(markdown, /PC 대화/);
  assert.equal(store.getConfig().activeSessionId, local);
});

test("phone reviews changes, comments on a line, and stages or reverts single hunks", async t => {
  const fixture = await remoteSettingsFixture(t);
  const { store, root, sessionId } = fixture;
  const cwd = path.join(root, "workspace");
  fs.mkdirSync(cwd);
  const git = (...args) => execFileSync("git", args, { cwd, stdio: "pipe", encoding: "utf8" });
  git("init", "-q");
  const write = (file, text) => fs.writeFileSync(path.join(cwd, file), text + "\n");
  write("a.txt", "one");
  write("b.txt", "two");
  git("add", ".");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "base");
  write("a.txt", "one edited");
  write("b.txt", "two edited");
  store.updateMeta(sessionId, { workspace: cwd });
  const { call } = await phone(t, fixture);
  await call("sessionsSelect", { sessionId });

  const changes = await call("workspaceChanges", { sessionId });
  assert.deepEqual(changes.files.map(file => file.path).sort(), ["a.txt", "b.txt"]);
  const diff = await call("workspaceDiff", { sessionId, path: "a.txt" });
  const row = diff.diff.split("\n").indexOf("+one edited");
  const comment = { scope: "working", token: diff.commentTokens.working, row, text: "looks fine" };
  const posted = await call("commentWorkspaceDiff", { sessionId, path: "a.txt", comment });
  const reloaded = await call("workspaceDiff", { sessionId, path: "a.txt" });
  assert.deepEqual(reloaded.comments.map(entry => entry.text), ["looks fine"]);
  await call("commentWorkspaceDiff", { sessionId, path: "a.txt", comment: { removeId: posted.comment.id } });
  assert.deepEqual((await call("workspaceDiff", { sessionId, path: "a.txt" })).comments, []);

  const staged = await call("applyWorkspaceHunk", { sessionId, path: "a.txt", token: diff.review.token, hunk: 0, action: "stage" });
  assert.equal(staged.changed, true);
  assert.match(git("diff", "--cached"), /\+one edited/);
  // The phone refreshes its listing after each hunk, then reverts the other file.
  await call("workspaceChanges", { sessionId });
  const other = await call("workspaceDiff", { sessionId, path: "b.txt" });
  await call("applyWorkspaceHunk", { sessionId, path: "b.txt", token: other.review.token, hunk: 0, action: "revert" });
  assert.match(fs.readFileSync(path.join(cwd, "b.txt"), "utf8"), /^two\r?\n$/);
});
