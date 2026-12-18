const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { timingSafeEqual, randomUUID } = require("node:crypto");
const { isUtf8 } = require("node:buffer");
const { sniffImageMime, detectMime } = require("../chat/chat-attachments");
const { extractEmoticons, EMOTICON_KEYS } = require("../chat/chat-emoticons");
const { avatarFolders, emoticonFolder, emoticonFile, characterNames } = require("../chat-artwork");
const { redactSensitiveText } = require("../chat/chat-run-diagnostics");
const { methods: desktopMethods, events: desktopEvents } = require("./desktop-chat-contract");
const { t: uiText } = require("../ui-i18n");
const { isSettingsCommand, settingsCommand } = require("./agent-settings-command");

// 폰 CodePet이 집 PC의 CodePet을 조종하는 원격 창구입니다. 규격은 docs/remote/protocol.md.
// 127.0.0.1에서만 열리고, 바깥 연결은 tsnet 사이드카를 거쳐서만 들어옵니다.

const ANDROID_ASSET_ORIGIN = "https://appassets.androidplatform.net";
const MAX_BODY_BYTES = 64 * 1024;
const MAX_UPLOAD_BODY_BYTES = 8 * 1024 * 1024;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const EMOTICON_ROOT = path.join(__dirname, "..", "chat-icon", "emoticons");
const AVATAR_ROOT = path.join(__dirname, "..", "chat-assets");
const PERMISSION_MODES = new Set(["chat", "workspace-read", "workspace-write"]);
const MAX_TEXT_LENGTH = 16_000;
const EVENT_BUFFER = 500;
const PING_MS = 25_000;
const CLIENT_ID_TTL_MS = 10 * 60 * 1000;
const DESKTOP_EVENT_CHANNELS = new Set(Object.values(desktopEvents));
const DESKTOP_MAX_STREAMS_PER_DEVICE = 4;
const DESKTOP_RUN_FIELDS = new Map([
  ["run-start", ["startedAt", "calledBy"]],
  ["status", ["label"]],
  ["delta", ["text"]],
  ["step", ["step"]],
  ["context-usage", ["used", "limit"]],
  ["run-end", ["ok"]],
]);
const STATIC_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".json": "application/json; charset=utf-8",
};

class HttpError extends Error {
  constructor(status, code, message = code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function sameSecret(a, b) {
  const left = Buffer.from(String(a || ""), "utf8");
  const right = Buffer.from(String(b || ""), "utf8");
  return left.length > 0 && left.length === right.length && timingSafeEqual(left, right);
}

function readBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new HttpError(413, "too_large", "Request body is too large."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!size) return resolve({});
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        resolve(value && typeof value === "object" && !Array.isArray(value) ? value : {});
      } catch {
        reject(new HttpError(400, "bad_json", "Request body is not valid JSON."));
      }
    });
    req.on("error", reject);
  });
}

class RemoteBridge {
  constructor({ auth, api, host = "127.0.0.1", port = 0, version = "", pcName = "CodePet", staticDir = null,
    staticFiles = {}, sidecarSecret = null, expectedLogin = () => null, now = Date.now, log = () => {}, deviceRoom = null } = {}) {
    if (!auth || !api) throw new Error("RemoteBridge requires auth and api");
    this.auth = auth;
    this.api = api;
    this.deviceRoom = deviceRoom;
    this.host = host;
    this.port = port;
    this.version = version;
    this.pcName = pcName;
    this.staticDir = staticDir;
    this.staticFiles = staticFiles;
    this.sidecarSecret = sidecarSecret;
    this.expectedLogin = expectedLogin;
    this.now = now;
    this.log = log;
    this.server = null;
    this.seq = 0;
    this.events = [];
    this.clients = new Set();
    this.desktopContexts = new Map();
    this.desktopApprovals = new Map();
    this.approvals = new Map();
    this.streams = new Map();
    this.rooms = new Map();
    this.cursors = new Map();
    this.clientIds = new Map();
    this.pingTimer = null;
  }

  // ---- lifecycle ----

  start() {
    if (this.server) return Promise.resolve({ port: this.port });
    const server = http.createServer((req, res) => {
      this.handle(req, res).catch((error) => this.fail(res, error, req));
    });
    server.headersTimeout = 15_000;
    server.requestTimeout = 0;
    return new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.port, this.host, () => {
        server.off("error", reject);
        this.server = server;
        this.port = server.address().port;
        this.rememberRooms();
        this.pingTimer = setInterval(() => this.broadcastRaw("ping", {}), PING_MS);
        this.pingTimer.unref?.();
        resolve({ port: this.port });
      });
    });
  }

  stop() {
    clearInterval(this.pingTimer);
    this.pingTimer = null;
    for (const client of this.clients) client.res.end();
    this.clients.clear();
    this.disconnectDevice();
    const server = this.server;
    this.server = null;
    if (!server) return Promise.resolve();
    return new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  }

  // 기기 연결을 끊으면 열려 있는 이벤트 스트림도 바로 닫습니다.
  disconnectDevice(deviceId) {
    for (const [id, context] of this.desktopContexts) {
      if (deviceId && id !== deviceId) continue;
      this.desktopContexts.delete(id);
      context.revoked = true;
      context.disposeTools?.();
    }
    for (const client of [...this.clients]) {
      if (!deviceId || client.deviceId === deviceId) {
        client.res.end();
        this.clients.delete(client);
      }
    }
  }

  connectedDeviceIds() {
    return new Set([...this.clients].map(client => client.deviceId));
  }

  // ---- request handling ----

  allowedOrigins() {
    return new Set([ANDROID_ASSET_ORIGIN, `http://127.0.0.1:${this.port}`, `http://localhost:${this.port}`]);
  }

  // 사이드카가 붙인 비밀값이 맞을 때만 tailnet 요청으로 인정합니다.
  checkSource(req) {
    const viaSidecar = this.sidecarSecret && sameSecret(req.headers["x-codepet-sidecar"], this.sidecarSecret);
    if (viaSidecar) {
      const expected = this.expectedLogin();
      const login = String(req.headers["x-codepet-tailnet-login"] || "");
      if (!expected || !login || login !== expected) throw new HttpError(403, "forbidden", "This device is not signed in as the PC owner.");
      return;
    }
    // DNS rebinding 방지: 사이드카를 거치지 않은 요청은 루프백 Host만 받습니다.
    const host = String(req.headers.host || "");
    if (host !== `127.0.0.1:${this.port}` && host !== `localhost:${this.port}`) {
      throw new HttpError(403, "forbidden", "Unexpected host.");
    }
  }

  applyCors(req, res) {
    const origin = req.headers.origin;
    if (!origin) return;
    if (!this.allowedOrigins().has(origin)) throw new HttpError(403, "forbidden", "Origin is not allowed.");
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
    res.setHeader("Access-Control-Max-Age", "600");
  }

  requireDevice(req) {
    const header = String(req.headers.authorization || "");
    const match = /^Bearer\s+(\S+)$/i.exec(header);
    const device = match && this.auth.authenticate(match[1]);
    if (!device) throw new HttpError(401, "unauthorized", "Pair this device again.");
    return device;
  }

  async handle(req, res) {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    this.checkSource(req);
    this.applyCors(req, res);
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }
    const url = new URL(req.url, `http://127.0.0.1:${this.port}`);
    if (url.pathname.startsWith("/v4/")) return this.handleDesktop(req, res, url);
    const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    if (parts[0] !== "v1") return this.serveStatic(req, res, url.pathname);

    if (parts[1] === "assets" && req.method === "GET") return this.serveAsset(res, parts.slice(2));
    const route = `${req.method} /${parts.slice(1).map((part, index) => {
      if (index === 1 && ["rooms", "approvals", "memories"].includes(parts[1])) return ":id";
      if (index === 3 && parts[1] === "rooms" && (parts[3] === "attachments" || parts[3] === "images")) return ":attachmentId";
      if (index === 3 && parts[1] === "rooms" && parts[3] === "turns") return ":turnId";
      if (index === 3 && parts[1] === "rooms" && parts[3] === "traces") return ":traceId";
      return part;
    }).join("/")}`;

    if (route === "GET /health") return this.json(res, 200, {
      ok: true, pcName: this.pcName, pcId: this.auth.pcId, version: this.version,
      ...(this.deviceRoom ? { deviceConversation: 1, deviceRoomEvents: true } : {}),
      ...(this.api.desktopInvoke ? { desktopMirror: 4, roomActions: true, hostActions: true } : {}),
    });
    if (route === "POST /pair") return this.pair(req, res);
    if (route === "POST /device-room/sync" && this.deviceRoom) {
      if (!this.sidecarSecret || !sameSecret(req.headers["x-codepet-sidecar"], this.sidecarSecret)) {
        throw new HttpError(403, "forbidden");
      }
      const packet = await readBody(req);
      try { return this.json(res, 200, await this.deviceRoom().serve(packet)); }
      catch { throw new HttpError(403, "room_peer_denied"); }
    }

    const device = this.requireDevice(req);
    switch (route) {
      case "GET /device-room/events": return this.openDeviceRoomStream(res, device);
      case "POST /device-room": {
        if (!this.deviceRoom) throw new HttpError(404, "not_found");
        const input = await readBody(req, 256 * 1024);
        const current = this.requireDevice(req);
        try {
          const data = await this.deviceRoom().action(input, current);
          this.requireDevice(req);
          return this.json(res, 200, data);
        } catch (error) {
          if (error instanceof HttpError) throw error;
          return this.json(res, 200, { ok: false, error: error.message });
        }
      }
      case "GET /rooms": return this.json(res, 200, { rooms: this.listRooms() });
      case "POST /rooms": return this.createRoom(req, res);
      case "GET /rooms/:id": {
        this.requireRoom(parts[2]);
        await this.callAsync(() => this.api.prepareRoomSettings?.(parts[2]));
        const current = this.requireDevice(req);
        return this.json(res, 200, {
          room: this.roomView(this.api.getRoom(parts[2])),
          // Device permissions must never enter the shared room snapshot or event stream.
          agentSettings: { canEnableAutoApprove: current.canEnableAutoApprove === true, fastMode: true,
            ...(this.api.desktopInvoke ? { characterNames } : {}) },
        });
      }
      case "PATCH /rooms/:id": return this.updateRoom(req, res, parts[2]);
      case "GET /usage": return this.json(res, 200, { providers: this.call(() => this.api.usage()) || [] });
      case "GET /search": return this.search(res, url.searchParams.get("q"));
      case "GET /rooms/:id/skills": {
        this.requireRoom(parts[2]);
        return this.json(res, 200, { skills: this.call(() => this.api.skills(parts[2])) });
      }
      case "GET /rooms/:id/turns": {
        this.requireRoom(parts[2]);
        return this.json(res, 200, { turns: this.call(() => this.api.turns(parts[2])) });
      }
      case "POST /rooms/:id/turns/:turnId/cancel": {
        this.requireRoom(parts[2]);
        return this.json(res, 200, this.call(() => this.api.cancelTurn(parts[2], parts[4])));
      }
      case "POST /rooms/:id/interject": {
        this.requireRoom(parts[2]);
        return this.json(res, 200, { result: this.call(() => this.api.interject(parts[2])) ?? null });
      }
      case "POST /rooms/:id/discussion": return this.startDiscussion(req, res, parts[2]);
      case "GET /rooms/:id/traces": {
        this.requireRoom(parts[2]);
        const offset = Math.max(0, Number.parseInt(url.searchParams.get("offset") || "0", 10) || 0);
        return this.json(res, 200, await this.callAsync(() => this.api.listTraces(parts[2], offset)));
      }
      case "GET /rooms/:id/traces/:traceId": {
        this.requireRoom(parts[2]);
        if (!/^[0-9a-f-]{36}$/.test(parts[4])) throw new HttpError(404, "not_found", "Not found.");
        const offset = Math.max(0, Number.parseInt(url.searchParams.get("offset") || "0", 10) || 0);
        return this.json(res, 200, await this.callAsync(() => this.api.readTrace(parts[2], { id: parts[4], offset })));
      }
      case "POST /rooms/:id/attachments": return this.uploadAttachment(req, res, parts[2]);
      case "GET /rooms/:id/attachments/:attachmentId":
      case "GET /rooms/:id/images/:attachmentId": return this.serveImage(res, parts[2], parts[4], device);
      case "GET /projects": return this.json(res, 200, { projects: this.call(() => this.api.listProjects()) });
      case "GET /memories": return this.json(res, 200, this.call(() => this.api.listMemories({
        scope: url.searchParams.get("scope"), projectId: url.searchParams.get("projectId"), query: url.searchParams.get("query"),
      })));
      case "DELETE /memories/:id": return this.json(res, 200, this.call(() => this.api.forgetMemory({
        scope: url.searchParams.get("scope"), projectId: url.searchParams.get("projectId"), id: parts[2],
        rev: url.searchParams.has("rev") ? Number.parseInt(url.searchParams.get("rev"), 10) : undefined,
      })));
      case "GET /rooms/:id/messages": return this.json(res, 200, this.messages(parts[2], url.searchParams));
      case "POST /rooms/:id/messages": return this.send(req, res, parts[2]);
      case "POST /rooms/:id/cancel": {
        this.requireRoom(parts[2]);
        await this.api.stop(parts[2]);
        return this.json(res, 200, { ok: true });
      }
      case "POST /approvals/:id": return this.respondApproval(req, res, parts[2]);
      case "GET /events": return this.openStream(res, url.searchParams, device);
      default: throw new HttpError(404, "not_found", "Unknown endpoint.");
    }
  }

  desktopContext(device) {
    let context = this.desktopContexts.get(device.id);
    if (!context) {
      context = { pendingAttachments: new Map() };
      this.desktopContexts.set(device.id, context);
    }
    context.canManageHost = device.canManageHost === true;
    context.canEnableAutoApprove = device.canEnableAutoApprove === true;
    return context;
  }

  async handleDesktop(req, res, url) {
    if (!this.api.desktopInvoke) throw new HttpError(404, "not_found");
    const device = this.requireDevice(req);
    if (req.method === "GET" && url.pathname === "/v4/events") return this.openDesktopStream(res, device);
    if (req.method !== "POST" || url.pathname !== "/v4/invoke") throw new HttpError(404, "not_found");

    const isUpload = url.searchParams.get("upload") === "1";
    const body = await readBody(req, isUpload ? MAX_UPLOAD_BODY_BYTES : MAX_BODY_BYTES);
    const method = body.method;
    if (typeof method !== "string" || !Object.hasOwn(desktopMethods, method)) {
      throw new HttpError(403, "method_not_allowed", "This action is not available remotely.");
    }
    const args = body.args;
    if (!args || typeof args !== "object" || Array.isArray(args)) throw new HttpError(400, "bad_arguments");
    if ((isUpload && method !== "attachmentsAddPasted")
      || (method === "send" && (typeof args.text !== "string" || args.text.length > MAX_TEXT_LENGTH))
      || (method === "approvalRespond" && !["approve", "deny"].includes(args.decision))) {
      throw new HttpError(400, "bad_arguments");
    }
    if (method === "attachmentsAddPasted") {
      const files = Object.hasOwn(args, "files");
      const records = files ? args.files : args.images;
      if (!Array.isArray(records) || records.length > 10) throw new HttpError(400, "bad_arguments");
      args[files ? "files" : "images"] = records.map((item) => {
        if (typeof item?.name !== "string" || item.name.length > 160 || typeof item.base64 !== "string"
          || !/^[A-Za-z0-9+/]*={0,2}$/.test(item.base64) || item.base64.length % 4 !== 0) {
          throw new HttpError(400, "bad_arguments");
        }
        const data = Buffer.from(item.base64, "base64");
        if (data.length === 0 || data.length > MAX_IMAGE_BYTES) throw new HttpError(413, "too_large");
        return { name: item.name, data };
      });
    }
    // Revocation may have happened while the client was sending the request body.
    const current = this.requireDevice(req);
    if (method === "agentConfigure") this.checkAgentPatch(current, args.sessionId, args.agentId, args.patch);
    if (method === "permissionSet") this.checkWriteTransition(current, args.sessionId, args.mode);
    const context = this.desktopContext(current);
    if (["projectsCreate", "projectsChooseFolder", "workspaceChoose"].includes(method) && !context.canManageHost) {
      throw new HttpError(403, "host_access_required", uiText("대상 PC의 원격 접속 설정에서 PC 관리 및 터미널을 허용해 주세요."));
    }
    const reply = await this.api.desktopInvoke(method, args, context);
    if (context.revoked) throw new HttpError(403, "revoked");
    if (reply?.ok && ["sessionsCreate", "sessionsFork", "sessionsRename", "sessionsDelete", "sessionSetProject",
      "projectsRename", "projectsDelete", "projectsSetCollapsed", "updateSidebar",
      "projectsCreate", "projectsChooseFolder", "workspaceChoose", "workspaceClear", "setThreadWorkspace",
      "foldersCreate", "foldersRename", "foldersSetCollapsed", "foldersDelete", "sessionsSetFolder",
      "sessionsSetArchived"].includes(method)) {
      this.handleChatEvent("chat:sessions-changed", {
        sessions: reply.sessions,
        projects: reply.projects,
        sidebarLayout: reply.sidebarLayout,
        readOnly: reply.readOnly,
      });
    }
    return this.json(res, 200, reply);
  }

  fail(res, error, req) {
    const status = error instanceof HttpError ? error.status : 500;
    const code = error instanceof HttpError ? error.code : "internal";
    if (status >= 500) this.log("remote bridge error", req?.method, req?.url?.split("?")[0], error?.message);
    if (res.headersSent) { res.end(); return; }
    this.json(res, status, { error: code, message: status >= 500 ? "Something went wrong on the PC." : error.message });
  }

  json(res, status, value) {
    const body = JSON.stringify(value);
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(body) });
    res.end(body);
  }

  serveStatic(req, res, pathname) {
    if (req.method !== "GET" && req.method !== "HEAD") throw new HttpError(405, "method_not_allowed");
    let file = this.staticFiles[pathname] || null;
    if (["/xterm.js", "/xterm.css", "/addon-fit.js"].includes(pathname)) {
      const asset = pathname === "/xterm.css" ? "xterm/css/xterm.css"
        : pathname === "/xterm.js" ? "xterm/lib/xterm.js" : "addon-fit/lib/addon-fit.js";
      file = path.join(__dirname, "../../node_modules/@xterm", asset);
    }
    if (!file && this.staticDir) {
      const name = pathname === "/" ? "index.html" : pathname.slice(1);
      // 하위 폴더나 상위 경로 없이 정적 폴더 바로 아래 파일만 내줍니다.
      if (/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) && !name.includes("..")) file = path.join(this.staticDir, name);
    }
    const type = file && STATIC_TYPES[path.extname(file).toLowerCase()];
    if (!type || !fs.existsSync(file) || !fs.statSync(file).isFile()) throw new HttpError(404, "not_found", "Not found.");
    if (file.endsWith("mock-server.js")) throw new HttpError(404, "not_found", "Not found.");
    const body = fs.readFileSync(file);
    res.writeHead(200, {
      "Content-Type": type,
      "Content-Length": body.length,
      "Content-Security-Policy": "default-src 'self'; img-src 'self' data: blob:; connect-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
    });
    res.end(req.method === "HEAD" ? undefined : body);
  }

  // ---- endpoints ----

  async pair(req, res) {
    const body = await readBody(req);
    const authorization = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization || ""));
    const result = this.auth.pair(body.code, body.deviceName, { pairingKey: body.pairingKey, previousToken: authorization?.[1] });
    if (!result.ok) {
      if (result.code === "rate_limited") throw new HttpError(429, "rate_limited", "Too many attempts. Wait a minute.");
      if (result.code === "read_only") throw new HttpError(503, "read_only", "CodePet storage is read-only.");
      throw new HttpError(400, "invalid_code", "The code is wrong or expired.");
    }
    this.disconnectDevice(result.deviceId);
    this.onDevicesChanged?.();
    return this.json(res, 200, { deviceId: result.deviceId, token: result.token, pcId: this.auth.pcId, pcName: this.pcName });
  }

  requireRoom(sessionId) {
    if (typeof sessionId !== "string" || !sessionId || !this.api.hasRoom(sessionId)) {
      throw new HttpError(404, "room_not_found", "The thread was not found.");
    }
  }

  listRooms() {
    return this.api.listRooms().map(room => this.roomView(room));
  }

  roomView(room) {
    if (!room) throw new HttpError(404, "room_not_found", "The thread was not found.");
    return {
      id: room.id,
      title: room.title || "",
      projectId: room.projectId ?? null,
      projectName: room.projectName || null,
      permissionMode: room.permissionMode || "chat",
      updatedAt: room.updatedAt || 0,
      archived: room.archived === true,
      busy: Boolean(room.busy),
      unread: Boolean(room.unread),
      ...(Array.isArray(room.agents) ? { agents: room.agents.map(agent => ({
        ...agent, avatarUrl: this.avatarUrl(agent.character || agent.providerId || agent.id),
      })) } : {}),
      ...(Array.isArray(room.providers) ? { providers: room.providers } : {}),
    };
  }

  // 데스크톱 기능 오류는 409로 돌려주고, 원격 창구 내부 오류만 500으로 남깁니다.
  call(fn) {
    try {
      return fn();
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(409, "rejected", error?.message || "The PC rejected the request.");
    }
  }

  async callAsync(fn) {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(409, "rejected", error?.message || "The PC rejected the request.");
    }
  }

  async createRoom(req, res) {
    const body = await readBody(req);
    const projectId = typeof body.projectId === "string" ? body.projectId : null;
    const title = typeof body.title === "string" ? body.title.slice(0, 80) : undefined;
    const room = await this.callAsync(() => this.api.createRoom({ projectId, title }));
    return this.json(res, 200, { room: this.roomView(room) });
  }

  checkAgentPatch(device, sessionId, agentId, patch) {
    if (!patch || typeof patch !== "object" || Array.isArray(patch)
      || typeof agentId !== "string" || !agentId || agentId.length > 80 || typeof sessionId !== "string" || !sessionId
      || (patch.enabled !== undefined && typeof patch.enabled !== "boolean")
      || (patch.model !== undefined && (typeof patch.model !== "string" || patch.model.length > 64))
      || (patch.effort !== undefined && (typeof patch.effort !== "string" || patch.effort.length > 16))) {
      throw new HttpError(400, "bad_arguments");
    }
    if (patch.autoApprove === undefined) return;
    if (typeof patch.autoApprove !== "boolean" || (patch.autoApprove && patch.confirmAutoApprove !== true)
      || Object.keys(patch).some(key => !["autoApprove", "confirmAutoApprove"].includes(key))) {
      throw new HttpError(400, "bad_arguments");
    }
    if (patch.autoApprove && !device.canEnableAutoApprove) {
      throw new HttpError(403, "auto_approve_not_allowed", uiText("대상 PC의 원격 접속 설정에서 이 기기의 자동 승인 켜기를 허용해 주세요."));
    }
  }

  checkWriteTransition(device, sessionId, mode) {
    if (mode !== "workspace-write" || device.canEnableAutoApprove) return;
    this.requireRoom(sessionId);
    if (this.api.wouldResumeAutoApproval?.(sessionId)) {
      throw new HttpError(403, "auto_approve_not_allowed", uiText("먼저 도구 자동 승인을 꺼 주세요."));
    }
  }

  async updateRoom(req, res, sessionId) {
    this.requireRoom(sessionId);
    const body = await readBody(req);
    const device = this.requireDevice(req);
    const room = this.applySettings(device, sessionId, body);
    return this.json(res, 200, { room: this.roomView(room) });
  }

  applySettings(device, sessionId, body) {
    const patch = {};
    if (typeof body.title === "string") patch.title = body.title.slice(0, 80);
    if (body.permissionMode !== undefined) {
      if (!PERMISSION_MODES.has(body.permissionMode)) throw new HttpError(400, "bad_permission", "Unknown permission mode.");
      this.checkWriteTransition(device, sessionId, body.permissionMode);
      patch.permissionMode = body.permissionMode;
    }
    if (body.fastMode !== undefined) {
      if (typeof body.fastMode !== "boolean") throw new HttpError(400, "bad_arguments");
      patch.fastMode = body.fastMode;
    }
    const agentKeys = ["enabled", "model", "effort", "autoApprove"];
    if (agentKeys.some(key => body[key] !== undefined)) {
      const { agentId, ...settings } = body;
      this.checkAgentPatch(device, sessionId, agentId, settings);
      patch.agentId = agentId;
      for (const key of agentKeys) if (settings[key] !== undefined) patch[key] = settings[key];
    }
    if (!Object.keys(patch).length) throw new HttpError(400, "empty_patch", "Nothing to change.");
    return this.call(() => this.api.updateRoom(sessionId, patch));
  }

  async startDiscussion(req, res, sessionId) {
    this.requireRoom(sessionId);
    const body = await readBody(req);
    const agentIds = Array.isArray(body.agentIds) ? body.agentIds.filter(id => typeof id === "string" && id.length <= 80).slice(0, 10) : undefined;
    return this.json(res, 200, await this.callAsync(() => this.api.startDiscussion(sessionId, agentIds)));
  }

  async search(res, query) {
    const text = typeof query === "string" ? query.replace(/\s+/g, " ").trim() : "";
    if (!text || text.length > 200) throw new HttpError(400, "bad_query", "Enter a search term.");
    const results = await this.callAsync(() => this.api.search(text));
    return this.json(res, 200, { results: (results || []).slice(0, 50) });
  }

  async uploadAttachment(req, res, sessionId) {
    this.requireRoom(sessionId);
    const body = await readBody(req, MAX_UPLOAD_BODY_BYTES);
    const mime = String(body.mime || "").toLowerCase();
    const textFile = body.kind === "text" && mime === "text/plain";
    if (!textFile && !IMAGE_TYPES.has(mime)) throw new HttpError(415, "unsupported_type", "Unsupported attachment type.");
    if (typeof body.dataBase64 !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(body.dataBase64)) {
      throw new HttpError(400, "bad_image", "The image data is not valid.");
    }
    const data = Buffer.from(body.dataBase64, "base64");
    if (!data.length) throw new HttpError(400, "bad_image", "The image is empty.");
    if (data.length > MAX_IMAGE_BYTES) throw new HttpError(413, "too_large", "Images must be 5 MB or smaller.");
    if (textFile) {
      const name = path.basename(String(body.name || "")).slice(0, 160);
      if (!isUtf8(data) || data.includes(0) || detectMime(data, path.extname(name).toLowerCase()).kind !== "text") {
        throw new HttpError(415, "unsupported_type", uiText("지원되는 UTF-8 코드·텍스트 파일을 선택해 주세요."));
      }
      const context = this.desktopContext(this.requireDevice(req));
      const attachment = this.call(() => this.api.addImage(sessionId, { name, data, textFile }, context));
      return this.json(res, 200, { attachment: this.publicAttachment(sessionId, attachment) });
    }
    if (sniffImageMime(data) !== mime) throw new HttpError(415, "unsupported_type", "The image content does not match its declared type.");
    const extension = { "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif" }[mime];
    const base = path.basename(String(body.name || "phone-image")).replace(/[^\p{L}\p{N}._ -]/gu, "").slice(0, 100) || "phone-image";
    const name = /\.(png|jpe?g|webp|gif)$/i.test(base) ? base : `${base}${extension}`;
    const context = this.desktopContext(this.requireDevice(req));
    const attachment = this.call(() => this.api.addImage(sessionId, { name, data }, context));
    return this.json(res, 200, { attachment: this.publicAttachment(sessionId, attachment) });
  }

  serveImage(res, sessionId, attachmentId, device) {
    this.requireRoom(sessionId);
    if (typeof attachmentId !== "string" || !/^[A-Za-z0-9:_-]{1,200}$/.test(attachmentId)) throw new HttpError(404, "not_found", "Not found.");
    let image;
    try { image = this.api.readImage(sessionId, attachmentId, this.desktopContext(device)); } catch { throw new HttpError(404, "not_found", "Not found."); }
    if (!IMAGE_TYPES.has(image?.mime) || !image.bytes) throw new HttpError(404, "not_found", "Not found.");
    const bytes = Buffer.from(image.bytes);
    res.writeHead(200, { "Content-Type": image.mime, "Content-Length": bytes.length, "Cache-Control": "private, max-age=86400" });
    res.end(bytes);
  }

  // 이모티콘과 프로필 이미지는 정해진 폴더 안의 파일만 내줍니다.
  serveAsset(res, parts) {
    let file = null;
    if (parts[0] === "emoticons" && parts.length === 4 && ["new", "classic"].includes(parts[1])) {
      const name = emoticonFile(parts[2], parts[3]);
      if (name) file = path.join(EMOTICON_ROOT, "new", parts[2], name);
    } else if (parts[0] === "avatars" && parts.length === 2 && avatarFolders.some(folder => parts[1] === folder + ".png")) {
      file = path.join(AVATAR_ROOT, parts[1]);
    }
    let real = null;
    try { real = file && fs.realpathSync(file); } catch {}
    const roots = [fs.realpathSync(EMOTICON_ROOT), fs.existsSync(AVATAR_ROOT) ? fs.realpathSync(AVATAR_ROOT) : null].filter(Boolean);
    if (!real || !roots.some(root => real.startsWith(root + path.sep)) || !fs.statSync(real).isFile()) {
      throw new HttpError(404, "not_found", "Not found.");
    }
    const body = fs.readFileSync(real);
    res.writeHead(200, {
      "Content-Type": real.endsWith(".webp") ? "image/webp" : "image/png",
      "Content-Length": body.length,
      "Cache-Control": "public, max-age=604800",
    });
    res.end(body);
  }

  avatarUrl(providerId) {
    const folder = providerId === "gemini" ? "gemini" : emoticonFolder(providerId);
    return folder ? `v1/assets/avatars/${folder}.png` : null;
  }

  emoticonUrl(folder, file) {
    const name = emoticonFile(folder, file);
    return name ? `v1/assets/emoticons/new/${folder}/${encodeURIComponent(name)}` : null;
  }

  publicAttachment(sessionId, attachment) {
    const isImage = attachment.kind === "image" || IMAGE_TYPES.has(attachment.mime);
    return {
      id: String(attachment.id || ""),
      name: String(attachment.name || ""),
      mime: attachment.mime || null,
      isImage,
      ...(isImage ? { url: `v1/rooms/${encodeURIComponent(sessionId)}/attachments/${encodeURIComponent(attachment.id)}` } : {}),
    };
  }

  publicMessage(sessionId, message) {
    const authorType = message.authorType || (message.author === "user" ? "user" : "agent");
    const author = authorType === "user" ? "user" : authorType === "system" ? "system" : String(message.author || "system");
    const raw = typeof message.text === "string" ? message.text : "";
    const result = {
      id: String(message.id || ""),
      sessionId,
      author,
      authorName: authorType === "user" ? "" : authorType === "system" ? "CodePet" : this.api.agentName(sessionId, author) || author,
      text: raw,
      ts: Number.isFinite(message.ts) ? message.ts : 0,
      status: message.error ? "error" : "done",
    };
    const character = message.agentMeta?.character || message.agentMeta?.providerId || author;
    if (authorType === "agent" && Array.isArray(message.contentParts)) {
      const parts = [];
      for (const part of message.contentParts) {
        if (part?.type === "text") parts.push({ type: "text", text: part.text });
        if (part?.type !== "emoticon" || !EMOTICON_KEYS.includes(part.key)) continue;
        const folder = part.folder === "default" ? emoticonFolder(character) : part.folder;
        const file = emoticonFile(folder, part.key + ".webp");
        if (!file) continue;
        parts.push({ type: "emoticon", key: part.key, file, folder, url: this.emoticonUrl(folder, file) });
      }
      result.parts = parts;
      result.emoticons = parts.filter(part => part.type === "emoticon");
    } else if (authorType === "agent" && raw.includes("[[CODEPET_EMOTE:")) {
      try {
        const extracted = extractEmoticons(raw, 1, character);
        const decorate = item => ({ ...item, url: this.emoticonUrl(item.folder, item.file) });
        result.text = extracted.text;
        result.parts = extracted.parts.map(part => (part.type === "emoticon" ? decorate(part) : part));
        result.emoticons = extracted.emoticons.map(decorate);
      } catch {}
    }
    if (authorType === "agent" && message.steps?.length) result.steps = message.steps;
    if (message.replyTo && typeof message.replyTo === "object") {
      const { messageId, author: replyAuthor, authorType: replyType, excerpt } = message.replyTo;
      result.replyTo = { messageId, author: replyAuthor, authorType: replyType, excerpt };
    }
    if (Array.isArray(message.attachments) && message.attachments.length) {
      const list = message.attachments.filter(attachment => !attachment.missing)
        .map(attachment => this.publicAttachment(sessionId, attachment));
      if (authorType === "agent") {
        // 에이전트가 답변에 넣은 작업 폴더 이미지는 데스크톱이 이미 검사해 첨부로 보관한 것만 내보냅니다.
        const images = list.filter(item => item.isImage).map(({ id, name }) => ({
          id, name, url: `v1/rooms/${encodeURIComponent(sessionId)}/images/${encodeURIComponent(id)}`,
        }));
        const others = list.filter(item => !item.isImage);
        if (images.length) result.images = images;
        if (others.length) result.attachments = others;
      } else if (list.length) {
        result.attachments = list;
      }
    }
    return result;
  }

  // 대화 기록은 바이트 위치로 넘기므로, 폰이 보낸 메시지 id를 그 위치로 바꿉니다.
  cursorFor(sessionId, messageId) {
    const known = this.cursors.get(sessionId)?.get(messageId);
    if (known !== undefined) return known;
    let before = null;
    for (let page = 0; page < 40; page += 1) {
      const result = this.api.readMessages(sessionId, { before, limit: 100 });
      const index = result.messages.findIndex(message => message.id === messageId);
      if (index >= 0) {
        // 찾은 메시지보다 오래된 메시지만 남기려면 페이지를 다시 그 위치부터 읽어야 합니다.
        const narrowed = this.api.readMessages(sessionId, { before, limit: result.messages.length - index });
        return narrowed.before;
      }
      if (!result.hasMore || result.before === null) return null;
      before = result.before;
    }
    return null;
  }

  messages(sessionId, params) {
    this.requireRoom(sessionId);
    const limit = Math.min(100, Math.max(1, Number.parseInt(params.get("limit") || "50", 10) || 50));
    const beforeId = params.get("before");
    let before = null;
    if (beforeId) {
      before = this.cursorFor(sessionId, beforeId);
      if (before === null) return { messages: [], hasMore: false };
    }
    const page = this.api.readMessages(sessionId, { before, limit });
    const messages = page.messages.map(message => this.publicMessage(sessionId, message));
    if (messages.length && page.before !== null) {
      if (!this.cursors.has(sessionId)) this.cursors.set(sessionId, new Map());
      const map = this.cursors.get(sessionId);
      map.set(messages[0].id, page.before);
      if (map.size > 200) map.delete(map.keys().next().value);
    }
    return { messages, hasMore: Boolean(page.hasMore) };
  }

  async send(req, res, sessionId) {
    this.requireRoom(sessionId);
    const body = await readBody(req);
    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (!text && !(Array.isArray(body.attachmentIds) && body.attachmentIds.length)) throw new HttpError(400, "empty_text", "Write a message first.");
    if (text.length > MAX_TEXT_LENGTH) throw new HttpError(413, "too_large", "The message is too long.");
    const clientId = typeof body.clientId === "string" && body.clientId.length <= 100 ? body.clientId : null;
    const device = this.requireDevice(req);
    const key = clientId && `${device.id}:${sessionId}:${clientId}`;
    this.pruneClientIds();
    if (key && this.clientIds.has(key)) return this.json(res, 200, { message: this.clientIds.get(key).message });
    const attachmentIds = Array.isArray(body.attachmentIds)
      ? body.attachmentIds.filter(id => typeof id === "string" && id.length <= 200).slice(0, 10) : [];
    const replyTo = body.replyTo && typeof body.replyTo === "object" && !Array.isArray(body.replyTo) ? body.replyTo : null;
    const skillIds = Array.isArray(body.skillIds) ? body.skillIds.filter(id => typeof id === "string" && id.length <= 120).slice(0, 10) : [];
    if (isSettingsCommand(text)) {
      if (attachmentIds.length || replyTo || skillIds.length || /[\r\n]/u.test(text)) throw new HttpError(400, "bad_arguments");
      await this.callAsync(() => this.api.prepareRoomSettings?.(sessionId));
      const current = this.requireDevice(req);
      const reply = this.call(() => settingsCommand({
        text, room: this.api.getRoom(sessionId), pcName: this.pcName, device: current,
        context: this.desktopContext(current), now: this.now(),
        apply: patch => this.applySettings(current, sessionId, patch),
      }));
      const message = this.publicMessage(sessionId, { id: randomUUID(), author: "system", text: reply });
      if (key) this.clientIds.set(key, { message, at: this.now() });
      return this.json(res, 200, { message });
    }
    let sent;
    try {
      sent = await this.api.send(sessionId, text, { attachmentIds, replyTo, skillIds }, this.desktopContext(device));
    } catch (error) {
      throw new HttpError(409, "send_failed", error?.message || "The PC could not send the message.");
    }
    const message = this.publicMessage(sessionId, sent?.message || sent || { id: "", text, author: "user", authorType: "user", ts: this.now() });
    if (key) this.clientIds.set(key, { message, at: this.now() });
    return this.json(res, 200, { message });
  }

  pruneClientIds() {
    const cutoff = this.now() - CLIENT_ID_TTL_MS;
    for (const [key, entry] of this.clientIds) if (entry.at < cutoff) this.clientIds.delete(key);
  }

  async respondApproval(req, res, approvalId) {
    const body = await readBody(req);
    if (body.decision !== "approve" && body.decision !== "deny") throw new HttpError(400, "bad_decision", "Choose approve or deny.");
    const pending = this.approvals.get(approvalId);
    if (!pending || !this.api.respondApproval(pending.sessionId, approvalId, body.decision)) {
      throw new HttpError(404, "approval_not_found", "This request was already handled.");
    }
    return this.json(res, 200, { ok: true });
  }

  openStream(res, params, device) {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write(": codepet\n\n");
    const client = { res, deviceId: device.id };
    const since = params.get("since");
    const after = since ? Number.parseInt(since, 10) : null;
    const oldest = this.events[0]?.seq ?? this.seq + 1;
    if (Number.isSafeInteger(after) && after >= oldest - 1 && after <= this.seq) {
      for (const event of this.events) if (event.seq > after) this.write(client, event);
    } else {
      const snapshot = params.get("turnSnapshot") === "1";
      const rooms = this.api.activeAgents?.() || [];
      if (after === null) {
        for (const approval of this.approvals.values()) {
          this.write(client, { type: "approval.requested", data: approval });
        }
      }
      // The event ID must advance only after the client has the complete snapshot.
      if (!snapshot) this.writeLegacyTurnSnapshot(client, rooms, after !== null);
      const type = after !== null ? "resync" : snapshot ? "turns.snapshot" : "ping";
      this.write(client, { seq: this.seq, type, data: snapshot ? { rooms } : {} });
    }
    this.clients.add(client);
    this.onDevicesChanged?.();
    res.once("close", () => {
      if (this.clients.delete(client)) this.onDevicesChanged?.();
    });
  }

  openDeviceRoomStream(res, device) {
    if (!this.deviceRoom) throw new HttpError(404, "not_found");
    const room = this.deviceRoom();
    const authorized = () => room.data.joined && room.data.owner === device.id && room.ownerActive(device.id);
    if (!authorized()) throw new HttpError(403, "room_owner_required");
    if ([...this.clients].filter(c => c.deviceRoom && c.deviceId === device.id).length >= 2) {
      throw new HttpError(429, "too_many_streams");
    }
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store", Connection: "keep-alive", "X-Accel-Buffering": "no",
    });
    // Keep private room data out of the general replay buffer and desktop mirror.
    const client = { res, deviceId: device.id, deviceRoom: true };
    let snapshotRevision;
    const send = () => {
      if (!authorized()) return res.end();
      if (res.writableLength > 1024 * 1024) return res.destroy();
      if (snapshotRevision === room.snapshotRevision) {
        this.write(client, { type: "device-room-drafts", data: {
          instance: room.instance, revision: room.revision, drafts: room.previews(),
        } });
        return;
      }
      snapshotRevision = room.snapshotRevision;
      this.write(client, { type: "device-room", data: room.state(true) });
    };
    const unsubscribe = room.subscribe(send);
    this.clients.add(client);
    res.once("close", () => {
      unsubscribe();
      if (this.clients.delete(client)) this.onDevicesChanged?.();
    });
    this.onDevicesChanged?.();
    send();
  }

  openDesktopStream(res, device) {
    if ([...this.clients].filter(client => client.desktop && client.deviceId === device.id).length >= DESKTOP_MAX_STREAMS_PER_DEVICE) {
      throw new HttpError(429, "too_many_streams");
    }
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    const client = { res, deviceId: device.id, desktop: true };
    this.clients.add(client);
    this.writeDesktop(client, "snapshot", { approvals: [...this.desktopApprovals.values()] });
    this.onDevicesChanged?.();
    res.once("close", () => {
      if (this.clients.delete(client)) this.onDevicesChanged?.();
    });
  }

  writeDesktop(client, channel, payload) {
    // A slow connection reloads the current state instead of buffering indefinitely.
    if (client.res.writableLength > 1024 * 1024) {
      client.res.destroy();
      return;
    }
    client.res.write(`data: ${JSON.stringify({ channel, payload })}\n\n`);
  }

  writeLegacyTurnSnapshot(client, rooms, resync) {
    const writeStatus = (sessionId, agent, state) =>
      this.write(client, { type: "turn.status", data: { sessionId, agent, state } });
    if (resync) {
      // Installed clients without snapshot support can still clear stale badges using done events.
      const activeByRoom = new Map(rooms.map(({ sessionId, agents }) => [sessionId, new Set(agents)]));
      for (const room of this.listRooms()) {
        for (const { id } of room.agents || []) {
          if (!activeByRoom.get(room.id)?.has(id)) writeStatus(room.id, id, "done");
        }
      }
    }
    for (const { sessionId, agents } of rooms) {
      for (const agent of agents) writeStatus(sessionId, agent, "running");
    }
  }

  // ---- events ----

  write(client, event) {
    const id = event.seq == null ? "" : `id: ${event.seq}\n`;
    client.res.write(`${id}event: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`);
  }

  broadcastRaw(type, data) {
    for (const client of this.clients) client.res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  publish(type, data) {
    this.seq += 1;
    const event = { seq: this.seq, type, data };
    this.events.push(event);
    if (this.events.length > EVENT_BUFFER) this.events.shift();
    for (const client of this.clients) if (!client.desktop && !client.deviceRoom) this.write(client, event);
  }

  rememberRooms() {
    try {
      this.rooms = new Map(this.listRooms().map(room => [room.id, JSON.stringify(room)]));
    } catch {
      this.rooms = new Map();
    }
  }

  // chat-ipc가 데스크톱 창으로 보내는 이벤트를 원격 규격 이벤트로 바꿉니다.
  handleChatEvent(channel, payload = {}) {
    if (DESKTOP_EVENT_CHANNELS.has(channel)) {
      let forwarded = payload;
      if (channel === "chat:run-event") {
        const { sessionId, agentId, runId, kind } = payload;
        const fields = DESKTOP_RUN_FIELDS.get(kind);
        forwarded = fields && { sessionId, agentId, runId, kind };
        if (forwarded) for (const field of fields) forwarded[field] = payload[field];
        if (kind === "status" && typeof forwarded.label === "string") forwarded.label = redactSensitiveText(forwarded.label);
      }
      if (channel === "chat:approval-request" && payload.approvalId) {
        const { approvalId, sessionId, agentId, summary, detail, retryScope } = payload;
        forwarded = { approvalId, sessionId, agentId, summary, detail, retryScope };
        this.desktopApprovals.set(approvalId, forwarded);
      }
      if (channel === "chat:approval-resolved") this.desktopApprovals.delete(payload.approvalId);
      for (const client of this.clients) {
        if (client.desktop && forwarded) this.writeDesktop(client, channel, forwarded);
      }
    }
    const sessionId = payload.sessionId;
    switch (channel) {
      case "chat:message": {
        const message = payload.message;
        if (!sessionId || !message) return;
        const data = { message: this.publicMessage(sessionId, message) };
        if (message.authorType === "user" || message.author === "user" || message.phase === "commentary") {
          return this.publish("message.added", data);
        }
        const key = `${sessionId}:${message.author}`;
        const activeStreamId = this.streams.get(key);
        // ChatRoom can clear typing before it appends the reply.
        const streamId = message.runId ? `stream-${message.runId}` : activeStreamId;
        if (streamId) data.streamId = streamId;
        if (activeStreamId && activeStreamId === streamId) this.streams.delete(key);
        return this.publish("message.done", data);
      }
      case "chat:run-event": {
        if (!sessionId || !payload.agentId) return;
        if (payload.kind === "run-start") {
          this.streams.delete(`${sessionId}:${payload.agentId}`);
          return this.publish("turn.status", { sessionId, agent: payload.agentId, state: "running" });
        }
        if (payload.kind === "step" && payload.runId && payload.step?.id) {
          // 단계는 많이 오고 최종 답변에 함께 저장되므로 재연결용 기록(최근 500개)에 넣지 않습니다.
          // 넣으면 긴 작업 하나가 메시지 이벤트를 밀어내 폰이 다시 연결할 때마다 전체를 새로 불러옵니다.
          const event = { type: "run.step", data: { sessionId, agent: payload.agentId, runId: payload.runId, step: payload.step } };
          for (const client of this.clients) if (!client.desktop && !client.deviceRoom) this.write(client, event);
          return;
        }
        if (payload.kind === "tool-call" || payload.kind === "tool-result") {
          const id = String(payload.id || payload.callId || "").slice(0, 120);
          if (!id) return;
          const summary = redactSensitiveText(String(payload.command || payload.tool || "")).replace(/\s+/g, " ").slice(0, 120);
          const state = payload.kind === "tool-call" ? "active" : payload.error || payload.isError || payload.ok === false ? "error" : "done";
          return this.publish("step.updated", {
            sessionId, agent: payload.agentId, step: { id, toolName: String(payload.tool || "tool").slice(0, 60), state, ...(summary ? { summary } : {}) },
          });
        }
        if (payload.kind === "status" && payload.label) {
          return this.publish("turn.status", { sessionId, agent: payload.agentId, state: "running", label: redactSensitiveText(String(payload.label)).slice(0, 200) });
        }
        if (payload.kind !== "delta" || !payload.text) return;
        const key = `${sessionId}:${payload.agentId}`;
        const streamId = payload.runId ? `stream-${payload.runId}` : this.streams.get(key) || `stream-${this.seq + 1}`;
        this.streams.set(key, streamId);
        return this.publish("message.delta", {
          sessionId,
          messageId: streamId,
          author: payload.agentId,
          authorName: this.api.agentName(sessionId, payload.agentId) || payload.agentId,
          text: String(payload.text),
        });
      }
      case "chat:turn-state": {
        if (!sessionId) return;
        const { sessionId: _ignored, ...turns } = payload;
        return this.publish("turns.updated", { sessionId, turns });
      }
      case "chat:usage-mini":
        return this.publish("usage.updated", { providers: Array.isArray(payload) ? payload : [] });
      case "chat:typing":
        if (!sessionId || !payload.agentId) return;
        if (!payload.busy) this.streams.delete(`${sessionId}:${payload.agentId}`);
        return this.publish("turn.status", { sessionId, agent: payload.agentId, state: payload.busy ? "running" : "done" });
      case "chat:approval-request": {
        if (!sessionId || !payload.approvalId) return;
        const approval = {
          approvalId: payload.approvalId,
          sessionId,
          agent: payload.agentId || null,
          agentName: payload.agentId ? this.api.agentName(sessionId, payload.agentId) || payload.agentId : "",
          summary: String(payload.summary || ""),
          detail: String(payload.detail || ""),
        };
        this.approvals.set(payload.approvalId, approval);
        return this.publish("approval.requested", approval);
      }
      case "chat:approval-resolved":
        if (!payload.approvalId) return;
        this.approvals.delete(payload.approvalId);
        return this.publish("approval.resolved", { approvalId: payload.approvalId });
      case "chat:agents": {
        if (!sessionId || !this.api.hasRoom(sessionId)) return;
        const room = this.roomView(this.api.getRoom(sessionId));
        return this.publish("room.updated", { room });
      }
      case "chat:sessions-changed": {
        let rooms;
        try { rooms = this.listRooms(); } catch { return; }
        const next = new Map();
        for (const room of rooms) {
          const serialized = JSON.stringify(room);
          next.set(room.id, serialized);
          if (this.rooms.get(room.id) !== serialized) this.publish("room.updated", { room });
        }
        if ([...this.rooms.keys()].some(id => !next.has(id)) || [...next.keys()].some(id => !this.rooms.has(id))) {
          this.publish("rooms.changed", {});
        }
        this.rooms = next;
        return;
      }
      default:
    }
  }
}

module.exports = { RemoteBridge, HttpError, ANDROID_ASSET_ORIGIN };
