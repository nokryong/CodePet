const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { RemoteAuth } = require("../src/remote/remote-auth");
const { RemoteBridge } = require("../src/remote/remote-bridge");
const { createDesktopRemoteHandler } = require("../src/remote/desktop-window");
const contract = require("../src/remote/desktop-chat-contract");
const adapter = require("../src/remote/desktop-chat-legacy");
const protocol = require("../src/remote-web/protocol-client");
const storage = require("../src/remote-web/state");

const host = "codepet-1234abcd.mesh.ts.net";
const origin = "codepet-remote://desktop";
const imageBytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jDJcAAAAASUVORK5CYII=", "base64");
const imageAttachment = { id: "screen-1", name: "screen.png", kind: "image", mime: "image/png" };
const script = fs.readFileSync(path.join(__dirname, "../src/remote/remote-chat-api.js"), "utf8");

async function remoteFixture(t, { advertiseV4 = false, routeV4 = false, savedHost = host } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-remote-layout-"));
  const auth = new RemoteAuth({ dir: root });
  const sent = [];
  const requests = [];
  const rooms = [
    { id: "s1", title: "Remote Repo", projectId: "project", permissionMode: "chat", agents: [] },
    { id: "s2", title: "Other room", agents: [] },
  ];
  const bridge = new RemoteBridge({
    auth, version: advertiseV4 ? "1.8.10" : "1.8.9", pcName: "Home PC", api: {
      listRooms: () => rooms,
      getRoom: id => rooms.find(room => room.id === id),
      hasRoom: id => rooms.some(room => room.id === id),
      agentName: (_, id) => id,
      listProjects: () => [{ id: "project", name: "Repo", workspace: "remote-repo" }],
      turns: () => ({}),
      usage: () => [],
      readMessages: sessionId => ({ messages: [{ id: "message-1", author: "user", text: "Existing message", ts: 1,
        attachments: sessionId === "s1" ? [imageAttachment] : [] }], before: null }),
      readImage(sessionId, attachmentId) {
        if (sessionId !== "s1" || attachmentId !== imageAttachment.id) throw new Error("not found");
        return { mime: imageAttachment.mime, bytes: imageBytes };
      },
      send: (sessionId, text) => {
        sent.push({ sessionId, text });
        return { id: "sent", author: "user", text, ts: 2 };
      },
      ...(advertiseV4 ? {
        desktopInvoke(method, args) {
          if (method === "send") sent.push({ sessionId: args.sessionId, text: args.text });
          if (method === "attachmentsPreview") {
            if (args.sessionId !== "s1" || args.attachmentId !== imageAttachment.id || args.raw !== true) return { ok: false };
            return { ok: true, mime: imageAttachment.mime, base64: imageBytes.toString("base64") };
          }
          return { ok: true, mirrored: true };
        },
      } : {}),
    },
  });
  await bridge.start();
  t.after(async () => {
    await bridge.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const { token } = auth.pair(auth.startPairing().code, "Desktop");
  const memory = new Map();
  const localStorage = {
    getItem: key => memory.get(key),
    setItem: (key, value) => memory.set(key, value),
  };
  storage.savePcRegistry(localStorage, { pcs: [{ host: savedHost, token, pcId: auth.pcId, pcName: "Home PC" }] });
  const handle = createDesktopRemoteHandler({
    requestDesktop(pathname, opts) {
      const endpoint = pathname.slice(`/pc/${host}`.length);
      requests.push(endpoint);
      if (!routeV4 && endpoint.startsWith("/v4/")) return Promise.resolve(new Response(null, { status: 404 }));
      return fetch(`http://127.0.0.1:${bridge.port}${endpoint}`, opts);
    },
  });
  const navigations = [];
  const fetchImpl = (url, options) => handle(new Request(new URL(url, origin), options));
  const globalEvents = new EventTarget();
  const context = vm.createContext({
    location: { search: `?embed=1&pc=${host}`, replace: url => navigations.push(url) },
    localStorage, URLSearchParams, AbortController, AbortSignal, Event,
    TextDecoder, btoa, atob, setTimeout, clearTimeout, fetch: fetchImpl,
    codepetDesktopChat: contract, codepetRemoteState: storage, codepetDesktopChatLegacy: adapter,
    codepetRemoteClient: { ...protocol, createRemoteClient: options => protocol.createRemoteClient({ ...options, fetchImpl }) },
    addEventListener: globalEvents.addEventListener.bind(globalEvents),
    dispatchEvent: globalEvents.dispatchEvent.bind(globalEvents),
  });
  vm.runInContext(script, context, { filename: "remote-chat-api.js" });
  t.after(() => globalEvents.dispatchEvent(new Event("pagehide")));
  return { api: context.chatApi, bridge, globalEvents, sent, requests, navigations };
}

test("a paired older host uses the desktop shell and keeps rooms, history, and sending connected", async t => {
  const { api, sent, requests, navigations } = await remoteFixture(t);
  const state = await api.state();
  assert.equal(state.ok, true, state.error);
  assert.equal(state.sessions[0].title, "Remote Repo");
  assert.equal(state.projects[0].name, "Repo");
  assert.equal(state.session.messages[0].authorType, "user");
  assert.equal(api.pcTarget.remote, true);
  assert.equal(api.pcTarget.unsupported.includes("workspaceDiff"), true);
  assert.equal(api.pcTarget.unsupported.includes("send"), false);
  assert.equal(api.pcTarget.unsupported.includes("setFastMode"), true);
  assert.equal(await api.remoteAgentSettings("s1"), null);
  const previousRequests = requests.length;
  assert.equal((await api.agentConfigure("s1", "codex", { model: "example", autoApprove: true })).ok, false);
  assert.equal(requests.length, previousRequests);
  const other = await api.sessionsSelect("s2");
  assert.equal(other.session.meta.id, "s2");
  assert.equal((await api.send("s2", "Send through the older protocol", [])).ok, true);
  assert.deepEqual(sent, [{ sessionId: "s2", text: "Send through the older protocol" }]);
  assert.equal(requests.some(endpoint => endpoint.startsWith("/v4/")), false);
  assert.deepEqual(navigations, []);
});

test("a missing v4 route falls back to data on the same desktop screen", async t => {
  const { api, requests, navigations } = await remoteFixture(t, { advertiseV4: true });
  assert.equal((await api.state()).activeSessionId, "s1");
  assert.equal(requests.includes("/v4/invoke"), true);
  assert.equal(requests.includes("/v1/rooms"), true);
  assert.deepEqual(navigations, []);
});

test("legacy message events reach the desktop chat renderer", { timeout: 3000 }, async t => {
  const { api, bridge, globalEvents } = await remoteFixture(t);
  const received = new Promise(resolve => api.onMessage(resolve));
  globalEvents.dispatchEvent(new Event("DOMContentLoaded"));
  while (bridge.clients.size === 0) await new Promise(resolve => setTimeout(resolve, 10));
  bridge.handleChatEvent("chat:message", {
    sessionId: "s1", message: { id: "from-older-host", author: "codex", authorType: "agent", text: "Live message" },
  });
  const { sessionId, message } = await received;
  assert.equal(sessionId, "s1");
  assert.equal(message.authorType, "agent");
  assert.equal(message.text, "Live message");
});

test("a current host retains rich v4 operations in the same desktop screen", async t => {
  const { api, sent, requests, navigations } = await remoteFixture(t, { advertiseV4: true, routeV4: true });
  assert.equal((await api.state()).mirrored, true);
  assert.equal(api.pcTarget.unsupported.includes("workspaceDiff"), false);
  assert.equal((await api.send("s2", "Send through v4", [])).ok, true);
  assert.deepEqual(sent, [{ sessionId: "s2", text: "Send through v4" }]);
  assert.deepEqual(requests, ["/v1/health", "/v4/invoke", "/v4/invoke"]);
  assert.deepEqual(navigations, []);
});

test("the desktop adapter reuses a pairing stored with uppercase DNS characters", async t => {
  const { api, requests } = await remoteFixture(t, { savedHost: host.toUpperCase(), advertiseV4: true, routeV4: true });
  assert.equal((await api.state()).mirrored, true);
  assert.deepEqual(requests, ["/v1/health", "/v4/invoke"]);
});

test("the original image API transfers exact bytes from both legacy and current paired remote hosts", async t => {
  for (const v4 of [false, true]) {
    const { api } = await remoteFixture(t, { advertiseV4: v4, routeV4: v4 });
    assert.equal((await api.state()).ok, true);
    const result = await api.attachmentImage("s1", imageAttachment.id);
    assert.equal(result.ok, true, result.error);
    assert.equal(result.mime, imageAttachment.mime);
    assert.deepEqual(Buffer.from(result.bytes), imageBytes);
    assert.equal((await api.attachmentImage("s2", imageAttachment.id)).ok, false);
  }
});
