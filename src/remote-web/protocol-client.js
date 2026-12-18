(function attachRemoteProtocolClient(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.codepetRemoteClient = api;
})(globalThis, () => {
  const MAX_MESSAGE_CHARS = 16000;
  const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
  const PAIRING_CODE = /^[A-Z2-9]{8}$/;
  const ALLOWED_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
  const ART_FOLDERS = new Set(["gpt", "claude", "gemini", "deepseek", "exaone", "nokryong", "pepper", "songyi"]);
  // The Android bundle and the two local web servers must resolve the same URLs.
  const BUNDLED_EMOTES = Object.freeze(["claude", "gpt", "gemini"].flatMap(folder =>
    Object.entries({
      "검토완료": "reviewed", "내가볼게": "onit", "파일줘봐": "files", "이건웃기네": "funny",
      "수정완료": "fixed", "몰루": "shrug", "주인님": "master",
    }).map(([key, slug]) => Object.freeze({ folder, key, file: `emote-${folder}-${slug}.webp` }))
  ));
  const MAX_BLOB_CACHE = 160;

  function randomId() {
    if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
    return `cid-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function normalizeBaseUrl(value) {
    const raw = String(value || "").trim().replace(/\/+$/u, "");
    if (!raw) return "";
    if (!/^(?:https?:\/\/|codepet-remote:\/\/desktop\/pc\/)/i.test(raw)) return `http://${raw}`;
    return raw;
  }

  function parsePairingQr(raw) {
    const text = String(raw || "").trim();
    if (!text) return { ok: false, error: "empty" };

    const plainCode = text.replace(/[\s-]+/g, "").toUpperCase();
    if (PAIRING_CODE.test(plainCode)) {
      return { ok: true, v: 1, host: null, port: 7420, code: plainCode, fp: null };
    }

    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { ok: false, error: "invalid_format" };
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, error: "invalid_format" };
    }
    if (parsed.v !== 1) return { ok: false, error: "unsupported_version" };
    const code = String(parsed.code || "").replace(/[\s-]+/g, "").toUpperCase();
    if (!PAIRING_CODE.test(code)) return { ok: false, error: "invalid_code" };
    const host = typeof parsed.host === "string" && parsed.host.trim() ? parsed.host.trim() : null;
    const port = Number.isInteger(parsed.port) && parsed.port > 0 && parsed.port <= 65535 ? parsed.port : 7420;
    const fp = typeof parsed.fp === "string" && parsed.fp.trim() ? parsed.fp.trim() : null;
    return { ok: true, v: 1, host, port, code, fp };
  }

  function parseTailnetAddress(value) {
    try {
      const url = new URL(normalizeBaseUrl(value));
      if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null;
      if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2}ts\.net$/.test(url.hostname)) return null;
      if (url.port && url.port !== "7420") return null;
      return { host: url.hostname, port: 7420 };
    } catch {
      return null;
    }
  }

  function emoticonAssetPath({ folder, file, url = "" } = {}) {
    if (typeof url === "string") {
      const cleaned = url.trim().replace(/^\/+/u, "");
      if (cleaned.startsWith("v1/assets/") && !cleaned.includes("..")) {
        return cleaned;
      }
    }
    if (!ART_FOLDERS.has(folder) || typeof file !== "string" || !file || file.includes("..")) {
      return null;
    }
    if (!/^[^\\/:*?"<>|\x00-\x1f]{1,100}\.(png|webp)$/u.test(file)) {
      return null;
    }
    const key = file.replace(/\.(png|webp)$/iu, "");
    return `v1/assets/emoticons/new/${folder}/${encodeURIComponent(`${key}.webp`)}`;
  }

  function parseSseBuffer(buffer, onEvent) {
    const normalized = buffer.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const blocks = normalized.split("\n\n");
    const remainder = blocks.pop() || "";

    for (const block of blocks) {
      if (!block.trim()) continue;
      let id = null;
      let event = "message";
      const dataLines = [];
      for (const line of block.split("\n")) {
        if (!line || line.startsWith(":")) continue;
        const colon = line.indexOf(":");
        const field = colon === -1 ? line : line.slice(0, colon);
        let value = colon === -1 ? "" : line.slice(colon + 1);
        if (value.startsWith(" ")) value = value.slice(1);
        if (field === "id") id = value;
        else if (field === "event") event = value || "message";
        else if (field === "data") dataLines.push(value);
      }
      if (!dataLines.length && event === "message" && id === null) continue;
      const rawData = dataLines.join("\n");
      let data = rawData;
      if (rawData) {
        try {
          data = JSON.parse(rawData);
        } catch {}
      } else {
        data = {};
      }
      onEvent({ id, event, data });
    }
    return remainder;
  }

  function createRemoteClient({
    baseUrl = "",
    token = "",
    fetchImpl = globalThis.fetch?.bind(globalThis),
    onUnauthorized = () => {},
  } = {}) {
    let currentBaseUrl = normalizeBaseUrl(baseUrl);
    let currentToken = String(token || "").trim();
    const blobUrlCache = new Map(); // cacheKey -> Promise<string>
    const createdBlobUrls = new Set();

    function resolveUrl(pathname) {
      const clean = String(pathname || "").replace(/^\/+/u, "");
      return `${currentBaseUrl}/${clean}`;
    }

    function revokeBlobUrls() {
      for (const objectUrl of createdBlobUrls) {
        try {
          if (typeof globalThis.URL?.revokeObjectURL === "function") {
            globalThis.URL.revokeObjectURL(objectUrl);
          }
        } catch {}
      }
      createdBlobUrls.clear();
      blobUrlCache.clear();
    }

    function pruneBlobCache() {
      while (blobUrlCache.size > MAX_BLOB_CACHE) {
        const oldestKey = blobUrlCache.keys().next().value;
        const oldestPromise = blobUrlCache.get(oldestKey);
        blobUrlCache.delete(oldestKey);
        Promise.resolve(oldestPromise).then((url) => {
          if (url && createdBlobUrls.has(url)) {
            createdBlobUrls.delete(url);
            try { globalThis.URL?.revokeObjectURL?.(url); } catch {}
          }
        }).catch(() => {});
      }
    }

    async function requestJson(pathname, { method = "GET", body, auth = true, signal } = {}) {
      if (!currentBaseUrl) {
        const error = new Error("missing_base_url");
        error.code = "missing_base_url";
        throw error;
      }
      const headers = { Accept: "application/json" };
      if (auth && currentToken) headers.Authorization = `Bearer ${currentToken}`;
      let payload;
      if (body !== undefined) {
        headers["Content-Type"] = "application/json";
        payload = JSON.stringify(body);
      }
      const response = await fetchImpl(resolveUrl(pathname), {
        method,
        headers,
        body: payload,
        signal,
      });
      let data = null;
      try {
        data = await response.json();
      } catch {
        data = null;
      }
      if (response.status === 401 && auth) {
        onUnauthorized(data);
      }
      if (!response.ok) {
        const error = new Error(data?.message || data?.error || `HTTP ${response.status}`);
        error.status = response.status;
        error.code = data?.error || `http_${response.status}`;
        error.payload = data;
        throw error;
      }
      return data;
    }

    function fetchBlobUrl(relativeUrl, { auth = true, signal } = {}) {
      if (!currentBaseUrl) return Promise.reject(new Error("missing_base_url"));
      const raw = String(relativeUrl || "").trim();
      if (!raw || /^(https?:|data:|javascript:|\/\/)/iu.test(raw) || raw.includes("..")) {
        return Promise.reject(new Error("invalid_asset_url"));
      }
      const cleanRel = raw.replace(/^\/+/u, "");
      const cacheKey = `${currentBaseUrl}|${auth ? "auth" : "pub"}|${cleanRel}`;
      if (blobUrlCache.has(cacheKey)) {
        return blobUrlCache.get(cacheKey);
      }

      const promise = (async () => {
        const headers = {};
        if (auth && currentToken) headers.Authorization = `Bearer ${currentToken}`;
        const response = await fetchImpl(resolveUrl(cleanRel), {
          method: "GET",
          headers,
          signal,
        });
        if (response.status === 401 && auth) {
          onUnauthorized({ error: "unauthorized" });
        }
        if (!response.ok) {
          const error = new Error(`HTTP ${response.status}`);
          error.status = response.status;
          throw error;
        }
        const blob = await response.blob();
        if (typeof globalThis.URL?.createObjectURL === "function") {
          const objectUrl = globalThis.URL.createObjectURL(blob);
          createdBlobUrls.add(objectUrl);
          return objectUrl;
        }
        const buffer = Buffer.from(await blob.arrayBuffer());
        const mime = response.headers.get("content-type") || blob.type || "application/octet-stream";
        return `data:${mime};base64,${buffer.toString("base64")}`;
      })().catch((error) => {
        blobUrlCache.delete(cacheKey);
        throw error;
      });

      blobUrlCache.set(cacheKey, promise);
      pruneBlobCache();
      return promise;
    }

    function connectEvents({
      deviceRoom = false,
      since = null,
      onEvent = () => {},
      onResync = () => {},
      onStateChange = () => {},
      initialDelayMs = 800,
      maxDelayMs = 15000,
    } = {}) {
      let closed = false;
      let lastId = since === null || since === undefined || since === "" ? null : String(since);
      let attempt = 0;
      let activeController = null;
      let reconnectTimer = null;

      function clearReconnect() {
        if (reconnectTimer !== null) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
      }

      function scheduleReconnect() {
        if (closed) return;
        clearReconnect();
        onStateChange("reconnecting");
        const delay = Math.min(maxDelayMs, initialDelayMs * Math.pow(2, Math.min(attempt, 5)));
        attempt += 1;
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          void openStream();
        }, delay);
      }

      async function openStream() {
        if (closed || !currentBaseUrl || !currentToken) return;
        activeController?.abort();
        const controller = new AbortController();
        activeController = controller;
        onStateChange(attempt === 0 ? "connecting" : "reconnecting");
        const query = new URLSearchParams({ turnSnapshot: "1" });
        if (lastId !== null) query.set("since", lastId);

        try {
          const response = await fetchImpl(resolveUrl(deviceRoom ? "/v1/device-room/events" : `/v1/events?${query}`), {
            method: "GET",
            headers: {
              Accept: "text/event-stream",
              Authorization: `Bearer ${currentToken}`,
            },
            signal: controller.signal,
          });
          if (closed) return;
          if (response.status === 401) {
            onStateChange("disconnected");
            onUnauthorized({ error: "unauthorized" });
            return;
          }
          if (!response.ok || !response.body) {
            scheduleReconnect();
            return;
          }

          attempt = 0;
          onStateChange("connected");
          const reader = response.body.getReader();
          const decoder = new TextDecoder("utf-8");
          let buffer = "";

          while (!closed) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            buffer = parseSseBuffer(buffer, (evt) => {
              if (evt.id !== null && evt.id !== "") lastId = String(evt.id);
              if (evt.event === "resync") {
                onResync(evt);
                return;
              }
              if (evt.event === "ping") return;
              onEvent(evt);
            });
          }
          if (!closed) scheduleReconnect();
        } catch (error) {
          if (closed || error?.name === "AbortError") return;
          scheduleReconnect();
        }
      }

      void openStream();

      return {
        getLastEventId: () => lastId,
        reconnectNow: () => {
          if (closed) return;
          attempt = 0;
          clearReconnect();
          void openStream();
        },
        close: () => {
          closed = true;
          clearReconnect();
          activeController?.abort();
          activeController = null;
          onStateChange("disconnected");
        },
      };
    }

    return {
      setBaseUrl: (next) => {
        const normalized = normalizeBaseUrl(next);
        if (normalized !== currentBaseUrl) revokeBlobUrls();
        currentBaseUrl = normalized;
      },
      getBaseUrl: () => currentBaseUrl,
      setToken: (next) => {
        const trimmed = String(next || "").trim();
        if (trimmed !== currentToken) revokeBlobUrls();
        currentToken = trimmed;
      },
      getToken: () => currentToken,
      health: (signal) => requestJson("/v1/health", { auth: false, signal }),
      deviceRoom: (body, signal) => requestJson("/v1/device-room", { method: "POST", body, signal }),
      async invoke(method, args = {}, signal) {
        const reply = await requestJson("/v4/invoke", { method: "POST", body: { method, args }, signal });
        const pending = method === "turnSendNow" && (reply?.requested?.length || reply?.uncertain?.length);
        if (reply?.ok !== true && !pending) {
          throw new Error(reply?.error || "remote_action_failed");
        }
        return reply;
      },
      pair: ({ code, deviceName, pairingKey }, signal) =>
        requestJson("/v1/pair", {
          method: "POST",
          auth: Boolean(currentToken),
          body: {
            code: String(code || "").replace(/[\s-]+/g, "").toUpperCase(),
            deviceName: String(deviceName || "").trim() || "CodePet Mobile",
            ...(pairingKey ? { pairingKey } : {}),
          },
          signal,
        }),
      listProjects: (signal) => requestJson("/v1/projects", { signal }),
      listRooms: (signal) => requestJson("/v1/rooms", { signal }),
      getRoom: (roomId, signal) => requestJson(`/v1/rooms/${encodeURIComponent(roomId)}`, { signal }),
      createRoom: ({ projectId = null, title } = {}, signal) => {
        const body = {};
        if (projectId !== undefined) body.projectId = projectId || null;
        if (typeof title === "string" && title.trim()) body.title = title.trim().slice(0, 80);
        return requestJson("/v1/rooms", { method: "POST", body, signal });
      },
      updateRoom: (roomId, patch = {}, signal) =>
        requestJson(`/v1/rooms/${encodeURIComponent(roomId)}`, {
          method: "PATCH",
          body: patch,
          signal,
        }),
      uploadAttachment: (roomId, { name, mime, dataBase64, textFile = false } = {}, signal) => {
        const cleanMime = String(mime || "").toLowerCase();
        if (!textFile && !ALLOWED_IMAGE_TYPES.has(cleanMime)) {
          const error = new Error("unsupported_type");
          error.code = "unsupported_type";
          return Promise.reject(error);
        }
        const rawBase64 = String(dataBase64 || "").replace(/^data:[^;]+;base64,/iu, "").replace(/\s+/g, "");
        if (!rawBase64) {
          const error = new Error("bad_image");
          error.code = "bad_image";
          return Promise.reject(error);
        }
        return requestJson(`/v1/rooms/${encodeURIComponent(roomId)}/attachments`, {
          method: "POST",
          body: {
            name: String(name || "image"),
            mime: textFile ? "text/plain" : cleanMime,
            ...(textFile ? { kind: "text" } : {}),
            dataBase64: rawBase64,
          },
          signal,
        });
      },
      listMessages: (roomId, { before, limit = 50 } = {}, signal) => {
        const params = new URLSearchParams();
        if (before) params.set("before", String(before));
        if (limit) params.set("limit", String(limit));
        const qs = params.toString();
        return requestJson(`/v1/rooms/${encodeURIComponent(roomId)}/messages${qs ? `?${qs}` : ""}`, { signal });
      },
      sendMessage: (roomId, { text = "", clientId = randomId(), attachmentIds = [], replyTo = null, skillIds = [] } = {}, signal) => {
        const clean = String(text || "");
        const ids = Array.isArray(attachmentIds) ? attachmentIds.filter((id) => typeof id === "string" && id.trim()) : [];
        const skills = Array.isArray(skillIds) ? skillIds.filter((id) => typeof id === "string" && id.trim()) : [];
        if (!clean.trim() && ids.length === 0) {
          const error = new Error("empty_message");
          error.code = "empty_message";
          return Promise.reject(error);
        }
        if (clean.length > MAX_MESSAGE_CHARS) {
          const error = new Error("message_too_long");
          error.code = "message_too_long";
          return Promise.reject(error);
        }
        const body = { text: clean, clientId };
        if (ids.length > 0) body.attachmentIds = ids;
        if (skills.length > 0) body.skillIds = skills;
        if (replyTo && typeof replyTo === "object" && !Array.isArray(replyTo)) body.replyTo = replyTo;
        return requestJson(`/v1/rooms/${encodeURIComponent(roomId)}/messages`, {
          method: "POST",
          body,
          signal,
        });
      },
      getUsage: (signal) => requestJson("/v1/usage", { signal }),
      searchMessages: (query, signal) => {
        const q = String(query || "").trim();
        if (!q) return Promise.resolve({ results: [] });
        return requestJson(`/v1/search?q=${encodeURIComponent(q)}`, { signal });
      },
      listSkills: (roomId, signal) =>
        requestJson(`/v1/rooms/${encodeURIComponent(roomId)}/skills`, { signal }),
      getTurns: (roomId, signal) =>
        requestJson(`/v1/rooms/${encodeURIComponent(roomId)}/turns`, { signal }),
      cancelTurn: (roomId, turnId, signal) =>
        requestJson(`/v1/rooms/${encodeURIComponent(roomId)}/turns/${encodeURIComponent(turnId)}/cancel`, {
          method: "POST",
          signal,
        }),
      interjectRoom: (roomId, signal) =>
        requestJson(`/v1/rooms/${encodeURIComponent(roomId)}/interject`, {
          method: "POST",
          signal,
        }),
      startDiscussion: (roomId, agentIds = null, signal) =>
        requestJson(`/v1/rooms/${encodeURIComponent(roomId)}/discussion`, {
          method: "POST",
          body: Array.isArray(agentIds) && agentIds.length ? { agentIds } : {},
          signal,
        }),
      listTraces: (roomId, { offset = 0 } = {}, signal) => {
        const qs = offset > 0 ? `?offset=${encodeURIComponent(String(offset))}` : "";
        return requestJson(`/v1/rooms/${encodeURIComponent(roomId)}/traces${qs}`, { signal });
      },
      readTrace: (roomId, traceId, { offset = 0 } = {}, signal) => {
        const qs = offset > 0 ? `?offset=${encodeURIComponent(String(offset))}` : "";
        return requestJson(`/v1/rooms/${encodeURIComponent(roomId)}/traces/${encodeURIComponent(traceId)}${qs}`, { signal });
      },
      cancelRoom: (roomId, signal) =>
        requestJson(`/v1/rooms/${encodeURIComponent(roomId)}/cancel`, { method: "POST", signal }),
      respondApproval: (approvalId, decision, signal) =>
        requestJson(`/v1/approvals/${encodeURIComponent(approvalId)}`, {
          method: "POST",
          body: { decision },
          signal,
        }),
      listMemories: ({ scope = "user", projectId = null, query = "" } = {}, signal) => {
        const params = new URLSearchParams();
        params.set("scope", scope === "project" ? "project" : "user");
        if (scope === "project" && projectId) params.set("projectId", String(projectId));
        if (query && String(query).trim()) params.set("query", String(query).trim());
        return requestJson(`/v1/memories?${params.toString()}`, { signal });
      },
      deleteMemory: (id, { scope = "user", projectId = null, rev } = {}, signal) => {
        const params = new URLSearchParams();
        params.set("scope", scope === "project" ? "project" : "user");
        if (scope === "project" && projectId) params.set("projectId", String(projectId));
        if (Number.isInteger(rev)) params.set("rev", String(rev));
        return requestJson(`/v1/memories/${encodeURIComponent(id)}?${params.toString()}`, {
          method: "DELETE",
          signal,
        });
      },
      fetchBlobUrl,
      revokeBlobUrls,
      connectEvents,
    };
  }

  return {
    BUNDLED_EMOTES,
    MAX_MESSAGE_CHARS,
    MAX_IMAGE_BYTES,
    ALLOWED_IMAGE_TYPES,
    normalizeBaseUrl,
    parsePairingQr,
    parseTailnetAddress,
    emoticonAssetPath,
    parseSseBuffer,
    createRemoteClient,
    randomId,
  };
});
