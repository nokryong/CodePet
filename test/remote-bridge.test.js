const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { RemoteAuth } = require("../src/remote/remote-auth");
const { RemoteBridge, ANDROID_ASSET_ORIGIN } = require("../src/remote/remote-bridge");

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
  bridge.handleChatEvent("chat:approval-request", { sessionId: "s1", approvalId: "a9", agentId: "codex", summary: "승인" });

  const stream = await call("/v1/events", { token });
  assert.equal(stream.headers.get("content-type"), "text/event-stream; charset=utf-8");
  const pending = readEvents(stream, 6);
  await new Promise(resolve => setTimeout(resolve, 30));
  bridge.handleChatEvent("chat:run-event", { sessionId: "s1", runId: "r1", agentId: "claude", kind: "run-start" });
  bridge.handleChatEvent("chat:run-event", { sessionId: "s1", runId: "r1", agentId: "claude", kind: "delta", text: "안녕" });
  bridge.handleChatEvent("chat:message", { sessionId: "s1", message: { id: "m9", author: "claude", authorType: "agent", text: "안녕하세요", ts: 5 } });
  api.rooms = [{ ...api.rooms[0], busy: true }];
  bridge.handleChatEvent("chat:sessions-changed", {});
  bridge.handleChatEvent("chat:typing", { sessionId: "s1", agentId: "claude", busy: false });
  const events = await pending;
  assert.deepEqual(events.map(event => event.event),
    ["approval.requested", "turn.status", "message.delta", "message.done", "room.updated", "turn.status"]);
  assert.equal(events[2].data.messageId, "stream-r1");
  assert.equal(events[3].data.streamId, "stream-r1");
  assert.equal(events[3].data.message.authorName, "클");
  assert.equal(events[4].data.room.busy, true);

  const replay = await readEvents(await call(`/v1/events?since=${events[2].id}`, { token }), 3);
  assert.deepEqual(replay.map(event => event.event), ["message.done", "room.updated", "turn.status"]);
  const resync = await readEvents(await call("/v1/events?since=999999", { token }), 1);
  assert.equal(resync[0].event, "resync");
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
