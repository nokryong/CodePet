const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { DeviceRoom } = require("../src/remote/device-room");
const createClient = require("../src/remote-web/device-room-client");
const { RemoteBridge } = require("../src/remote/remote-bridge");
const { RemoteAuth } = require("../src/remote/remote-auth");
const { createRemoteFeature } = require("../src/remote/remote-feature");
const { EventEmitter } = require("node:events");
const { pathToFileURL } = require("node:url");
const { createRemoteClient } = require("../src/remote-web/protocol-client");
const settle = () => new Promise(resolve => setImmediate(resolve));

test("local chat IPC selects a folder through the picker and waits for approval before workspace access", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-room-ipc-"));
  const workspace = path.join(root, "workspace");
  fs.mkdirSync(workspace);
  const commands = [], handlers = new Map();
  const provider = { id: "codex", name: "Codex", aliases: ["codex"], status: "cli", commandPath: "fixture",
    catalogStatus: "ready", modelOptions: [{ id: "fixture-model" }],
    permissions: { chat: { supported: true }, "workspace-write": { supported: true } } };
  t.mock.method(require("../src/providers/provider-capabilities"), "createCapabilityService", () => ({
    defs: [provider], getRecord: () => provider, discover: async () => [provider],
  }));
  t.mock.method(require("../src/chat/chat-agent-runner"), "runAgentProcess", input => {
    commands.push(input);
    return { promise: Promise.resolve({ ok: true, text: "response" }), cancel() {} };
  });
  class BrowserWindow {
    constructor() { this.webContents = { mainFrame: {}, send() {} }; }
    on() {}
    once() {}
    isDestroyed() { return false; }
    setMenuBarVisibility() {}
    loadFile(file) { this.webContents.mainFrame.url = pathToFileURL(file).href; }
  }
  const modulePath = require.resolve("../src/chat/chat-ipc");
  delete require.cache[modulePath];
  const feature = require(modulePath).createChatFeature({
    storeRoot: path.join(root, "data"),
    codexRuntime: { prepareSandbox: async () => {}, prepare: () => ({ env: {}, finish() {} }) },
    electron: { BrowserWindow, ipcMain: { handle: (key, handler) => handlers.set(key, handler), on() {} },
      dialog: { showOpenDialog: async () => ({ filePaths: [workspace] }) }, shell: {} },
  });
  t.after(async () => {
    await feature.shutdown();
    delete require.cache[modulePath];
    fs.rmSync(root, { recursive: true });
  });
  feature.registerIpcHandlers();
  const { webContents } = feature.openWindow();
  const api = handlers.get("chat:device-room");
  const invoke = async (action, input) => {
    const response = await api({ sender: webContents, senderFrame: webContents.mainFrame }, { action, ...input });
    assert.equal(response.ok, true, response.error);
    return response;
  };
  assert.equal((await api({}, { action: "state" })).ok, false);
  const first = await invoke("state");
  await invoke("join", { deviceId: first.devices[0].id });
  await invoke("send", { text: "chat" });
  await settle();
  assert.ok(commands[0].argv.includes("read-only"));
  assert.notEqual(commands[0].cwd, workspace);
  await invoke("workspace", { folder: root });
  const pending = await invoke("send", { text: "workspace" });
  assert.equal(commands.length, 1);
  await invoke("approve", { id: pending.approvals[0].id, decision: "approve" });
  await settle();
  assert.equal(commands.length, 2);
  assert.equal(fs.realpathSync(commands[1].cwd), fs.realpathSync(workspace));
  assert.ok(commands[1].argv.includes("workspace-write"));
  assert.ok(!commands[1].argv.some(arg => arg.includes("dangerously")));
});

async function network(t, execute = async () => ({ ok: true, text: "완료" })) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-devices-"));
  const rooms = new Map(), calls = [], pcs = [], offline = new Set();
  const values = new Map();
  let clock = Date.now();
  const storage = { getItem: k => values.get(k), setItem: (k, v) => values.set(k, v) };
  const active = new Set();
  t.after(() => {
    for (const room of rooms.values()) room.close();
    fs.rmSync(root, { recursive: true });
  });
  const install = pc => {
    const room = new DeviceRoom({
      dir: path.join(root, pc.pcId), pcId: pc.pcId, pcName: pc.pcName, now: () => clock,
      ownerActive: id => active.has(id),
      agents: async () => [{ id: "codex", name: "Codex", mention: "짚", available: true }],
      run: async input => { calls.push([pc.pcName, input]); return execute(pc.pcName, input); },
      transport: (host, packet) => {
        if (offline.has(host)) throw new Error("offline");
        return rooms.get(host).serve(packet);
      },
    });
    rooms.set(pc.host, room);
    return room;
  };
  for (const pcName of ["A", "B"]) {
    const pcId = randomUUID();
    const host = "codepet-" + pcId.slice(0, 8) + ".example.ts.net";
    const pc = { pcId, pcName, host, token: randomUUID(), deviceId: randomUUID() };
    pcs.push(pc);
    active.add(pc.deviceId);
    await install(pc).action({ action: "join", deviceId: pcId });
  }
  const mobile = () => createClient({
    storage, latestRegistry: () => ({ pcs }), resolveTailnetBaseUrl: async host => host,
    createRemoteClient: ({ baseUrl }) => {
      const pc = pcs.find(p => p.host === baseUrl);
      let token;
      return {
        async health() {
          if (offline.has(pc.host)) throw new Error("offline");
          return { pcId: pc.pcId, deviceConversation: 1 };
        },
        setToken(t) { token = t; },
        deviceRoom(input) {
          assert.equal(token, pc.token);
          return rooms.get(pc.host).action(input, { id: pc.deviceId });
        },
      };
    },
  });
  const phone = mobile();
  await phone({ action: "state" });
  for (const pc of pcs) await phone({ action: "join", deviceId: pc.pcId });
  const [a, b] = [...rooms.values()];
  return { a, b, pcs, phone, mobile, calls, storage, values, active, offline, install, advance: ms => { clock += ms; } };
}

test("agent artwork is resolved locally, without interpreting user text or changing durable events", async t => {
  const tag = "[[CODEPET_EMOTE:좋은데]]";
  const { a, b, phone } = await network(t, async () => ({ ok: true, text: "네\n" + tag }));
  await a.action({ action: "send", text: "@B-짚 " + tag });
  await b.tick();
  await settle();
  await a.tick();
  for (const state of [a.state(), b.state(), await phone({ action: "state" })]) {
    const [request, answer] = state.messages;
    assert.equal(request.contentParts, undefined);
    assert.equal(answer.contentParts[1].file, "좋은데.webp");
    assert.equal(answer.contentParts[0].text, "네");
  }
  assert.equal(b.data.events.some(e => e.contentParts), false);
});

test("Android enrolls two paired hosts and signed PC pulls work with the phone gone", async t => {
  const { a, b, calls, phone, pcs, values } = await network(t);
  const state = await phone({ action: "state" });
  assert.deepEqual(state.devices.map(pc => pc.agents[0].mention), ["A-짚", "B-짚"]);
  assert.equal([...values.values()].some(v => pcs.some(pc => v.includes(pc.token))), false);
  await assert.rejects(a.action({ action: "send", text: "@짚 test" }), /같은 이름/);
  await phone({ action: "send", text: "@B-짚 test", clientId: "single" });
  await Promise.all([b.tick(), b.tick()]);
  await settle();
  await a.tick();
  await b.tick();
  assert.deepEqual(calls.map(c => c[0]), ["B"]);
  assert.deepEqual(a.state().messages.map(m => m.text), ["@B-짚 test", "완료"]);
  assert.equal(a.state().messages[0].status, "done");
  assert.equal(Object.keys(a.data.outbox).length, 0);
  await a.action({ action: "send", text: "@모두 check" });
  await b.tick();
  await settle();
  assert.deepEqual(calls.map(c => c[0]), ["B", "A", "B"]);
});

test("posting to a selected main, retries, passive sync, reboots and old requests", async t => {
  const { a, b, calls, phone, pcs, advance, install, offline, mobile } = await network(t);
  const id = pcs[1].pcId + ":codex";
  await phone({ action: "configure", mainId: id, agentIds: pcs.map(p => p.pcId + ":codex") });
  offline.add(pcs[1].host);
  await phone({ action: "state" });
  const message = { action: "send", text: "review", clientId: "unique" };
  const sent = await phone(message);
  assert.equal(sent.messages.at(-1).status, "stored");
  await phone(message);
  assert.equal(a.state().messages.length, 1);
  offline.clear();
  advance(31 * 60_000);
  await b.tick();
  assert.equal(calls.length, 0);
  const requestId = b.state().messages[0].requestId;
  assert.equal(b.state().messages[0].status, "confirm");
  await b.action({ action: "confirm", requestId });
  await settle();
  assert.equal(calls.length, 1);
  b.close();
  const restarted = install(pcs[1]);
  await restarted.tick();
  await a.tick();
  await settle();
  assert.equal(calls.length, 1);
  assert.equal((await mobile()({ action: "state" })).messages.filter(m => m.text === "review").length, 1);
});

test("broadcast receipts converge on the phone before the source PC catches up", async t => {
  const { b, phone, calls, pcs } = await network(t);
  await phone({ action: "send", text: "@모두 report", clientId: "check-all" });
  await settle();
  await b.tick();
  await settle();
  const message = (await phone({ action: "state" })).messages.find(m => m.clientId === "check-all");
  assert.deepEqual(message.deliveries.map(d => d.status), ["done", "done"]);
  assert.equal(calls.length, 2);
  const mainId = pcs[0].pcId + ":codex";
  const selected = await phone({ action: "configure", agentIds: [mainId], mainId });
  assert.equal(selected.devices[1].agents[0].enabled, false);
  await phone({ action: "send", text: "@모두 second", clientId: "check-selected" });
  await b.tick();
  await settle();
  assert.deepEqual(calls.map(c => c[0]), ["A", "B", "A"]);
});

test("a cancelled undelivered request cannot run when the PC reconnects", async t => {
  const { a, b, calls } = await network(t);
  const reply = await a.action({ action: "send", text: "@B-짚 later" });
  await a.action({ action: "cancel", requestId: reply.messages[0].requestId });
  await b.tick();
  await a.tick();
  assert.equal(calls.length, 0);
  assert.equal(a.state().messages[0].status, "cancelled");
});

test("phone unpairing drops the peer, including queued work, even if that PC is offline", async t => {
  const { a, b, phone, pcs, offline, calls } = await network(t);
  await a.action({ action: "send", text: "@B-짚 later" });
  offline.add(pcs[1].host);
  const result = await phone({ action: "unpair", deviceId: pcs[1].pcId });
  assert.equal(result.ok, false);
  assert.equal(a.data.peers.length, 0);
  assert.equal(Object.keys(a.data.outbox).length, 0);
  assert.equal(a.state().messages[0].status, "failed");
  offline.clear();
  await b.tick();
  assert.equal(calls.length, 0);
});

test("phone unpairing makes a reachable PC leave before dropping its token", async t => {
  const { a, b, phone, pcs } = await network(t);
  const result = await phone({ action: "unpair", deviceId: pcs[1].pcId });
  assert.equal(result.ok, true);
  assert.equal(b.data.joined, false);
  assert.equal(a.data.peers.length, 0);
});

test("the phone restores unsent text and device-qualified mentions without running on reconnect", async t => {
  const { pcs, mobile, calls, offline } = await network(t);
  for (const pc of pcs) offline.add(pc.host);
  const input = { action: "send", text: "@B-짚 review", clientId: "offline" };
  await assert.rejects(mobile()(input), /보관할 PC/);
  const app = mobile();
  const offlineState = await app({ action: "state" });
  assert.deepEqual(offlineState.devices.map(d => d.agents[0].mention), ["A-짚", "B-짚"]);
  assert.equal(offlineState.unsent[0].text, input.text);
  offline.clear();
  await app({ action: "state" });
  assert.equal(calls.length, 0);
  await app({ action: "discard", clientId: input.clientId });
  assert.deepEqual((await mobile()({ action: "state" })).unsent, []);
});

test("a restart during execution leaves an uncertain result and never replays the task", async t => {
  const { a, b, calls, pcs, install } = await network(t, () => new Promise(() => {}));
  await a.action({ action: "send", text: "@B-짚 pause" });
  await b.tick();
  assert.equal(b.state().messages[0].status, "running");
  b.close();
  const restarted = install(pcs[1]);
  await restarted.tick();
  await a.tick();
  assert.equal(a.state().messages[0].status, "unknown");
  assert.equal(calls.length, 1);
});

test("signed wake, first delta and completion reach real HTTP bridges and the phone without polling",
  { timeout: 18000 }, async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-room-bridge-"));
    const routes = new Map(), hosts = [], pcs = [], ran = [], storage = new Map();
    const finished = Promise.withResolvers();
    const first = Promise.withResolvers(), complete = Promise.withResolvers(), release = Promise.withResolvers();
    const next = Promise.withResolvers(), second = Promise.withResolvers();
    const desktop = Promise.withResolvers();
    let start, received, generated;
    t.after(async () => {
      await Promise.all(hosts.map(host => host.close()));
      fs.rmSync(root, { recursive: true });
    });
    for (const pcName of ["A", "B"]) {
      const dir = path.join(root, pcName);
      const api = {
        deviceAgents: () => [{ id: "codex", name: "Codex", mention: "짚", available: true }],
        deviceRoomChanged: state => {
          const draft = state.messages.find(m => m.streaming);
          if (pcName === "A" && draft) desktop.resolve({ draft, time: performance.now() });
        },
        deviceRun: async ({ onDelta }) => {
          ran.push(pcName);
          received = performance.now();
          finished.resolve();
          generated = performance.now();
          onDelta("do");
          await next.promise;
          onDelta("n");
          await release.promise;
          return { ok: true, text: "done" };
        },
      };
      const local = createRemoteFeature({ dir, pcName, api });
      const id = local.status().pcId;
      await local.deviceRoom({ action: "join", deviceId: id });
      await local.close();
      const feature = createRemoteFeature({ dir, pcName, api, createSidecar({ hostname, secret, bridgePort }) {
        const sidecar = new EventEmitter();
        const host = hostname + ".example.ts.net";
        routes.set(host, { url: "http://127.0.0.1:" + bridgePort, secret });
        sidecar.start = () => sidecar.emit("status", { state: "Running", host, login: "same-owner" });
        sidecar.requestDesktop = (pathname, options) => {
          const [, destination, endpoint] = pathname.match(/^\/pc\/([^/]+)(\/v1\/device-room\/sync)$/);
          const peer = routes.get(destination);
          return fetch(peer.url + endpoint, { ...options, headers: { ...options.headers,
            "X-CodePet-Sidecar": peer.secret, "X-CodePet-Tailnet-Login": "same-owner" } });
        };
        return sidecar;
      } });
      hosts.push(feature);
      const state = await feature.enable();
      assert.equal(state.pcId, id);
      const host = state.tailnet.host;
      const client = createRemoteClient({ baseUrl: routes.get(host).url });
      const grant = await client.pair({ code: feature.startPairing().pairing.code, deviceName: "phone" });
      pcs.push({ ...grant, host });
    }
    const phone = createClient({
      storage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
      latestRegistry: () => ({ pcs }), resolveTailnetBaseUrl: async host => routes.get(host).url, createRemoteClient,
    });
    for (const pc of pcs) await phone({ action: "join", deviceId: pc.pcId });
    const unsubscribe = phone.subscribe(snapshot => {
      const draft = snapshot.messages.find(m => m.streaming);
      if (draft) first.resolve({ draft, time: performance.now() });
      if (draft?.text === "don") second.resolve(draft);
      if (snapshot.messages.some(m => m.text === "done")) complete.resolve(snapshot);
    });
    t.after(() => { next.resolve(); release.resolve(); unsubscribe(); });
    start = performance.now();
    await hosts[0].deviceRoom({ action: "send", text: "@B-짚 안녕" });
    await finished.promise;
    const [mobileView, desktopView] = await Promise.all([first.promise, desktop.promise]);
    assert.equal(mobileView.draft.text, "do");
    assert.equal(desktopView.draft.id, mobileView.draft.id);
    next.resolve();
    assert.equal((await second.promise).id, mobileView.draft.id);
    assert.ok(![...storage.values()].some(s => s.includes('"streaming":true')));
    release.resolve();
    const result = await complete.promise;
    unsubscribe();
    const overhead = Math.max(mobileView.time, desktopView.time) - start - (generated - received);
    t.diagnostic(`HTTP loopback: delivery ${Math.round(received - start)}ms, mobile ${Math.round(mobileView.time - start)}ms, desktop ${Math.round(desktopView.time - start)}ms, completion ${Math.round(performance.now() - start)}ms`);
    assert.ok(received - start < 1000 && overhead < 1000, "interactive delivery should not wait for the 3s recovery tick");
    assert.deepEqual(result.messages.map(m => m.text), ["@B-짚 안녕", "done"]);
    assert.equal(result.messages[1].id, mobileView.draft.id);
    assert.ok(!result.messages[1].streaming);
    assert.deepEqual(ran, ["B"]);
    assert.deepEqual((await hosts[1].deviceRoom({ action: "state" })).messages.map(m => m.text), ["@B-짚 안녕", "done"]);
  });

test("tool approvals stay on the owner and are resolved once, workspace cannot be set remotely", async t => {
  const { a, b, calls, phone, pcs } = await network(t);
  await assert.rejects(b.action({ action: "workspace", folder: os.tmpdir() }, { id: pcs[1].deviceId }));
  await b.action({ action: "workspace", folder: os.tmpdir() });
  await a.tick();
  await a.action({ action: "send", text: "@B-짚 run" });
  await b.tick();
  const pending = (await phone({ action: "state" })).approvals[0];
  assert.equal(calls.length, 0);
  assert.equal(a.state().approvals.length, 0);
  await phone({ action: "approve", id: pending.id, decision: "approve" });
  await assert.rejects(b.action({ action: "approve", id: pending.id, decision: "deny" }));
  await settle();
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].workspace, os.tmpdir());
});

test("stale identities, tampered pulls, replay, and revoked pairing do not grant room access", async t => {
  const { a, b, active, pcs } = await network(t);
  await assert.rejects(a.action({ action: "state" }, { id: pcs[1].deviceId }));
  const request = b.signed({ type: "pull", nonce: randomUUID(), to: a.id, after: 0 });
  await assert.rejects(a.serve({ ...request, payload: { ...request.payload, after: 2 } }));
  await a.serve(request);
  await assert.rejects(a.serve(request));
  active.delete(pcs[0].deviceId);
  await assert.rejects(a.serve(b.signed({ type: "pull", nonce: randomUUID(), to: a.id, after: 0 })));
  assert.equal(a.data.joined, false);
  assert.equal(a.data.peers.length, 0);
});

test("two CLI participants can hand off but a cycle is not restarted", async t => {
  const { a, b, calls } = await network(t, async pc => ({ ok: true, text: pc === "A" ? "@B-짚 please" : "@A-짚 again" }));
  await a.action({ action: "send", text: "first" });
  await settle();
  await b.tick();
  await settle();
  await a.tick();
  await b.tick();
  assert.deepEqual(calls.map(c => c[0]), ["A", "B"]);
  assert.ok(a.state().messages.some(m => m.detail?.includes("연쇄 호출")));
});

test("the actual HTTP bridge requires a bearer for the mobile entry and rejects direct peer probes", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-device-http-"));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const auth = new RemoteAuth({ dir });
  const grant = auth.pair(auth.startPairing().code, "phone");
  const room = new DeviceRoom({ dir, pcId: auth.pcId, pcName: "Host", agents: async () => [] });
  const bridge = new RemoteBridge({ auth, api: {}, deviceRoom: () => room });
  await bridge.start();
  t.after(async () => { room.close(); await bridge.stop(); });
  const baseUrl = "http://127.0.0.1:" + bridge.port;
  const client = createRemoteClient({ baseUrl });
  assert.equal((await client.health()).deviceConversation, 1);
  await assert.rejects(client.deviceRoom({ action: "state" }), { status: 401 });
  client.setToken(grant.token);
  const join = { action: "join", deviceId: auth.pcId, roomId: randomUUID() };
  assert.equal((await client.deviceRoom(join)).ok, false);
  await room.action(join);
  assert.equal((await client.deviceRoom(join)).joined, true);
  const events = baseUrl + "/v1/device-room/events";
  assert.equal((await fetch(events)).status, 401);
  const other = auth.pair(auth.startPairing().code, "other");
  assert.equal((await fetch(events, { headers: { Authorization: "Bearer " + other.token } })).status, 403);
  assert.equal((await fetch(baseUrl + "/v1/device-room/sync", { method: "POST" })).status, 403);
  auth.revoke(grant.deviceId);
  await assert.rejects(client.deviceRoom({ action: "state" }), { status: 401 });
});

test("a signed wake cannot replay, run an embedded request or read another room", async t => {
  const { a, b, calls } = await network(t);
  const wake = b.signed({ type: "wake", nonce: randomUUID(), to: a.id, jobs: [{ target: a.id + ":codex" }] });
  await assert.rejects(a.serve({ ...wake, payload: { ...wake.payload, room: "other" } }));
  const ack = await a.serve(wake);
  assert.equal(ack.payload.type, "ack");
  assert.equal(ack.payload.events, undefined);
  await assert.rejects(a.serve(wake));
  await settle();
  assert.equal(calls.length, 0);
});

test("a sleeping secondary PC cannot hold an enrolled mobile sender behind a recovery poll",
  { timeout: 3000 }, async t => {
    const { phone, b, calls } = await network(t);
    const wait = Promise.withResolvers(), started = Promise.withResolvers();
    const original = b.action.bind(b);
    b.action = async (input, device) => {
      if (input.action === "state") {
        started.resolve();
        await wait.promise;
      }
      return original(input, device);
    };
    const unsubscribe = phone.subscribe(() => {});
    t.after(() => { wait.resolve(); unsubscribe(); });
    const recovering = phone({ action: "state" });
    await started.promise;
    const input = { action: "send", text: "@A-짚 hello", clientId: "concurrent" };
    await Promise.all([phone(input), phone(input)]);
    assert.deepEqual(calls.map(([name]) => name), ["A"]);
    wait.resolve();
    await recovering;
  });

test("read-only preparation is coalesced, never opens a workspace, and cannot dispatch a prompt", async t => {
  const { a, calls } = await network(t);
  let starts = 0;
  a.prepare = async () => { starts++; };
  await Promise.all([a.action({ action: "state" }), a.action({ action: "state" })]);
  await settle();
  assert.equal(starts, 1);
  await a.action({ action: "workspace", folder: os.tmpdir() });
  await a.action({ action: "state" });
  assert.equal(starts, 1);
  assert.equal(calls.length, 0);
});

test("a cancelled stream is transient, cannot trigger a mention, and ignores late tokens", async t => {
  const done = Promise.withResolvers();
  const { a, b, calls } = await network(t, (_, input) => {
    input.onDelta("@A-짚 draft-only");
    return done.promise;
  });
  await a.action({ action: "send", text: "@B-짚 start" });
  await b.tick();
  await a.tick();
  assert.equal(a.state().messages.at(-1).streaming, true);
  const requestId = b.state().messages[0].requestId;
  await b.action({ action: "cancel", requestId });
  calls[0][1].onDelta("late token");
  done.resolve({ ok: true, text: "late" });
  await settle();
  await a.tick();
  assert.equal(calls.length, 1);
  for (const room of [a, b]) {
    assert.equal(room.state().messages.length, 1);
    assert.equal(room.state().messages[0].status, "cancelled");
    assert.doesNotMatch(fs.readFileSync(room.file, "utf8"), /draft-only|late token/);
  }
});

test("recovery drains multiple signed pages without a timer or duplicate execution", async t => {
  const { a, b, calls } = await network(t);
  for (let i = 0; i < 45; i++) a.record({ id: randomUUID(), authorName: "A", text: String(i), targets: [] });
  await a.action({ action: "send", text: "@B-짚 last" });
  await b.tick();
  await settle();
  assert.equal(calls.length, 1);
  assert.equal(b.state().messages.length, 47);
});
