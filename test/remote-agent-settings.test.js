const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { RemoteAuth } = require("../src/remote/remote-auth");
const { settingsCommand } = require("../src/remote/agent-settings-command");
const { remoteSettingsFixture } = require("./helpers/remote-settings");

test("paired mobile client manages the host roster, identities and main agent through the shared contract", async t => {
  const { createRemoteClient } = require("../src/remote-web/protocol-client");
  const { pair, sessionId, local, store } = await remoteSettingsFixture(t, { participants: true });
  const phone = createRemoteClient(await pair("Phone"));
  const call = (method, args = {}) => phone.invoke(method, { sessionId, ...args });
  assert.equal((await phone.health()).roomActions, true);
  assert.ok((await phone.getRoom(sessionId)).agentSettings.characterNames.pepper);
  await call("providersRefresh");
  const { accounts } = await call("accountsList");
  assert.doesNotMatch(JSON.stringify(accounts), /must-not-leak/);
  for (const kind of ["cli", "api", "local"]) {
    const account = accounts.find(a => a.kind === kind && a.providerId !== "codex");
    assert.ok(account, kind);
    const add = () => call("agentAdd", { profileKey: account.key, providerId: account.providerId });
    await add();
    await assert.rejects(add, /이미 참여/);
  }
  const agents = async () => (await phone.getRoom(sessionId)).room.agents;
  assert.equal((await agents()).length, 4);
  assert.deepEqual((await agents()).filter(a => a.profileKey).map(a => a.profileKey).sort(), ["profile-api", "profile-local"]);
  await call("agentConfigure", { agentId: "claude", patch: { isMain: true, name: "Reviewer", mention: "review", character: "pepper" } });
  const main = (await agents()).find(agent => agent.isMain);
  assert.equal(main.id, "claude");
  assert.equal(main.mention, "review");
  assert.equal(main.characterOverride, "pepper");
  await assert.rejects(call("agentRemove", { agentId: "claude" }));
  await call("agentRemove", { agentId: "codex" });
  assert.equal((await agents()).length, 3);
  assert.equal(store.getConfig().activeSessionId, local);
});

test("a paired PC can organize threads without switching the host's selected thread", async t => {
  const { store, root, pair, sessionId, local } = await remoteSettingsFixture(t);
  const { id: projectId } = store.createProject(root);
  const pc = await pair("Peer");
  const call = async (method, args) => {
    const result = await pc.invoke(method, args);
    assert.equal(result.ok, true, result.error);
    return result;
  };
  await call("sessionsSelect", { sessionId });
  await call("sessionSetProject", { sessionId, projectId });
  const { folder, activeSessionId } = await call("foldersCreate", { projectId, name: "Testing" });
  assert.equal(activeSessionId, sessionId);
  const folderId = folder.id;
  await call("foldersRename", { projectId, folderId, name: "Tested" });
  await call("foldersSetCollapsed", { projectId, folderId, collapsed: true });
  await call("sessionsSetFolder", { sessionId, folderId });
  assert.equal(store.readMeta(sessionId).folderId, folderId);
  await call("sessionsSetArchived", { sessionId, archived: true });
  assert.equal(store.readMeta(sessionId).archived, true);
  await call("sessionsSetArchived", { sessionId, archived: false });
  await call("foldersDelete", { projectId, folderId });
  assert.ok(!store.readMeta(sessionId).folderId);
  assert.equal(store.getConfig().activeSessionId, local);
});

test("remote text uploads are checked before staging and remain private to the paired device", async t => {
  const { createRemoteClient } = require("../src/remote-web/protocol-client");
  const { pair, sessionId } = await remoteSettingsFixture(t, { participants: true });
  const phone = createRemoteClient(await pair("Phone"));
  const peer = createRemoteClient(await pair("Peer"));
  const upload = (name, bytes) => phone.uploadAttachment(sessionId, { name, textFile: true,
    dataBase64: Buffer.from(bytes).toString("base64") });
  await assert.rejects(upload("script.exe", "hello"), { status: 415 });
  await assert.rejects(upload("broken.md", [255, 255]), { status: 415 });
  await assert.rejects(upload("binary.ts", [1, 0, 2]), { status: 415 });
  const { attachment } = await upload("example.ts", "const message = '테스트';");
  assert.equal(attachment.isImage, false);
  const pending = async device => (await device.invoke("sessionsSelect", { sessionId })).session.pendingAttachments;
  assert.deepEqual((await pending(phone)).map(item => item.id), [attachment.id]);
  assert.deepEqual(await pending(peer), []);
  await phone.invoke("attachmentsRemove", { sessionId, attachmentId: attachment.id });
  assert.deepEqual(await pending(phone), []);
});

test("remote review uses the device's own change listing and rejects stale or unlisted hunks", async t => {
  const { execFileSync } = require("node:child_process");
  const { root, pair, sessionId, store } = await remoteSettingsFixture(t);
  const cwd = path.join(root, "workspace");
  fs.mkdirSync(cwd);
  const git = (...args) => execFileSync("git", args, { cwd, stdio: "pipe", encoding: "utf8" });
  git("init", "-q");
  const file = "example.txt";
  const write = text => fs.writeFileSync(path.join(cwd, file), text + "\n");
  write("original");
  git("add", file);
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "base");
  write("edited");
  store.updateMeta(sessionId, { workspace: cwd });
  const device = await pair("Peer"), other = await pair("Tablet");
  for (const pc of [device, other]) await pc.invoke("sessionsSelect", { sessionId });
  const args = { sessionId, path: file };
  await device.invoke("workspaceChanges", { sessionId });
  const diff = await device.invoke("workspaceDiff", args);
  assert.equal(diff.ok, true, diff.error);
  const row = diff.diff.split("\n").indexOf("+edited");
  const comment = { scope: "working", token: diff.commentTokens.working, row, text: "review" };
  const posted = await device.invoke("commentWorkspaceDiff", { ...args, comment });
  assert.equal(posted.comment?.text, "review", posted.error);
  const stage = { ...args, token: diff.review.token, hunk: 0, action: "stage" };
  assert.equal((await other.invoke("applyWorkspaceHunk", stage)).ok, false);
  write("changed again");
  assert.equal((await device.invoke("applyWorkspaceHunk", stage)).stale, true);
  const current = await device.invoke("workspaceDiff", args);
  const result = await device.invoke("applyWorkspaceHunk", { ...stage, token: current.review.token });
  assert.equal(result.changed, true, result.error);
  assert.match(git("diff", "--cached"), /\+changed again/);
});

test("phone selects per-model reasoning, respects defaults, rejects partial updates and syncs desktop", async t => {
  const { pair, store, sessionId, events, ipc } = await remoteSettingsFixture(t);
  const phone = await pair("Phone");
  await ipc("sessions:select", { sessionId });
  const first = await phone.room();
  assert.equal(first.agentSettings.canEnableAutoApprove, false);
  assert.equal(first.agentSettings.workspaceAutoApprove, true);
  assert.deepEqual(first.room.providers[0].efforts, ["low", "high"]);
  assert.equal(first.room.providers[0].modelOptions[2].efforts[0], "medium");
  const agent = response => response.room.agents.find(item => item.id === "codex");
  assert.equal(agent(first).modelOverride, "");
  assert.equal(agent(first).effortOverride, "");
  assert.equal(agent(first).effort, "high");
  assert.equal(agent(first).fastModeSupported, true);
  assert.equal(JSON.stringify(first).includes("never-execute"), false);
  const change = patch => phone.patch({ agentId: "codex", ...patch });
  assert.equal(agent(await change({ effort: "low" })).effort, "low");
  const old = store.readMeta(sessionId);
  assert.equal((await change({ model: "simple", effort: "high", enabled: false, title: "oops" })).status, 409);
  assert.equal((await change({ model: "a".repeat(65), enabled: false })).status, 400);
  assert.deepEqual(store.readMeta(sessionId), old);
  const simple = agent(await change({ model: "simple" }));
  assert.equal(simple.effort, "default");
  assert.equal(simple.fastModeSupported, false);
  assert.equal((await phone.patch({ fastMode: true })).status, 409);
  assert.equal((await phone.patch({ fastMode: "true" })).status, 400);
  assert.equal(agent(await change({ model: "other", effort: "medium" })).modelOverride, "other");
  assert.equal(agent(await change({ model: "", effort: "" })).effort, "high");
  assert.equal(agent(await phone.patch({ fastMode: true })).fastMode, true);
  assert.equal(agent(await phone.patch({ fastMode: false })).fastMode, false);
  assert.ok(events.some(([name, data]) => name === "chat:agents" && data.agentSettings?.codex?.model === "other"));
});

test("auto-approval needs local per-device consent and a distinct confirmation on both remote transports", async t => {
  const { pair, ipc, store, sessionId, root } = await remoteSettingsFixture(t);
  const phone = await pair("Phone");
  const pc = await pair("Peer");
  const agentId = "codex";
  const enable = { autoApprove: true, confirmAutoApprove: true };
  const configure = (device, patch) => device.invoke("agentConfigure", { sessionId, agentId, patch });
  assert.equal((await ipc("remote:setAutoApproveAccess", { deviceId: phone.deviceId, enabled: true }, {})).ok, false);
  assert.equal((await phone.grant("true")).ok, false);
  assert.equal((await phone.patch({ agentId, ...enable })).status, 403);
  assert.equal((await configure(pc, enable)).status, 403);
  assert.equal((await phone.grant(true)).ok, true);
  assert.equal(new RemoteAuth({ dir: path.join(root, "remote") }).authenticate(phone.token).canEnableAutoApprove, true);
  assert.equal((await phone.room()).agentSettings.canEnableAutoApprove, true);
  assert.equal((await pc.room()).agentSettings.canEnableAutoApprove, false);
  assert.equal((await pc.invoke("setAutoApproveAccess", { enabled: true })).status, 403);
  assert.equal((await configure(phone, { autoApprove: true })).status, 400);
  assert.equal((await configure(phone, { ...enable, enabled: true })).status, 400);
  assert.equal((await phone.patch({ ...enable, agentId, permissionMode: "workspace-write" })).status, 400);
  assert.equal((await phone.patch({ agentId, autoApprove: "yes" })).status, 400);
  assert.equal((await phone.patch({ agentId: "local-test", ...enable })).status, 409);
  for (const permissionMode of ["chat", "workspace-read"]) {
    assert.equal((await phone.patch({ permissionMode })).status, 200);
    assert.equal((await phone.patch({ agentId, ...enable })).status, 409);
    assert.equal((await configure(phone, enable)).ok, false);
  }
  await phone.patch({ permissionMode: "workspace-write" });
  assert.equal((await phone.patch({ agentId, ...enable })).room.agents[0].autoApprove, true);
  assert.equal(store.readMeta(sessionId).agents.codex.confirmAutoApprove, undefined);
  assert.equal((await phone.patch({ permissionMode: "chat" })).status, 200);
  assert.equal((await pc.patch({ permissionMode: "workspace-write" })).status, 403);
  assert.equal((await pc.invoke("permissionSet", { sessionId, mode: "workspace-write" })).status, 403);
  assert.equal((await configure(pc, { autoApprove: false })).ok, true);
  assert.equal((await pc.patch({ permissionMode: "workspace-write" })).status, 200);
  assert.equal((await configure(phone, enable)).ok, true);
  assert.equal((await phone.grant(false)).ok, true);
  assert.equal((await phone.patch({ agentId, autoApprove: false })).status, 200);
  assert.equal((await configure(phone, enable)).status, 403);
  assert.equal((await phone.patch({ agentId, ...enable })).status, 403);
  assert.equal(store.readMeta(sessionId).agents.codex.autoApprove, false);
});

test("a mirrored PC changes Fast mode only on its own selected thread", async t => {
  const { pair, store, local, sessionId } = await remoteSettingsFixture(t);
  const pc = await pair("Peer");
  const other = await pair("Other");
  assert.equal((await pc.invoke("sessionsSelect", { sessionId })).ok, true);
  const fast = (device, id) => device.invoke("setFastMode", { sessionId: id, enabled: true });
  assert.equal((await fast(pc, sessionId)).ok, true);
  assert.equal((await fast(pc, local)).ok, false);
  assert.equal((await fast(other, sessionId)).ok, false);
  assert.equal(store.readMeta(sessionId).fastMode, true);
  assert.equal(store.readMeta(local).fastMode, undefined);
  assert.equal(store.getConfig().activeSessionId, local);
});

test("phone approval confirmation expires at 60 seconds and after a thread change", () => {
  const room = { id: "thread", updatedAt: 1, permissionMode: "workspace-write",
    agents: [{ id: "codex", available: true }] };
  const context = {};
  const send = (text, now) => settingsCommand({ text, room, now, pcName: "PC", context,
    device: { canEnableAutoApprove: true }, apply: () => assert.fail("stale request was applied") });
  const request = () => send("/remote-settings codex auto on", 1000).split("\n").at(-1);
  const expired = request();
  assert.throws(() => send(expired, 61000), { name: "Error" });
  assert.equal(context.pendingAutoApprove, undefined);
  const stale = request();
  room.updatedAt++;
  assert.throws(() => send(stale, 1001), { name: "Error" });
  assert.equal(context.pendingAutoApprove, undefined);
});

test("installed Android clients can configure the room without sending settings to a model", async t => {
  const { pair, store, sessionId, local } = await remoteSettingsFixture(t);
  const phone = await pair("Phone");
  const second = await pair("Tablet");
  const help = await phone.send("/원격설정");
  assert.equal(help.message.author, "system");
  assert.match(help.message.text, /reason, simple, other/);
  assert.match(help.message.text, /low, high/);
  assert.equal((await phone.send("/원격설정 짚 모델 other")).status, 200);
  assert.equal((await phone.send("/원격설정 짚 추론 high")).status, 409);
  assert.equal((await phone.send("/원격설정 짚 추론 medium")).status, 200);
  assert.equal(store.readMeta(sessionId).agents.codex.effort, "medium");
  assert.equal((await phone.send("/remote-settings codex model app")).status, 200);
  assert.equal((await phone.send("/원격설정 고속 켜기")).status, 200);
  assert.equal(store.readMeta(sessionId).fastMode, true);
  assert.equal((await phone.send("/원격설정 고속 끄기", { attachmentIds: ["file"] })).status, 400);
  assert.equal((await phone.send("/원격설정 고속 끄기\n추가 문장")).status, 400);
  const enable = "/원격설정 짚 자동승인 켜기";
  assert.equal((await phone.send(enable)).status, 409);
  await phone.grant(true);
  await second.grant(true);
  const confirm = async () => (await phone.send(enable)).message.text.split("\n").at(-1);
  const code = await confirm();
  assert.match(code, /^\/원격설정 확인 [0-9a-f]{8}$/);
  assert.equal((await second.send(code)).status, 409);
  assert.equal((await phone.send(code, {}, local)).status, 409);
  assert.equal(store.readMeta(sessionId).agents.codex.autoApprove, undefined);
  const withdrawn = await confirm();
  await phone.grant(false);
  assert.equal((await phone.send(withdrawn)).status, 403);
  await phone.grant(true);
  const valid = await confirm();
  assert.equal((await phone.send(valid)).status, 200);
  assert.equal((await phone.send(valid)).status, 409);
  assert.equal(store.readMeta(sessionId).agents.codex.autoApprove, true);
  await phone.grant(false);
  assert.equal((await phone.send("/remote-settings codex auto off")).status, 200);
  assert.equal(store.readMeta(sessionId).agents.codex.autoApprove, false);
  assert.equal(store.readMessagesPage(sessionId).messages.length, 0);
});
