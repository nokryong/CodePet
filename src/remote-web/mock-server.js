const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomBytes, randomUUID } = require("node:crypto");
const { avatarFolders, isNewOnly } = require("../chat-artwork");

const MAX_BODY_BYTES = 64 * 1024;
const MAX_UPLOAD_BODY_BYTES = 8 * 1024 * 1024;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_MESSAGE_CHARS = 16000;
const MAX_EVENT_HISTORY = 500;
const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const PERMISSION_MODES = new Set(["chat", "workspace-read", "workspace-write"]);
const ART_FOLDERS = new Set([...avatarFolders, "default"]);

const MIME_TYPES = Object.freeze({
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
});

function sha256(value) {
  return createHash("sha256").update(String(value)).digest("hex");
}

function generateBase32Code() {
  const bytes = randomBytes(8);
  let out = "";
  for (let i = 0; i < 8; i += 1) {
    out += BASE32_ALPHABET[bytes[i] % BASE32_ALPHABET.length];
  }
  return out;
}

function generateToken() {
  return randomBytes(32).toString("base64url");
}

function defaultAgents() {
  return [
    { id: "claude", name: "클", mention: "클", providerId: "claude", enabled: true, available: true, avatarUrl: "v1/assets/avatars/claude.png" },
    { id: "codex", name: "짚", mention: "짚", providerId: "codex", enabled: true, available: true, avatarUrl: "v1/assets/avatars/gpt.png" },
    { id: "agy", name: "젬", mention: "젬", providerId: "agy", enabled: true, available: true, avatarUrl: "v1/assets/avatars/gemini.png" },
  ];
}

function createMockRemoteServer({
  host = "127.0.0.1",
  port = 0,
  pcName = "Home-PC (Mock)",
  version = "1.8.0",
  staticDir = __dirname,
  sharedDir = path.resolve(__dirname, ".."),
  pingIntervalMs = 25000,
  streamDelayMs = 30,
  pairingCode = null,
} = {}) {
  const pcId = `pc-${randomUUID().slice(0, 8)}`;
  const tokenHashes = new Map(); // sha256(token) -> { deviceId, deviceName, lastSeen }
  const activeCodes = new Map(); // code -> { expiresAt, used }
  const pairFailures = []; // timestamps in ms
  const clientIdIndex = new Map(); // `${roomId}:${clientId}` -> Message
  const sseClients = new Set();
  const eventHistory = []; // [{ id, event, data }]
  let eventSeq = 0;
  let messageSeq = 100;
  let roomSeq = 10;
  let attachmentSeq = 1;
  let approvalSeq = 1;
  const activeTimers = new Map(); // roomId -> Set<Timeout>
  const pendingApprovals = new Map(); // approvalId -> approval
  const attachmentsByRoom = new Map(); // roomId -> Map<attId, { id, name, mime, bytes }>

  const emoticonRoot = path.join(sharedDir, "chat-icon", "emoticons");
  const avatarRoot = path.join(sharedDir, "chat-assets");

  const now = Date.now();
  const projects = [
    { id: "proj-codepet", name: "CodePet", workspace: "C:/work/CodePet" },
    { id: "proj-docs", name: "Docs", workspace: "C:/work/Docs" },
  ];

  const rooms = new Map([
    [
      "s-codepet-main",
      {
        id: "s-codepet-main",
        title: "CodePet 원격 개발",
        projectId: "proj-codepet",
        projectName: "CodePet",
        permissionMode: "workspace-write",
        updatedAt: now - 30_000,
        busy: false,
        unread: 1,
        agents: defaultAgents(),
      },
    ],
    [
      "s-personal-chat",
      {
        id: "s-personal-chat",
        title: "일반 대화",
        projectId: null,
        projectName: null,
        permissionMode: "chat",
        updatedAt: now - 120_000,
        busy: false,
        unread: 0,
        agents: defaultAgents(),
      },
    ],
  ]);

  const memories = new Map([
    [
      "user",
      [
        { id: "mem-user-1", key: "응답 스타일", type: "preference", text: "짧고 명확하게 핵심만 답변한다.", rev: 1, updatedAt: now - 5000 },
      ],
    ],
    [
      "proj-codepet",
      [
        { id: "mem-proj-1", key: "모바일 원격", type: "decision", text: "별도 서버 없이 내장 tsnet으로 집 PC에 직접 연결한다.", rev: 2, updatedAt: now - 10000 },
      ],
    ],
  ]);

  const messagesByRoom = new Map([
    [
      "s-codepet-main",
      [
        {
          id: "m-1",
          sessionId: "s-codepet-main",
          author: "user",
          authorName: "User",
          text: "모바일 화면 테스트 잘 되나 확인해줘!",
          ts: now - 60_000,
          status: "done",
        },
        {
          id: "m-2",
          sessionId: "s-codepet-main",
          author: "agy",
          authorName: "젬",
          text: "모의 서버가 연결됐어요! 메시지에 **승인**을 넣어 보내면 권한 승인 카드도 바로 테스트할 수 있어요.\n\n```js\nconsole.log('CodePet Remote v2');\n```",
          parts: [
            {
              type: "text",
              text: "모의 서버가 연결됐어요! 메시지에 **승인**을 넣어 보내면 권한 승인 카드도 바로 테스트할 수 있어요.\n\n```js\nconsole.log('CodePet Remote v2');\n```",
            },
            {
              type: "emoticon",
              key: "검토완료",
              folder: "gemini",
              file: "검토완료.png",
              url: `v1/assets/emoticons/new/gemini/${encodeURIComponent("검토완료.webp")}`,
            },
          ],
          emoticons: [
            {
              key: "검토완료",
              folder: "gemini",
              file: "검토완료.png",
              url: `v1/assets/emoticons/new/gemini/${encodeURIComponent("검토완료.webp")}`,
            },
          ],
          ts: now - 30_000,
          status: "done",
        },
      ],
    ],
    [
      "s-personal-chat",
      [
        {
          id: "m-3",
          sessionId: "s-personal-chat",
          author: "claude",
          authorName: "클",
          text: "개인 기억도 정상적으로 연결되어 있어요.",
          ts: now - 120_000,
          status: "done",
        },
      ],
    ],
  ]);

  function issuePairingCode(customCode = null) {
    const code = String(customCode || generateBase32Code()).toUpperCase();
    activeCodes.set(code, { expiresAt: Date.now() + 5 * 60_000, used: false });
    return code;
  }

  const initialCode = issuePairingCode(pairingCode);

  function writeSse(res, { id, event, data }) {
    let chunk = "";
    if (id !== null && id !== undefined) chunk += `id: ${id}\n`;
    if (event) chunk += `event: ${event}\n`;
    chunk += `data: ${JSON.stringify(data ?? {})}\n\n`;
    res.write(chunk);
  }

  function broadcast(event, data, { record = true } = {}) {
    let id = null;
    if (record) {
      eventSeq += 1;
      id = String(eventSeq);
      eventHistory.push({ id, event, data });
      if (eventHistory.length > MAX_EVENT_HISTORY) {
        eventHistory.splice(0, eventHistory.length - MAX_EVENT_HISTORY);
      }
    }
    for (const res of sseClients) {
      if (!res.writableEnded) writeSse(res, { id, event, data });
    }
    return id;
  }

  function sendJson(res, statusCode, payload) {
    const body = JSON.stringify(payload);
    res.writeHead(statusCode, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Length": Buffer.byteLength(body),
    });
    res.end(body);
  }

  function readJsonBody(req, limit = MAX_BODY_BYTES) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      req.on("data", (chunk) => {
        total += chunk.length;
        if (total > limit) {
          const err = new Error("Payload too large");
          err.statusCode = 413;
          err.code = "payload_too_large";
          reject(err);
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        if (!raw) {
          resolve({});
          return;
        }
        try {
          resolve(JSON.parse(raw));
        } catch {
          const err = new Error("Invalid JSON body");
          err.statusCode = 400;
          err.code = "invalid_json";
          reject(err);
        }
      });
      req.on("error", reject);
    });
  }

  function authenticate(req) {
    const auth = String(req.headers.authorization || "");
    if (!auth.startsWith("Bearer ")) return null;
    const token = auth.slice(7).trim();
    if (!token) return null;
    const record = tokenHashes.get(sha256(token));
    if (!record) return null;
    record.lastSeen = Date.now();
    return record;
  }

  function clearRoomTimers(roomId) {
    const set = activeTimers.get(roomId);
    if (!set) return;
    for (const timer of set) clearTimeout(timer);
    set.clear();
  }

  function scheduleRoomTimer(roomId, fn, ms) {
    let set = activeTimers.get(roomId);
    if (!set) {
      set = new Set();
      activeTimers.set(roomId, set);
    }
    const timer = setTimeout(() => {
      set.delete(timer);
      fn();
    }, ms);
    set.add(timer);
    return timer;
  }

  function simulateAgentReply(roomId, userText) {
    const room = rooms.get(roomId);
    if (!room) return;
    const list = messagesByRoom.get(roomId) || [];
    const agent = /@클/.test(userText) ? "claude" : /@짚/.test(userText) ? "codex" : "agy";
    const authorName = agent === "claude" ? "클" : agent === "codex" ? "짚" : "젬";
    const folder = agent === "claude" ? "claude" : agent === "codex" ? "gpt" : "gemini";

    room.busy = true;
    room.updatedAt = Date.now();
    broadcast("room.updated", { room: { ...room } });
    broadcast("turn.status", { sessionId: roomId, agent, state: "thinking" });

    const stepId = `step-${messageSeq + 1}`;
    broadcast("step.updated", {
      sessionId: roomId,
      agent,
      step: { id: stepId, toolName: "read_file", state: "active", summary: "src/remote-web/app.js" },
    });

    if (/승인|approve/i.test(userText)) {
      const approvalId = `appr-${approvalSeq++}`;
      const approval = {
        approvalId,
        sessionId: roomId,
        agent,
        agentName: authorName,
        summary: "테스트 명령 실행 권한 요청",
        detail: "npm test",
      };
      pendingApprovals.set(approvalId, approval);
      scheduleRoomTimer(roomId, () => {
        broadcast("approval.requested", approval);
      }, streamDelayMs);
    }

    const msgId = `m-${++messageSeq}`;
    const chunks = [
      `${authorName} 모의 응답: `,
      `"${(userText || "이미지").slice(0, 60)}" `,
      "확인했어요!",
    ];

    scheduleRoomTimer(roomId, () => {
      broadcast("step.updated", {
        sessionId: roomId,
        agent,
        step: { id: stepId, toolName: "read_file", state: "done", summary: "src/remote-web/app.js" },
      });
      broadcast("turn.status", { sessionId: roomId, agent, state: "running" });
      const initial = {
        id: msgId,
        sessionId: roomId,
        author: agent,
        authorName,
        text: "",
        ts: Date.now(),
        status: "streaming",
      };
      list.push(initial);
      messagesByRoom.set(roomId, list);
      broadcast("message.added", { message: { ...initial } });

      chunks.forEach((chunk, index) => {
        scheduleRoomTimer(roomId, () => {
          initial.text += chunk;
          broadcast("message.delta", { sessionId: roomId, messageId: msgId, text: chunk });
          if (index === chunks.length - 1) {
            initial.status = "done";
            initial.emoticons = [
              {
                key: "검토완료",
                folder,
                file: "검토완료.png",
                url: `v1/assets/emoticons/new/${folder}/${encodeURIComponent("검토완료.webp")}`,
              },
            ];
            room.busy = false;
            room.updatedAt = Date.now();
            broadcast("message.done", { message: { ...initial } });
            broadcast("turn.status", { sessionId: roomId, agent, state: "done" });
            broadcast("room.updated", { room: { ...room } });
          }
        }, streamDelayMs * (index + 1));
      });
    }, streamDelayMs);
  }

  function serveAsset(res, parts) {
    let file = null;
    if (parts[0] === "emoticons" && parts.length === 4 && ["new", "classic"].includes(parts[1]) && ART_FOLDERS.has(parts[2])) {
      const name = parts[3];
      if (/^[^\\/:*?"<>|\x00-\x1f]{1,100}\.(png|webp)$/u.test(name) && !name.includes("..")) {
        if (isNewOnly(parts[2])) file = path.join(emoticonRoot, "new", parts[2], name.replace(/\.png$/, ".webp"));
        else file = parts[1] === "new" ? path.join(emoticonRoot, "new", parts[2], name) : path.join(emoticonRoot, parts[2], name);
      }
    } else if (parts[0] === "avatars" && parts.length === 2 && avatarFolders.some(folder => parts[1] === folder + ".png")) {
      file = path.join(avatarRoot, parts[1]);
    }
    let real = null;
    try { real = file && fs.realpathSync(file); } catch {}
    const roots = [emoticonRoot, avatarRoot].filter((d) => fs.existsSync(d)).map((d) => fs.realpathSync(d));
    if (!real || !roots.some((r) => real.startsWith(r + path.sep)) || !fs.statSync(real).isFile()) {
      sendJson(res, 404, { error: "not_found", message: "Asset not found" });
      return;
    }
    const body = fs.readFileSync(real);
    res.writeHead(200, {
      "Content-Type": real.endsWith(".webp") ? "image/webp" : "image/png",
      "Content-Length": body.length,
      "Cache-Control": "public, max-age=604800",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(body);
  }

  function serveStatic(req, res, pathname) {
    let targetFile = null;
    if (pathname === "/" || pathname === "/index.html") {
      targetFile = path.join(staticDir, "index.html");
    } else if (pathname === "/ui-messages.js" || pathname === "/ui-i18n.js") {
      targetFile = path.join(sharedDir, pathname.slice(1));
    } else if (/^\/avatar-(claude|gpt|gemini)\.webp$/.test(pathname)) {
      const folder = pathname.match(/^\/avatar-(claude|gpt|gemini)\.webp$/)[1];
      targetFile = path.join(emoticonRoot, "new", folder, "검토완료.webp");
    } else if (/^\/emote-(claude|gpt|gemini)-(reviewed|onit|files|funny|fixed|shrug|master)\.webp$/.test(pathname)) {
      const match = pathname.match(/^\/emote-(claude|gpt|gemini)-(reviewed|onit|files|funny|fixed|shrug|master)\.webp$/);
      const keyMap = {
        reviewed: "검토완료",
        onit: "내가볼게",
        files: "파일줘봐",
        funny: "이건웃기네",
        fixed: "수정완료",
        shrug: "몰루",
        master: "주인님",
      };
      targetFile = path.join(emoticonRoot, "new", match[1], `${keyMap[match[2]]}.webp`);
    } else {
      const candidate = path.resolve(staticDir, `.${pathname}`);
      if (candidate.startsWith(path.resolve(staticDir) + path.sep)) {
        targetFile = candidate;
      }
    }
    if (!targetFile || !fs.existsSync(targetFile) || !fs.statSync(targetFile).isFile()) {
      sendJson(res, 404, { error: "not_found", message: "Not found" });
      return;
    }
    const ext = path.extname(targetFile).toLowerCase();
    const content = fs.readFileSync(targetFile);
    res.writeHead(200, {
      "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
      "Cache-Control": "no-store",
      "Content-Length": content.length,
    });
    res.end(content);
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://${host}`);
    const pathname = url.pathname;

    try {
      if (req.method === "GET" && !pathname.startsWith("/v1/")) {
        serveStatic(req, res, pathname);
        return;
      }

      if (req.method === "GET" && pathname.startsWith("/v1/assets/")) {
        const assetParts = pathname.slice("/v1/assets/".length).split("/").filter(Boolean).map(decodeURIComponent);
        serveAsset(res, assetParts);
        return;
      }

      if (req.method === "GET" && pathname === "/v1/health") {
        sendJson(res, 200, { ok: true, pcId, pcName, version });
        return;
      }

      if (req.method === "POST" && pathname === "/v1/pair") {
        const cutoff = Date.now() - 60_000;
        while (pairFailures.length && pairFailures[0] < cutoff) pairFailures.shift();
        if (pairFailures.length >= 5) {
          sendJson(res, 429, { error: "rate_limited", message: "Too many failed pairing attempts" });
          return;
        }
        const body = await readJsonBody(req);
        const code = String(body.code || "").replace(/[\s-]+/g, "").toUpperCase();
        const entry = activeCodes.get(code);
        if (!entry || entry.used || entry.expiresAt < Date.now()) {
          pairFailures.push(Date.now());
          sendJson(res, 400, { error: "invalid_code", message: "Invalid or expired pairing code" });
          return;
        }
        entry.used = true;
        const deviceId = `dev-${randomUUID().slice(0, 8)}`;
        const deviceName = String(body.deviceName || "CodePet Mobile").slice(0, 80);
        const token = generateToken();
        tokenHashes.set(sha256(token), { deviceId, deviceName, lastSeen: Date.now() });
        sendJson(res, 200, { deviceId, token, pcId, pcName });
        return;
      }

      const auth = authenticate(req);
      if (!auth) {
        sendJson(res, 401, { error: "unauthorized", message: "Unauthorized" });
        return;
      }

      if (req.method === "GET" && pathname === "/v1/projects") {
        sendJson(res, 200, { projects });
        return;
      }

      if (req.method === "GET" && pathname === "/v1/usage") {
        sendJson(res, 200, {
          providers: [
            { id: "claude", label: "Claude", remaining: 74, stale: false },
            { id: "codex", label: "Codex", remaining: 62, stale: false },
          ],
        });
        return;
      }

      if (req.method === "GET" && pathname === "/v1/search") {
        const q = String(url.searchParams.get("q") || "").trim().toLowerCase();
        if (!q) {
          sendJson(res, 400, { error: "empty_query", message: "Search query required" });
          return;
        }
        const results = [];
        for (const [roomId, list] of messagesByRoom.entries()) {
          const room = rooms.get(roomId);
          for (const msg of list) {
            if (String(msg.text || "").toLowerCase().includes(q)) {
              results.push({
                sessionId: roomId,
                title: room?.title || "",
                projectName: room?.projectName || null,
                messageId: msg.id,
                snippet: String(msg.text || "").slice(0, 120),
                ts: msg.ts,
              });
            }
          }
        }
        sendJson(res, 200, { results });
        return;
      }

      if (req.method === "GET" && pathname === "/v1/rooms") {
        sendJson(res, 200, { rooms: [...rooms.values()] });
        return;
      }

      if (req.method === "POST" && pathname === "/v1/rooms") {
        const body = await readJsonBody(req);
        const projectId = typeof body.projectId === "string" && body.projectId ? body.projectId : null;
        const project = projectId ? projects.find((p) => p.id === projectId) : null;
        if (projectId && !project) {
          sendJson(res, 409, { error: "rejected", message: "Project not found" });
          return;
        }
        const room = {
          id: `s-mock-${++roomSeq}`,
          title: typeof body.title === "string" && body.title.trim() ? body.title.trim().slice(0, 80) : "새 스레드",
          projectId,
          projectName: project?.name || null,
          permissionMode: project ? "workspace-read" : "chat",
          updatedAt: Date.now(),
          busy: false,
          unread: 0,
          agents: defaultAgents(),
        };
        rooms.set(room.id, room);
        messagesByRoom.set(room.id, []);
        broadcast("room.updated", { room: { ...room } });
        broadcast("rooms.changed", {});
        sendJson(res, 200, { room });
        return;
      }

      const roomSingleMatch = pathname.match(/^\/v1\/rooms\/([^/]+)$/);
      if (roomSingleMatch && req.method === "GET") {
        const roomId = decodeURIComponent(roomSingleMatch[1]);
        const room = rooms.get(roomId);
        if (!room) {
          sendJson(res, 404, { error: "room_not_found", message: "Room not found" });
          return;
        }
        sendJson(res, 200, {
          room: {
            ...room,
            providers: [
              { id: "claude", modelOptions: ["claude-sonnet-4-6", "claude-opus-4-6"], efforts: ["low", "medium", "high"], allowCustomModel: false },
              { id: "codex", modelOptions: ["gpt-5.4", "gpt-5.4-mini"], efforts: ["low", "medium", "high"], allowCustomModel: false },
              { id: "agy", modelOptions: ["gemini-2.5-pro"], efforts: ["low", "medium", "high"], allowCustomModel: false },
            ],
          },
        });
        return;
      }

      if (roomSingleMatch && req.method === "PATCH") {
        const roomId = decodeURIComponent(roomSingleMatch[1]);
        const room = rooms.get(roomId);
        if (!room) {
          sendJson(res, 404, { error: "room_not_found", message: "Room not found" });
          return;
        }
        const body = await readJsonBody(req);
        if (typeof body.title === "string" && body.title.trim()) {
          room.title = body.title.trim().slice(0, 80);
        }
        if (body.permissionMode !== undefined) {
          if (!PERMISSION_MODES.has(body.permissionMode)) {
            sendJson(res, 400, { error: "bad_permission", message: "Unknown permission mode" });
            return;
          }
          room.permissionMode = body.permissionMode;
        }
        if (typeof body.agentId === "string") {
          const target = room.agents.find((a) => a.id === body.agentId);
          if (target) {
            if (typeof body.enabled === "boolean") target.enabled = body.enabled;
            if (typeof body.model === "string") target.model = body.model;
            if (typeof body.effort === "string") target.effort = body.effort;
          }
        }
        room.updatedAt = Date.now();
        broadcast("room.updated", { room: { ...room } });
        sendJson(res, 200, { room });
        return;
      }

      const skillsMatch = pathname.match(/^\/v1\/rooms\/([^/]+)\/skills$/);
      if (skillsMatch && req.method === "GET") {
        sendJson(res, 200, { skills: [{ id: "skill-release", name: "release", description: "배포 절차 실행" }] });
        return;
      }

      const turnsMatch = pathname.match(/^\/v1\/rooms\/([^/]+)\/turns$/);
      if (turnsMatch && req.method === "GET") {
        sendJson(res, 200, {
          turns: {
            current: "claude",
            currentAgents: ["claude"],
            queue: [{ turnId: "t-1", agentId: "codex" }],
            deferred: [],
            queuedUserMessages: [{ messageId: "m-1", agentIds: ["codex"] }],
          },
        });
        return;
      }

      const cancelTurnMatch = pathname.match(/^\/v1\/rooms\/([^/]+)\/turns\/([^/]+)\/cancel$/);
      if (cancelTurnMatch && req.method === "POST") {
        sendJson(res, 200, { ok: true });
        return;
      }

      const interjectMatch = pathname.match(/^\/v1\/rooms\/([^/]+)\/interject$/);
      if (interjectMatch && req.method === "POST") {
        sendJson(res, 200, { result: true });
        return;
      }

      const discussMatch = pathname.match(/^\/v1\/rooms\/([^/]+)\/discussion$/);
      if (discussMatch && req.method === "POST") {
        sendJson(res, 200, { ok: true });
        return;
      }

      const tracesListMatch = pathname.match(/^\/v1\/rooms\/([^/]+)\/traces$/);
      if (tracesListMatch && req.method === "GET") {
        sendJson(res, 200, {
          traces: [{ id: "11111111-2222-4333-8444-555555555555", agentId: "agy", status: "completed", ts: Date.now(), count: 2 }],
        });
        return;
      }

      const traceReadMatch = pathname.match(/^\/v1\/rooms\/([^/]+)\/traces\/([^/]+)$/);
      if (traceReadMatch && req.method === "GET") {
        sendJson(res, 200, {
          id: decodeURIComponent(traceReadMatch[2]),
          offset: 0,
          events: [{ kind: "tool-call", tool: "shell", command: "npm test", state: "completed" }],
        });
        return;
      }

      const attUploadMatch = pathname.match(/^\/v1\/rooms\/([^/]+)\/attachments$/);
      if (attUploadMatch && req.method === "POST") {
        const roomId = decodeURIComponent(attUploadMatch[1]);
        if (!rooms.has(roomId)) {
          sendJson(res, 404, { error: "room_not_found", message: "Room not found" });
          return;
        }
        const body = await readJsonBody(req, MAX_UPLOAD_BODY_BYTES);
        const mime = String(body.mime || "").toLowerCase();
        if (!IMAGE_TYPES.has(mime)) {
          sendJson(res, 415, { error: "unsupported_type", message: "Unsupported image type" });
          return;
        }
        const bytes = Buffer.from(String(body.dataBase64 || ""), "base64");
        if (!bytes.length) {
          sendJson(res, 400, { error: "bad_image", message: "Empty image" });
          return;
        }
        if (bytes.length > MAX_IMAGE_BYTES) {
          sendJson(res, 413, { error: "too_large", message: "Image exceeds 5 MB" });
          return;
        }
        const id = `att-${attachmentSeq++}`;
        const name = String(body.name || "image.png").slice(0, 100);
        if (!attachmentsByRoom.has(roomId)) attachmentsByRoom.set(roomId, new Map());
        attachmentsByRoom.get(roomId).set(id, { id, name, mime, bytes });
        sendJson(res, 200, {
          attachment: {
            id,
            name,
            mime,
            isImage: true,
            url: `v1/rooms/${encodeURIComponent(roomId)}/attachments/${encodeURIComponent(id)}`,
          },
        });
        return;
      }

      const attGetMatch = pathname.match(/^\/v1\/rooms\/([^/]+)\/attachments\/([^/]+)$/);
      if (attGetMatch && req.method === "GET") {
        const roomId = decodeURIComponent(attGetMatch[1]);
        const attId = decodeURIComponent(attGetMatch[2]);
        const record = attachmentsByRoom.get(roomId)?.get(attId);
        if (!record) {
          sendJson(res, 404, { error: "not_found", message: "Attachment not found" });
          return;
        }
        res.writeHead(200, {
          "Content-Type": record.mime,
          "Content-Length": record.bytes.length,
          "Cache-Control": "private, max-age=86400",
          "X-Content-Type-Options": "nosniff",
        });
        res.end(record.bytes);
        return;
      }

      if (req.method === "GET" && pathname === "/v1/memories") {
        const scope = url.searchParams.get("scope") === "project" ? "project" : "user";
        const projectId = url.searchParams.get("projectId");
        const query = String(url.searchParams.get("query") || "").trim().toLowerCase();
        const key = scope === "user" ? "user" : projectId;
        const list = memories.get(key) || [];
        const filtered = query
          ? list.filter((item) => item.text.toLowerCase().includes(query) || String(item.key || "").toLowerCase().includes(query))
          : list;
        sendJson(res, 200, { memories: filtered, readOnly: false });
        return;
      }

      const memDeleteMatch = pathname.match(/^\/v1\/memories\/([^/]+)$/);
      if (memDeleteMatch && req.method === "DELETE") {
        const id = decodeURIComponent(memDeleteMatch[1]);
        const scope = url.searchParams.get("scope") === "project" ? "project" : "user";
        const projectId = url.searchParams.get("projectId");
        const revParam = url.searchParams.has("rev") ? Number.parseInt(url.searchParams.get("rev"), 10) : null;
        const key = scope === "user" ? "user" : projectId;
        const list = memories.get(key) || [];
        const idx = list.findIndex((item) => item.id === id);
        if (idx === -1 || (Number.isInteger(revParam) && list[idx].rev !== revParam)) {
          sendJson(res, 409, { error: "rejected", message: "Memory conflict or not found" });
          return;
        }
        list.splice(idx, 1);
        memories.set(key, list);
        sendJson(res, 200, { ok: true });
        return;
      }

      const roomMessagesMatch = pathname.match(/^\/v1\/rooms\/([^/]+)\/messages$/);
      if (roomMessagesMatch && req.method === "GET") {
        const roomId = decodeURIComponent(roomMessagesMatch[1]);
        if (!rooms.has(roomId)) {
          sendJson(res, 404, { error: "room_not_found", message: "Room not found" });
          return;
        }
        const all = messagesByRoom.get(roomId) || [];
        const before = url.searchParams.get("before");
        const limit = Math.max(1, Math.min(200, Number(url.searchParams.get("limit")) || 50));
        let end = all.length;
        if (before) {
          const idx = all.findIndex((msg) => msg.id === before);
          if (idx !== -1) end = idx;
        }
        const start = Math.max(0, end - limit);
        sendJson(res, 200, { messages: all.slice(start, end), hasMore: start > 0 });
        return;
      }

      if (roomMessagesMatch && req.method === "POST") {
        const roomId = decodeURIComponent(roomMessagesMatch[1]);
        const room = rooms.get(roomId);
        if (!room) {
          sendJson(res, 404, { error: "room_not_found", message: "Room not found" });
          return;
        }
        const body = await readJsonBody(req);
        const text = String(body.text || "");
        const attachmentIds = Array.isArray(body.attachmentIds) ? body.attachmentIds : [];
        if (!text.trim() && attachmentIds.length === 0) {
          sendJson(res, 400, { error: "empty_message", message: "Message text is required" });
          return;
        }
        if (text.length > MAX_MESSAGE_CHARS) {
          sendJson(res, 400, { error: "message_too_long", message: "Message exceeds 16,000 characters" });
          return;
        }
        const clientId = typeof body.clientId === "string" && body.clientId.trim() ? body.clientId.trim() : null;
        const idempKey = clientId ? `${roomId}:${clientId}` : null;
        if (idempKey && clientIdIndex.has(idempKey)) {
          sendJson(res, 200, { message: clientIdIndex.get(idempKey) });
          return;
        }
        const roomAtts = attachmentsByRoom.get(roomId);
        const attached = attachmentIds
          .map((id) => roomAtts?.get(id))
          .filter(Boolean)
          .map((item) => ({
            id: item.id,
            name: item.name,
            mime: item.mime,
            isImage: true,
            url: `v1/rooms/${encodeURIComponent(roomId)}/attachments/${encodeURIComponent(item.id)}`,
          }));

        const message = {
          id: `m-${++messageSeq}`,
          sessionId: roomId,
          author: "user",
          authorName: "User",
          text,
          ts: Date.now(),
          status: "done",
          ...(attached.length > 0 ? { attachments: attached } : {}),
          ...(body.replyTo && typeof body.replyTo === "object" ? { replyTo: body.replyTo } : {}),
        };
        const list = messagesByRoom.get(roomId) || [];
        list.push(message);
        messagesByRoom.set(roomId, list);
        if (idempKey) clientIdIndex.set(idempKey, message);
        room.updatedAt = message.ts;
        broadcast("message.added", { message });
        broadcast("room.updated", { room: { ...room } });
        simulateAgentReply(roomId, text);
        sendJson(res, 200, { message });
        return;
      }

      const cancelMatch = pathname.match(/^\/v1\/rooms\/([^/]+)\/cancel$/);
      if (cancelMatch && req.method === "POST") {
        const roomId = decodeURIComponent(cancelMatch[1]);
        const room = rooms.get(roomId);
        if (!room) {
          sendJson(res, 404, { error: "room_not_found", message: "Room not found" });
          return;
        }
        clearRoomTimers(roomId);
        room.busy = false;
        room.updatedAt = Date.now();
        broadcast("turn.status", { sessionId: roomId, agent: "agy", state: "done" });
        broadcast("room.updated", { room: { ...room } });
        sendJson(res, 200, { ok: true });
        return;
      }

      const approvalMatch = pathname.match(/^\/v1\/approvals\/([^/]+)$/);
      if (approvalMatch && req.method === "POST") {
        const approvalId = decodeURIComponent(approvalMatch[1]);
        const body = await readJsonBody(req);
        if (body.decision !== "approve" && body.decision !== "deny") {
          sendJson(res, 400, { error: "invalid_decision", message: "Decision must be approve or deny" });
          return;
        }
        if (!pendingApprovals.has(approvalId)) {
          sendJson(res, 404, { error: "approval_not_found", message: "Approval not found" });
          return;
        }
        pendingApprovals.delete(approvalId);
        broadcast("approval.resolved", { approvalId, decision: body.decision });
        sendJson(res, 200, { ok: true });
        return;
      }

      if (req.method === "GET" && pathname === "/v1/events") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        });
        res.flushHeaders?.();
        sseClients.add(res);

        const since = url.searchParams.get("since");
        if (since !== null && since !== "") {
          const sinceNum = Number(since);
          const oldestSeq = eventHistory.length ? Number(eventHistory[0].id) : eventSeq + 1;
          if (!Number.isFinite(sinceNum) || sinceNum < oldestSeq - 1) {
            writeSse(res, { id: String(eventSeq), event: "resync", data: {} });
          } else {
            for (const entry of eventHistory) {
              if (Number(entry.id) > sinceNum) writeSse(res, entry);
            }
          }
        }
        for (const approval of pendingApprovals.values()) {
          writeSse(res, { id: null, event: "approval.requested", data: approval });
        }

        req.on("close", () => sseClients.delete(res));
        return;
      }

      sendJson(res, 404, { error: "not_found", message: "Endpoint not found" });
    } catch (error) {
      sendJson(res, error?.statusCode || 500, {
        error: error?.code || "internal_error",
        message: error?.message || "Internal server error",
      });
    }
  });

  const pingTimer = setInterval(() => {
    broadcast("ping", {}, { record: false });
  }, pingIntervalMs);
  pingTimer.unref?.();

  return {
    server,
    issuePairingCode,
    getInitialCode: () => initialCode,
    broadcast,
    revokeAllTokens: () => tokenHashes.clear(),
    start: () =>
      new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => {
          const addr = server.address();
          resolve({ host: addr.address, port: addr.port, url: `http://${addr.address}:${addr.port}`, code: initialCode, pcId });
        });
      }),
    close: () =>
      new Promise((resolve) => {
        clearInterval(pingTimer);
        for (const roomId of activeTimers.keys()) clearRoomTimers(roomId);
        for (const res of sseClients) res.end();
        sseClients.clear();
        server.close(() => resolve());
      }),
  };
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 7420;
  const mock = createMockRemoteServer({ port });
  mock.start().then((info) => {
    const qrPayload = JSON.stringify({ v: 1, host: info.host, port: info.port, code: info.code, fp: info.pcId });
    console.log(`CodePet Remote Mock Server listening at ${info.url}`);
    console.log(`One-time pairing code: ${info.code}`);
    console.log(`QR payload: ${qrPayload}`);
  });
}

module.exports = { createMockRemoteServer, generateBase32Code };
