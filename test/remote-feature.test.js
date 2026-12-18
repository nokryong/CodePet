const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { EventEmitter, once } = require("node:events");
const { pathToFileURL } = require("node:url");
const { ChatRoom } = require("../src/chat/chat-room");
const { ChatStore } = require("../src/chat/chat-store");
const { createChatFeature } = require("../src/chat/chat-ipc");
const { createRemoteFeature, TAILNET_PORT } = require("../src/remote/remote-feature");
const { RemoteAuth } = require("../src/remote/remote-auth");

const agents = ["claude", "codex"].map(id => ({ id, name: id === "claude" ? "클" : "짚", available: true, enabled: true }));

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-remote-feature-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const transcript = [];
  let approve = null;
  const room = new ChatRoom({
    sessionId: "s1",
    agents,
    runAgent: ({ agent, onCommandApproval, emitEvent }) => ({
      promise: (async () => {
        if (agent.id === "codex") {
          const approved = await onCommandApproval?.({ summary: "npm test 실행" });
          return { ok: true, text: approved ? "테스트 통과" : "취소했어요" };
        }
        emitEvent?.({ kind: "delta", text: "안녕" });
        return { ok: true, text: "안녕하세요, 주인님" };
      })(),
      cancel() {},
    }),
  });
  let feature;
  const forward = (channel, payload) => feature?.handleChatEvent(channel, payload);
  room.on("message", message => { transcript.push(message); forward("chat:message", { sessionId: "s1", message }); });
  room.on("typing", payload => forward("chat:typing", { sessionId: "s1", ...payload }));
  room.on("run-event", payload => forward("chat:run-event", { sessionId: "s1", ...payload }));
  room.on("approval-request", payload => forward("chat:approval-request", { sessionId: "s1", ...payload }));
  room.on("approval-resolved", payload => forward("chat:approval-resolved", { sessionId: "s1", ...payload }));

  const api = {
    hasRoom: id => id === "s1",
    listRooms: () => [{ id: "s1", title: "원격 방", updatedAt: 1, busy: room.activeRuns > 0, unread: false }],
    agentName: (_sessionId, id) => room.findAgent(id)?.name || null,
    readMessages: (_sessionId, { limit = 50 }) => ({ messages: transcript.slice(-limit), before: null, hasMore: false }),
    send: (_sessionId, text) => room.sendUserMessage({ text }),
    stop: () => room.stopAll(),
    respondApproval: (_sessionId, approvalId, decision) => room.resolveApproval(approvalId, decision),
  };

  const sidecars = [];
  class FakeSidecar extends EventEmitter {
    constructor(options) { super(); this.options = options; this.stopped = false; sidecars.push(this); }
    async start() { this.emit("status", { state: "Running", host: "codepet-pc.tail.ts.net", login: "owner@github" }); }
    async stop() { this.stopped = true; }
  }
  let config = {};
  const statuses = [];
  feature = createRemoteFeature({
    dir: path.join(dir, "remote"), api, version: "1.8.0", pcName: "집 PC",
    getConfig: () => config, setConfig: value => { config = value; },
    createSidecar: options => new FakeSidecar(options),
    onStatus: status => statuses.push(status),
  });
  t.after(() => feature.close());
  return { feature, room, sidecars, statuses, dir, getConfig: () => config };
}

// 사이드카가 tailnet에서 받은 요청을 브리지로 넘기는 것처럼 보냅니다.
function viaSidecar(port, secret, pathname, { method = "GET", body, token, login = "owner@github" } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request({
      host: "127.0.0.1", port, path: pathname, method,
      headers: {
        Host: "codepet-pc.tail.ts.net:7420",
        "X-CodePet-Sidecar": secret,
        "X-CodePet-Tailnet-Login": login,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {}),
      },
    }, res => {
      if (String(res.headers["content-type"]).startsWith("text/event-stream")) return resolve({ status: res.statusCode, stream: res });
      let text = "";
      res.setEncoding("utf8");
      res.on("data", chunk => { text += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, json: text ? JSON.parse(text) : null }));
    });
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function collect(stream, predicate) {
  return new Promise((resolve) => {
    const events = [];
    let buffer = "";
    stream.setEncoding("utf8");
    stream.on("data", chunk => {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const event = /^event: (.+)$/m.exec(block)?.[1];
        const data = /^data: (.+)$/m.exec(block)?.[1];
        if (!event || event === "ping") continue;
        events.push({ event, data: JSON.parse(data) });
        if (predicate(events)) { stream.destroy(); resolve(events); }
      }
    });
  });
}

test("retired device-room routes cannot start work or alter an existing transcript", async t => {
  const { feature, sidecars, dir } = setup(t);
  const file = path.join(dir, "remote", "device-room.json");
  const transcript = JSON.stringify({ messages: [{ text: "기존 기록" }] });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, transcript);
  const { bridgePort } = await feature.enable();
  const call = (route, options) => viaSidecar(bridgePort, sidecars[0].options.secret, route, options);
  const health = await call("/v1/health");
  assert.equal(health.status, 200);
  assert.equal(health.json.deviceConversation, undefined);
  assert.equal(health.json.deviceRoomEvents, undefined);
  const { code } = feature.startPairing().pairing;
  const paired = await call("/v1/pair", { method: "POST", body: { code, deviceName: "Phone" } });
  const token = paired.json.token;
  assert.equal((await call("/v1/rooms", { token })).status, 200);
  for (const path of ["/v1/device-room", "/v1/device-room/sync"]) {
    assert.equal((await call(path, { token, method: "POST", body: { action: "post", text: "안녕" } })).status, 404);
  }
  assert.equal((await call("/v1/device-room/events", { token })).status, 404);
  assert.equal(feature.deviceRoom, undefined);
  await feature.close();
  assert.equal(fs.readFileSync(file, "utf8"), transcript);
});

test("a paired phone drives a real room through the sidecar: send, stream, approve", async t => {
  const { feature, room, sidecars, getConfig } = setup(t);
  const status = await feature.enable();
  assert.equal(getConfig().enabled, true);
  assert.equal(status.running, true);
  assert.equal(status.tailnet.host, "codepet-pc.tail.ts.net");
  const sidecar = sidecars[0];
  assert.equal(sidecar.options.bridgePort, status.bridgePort);

  const pairing = feature.startPairing().pairing;
  assert.deepEqual(JSON.parse(pairing.qr), { v: 1, host: "codepet-pc.tail.ts.net", port: TAILNET_PORT, code: pairing.code, fp: status.pcId });
  const { port } = { port: status.bridgePort };
  const secret = sidecar.options.secret;
  const paired = await viaSidecar(port, secret, "/v1/pair", { method: "POST", body: { code: pairing.code, deviceName: "Galaxy" } });
  assert.equal(paired.status, 200);
  const token = paired.json.token;
  assert.equal(feature.status().devices.length, 1);
  assert.equal(feature.status().pairing, null);

  // 다른 tailnet 계정으로 들어온 요청은 토큰이 있어도 막힙니다.
  assert.equal((await viaSidecar(port, secret, "/v1/rooms", { token, login: "stranger@github" })).status, 403);

  const { stream } = await viaSidecar(port, secret, "/v1/events", { token });
  const done = collect(stream, events => events.filter(event => event.event === "message.done").length >= 2);
  const sent = await viaSidecar(port, secret, "/v1/rooms/s1/messages", { method: "POST", token, body: { text: "@claude @codex 테스트 돌려줘", clientId: "c1" } });
  assert.equal(sent.status, 200);
  assert.equal(sent.json.message.author, "user");

  // 짚의 승인 요청이 폰으로 오면 폰에서 승인합니다.
  const approval = await new Promise(resolve => {
    const check = () => {
      const pending = [...room.pendingApprovals.keys()][0];
      if (pending) resolve(pending); else setTimeout(check, 10);
    };
    check();
  });
  assert.equal((await viaSidecar(port, secret, `/v1/approvals/${approval}`, { method: "POST", token, body: { decision: "approve" } })).status, 200);

  const events = await done;
  const types = events.map(event => event.event);
  assert.ok(types.includes("message.added"));
  assert.ok(types.includes("approval.requested"));
  assert.ok(types.includes("approval.resolved"));
  const replies = events.filter(event => event.event === "message.done").map(event => `${event.data.message.authorName}:${event.data.message.text}`).sort();
  assert.deepEqual(replies, ["짚:테스트 통과", "클:안녕하세요, 주인님"]);

  // 연결을 끊은 폰과 꺼진 원격 접속은 더 이상 들어올 수 없습니다.
  feature.revoke(feature.status().devices[0].id);
  assert.equal((await viaSidecar(port, secret, "/v1/rooms", { token })).status, 401);
  await feature.disable();
  assert.equal(sidecar.stopped, true);
  assert.equal(feature.status().running, false);
  await assert.rejects(viaSidecar(port, secret, "/v1/health"));
});

test("re-pairing replaces only the proven phone, closes its old stream and survives restart", { timeout: 5000 }, async t => {
  const { feature, sidecars, dir } = setup(t);
  const { bridgePort } = await feature.enable();
  const secret = sidecars[0].options.secret;
  const request = (route, options) => viaSidecar(bridgePort, secret, route, options);
  const pair = (body = {}, token) => request("/v1/pair", {
    method: "POST", token, body: { code: feature.startPairing().pairing.code, deviceName: "Galaxy", ...body },
  });
  const { json: first } = await pair();
  const { json: sameName } = await pair();
  assert.notEqual(first.deviceId, sameName.deviceId);
  const { stream: oldStream } = await request("/v1/events", { token: first.token });
  assert.equal(feature.status().devices.find(device => device.id === first.deviceId).connected, true);
  assert.equal(feature.status().devices.find(device => device.id === sameName.deviceId).connected, false);
  const closed = once(oldStream, "end");
  oldStream.resume();

  const pairingKey = "a1".repeat(32);
  const { json: migrated } = await pair({ pairingKey }, first.token);
  await closed;
  assert.equal(migrated.deviceId, first.deviceId);
  assert.equal((await request("/v1/rooms", { token: first.token })).status, 401);
  assert.equal((await request("/v1/rooms", { token: sameName.token })).status, 200);
  assert.equal((await request("/v1/pair", { method: "POST", body: { pairingKey } })).status, 400);

  const { json: retried } = await pair({ pairingKey, deviceName: "Renamed phone" });
  assert.equal(retried.deviceId, first.deviceId);
  assert.equal((await request("/v1/rooms", { token: migrated.token })).status, 401);
  assert.equal(feature.status().devices.length, 2);
  assert.ok(feature.status().devices.every(device => !Object.hasOwn(device, "pairingKeyHash")));

  await feature.close();
  const remoteDir = path.join(dir, "remote");
  const disk = fs.readFileSync(path.join(remoteDir, "devices.json"), "utf8");
  assert.equal(disk.includes(pairingKey) || disk.includes(retried.token), false);
  const restarted = new RemoteAuth({ dir: remoteDir });
  assert.equal(restarted.authenticate(retried.token).id, first.deviceId);
  assert.equal(restarted.authenticate(sameName.token).id, sameName.deviceId);
});

test("pairing needs remote access on, and the setting resumes on launch", async t => {
  const { feature } = setup(t);
  assert.throws(() => feature.startPairing(), /Turn on remote access/);
  assert.equal((await feature.resume()).running, false);
  await feature.enable();
  await feature.close();
  assert.equal((await feature.resume()).running, true);
});

test("a rejected remote room settings update leaves the saved room intact", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-remote-settings-"));
  const store = new ChatStore({ root }).init();
  const session = store.createSession({ title: "Original room" });
  const handlers = new Map();
  class BrowserWindow {
    constructor() { this.webContents = { mainFrame: {}, send() {} }; }
    on() {}
    once() {}
    isDestroyed() { return false; }
    setMenuBarVisibility() {}
    loadFile(file) { this.webContents.mainFrame.url = pathToFileURL(file).href; }
  }
  const feature = createChatFeature({
    store,
    electron: { BrowserWindow, dialog: {}, shell: {}, ipcMain: {
      handle: (name, handler) => handlers.set(name, handler), on() {},
    } },
  });
  t.after(async () => {
    await feature.shutdown();
    store.close();
    await fs.promises.rm(root, { recursive: true, force: true });
  });
  feature.registerIpcHandlers();
  const { webContents } = feature.openWindow();
  const event = { sender: webContents, senderFrame: webContents.mainFrame };
  const { bridgePort } = await handlers.get("chat:remote:enable")(event);
  const { pairing } = await handlers.get("chat:remote:startPairing")(event);
  const base = `http://127.0.0.1:${bridgePort}/v1`;
  const pair = await fetch(`${base}/pair`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: pairing.code, deviceName: "Test phone" }),
  });
  assert.equal(pair.status, 200);
  const { token } = await pair.json();

  const result = await fetch(`${base}/rooms/${session.id}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ title: "Rejected title", permissionMode: "workspace-read" }),
  });
  assert.equal(result.status, 409);
  await result.text();
  assert.equal(store.readMeta(session.id).title, session.title);
  assert.equal(store.readMeta(session.id).permissionMode, "chat");
});
