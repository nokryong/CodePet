(function attachRemoteProtocolClient(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.codepetRemoteClient = api;
})(globalThis, () => {
  const MAX_MESSAGE_CHARS = 16000;
  const PAIRING_CODE = /^[A-Z2-9]{8}$/;

  function randomId() {
    if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
    return `cid-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function normalizeBaseUrl(value) {
    const raw = String(value || "").trim().replace(/\/+$/u, "");
    if (!raw) return "";
    if (!/^https?:\/\//i.test(raw)) return `http://${raw}`;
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
      const response = await fetchImpl(`${currentBaseUrl}${pathname}`, {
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

    function connectEvents({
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
        const query = lastId !== null ? `?since=${encodeURIComponent(lastId)}` : "";

        try {
          const response = await fetchImpl(`${currentBaseUrl}/v1/events${query}`, {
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
      setBaseUrl: (next) => { currentBaseUrl = normalizeBaseUrl(next); },
      getBaseUrl: () => currentBaseUrl,
      setToken: (next) => { currentToken = String(next || "").trim(); },
      getToken: () => currentToken,
      health: (signal) => requestJson("/v1/health", { auth: false, signal }),
      pair: ({ code, deviceName }, signal) =>
        requestJson("/v1/pair", {
          method: "POST",
          auth: false,
          body: { code: String(code || "").replace(/[\s-]+/g, "").toUpperCase(), deviceName: String(deviceName || "").trim() || "CodePet Mobile" },
          signal,
        }),
      listRooms: (signal) => requestJson("/v1/rooms", { signal }),
      listMessages: (roomId, { before, limit = 50 } = {}, signal) => {
        const params = new URLSearchParams();
        if (before) params.set("before", String(before));
        if (limit) params.set("limit", String(limit));
        const qs = params.toString();
        return requestJson(`/v1/rooms/${encodeURIComponent(roomId)}/messages${qs ? `?${qs}` : ""}`, { signal });
      },
      sendMessage: (roomId, { text, clientId = randomId() } = {}, signal) => {
        const clean = String(text || "");
        if (!clean.trim()) {
          const error = new Error("empty_message");
          error.code = "empty_message";
          return Promise.reject(error);
        }
        if (clean.length > MAX_MESSAGE_CHARS) {
          const error = new Error("message_too_long");
          error.code = "message_too_long";
          return Promise.reject(error);
        }
        return requestJson(`/v1/rooms/${encodeURIComponent(roomId)}/messages`, {
          method: "POST",
          body: { text: clean, clientId },
          signal,
        });
      },
      cancelRoom: (roomId, signal) =>
        requestJson(`/v1/rooms/${encodeURIComponent(roomId)}/cancel`, { method: "POST", signal }),
      respondApproval: (approvalId, decision, signal) =>
        requestJson(`/v1/approvals/${encodeURIComponent(approvalId)}`, {
          method: "POST",
          body: { decision },
          signal,
        }),
      connectEvents,
    };
  }

  return {
    MAX_MESSAGE_CHARS,
    normalizeBaseUrl,
    parsePairingQr,
    parseTailnetAddress,
    parseSseBuffer,
    createRemoteClient,
    randomId,
  };
});
