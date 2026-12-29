const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { RemoteAuth } = require("../src/remote/remote-auth");
const { RemoteBridge, ANDROID_ASSET_ORIGIN } = require("../src/remote/remote-bridge");
const { createRemoteState } = require("../src/remote-web/state");

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-remote-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fakeApi() {
  const transcript = Array.from({ length: 7 }, (_, index) => ({
    id: `m${index}`, author: index % 2 ? "claude" : "user", authorType: index % 2 ? "agent" : "user", text: `text ${index}`, ts: index,
  }));
  const api = {
    sent: [],
    stopped: [],
    approvals: [],
    rooms: [{ id: "s1", title: "방", projectName: "CodePet", updatedAt: 1, busy: false, unread: false }],
    hasRoom: id => id === "s1",
    listRooms: () => api.rooms,
    agentName: (_sessionId, id) => ({ claude: "클", codex: "짚" })[id] || "",
    // 바이트 위치 대신 배열 위치를 커서로 씁니다.
    readMessages: (_sessionId, { before = null, limit = 50 }) => {
      const end = before === null ? transcript.length : before;
      const start = Math.max(0, end - limit);
      return { messages: transcript.slice(start, end), before: start, hasMore: start > 0 };
    },
    send: async (sessionId, text) => {
      const message = { id: `u${api.sent.length}`, author: "user", authorType: "user", text, ts: 99 };
      api.sent.push({ sessionId, text });
      return message;
    },
    stop: sessionId => { api.stopped.push(sessionId); },
    respondApproval: (sessionId, approvalId, decision) => { api.approvals.push({ sessionId, approvalId, decision }); return true; },
  };
  return api;
}

async function startBridge(t, options = {}) {
  const dir = tempDir(t);
  const auth = new RemoteAuth({ dir: path.join(dir, "remote") });
  const api = fakeApi();
  const staticDir = path.join(dir, "web");
  fs.mkdirSync(staticDir);
  fs.writeFileSync(path.join(staticDir, "index.html"), "<h1>remote</h1>");
  const bridge = new RemoteBridge({ auth, api, version: "1.8.0", pcName: "집 PC", staticDir, ...options });
  const { port } = await bridge.start();
  t.after(() => bridge.stop());
  const base = `http://127.0.0.1:${port}`;
  const call = (pathname, { method = "GET", body, token, headers = {} } = {}) => fetch(`${base}${pathname}`, {
    method,
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const pairDevice = async () => {
    const { code } = auth.startPairing();
    const response = await call("/v1/pair", { method: "POST", body: { code, deviceName: "Galaxy" } });
    assert.equal(response.status, 200);
    return (await response.json()).token;
  };
  return { auth, api, bridge, call, pairDevice, base, dir };
}

async function readEvents(response, count) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const events = [];
  let buffer = "";
  while (events.length < count) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index;
    while ((index = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      const fields = Object.fromEntries(block.split("\n").filter(line => !line.startsWith(":") && line.includes(": "))
        .map(line => [line.slice(0, line.indexOf(": ")), line.slice(line.indexOf(": ") + 2)]));
      if (fields.event && fields.event !== "ping") events.push({ id: fields.id, event: fields.event, data: JSON.parse(fields.data) });
    }
  }
  await reader.cancel();
  return events;
}

test("pairing issues a one-time token, stores only its hash, and gates the API", async t => {
  const { auth, call, pairDevice, dir } = await startBridge(t);
  assert.equal((await call("/v1/health")).status, 200);
  assert.equal((await call("/v1/rooms")).status, 401);

  const token = await pairDevice();
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  const stored = fs.readFileSync(path.join(dir, "remote", "devices.json"), "utf8");
  assert.ok(!stored.includes(token));

  const rooms = await (await call("/v1/rooms", { token })).json();
  assert.deepEqual(rooms.rooms.map(room => room.title), ["방"]);

  // 같은 코드는 한 번만 쓸 수 있고, 연결을 끊은 기기는 바로 막힙니다.
  assert.equal((await call("/v1/pair", { method: "POST", body: { code: "AAAAAAAA" } })).status, 400);
  auth.revoke(auth.listDevices()[0].id);
  assert.equal((await call("/v1/rooms", { token })).status, 401);
});

test("desktop mirror checks pairing, filters methods and streams, and isolates device state", { timeout: 5000 }, async t => {
  const { auth, api, bridge, call, pairDevice } = await startBridge(t);
  let upload;
  api.desktopInvoke = async (method, args, context) => {
    if (method === "sessionsSelect") context.activeSessionId = args.sessionId;
    if (method === "attachmentsAddPasted") upload = args.images[0].data;
    return { ok: true, activeSessionId: context.activeSessionId };
  };
  const invoke = (method, args, token, query = "") =>
    call("/v4/invoke" + query, { method: "POST", body: { method, args }, token });
  assert.equal((await invoke("state", {})).status, 401);
  const first = await pairDevice();
  const second = await pairDevice();
  const firstDevice = auth.authenticate(first);
  assert.equal((await (await call("/v1/health")).json()).desktopMirror, 4);
  for (const blocked of ["constructor", "__proto__", "runWorkspaceCommand", "chat:tools:terminal", "openLocalLink", "workspaceChoose", "projectsCreate"]) {
    assert.equal((await invoke(blocked, {}, first)).status, 403);
  }
  assert.equal((await invoke("activateWorkspaceTool", [], first)).status, 400);
  assert.equal((await invoke("agentConfigure", { patch: { autoApprove: true } }, first)).status, 400);
  assert.equal((await invoke("approvalRespond", { decision: "always" }, first)).status, 400);
  assert.equal((await invoke("state", {}, first, "?upload=1")).status, 400);
  assert.equal((await (await invoke("sessionsSelect", { sessionId: "one" }, first)).json()).activeSessionId, "one");
  assert.equal((await (await invoke("state", {}, second)).json()).activeSessionId, undefined);
  assert.equal((await invoke("attachmentsAddPasted", { images: [{ name: "image.png", base64: "AQID" }] }, first, "?upload=1")).status, 200);
  assert.deepEqual(upload, Buffer.from([1, 2, 3]));

  const stream = await call("/v4/events", { token: first });
  const reader = stream.body.getReader();
  const decoder = new TextDecoder();
  const reads = [];
  let buffer = "";
  while (!buffer.includes("\n\n")) buffer += decoder.decode((await reader.read()).value);
  reads.push(JSON.parse(buffer.trim().slice(6)));
  assert.equal(reads[0].channel, "snapshot");
  bridge.handleChatEvent("chat:tools:terminal-event", { text: "not exposed to paired views" });
  bridge.handleChatEvent("chat:message", { sessionId: "s1", message: { id: "m1", author: "user", text: "remote message" } });
  buffer = "";
  while (!buffer.includes("\n\n")) buffer += decoder.decode((await reader.read()).value);
  assert.equal(JSON.parse(buffer.trim().slice(6)).channel, "chat:message");
  const step = { id: "tool-1", type: "read", tool: "Read", target: "sample.txt", detail: null, status: "running", at: 5 };
  const payload = { sessionId: "s1", agentId: "claude", runId: "r1", kind: "step", step };
  bridge.handleChatEvent("chat:run-event", { ...payload, extra: "excluded" });
  buffer = "";
  while (!buffer.includes("\n\n")) buffer += decoder.decode((await reader.read()).value);
  assert.deepEqual(JSON.parse(buffer.trim().slice(6)), { channel: "chat:run-event", payload });
  const start = { sessionId: "s1", agentId: "codex", runId: "r2", kind: "run-start", calledBy: "claude", startedAt: 10 };
  bridge.handleChatEvent("chat:run-event", { ...start, extra: "excluded" });
  buffer = "";
  while (!buffer.includes("\n\n")) buffer += decoder.decode((await reader.read()).value);
  assert.deepEqual(JSON.parse(buffer.trim().slice(6)), { channel: "chat:run-event", payload: start });
  auth.revoke(firstDevice.id);
  bridge.disconnectDevice(firstDevice.id);
  assert.equal((await reader.read()).done, true);
  assert.equal((await invoke("state", {}, first)).status, 401);
});

test("pairing codes are rate limited after repeated failures", async t => {
  const { auth, call } = await startBridge(t);
  auth.startPairing();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    assert.equal((await call("/v1/pair", { method: "POST", body: { code: "ZZZZZZZZ" } })).status, 400);
  }
  const { code } = auth.startPairing();
  assert.equal((await call("/v1/pair", { method: "POST", body: { code } })).status, 429);
});

test("rejects foreign origins, rebinding hosts, and unverified sidecar logins", async t => {
  const { call, pairDevice, base } = await startBridge(t, { sidecarSecret: "s3cret", expectedLogin: () => "owner@github" });
  const token = await pairDevice();
  assert.equal((await call("/v1/rooms", { token, headers: { Origin: "https://evil.example" } })).status, 403);
  const allowed = await call("/v1/rooms", { token, headers: { Origin: ANDROID_ASSET_ORIGIN } });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get("access-control-allow-origin"), ANDROID_ASSET_ORIGIN);

  // fetch는 Host를 바꿀 수 없어서 http 모듈로 확인합니다.
  const http = require("node:http");
  const status = (headers) => new Promise((resolve, reject) => {
    const req = http.request(`${base}/v1/health`, { headers }, res => { res.resume(); resolve(res.statusCode); });
    req.on("error", reject);
    req.end();
  });
  assert.equal(await status({ Host: "attacker.example" }), 403);
  assert.equal(await status({ Host: "pc.tail.ts.net", "X-CodePet-Sidecar": "s3cret", "X-CodePet-Tailnet-Login": "someone@else" }), 403);
  assert.equal(await status({ Host: "pc.tail.ts.net", "X-CodePet-Sidecar": "s3cret", "X-CodePet-Tailnet-Login": "owner@github" }), 200);
  assert.equal(await status({ Host: "pc.tail.ts.net", "X-CodePet-Sidecar": "wrong", "X-CodePet-Tailnet-Login": "owner@github" }), 403);
});

test("messages page by message id, sending is idempotent, and cancel and approvals reach the room", async t => {
  const { api, bridge, call, pairDevice } = await startBridge(t);
  const token = await pairDevice();
  const first = await (await call("/v1/rooms/s1/messages?limit=3", { token })).json();
  assert.deepEqual(first.messages.map(message => message.id), ["m4", "m5", "m6"]);
  assert.equal(first.messages[1].authorName, "클");
  assert.equal(first.hasMore, true);
  const older = await (await call(`/v1/rooms/s1/messages?limit=3&before=${first.messages[0].id}`, { token })).json();
  assert.deepEqual(older.messages.map(message => message.id), ["m1", "m2", "m3"]);

  const body = { text: "  짚아 이거 고쳐줘 ", clientId: "c-1" };
  const sent = await (await call("/v1/rooms/s1/messages", { method: "POST", token, body })).json();
  const again = await (await call("/v1/rooms/s1/messages", { method: "POST", token, body })).json();
  assert.equal(sent.message.text, "짚아 이거 고쳐줘");
  assert.deepEqual(again, sent);
  assert.equal(api.sent.length, 1);
  assert.equal((await call("/v1/rooms/nope/messages", { method: "POST", token, body })).status, 404);

  assert.equal((await call("/v1/rooms/s1/cancel", { method: "POST", token })).status, 200);
  assert.deepEqual(api.stopped, ["s1"]);

  bridge.handleChatEvent("chat:approval-request", { sessionId: "s1", approvalId: "a1", agentId: "codex", summary: "명령 실행" });
  assert.equal((await call("/v1/approvals/a1", { method: "POST", token, body: { decision: "maybe" } })).status, 400);
  assert.equal((await call("/v1/approvals/a1", { method: "POST", token, body: { decision: "approve" } })).status, 200);
  assert.deepEqual(api.approvals, [{ sessionId: "s1", approvalId: "a1", decision: "approve" }]);
  assert.equal((await call("/v1/approvals/zzz", { method: "POST", token, body: { decision: "deny" } })).status, 404);
});

test("chat events stream as protocol events with replay and resync", async t => {
  const { api, bridge, call, pairDevice } = await startBridge(t);
  const token = await pairDevice();
  bridge.handleChatEvent("chat:approval-request", { sessionId: "s1", approvalId: "a9", agentId: "codex", summary: "승인", retryScope: "permissions" });

  const stream = await call("/v1/events?turnSnapshot=1", { token });
  assert.equal(stream.headers.get("content-type"), "text/event-stream; charset=utf-8");
  const pending = readEvents(stream, 7);
  await new Promise(resolve => setTimeout(resolve, 30));
  bridge.handleChatEvent("chat:run-event", { sessionId: "s1", runId: "r1", agentId: "claude", kind: "run-start" });
  bridge.handleChatEvent("chat:run-event", { sessionId: "s1", runId: "r1", agentId: "claude", kind: "delta", text: "안녕" });
  bridge.handleChatEvent("chat:typing", { sessionId: "s1", agentId: "claude", busy: false });
  bridge.handleChatEvent("chat:message", { sessionId: "s1", message: { id: "m9", runId: "r1", author: "claude", authorType: "agent", text: "안녕하세요", ts: 5 } });
  api.rooms = [{ ...api.rooms[0], busy: true }];
  bridge.handleChatEvent("chat:sessions-changed", {});
  const events = await pending;
  assert.equal(events[0].data.retryScope, "permissions");
  assert.deepEqual(events.map(event => event.event),
    ["approval.requested", "turns.snapshot", "turn.status", "message.delta", "turn.status", "message.done", "room.updated"]);
  assert.equal(events[3].data.messageId, "stream-r1");
  assert.equal(events[5].data.message.authorName, "클");
  assert.equal(events[6].data.room.busy, true);

  const replay = await readEvents(await call(`/v1/events?since=${events[3].id}`, { token }), 3);
  assert.deepEqual(replay.map(event => event.event), ["turn.status", "message.done", "room.updated"]);
  const mobile = createRemoteState();
  for (const event of [...events.slice(0, 4), ...replay]) mobile.applyEvent(event);
  assert.deepEqual(mobile.getState().messagesByRoom.s1.map(message => message.id), ["m9"]);
  assert.equal(events[5].data.streamId, "stream-r1");

  const resync = await readEvents(await call("/v1/events?since=999999", { token }), 1);
  assert.equal(resync[0].event, "resync");
});

test("mobile SSE streams step updates and completed steps are available in message history", { timeout: 5000 }, async t => {
  const { api, bridge, call, pairDevice } = await startBridge(t);
  const token = await pairDevice();
  const stream = await call("/v1/events?turnSnapshot=1", { token });
  const pending = readEvents(stream, 4);
  const step = { id: "tool-1", type: "read", tool: "Read", target: "sample.txt", detail: null, status: "running", at: 5 };
  const event = { sessionId: "s1", agentId: "claude", runId: "r1", kind: "step" };
  const done = { ...step, status: "done" };
  bridge.handleChatEvent("chat:run-event", { ...event, step });
  bridge.handleChatEvent("chat:run-event", { ...event, step: done });
  const message = { id: "m9", runId: "r1", author: "claude", authorType: "agent", text: "done", ts: 9, steps: [done] };
  bridge.handleChatEvent("chat:message", { sessionId: "s1", message });
  api.readMessages = () => ({ messages: [message], before: null, hasMore: false });
  const [, start, finish, reply] = await pending;
  assert.equal(start.event, "run.step");
  assert.deepEqual(start.data, { sessionId: "s1", agent: "claude", runId: "r1", step });
  assert.equal(finish.event, "run.step");
  assert.deepEqual(finish.data.step, done);
  // 단계는 재연결용 기록에 쌓지 않아 메시지 이벤트가 밀려나지 않습니다.
  assert.equal(bridge.events.some(entry => entry.type === "run.step"), false);
  assert.equal(start.id, undefined);
  assert.equal(reply.data.streamId, "stream-r1");
  assert.deepEqual(reply.data.message.steps, [done]);
  const history = await (await call("/v1/rooms/s1/messages", { token })).json();
  assert.deepEqual(history.messages[0].steps, [done]);
});

test("mobile receives a Codex notice before the final reply and keeps the live steps", { timeout: 5000 }, async t => {
  const { bridge, call, pairDevice } = await startBridge(t);
  const token = await pairDevice();
  const pending = readEvents(await call("/v1/events?turnSnapshot=1", { token }), 4);
  const step = { id: "reader", type: "read", tool: "Read", target: "sample.txt", detail: null, status: "running", at: 5 };
  bridge.handleChatEvent("chat:run-event", { sessionId: "s1", agentId: "codex", runId: "r1", kind: "step", step });
  const message = { id: "notice", runId: "r1", author: "codex", authorType: "agent", text: "Reading", ts: 6 };
  bridge.handleChatEvent("chat:message", { sessionId: "s1", message: { ...message, phase: "commentary" } });
  bridge.handleChatEvent("chat:message", { sessionId: "s1", message: { ...message, id: "answer", text: "orchid", ts: 7 } });
  const [snapshot, progress, notice, answer] = await pending;
  assert.equal(notice.event, "message.added");
  assert.equal(notice.data.streamId, undefined);
  const store = createRemoteState();
  for (const event of [snapshot, progress, notice]) store.applyEvent(event);
  assert.equal(store.getState().stepsByRoom.s1.codex[0].id, "reader");
  store.applyEvent(answer);
  assert.deepEqual(store.getState().messagesByRoom.s1.map(item => item.id), ["notice", "answer"]);
});

test("resync repairs missed finishes and preserves agents whose new turns are active", { timeout: 5000 }, async t => {
  const { api, bridge, call, pairDevice } = await startBridge(t);
  const token = await pairDevice();
  const store = createRemoteState();
  api.activeAgents = () => [{ sessionId: "s1", agents: ["agy", "codex"] }, { sessionId: "s2", agents: ["claude"] }];

  bridge.handleChatEvent("chat:run-event", { sessionId: "s1", agentId: "agy", kind: "status", label: "old turn" });
  const startup = (await readEvents(await call("/v1/events?turnSnapshot=1", { token }), 1))[0];
  store.applyEvent(startup);
  assert.deepEqual(store.getState().turnsByRoom, { s1: { agy: "running", codex: "running" }, s2: { claude: "running" } });
  for (const agent of ["agy", "codex"]) {
    store.applyEvent({ event: "turn.status", data: { sessionId: "s1", agent, state: "running", label: "old turn" } });
    store.applyEvent({ event: "step.updated", data: { sessionId: "s1", agent, step: { id: "old", state: "active" } } });
    bridge.handleChatEvent("chat:typing", { sessionId: "s1", agentId: agent, busy: false });
  }
  bridge.handleChatEvent("chat:typing", { sessionId: "s1", agentId: "codex", busy: true });
  api.activeAgents = () => [{ sessionId: "s1", agents: ["codex"] }];
  for (let index = 0; index < 500; index += 1) bridge.publish("usage.updated", { providers: [] });

  const [snapshot] = await readEvents(await call(`/v1/events?since=${startup.id}&turnSnapshot=1`, { token }), 1);
  assert.equal(snapshot.event, "resync");
  assert.ok(Number(snapshot.id) > Number(startup.id));
  store.applyEvent(snapshot);
  assert.deepEqual(store.getState().turnsByRoom, { s1: { codex: "running" } });
  assert.deepEqual(store.getState().turnLabelsByRoom, {});
  assert.deepEqual(store.getState().stepsByRoom, {});

  bridge.handleChatEvent("chat:typing", { sessionId: "s1", agentId: "codex", busy: false });
  const status = await readEvents(await call(`/v1/events?since=${snapshot.id}`, { token }), 1);
  status.forEach(store.applyEvent);
  assert.deepEqual(store.getState().turnsByRoom.s1, {});
});

test("clients that predate turn snapshots recover through ordinary turn status events", { timeout: 5000 }, async t => {
  const { api, call, pairDevice } = await startBridge(t);
  const token = await pairDevice();
  api.rooms[0].agents = [{ id: "agy" }, { id: "codex" }];
  api.activeAgents = () => [{ sessionId: "s1", agents: ["codex"] }];
  const events = await readEvents(await call("/v1/events?since=9999", { token }), 3);
  assert.deepEqual(events.map(({ event, data }) => [event, data]), [
    ["turn.status", { sessionId: "s1", agent: "agy", state: "done" }],
    ["turn.status", { sessionId: "s1", agent: "codex", state: "running" }],
    ["resync", {}],
  ]);
  assert.deepEqual(events.map(({ id }) => id), [undefined, undefined, "0"]);
});

test("serves the mobile web app but never the mock server or paths outside it", async t => {
  const { call } = await startBridge(t);
  const page = await call("/");
  assert.equal(page.status, 200);
  assert.equal(await page.text(), "<h1>remote</h1>");
  assert.match(page.headers.get("content-security-policy"), /default-src 'self'/);
  assert.equal((await call("/..%2Fpackage.json")).status, 404);
  assert.equal((await call("/mock-server.js")).status, 404);
});

function v2Api(base) {
  const images = new Map();
  const rooms = [{ id: "s1", title: "방", projectId: "p1", projectName: "CodePet", permissionMode: "chat", updatedAt: 1,
    agents: [{ id: "claude", name: "클", mention: "클", providerId: "claude", enabled: true, available: true }] }];
  return Object.assign(base, {
    rooms,
    getRoom: id => rooms.find(room => room.id === id),
    listProjects: () => [{ id: "p1", name: "CodePet", workspace: "C:/work/CodePet" }],
    createRoom: async ({ projectId, title }) => {
      const room = { id: `s${rooms.length + 1}`, title: title || "새 스레드", projectId, permissionMode: "chat", updatedAt: 2, agents: [] };
      rooms.push(room);
      base.hasRoom = id => rooms.some(entry => entry.id === id);
      return room;
    },
    updateRoom: (id, patch) => {
      if (patch.permissionMode === "workspace-write") throw new Error("먼저 워크스페이스 폴더를 선택해 주세요.");
      const room = rooms.find(entry => entry.id === id);
      Object.assign(room, patch.title ? { title: patch.title } : {}, patch.permissionMode ? { permissionMode: patch.permissionMode } : {});
      return room;
    },
    addImage: (_sessionId, { name, data }) => {
      const attachment = { id: `att-${images.size + 1}`, name, kind: "image", mime: "image/png" };
      images.set(attachment.id, data);
      return attachment;
    },
    readImage: (_sessionId, id) => {
      if (!images.has(id)) throw new Error("missing");
      return { bytes: images.get(id), mime: "image/png" };
    },
    listMemories: ({ scope }) => ({ memories: [{ id: "mem1", text: scope === "user" ? "답변은 짧게" : "배포 전 스모크" }], readOnly: false }),
    forgetMemory: ({ id, rev }) => {
      if (rev !== 3) throw new Error("기억이 바뀌었거나 이미 삭제됐어요.");
      return { ok: true, id };
    },
  });
}

test("v2: projects, room creation and settings, images, memories, and assets", async t => {
  const { api, call, pairDevice } = await startBridge(t);
  v2Api(api);
  const token = await pairDevice();
  const json = async (pathname, options) => {
    const response = await call(pathname, { token, ...options });
    return { status: response.status, body: await response.json() };
  };

  assert.deepEqual((await json("/v1/projects")).body.projects.map(project => project.name), ["CodePet"]);
  const listed = (await json("/v1/rooms")).body.rooms[0];
  assert.equal(listed.permissionMode, "chat");
  assert.equal(listed.agents[0].avatarUrl, "v1/assets/avatars/claude.png");

  const created = await json("/v1/rooms", { method: "POST", body: { projectId: "p1", title: "폰에서 만든 방" } });
  assert.equal(created.body.room.title, "폰에서 만든 방");
  assert.equal((await json(`/v1/rooms/${created.body.room.id}`)).body.room.projectId, "p1");

  assert.equal((await json("/v1/rooms/s1", { method: "PATCH", body: { title: "이름 변경" } })).body.room.title, "이름 변경");
  assert.equal((await json("/v1/rooms/s1", { method: "PATCH", body: { permissionMode: "root" } })).status, 400);
  const refused = await json("/v1/rooms/s1", { method: "PATCH", body: { permissionMode: "workspace-write" } });
  assert.equal(refused.status, 409);
  assert.match(refused.body.message, /워크스페이스/);

  const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  const uploaded = await json("/v1/rooms/s1/attachments", { method: "POST", body: { name: "shot", mime: "image/png", dataBase64: png.toString("base64") } });
  assert.equal(uploaded.status, 200);
  assert.equal(uploaded.body.attachment.name, "shot.png");
  assert.equal(uploaded.body.attachment.url, "v1/rooms/s1/attachments/att-1");
  const image = await call(`/${uploaded.body.attachment.url}`, { token });
  assert.equal(image.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
  assert.equal((await json("/v1/rooms/s1/attachments", { method: "POST", body: { name: "x.svg", mime: "image/svg+xml", dataBase64: "AA==" } })).status, 415);
  assert.equal((await json("/v1/rooms/s1/attachments", { method: "POST", body: { name: "shot.png", mime: "image/png", dataBase64: "Qk0=" } })).status, 415);
  assert.equal((await call("/v1/rooms/s1/attachments/nope", { token })).status, 404);

  const sent = await json("/v1/rooms/s1/messages", { method: "POST", body: { text: "", attachmentIds: ["att-1"], clientId: "img-1" } });
  assert.equal(sent.status, 200);

  assert.equal((await json("/v1/memories?scope=user")).body.memories[0].text, "답변은 짧게");
  assert.equal((await json("/v1/memories/mem1?scope=project&projectId=p1&rev=2", { method: "DELETE" })).status, 409);
  assert.equal((await json("/v1/memories/mem1?scope=project&projectId=p1&rev=3", { method: "DELETE" })).body.ok, true);

  const avatar = await call("/v1/assets/avatars/claude.png");
  assert.equal(avatar.status, 200);
  assert.equal(avatar.headers.get("content-type"), "image/png");
  const emoticon = await call(`/v1/assets/emoticons/classic/claude/${encodeURIComponent("검토완료.png")}`);
  assert.equal(emoticon.status, 200);
  assert.equal(emoticon.headers.get("content-type"), "image/webp");
  assert.equal((await call("/v1/assets/avatars/grok.png")).status, 404);
  assert.equal((await call("/v1/assets/emoticons/new/grok/검토완료.webp")).status, 404);
  assert.equal((await call("/v1/assets/emoticons/classic/claude/..%2F..%2Fmanifest.json")).status, 404);
  assert.equal((await call("/v1/assets/avatars/..%2Fchat.html")).status, 404);
});

test("v2: agent emoticons become parts with asset urls, and tool steps stream", async t => {
  const { api, bridge, call, pairDevice } = await startBridge(t);
  v2Api(api);
  const token = await pairDevice();
  const message = bridge.publicMessage("s1", { id: "m1", author: "claude", authorType: "agent", text: "끝났어요\n[[CODEPET_EMOTE:검토완료]]", ts: 1 });
  assert.equal(message.text, "끝났어요");
  assert.equal(message.emoticons[0].key, "검토완료");
  assert.match(message.emoticons[0].url, /^v1\/assets\/emoticons\/new\/claude\//);
  assert.equal((await call(`/${message.emoticons[0].url}`)).status, 200);
  const room = bridge.roomView({ id: "s1", agents: [{ id: "codex-2", providerId: "codex", character: "pepper" }] });
  assert.equal(room.agents[0].avatarUrl, "v1/assets/avatars/pepper.png");
  assert.equal((await call("/" + room.agents[0].avatarUrl)).status, 200);
  const saved = bridge.publicMessage("s1", { author: "codex-2", authorType: "agent", text: "확인",
    contentParts: [{ type: "text", text: "확인" }, { type: "emoticon", key: "검토완료", folder: "pepper" }] });
  assert.match(saved.emoticons[0].url, /emoticons\/new\/pepper\//);
  assert.equal((await call("/" + saved.emoticons[0].url)).status, 200);
  const oldHeart = await call("/v1/assets/emoticons/classic/pepper/하트.png");
  assert.equal(oldHeart.headers.get("content-type"), "image/webp");
  const newHeart = await call("/" + bridge.emoticonUrl("pepper", "하트.png"));
  assert.equal(newHeart.status, 200);
  assert.deepEqual(await oldHeart.arrayBuffer(), await newHeart.arrayBuffer());

  const stream = await call("/v1/events?turnSnapshot=1", { token });
  const pending = readEvents(stream, 6);
  await new Promise(resolve => setTimeout(resolve, 30));
  bridge.handleChatEvent("chat:run-event", { sessionId: "s1", agentId: "codex", kind: "tool-call", id: "t1", tool: "shell", command: "npm test" });
  bridge.handleChatEvent("chat:run-event", { sessionId: "s1", agentId: "codex", kind: "tool-result", id: "t1", tool: "shell", error: true });
  api.rooms.push({ id: "s9", title: "새 방", updatedAt: 3 });
  bridge.handleChatEvent("chat:sessions-changed", {});
  const [, ...events] = await pending;
  assert.deepEqual(events.slice(0, 2).map(event => event.event), ["step.updated", "step.updated"]);
  assert.equal(events.at(-1).event, "rooms.changed");
  assert.ok(events.some(event => event.event === "room.updated" && event.data.room.id === "s9"));
  assert.deepEqual(events[0].data.step, { id: "t1", toolName: "shell", state: "active", summary: "npm test" });
  assert.equal(events[1].data.step.state, "error");
});

test("v2: agent response images arrive as msg.images and load through the images route", async t => {
  const { api, bridge, call, pairDevice } = await startBridge(t);
  v2Api(api);
  const token = await pairDevice();
  const png = Buffer.from("89504e470d0a1a0a", "hex");
  const stored = api.addImage("s1", { name: "chart.png", data: png });
  const message = bridge.publicMessage("s1", {
    id: "m1", author: "codex", authorType: "agent", text: "결과 그래프예요",
    attachments: [{ ...stored, kind: "image" }, { id: "gone", name: "old.png", kind: "image", missing: true }],
  });
  assert.deepEqual(message.images, [{ id: stored.id, name: "chart.png", url: `v1/rooms/s1/images/${stored.id}` }]);
  assert.equal(message.attachments, undefined);
  const image = await call(`/${message.images[0].url}`, { token });
  assert.equal(image.status, 200);
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
  assert.equal((await call(`/${message.images[0].url}`)).status, 401);

  const fromUser = bridge.publicMessage("s1", { id: "m2", author: "user", authorType: "user", text: "", attachments: [{ ...stored, kind: "image" }] });
  assert.equal(fromUser.images, undefined);
  assert.equal(fromUser.attachments[0].url, `v1/rooms/s1/attachments/${stored.id}`);
});

test("v3: usage, search, skills, turn queue, discussion, traces, and model changes", async t => {
  const { api, bridge, call, pairDevice } = await startBridge(t);
  v2Api(api);
  const calls = [];
  Object.assign(api, {
    usage: () => [{ id: "codex", label: "Codex", remaining: 62, stale: false }],
    search: async query => [{ sessionId: "s1", title: "방", messageId: "m3", snippet: `…${query}…`, ts: 3, projectName: "CodePet" }],
    skills: () => [{ id: "skill-a", name: "release", description: "배포 절차" }],
    turns: () => ({ current: "codex", queued: [{ messageId: "m9", agentIds: ["claude"] }] }),
    cancelTurn: (sessionId, turnId) => { calls.push(["cancel", sessionId, turnId]); return { ok: true }; },
    interject: sessionId => { calls.push(["interject", sessionId]); return true; },
    startDiscussion: async (sessionId, agentIds) => { calls.push(["discussion", sessionId, agentIds]); return { ok: true }; },
    listTraces: async () => ({ traces: [{ id: "11111111-2222-4333-8444-555555555555", agentId: "codex", status: "completed" }] }),
    readTrace: async (_sessionId, request) => ({ entry: request.id, offset: request.offset, events: [] }),
  });
  const originalUpdate = api.updateRoom;
  api.updateRoom = (id, patch) => { calls.push(["update", id, patch]); return originalUpdate(id, {}); };
  const originalGetRoom = api.getRoom;
  api.getRoom = (id) => ({ ...originalGetRoom(id), providers: [{ id: "codex", modelOptions: ["gpt-5.5"], efforts: ["high"], allowCustomModel: false }] });
  const originalSend = api.send;
  api.send = async (sessionId, text, options) => { calls.push(["send", options.skillIds]); return originalSend(sessionId, text, options); };
  const token = await pairDevice();
  const get = async pathname => (await call(pathname, { token })).json();
  const post = async (pathname, body = {}) => (await call(pathname, { method: "POST", token, body })).json();

  assert.equal((await get("/v1/rooms/s1")).room.providers[0].id, "codex");
  assert.equal((await get("/v1/usage")).providers[0].remaining, 62);
  assert.equal((await get("/v1/search?q=%EB%B0%B0%ED%8F%AC")).results[0].snippet, "…배포…");
  assert.equal((await call("/v1/search?q=", { token })).status, 400);
  assert.equal((await get("/v1/rooms/s1/skills")).skills[0].name, "release");
  assert.equal((await get("/v1/rooms/s1/turns")).turns.current, "codex");
  await post("/v1/rooms/s1/turns/t-1/cancel");
  await post("/v1/rooms/s1/interject");
  await post("/v1/rooms/s1/discussion", { agentIds: ["claude", "codex"] });
  const traces = await get("/v1/rooms/s1/traces");
  assert.equal(traces.traces.length, 1);
  assert.deepEqual(await get(`/v1/rooms/s1/traces/${traces.traces[0].id}?offset=2`), { entry: traces.traces[0].id, offset: 2, events: [] });
  assert.equal((await call("/v1/rooms/s1/traces/..%2Fetc", { token })).status, 404);
  await call("/v1/rooms/s1", { method: "PATCH", token, body: { agentId: "codex", model: "gpt-5.5", effort: "high" } });
  await post("/v1/rooms/s1/messages", { text: "배포해줘", clientId: "k1", skillIds: ["skill-a"] });

  assert.deepEqual(calls, [
    ["cancel", "s1", "t-1"],
    ["interject", "s1"],
    ["discussion", "s1", ["claude", "codex"]],
    ["update", "s1", { agentId: "codex", model: "gpt-5.5", effort: "high" }],
    ["send", ["skill-a"]],
  ]);

  const stream = await call("/v1/events?turnSnapshot=1", { token });
  const pending = readEvents(stream, 3);
  await new Promise(resolve => setTimeout(resolve, 30));
  bridge.handleChatEvent("chat:turn-state", { sessionId: "s1", current: "claude", queued: [] });
  bridge.handleChatEvent("chat:usage-mini", [{ id: "claude", remaining: 40 }]);
  const [, ...events] = await pending;
  assert.deepEqual(events.map(event => event.event), ["turns.updated", "usage.updated"]);
  assert.deepEqual(events[0].data, { sessionId: "s1", turns: { current: "claude", queued: [] } });
  assert.equal(events[1].data.providers[0].remaining, 40);
});
