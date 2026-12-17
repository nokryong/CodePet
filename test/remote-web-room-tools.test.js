const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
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
  assert.ok((await client.listRooms()).rooms.some(room => room.id === forkId));

  await call("sessionsSetArchived", { sessionId: forkId, archived: true });
  assert.equal(store.readMeta(forkId).archived, true);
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
