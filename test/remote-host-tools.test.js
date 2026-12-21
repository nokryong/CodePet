const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { randomUUID } = require("node:crypto");
const { remoteSettingsFixture } = require("./helpers/remote-settings");
const { hostAction } = require("../src/remote/host-tools");
const { methods, events, unsupported } = require("../src/remote/desktop-chat-contract");

test("every preload entry has an explicit mirror disposition and every v4 action a mobile disposition", () => {
  let api;
  vm.runInNewContext(fs.readFileSync(require.resolve("../src/chat-preload"), "utf8"), {
    require: () => ({ contextBridge: { exposeInMainWorld(name, value) { if (name === "chatApi") api = value; } } }),
    process: { argv: [] },
  });
  const adapters = ["pcTarget", "remotePcs", "onLocalLinkError", "onWorkspaceTerminal", "onWorkspaceBrowser",
    "attachmentsAdd", "attachmentsAddDropped", "attachmentImage", "onOpenSession", "onOpenPage", "onAppearance", "onMaximizedState"];
  const dispositions = [...Object.keys(methods), ...Object.keys(events), ...unsupported, ...adapters];
  assert.deepEqual(Object.keys(api).filter(k => !dispositions.includes(k)), []);
  assert.equal(new Set(dispositions).size, dispositions.length);
  const phone = require("../src/remote/web-assets").WEB_ASSET_FILES
    .filter(file => /^(?:app(?:-[a-z-]+)?|host-tools)\.js$/.test(file))
    .map(file => fs.readFileSync(require.resolve("../src/remote-web/" + file), "utf8")).join("\n");
  const mobileV4 = "hostTools projectsCreate workspaceChoose workspaceClear worktreeAvailability setThreadWorkspace sessionExport memoriesCorrect memoriesPin sessionsFork sessionSetProject sessionsSelect sessionsSetArchived turnSendNow accountsList agentAdd agentRemove providersRefresh continueWork applyWorkspaceHunk commentWorkspaceDiff workTrace workspaceChanges workspaceDiff".split(" ");
  for (const method of mobileV4) assert.ok(phone.includes('"' + method + '"'), method);
  const rest = "state messagesHistory memoriesList memoriesDelete sessionsCreate send listSkills stop turnInterject turnCancel discussionStart approvalRespond permissionSet agentConfigure attachmentsAddPasted attachmentsRemove attachmentsPreview".split(" ");
  const desktopOnly = "memoriesRestore projectsChooseFolder competition invocations setFastMode sessionsSearch sessionsRename sessionsDelete projectsRename projectsSetCollapsed projectsDelete foldersCreate foldersRename foldersSetCollapsed foldersDelete sessionsSetFolder updateSidebar activateWorkspaceTool workspaceFiles searchWorkspaceFiles searchWorkspaceText workspaceFilePreview".split(" ");
  assert.deepEqual([...mobileV4, ...rest, ...desktopOnly].sort(), Object.keys(methods).sort());
});

test("paired project picker tokens are device-bound, one-use and revoked immediately", async t => {
  const { pair, ipc, root, sessionId, store } = await remoteSettingsFixture(t);
  const a = await pair("one"), b = await pair("two");
  const host = (peer, action, extra = {}) => peer.invoke("hostTools", { action, ...extra });
  assert.equal((await host(a, "status")).canManageHost, false);
  assert.equal((await host(a, "browse", { path: root })).ok, false);
  assert.equal((await a.invoke("projectsCreate", { folder: root })).status, 403);
  const grant = (peer, enabled) => ipc("remote:setHostAccess", { deviceId: peer.deviceId, enabled });
  for (const peer of [a,b]) assert.equal((await grant(peer, true)).ok, true);
  assert.equal((await a.invoke("sessionsSelect", { sessionId })).ok, true);
  const first = await host(a, "browse", { path: root });
  assert.equal(first.ok, true, first.error);
  assert.equal((await host(a, "mkdir", { token: first.token, path: root, name: ".." })).ok, false);
  const child = await host(a, "mkdir", { token: first.token, path: root, name: "test workspace" });
  assert.equal(child.ok, true, child.error);
  assert.equal((await b.invoke("projectsCreate", { folder: child.token })).ok, false);
  const created = await a.invoke("projectsCreate", { folder: child.token });
  assert.equal(created.ok, true, created.error);
  const renamed = await a.invoke("projectsRename", { projectId: created.project.id, name: "Renamed" });
  assert.equal(renamed.ok, true, renamed.error);
  assert.equal(renamed.project.name, "Renamed");
  assert.equal(renamed.activeSessionId, sessionId);
  assert.equal((await a.invoke("projectsCreate", { folder: child.token })).ok, false);
  assert.ok(store.listProjects().some(p => p.id === created.project.id));
  const selected = await host(a, "browse", { path: child.path });
  assert.equal((await a.invoke("workspaceChoose", { sessionId, folder: selected.token })).ok, true);
  assert.equal(store.readMeta(sessionId).workspace, child.path);
  assert.equal((await a.invoke("workspaceClear", { sessionId })).ok, true);
  const exported = await a.invoke("sessionExport", { sessionId });
  assert.match(exported.fileName, /\.md$/i);
  assert.equal(typeof exported.markdown, "string");
  await grant(a, false);
  assert.equal((await host(a, "browse", { path: root })).ok, false);
  assert.equal((await host(b, "status")).canManageHost, true);
});

test("remote terminal checks ownership and workspace, bounds output with receipts, cleans up on revoke", async () => {
  let stopped = false, push, ack, write;
  const env = {
    requireWritableStore() {}, workspace: () => "room",
    startTerminal(_root, _size, notify) {
      push = notify;
      return { stop() { stopped = true; }, write(text) { write = text; }, acknowledge(seq) { ack = seq; } };
    },
  };
  const id = randomUUID(), sessionId = "room", context = { canManageHost: true };
  const run = (op, args, device = context) => hostAction({ id, sessionId, action: "terminal", op, ...args }, device, env);
  await run("open");
  try {
    await assert.rejects(run("write", { text: "x" }, { canManageHost: true }));
    await assert.rejects(run("write", { id: randomUUID() }));
    assert.equal(write, undefined);
    await run("write", { text: "y" });
    assert.equal(write, "y");
    push({ sequence: 1, text: "text" });
    assert.equal((await run("poll")).output.text, "text");
    assert.equal((await run("poll", { sequence: 1 })).output, null);
    assert.equal(ack, 1);
    context.revoked = true;
    await assert.rejects(run("write", { text: "z" }));
  } finally { context.disposeTools(); }
  assert.equal(stopped, true);
  assert.equal(write, "y");
});

test("host update refuses busy hosts and never accepts an installer URL", async () => {
  const context = { canManageHost: true };
  let received;
  const env = { requireWritableStore() {}, busy: () => true, options: {
    remoteUpdate(install, version, check) { check(); received = { install, version }; },
  } };
  const args = { action: "update", install: true, version: "1.2.3", url: "file:///invalid" };
  await assert.rejects(hostAction(args, context, env));
  assert.equal(received, undefined);
  env.busy = () => false;
  await hostAction(args, context, env);
  assert.deepEqual(received, { install: true, version: "1.2.3" });
});
