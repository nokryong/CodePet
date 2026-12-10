(() => {
  const { methods, events, unsupported } = globalThis.codepetDesktopChat;
  const { loadPcRegistry } = globalThis.codepetRemoteState;
  const { parseSseBuffer } = globalThis.codepetRemoteClient;
  const host = new URLSearchParams(location.search).get("pc");
  const validHost = /^codepet-[a-f0-9]{8}(?:-[0-9]+)?\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ts\.net$/u.test(host || "") && host.length <= 253;
  const record = validHost && loadPcRegistry(localStorage).pcs.find(pc => pc.host === host);
  const prefix = validHost ? `/pc/${host}` : "";
  const abort = new AbortController();
  const listeners = new Map();
  let reconnectTimer = null;
  let retry = 800;
  let connected = false;
  let needsResync = false;
  let leaving = false;
  const deliveredApprovals = new Map();
  const text = (value, ...args) => globalThis.uiText?.(value, ...args) || value;
  const unavailable = () => ({ ok: false, error: text("원격에서는 아직 지원하지 않아요.") });
  const offline = () => ({ ok: false, error: text("이 PC에 연결할 수 없어요") });

  function emit(channel, payload) {
    for (const handler of listeners.get(channel) || []) handler(payload);
  }

  function subscribe(channel, handler) {
    if (typeof handler !== "function") return () => {};
    const handlers = listeners.get(channel) || new Set();
    handlers.add(handler);
    listeners.set(channel, handlers);
    return () => handlers.delete(handler);
  }

  function pairingView() {
    if (!validHost || leaving) return;
    leaving = true;
    location.replace(`/?embed=1&pc=${host}`);
  }

  async function verifiedHost() {
    if (leaving || abort.signal.aborted) return false;
    if (!record?.pcId || !record.token) {
      pairingView();
      return false;
    }
    const response = await fetch(prefix + "/v1/health", {
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(5000)]),
    });
    if (!response.ok) return false;
    const status = await response.json();
    if (status.pcId !== record.pcId || status.desktopMirror !== 4) {
      pairingView();
      return false;
    }
    return true;
  }

  let pendingHealth = null;
  function verify() {
    pendingHealth ||= verifiedHost().catch(() => false).finally(() => { pendingHealth = null; });
    return pendingHealth;
  }
  let firstVerification = verify();

  async function invoke(method, args = {}) {
    if (!(await firstVerification) || leaving || abort.signal.aborted) return offline();
    try {
      const response = await fetch(prefix + "/v4/invoke" + (method === "attachmentsAddPasted" ? "?upload=1" : ""), {
        method: "POST",
        headers: { Authorization: `Bearer ${record.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ method, args }),
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(45_000)]),
      });
      if (response.status === 401 || response.status === 404) pairingView();
      const value = await response.json();
      return response.ok ? value : { ok: false, error: value.message || offline().error };
    } catch {
      return offline();
    }
  }

  function approvalRequested(payload) {
    if (!payload?.approvalId || deliveredApprovals.has(payload.approvalId)) return;
    deliveredApprovals.set(payload.approvalId, payload);
    emit("chat:approval-request", payload);
  }

  function eventReceived({ data }) {
    const { channel, payload } = data || {};
    if (channel === "snapshot") {
      const approvals = Array.isArray(payload?.approvals) ? payload.approvals : [];
      const pending = new Set(approvals.map(approval => approval.approvalId));
      for (const [id, approval] of deliveredApprovals) {
        if (!pending.has(id)) {
          deliveredApprovals.delete(id);
          emit("chat:approval-resolved", approval);
        }
      }
      if (connected || needsResync) emit("mirror:resync");
      needsResync = false;
      connected = true;
      approvals.forEach(approvalRequested);
      return;
    }
    if (channel === "chat:approval-request") return approvalRequested(payload);
    if (channel === "chat:approval-resolved") deliveredApprovals.delete(payload?.approvalId);
    emit(channel, payload);
  }

  function reconnect() {
    if (leaving || abort.signal.aborted || reconnectTimer !== null) return;
    needsResync = true;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      firstVerification = verify();
      void listen();
    }, retry);
    retry = Math.min(retry * 2, 15_000);
  }

  async function listen() {
    if (!(await firstVerification)) return reconnect();
    try {
      const response = await fetch(prefix + "/v4/events", {
        headers: { Accept: "text/event-stream", Authorization: `Bearer ${record.token}` },
        signal: abort.signal,
      });
      if (response.status === 401 || response.status === 404) return pairingView();
      if (!response.ok || !response.body) return reconnect();
      retry = 800;
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let pending = "";
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          pending = parseSseBuffer(pending + decoder.decode(value, { stream: true }), eventReceived);
          if (pending.length > 2 * 1024 * 1024) break;
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
    } catch {}
    reconnect();
  }

  function encodeBytes(data) {
    const bytes = new Uint8Array(data);
    let textBytes = "";
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      textBytes += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    return btoa(textBytes);
  }

  async function upload(sessionId, records, files = false) {
    if (!sessionId) return { ok: true, canceled: true };
    const result = { ok: true, attachments: [], errors: [] };
    for (const item of Array.from(records || []).slice(0, 10)) {
      const name = String(item?.name || "attachment").slice(0, 160);
      try {
        if (item.size > 5 * 1024 * 1024 || item.data?.byteLength > 5 * 1024 * 1024) {
          result.errors.push({ name, error: text("파일이 너무 큽니다. (최대 {0}MiB)", 5) });
          continue;
        }
        const data = item.data || await item.arrayBuffer();
        const key = files ? "files" : "images";
        const reply = await invoke("attachmentsAddPasted", { sessionId, [key]: [{ name, base64: encodeBytes(data) }] });
        if (!reply?.ok) result.errors.push({ name, error: reply.error });
        else {
          result.attachments.push(...(reply.attachments || []));
          result.errors.push(...(reply.errors || []));
          result.pendingAttachments = reply.pendingAttachments;
        }
      } catch {
        result.errors.push({ name, error: text("첨부 데이터를 읽을 수 없습니다.") });
      }
    }
    return result;
  }

  const api = { pcTarget: Object.freeze({ remote: true, pcName: record?.pcName || host || "CodePet", unsupported: Object.freeze([...unsupported]) }) };
  for (const [method, [, ...keys]] of Object.entries(methods)) {
    api[method] = (...args) => invoke(method, keys[0] === "*" ? args[0] : Object.fromEntries(keys.map((key, i) => [key, args[i]])));
  }
  for (const [method, channel] of Object.entries(events)) api[method] = handler => subscribe(channel, handler);
  for (const method of unsupported) api[method] = async () => unavailable();
  for (const method of ["onLocalLinkError", "onWorkspaceTerminal", "onWorkspaceBrowser", "onOpenSession", "onOpenPage",
    "onAppearance", "onMaximizedState"]) api[method] = () => () => {};
  api.onRemoteResync = handler => subscribe("mirror:resync", handler);
  api.pathForFile = () => null;
  api.attachmentsAddPasted = (sessionId, images) => upload(sessionId, images);
  api.attachmentsAddDropped = (sessionId, files) => upload(sessionId, files, true);
  api.attachmentsAdd = (sessionId) => new Promise((resolve) => {
    if (!sessionId) return resolve({ ok: true, canceled: true });
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.addEventListener("cancel", () => resolve({ ok: true, canceled: true }), { once: true });
    input.addEventListener("change", () => resolve(upload(sessionId, input.files, true)), { once: true });
    input.click();
  });
  api.attachmentImage = async (sessionId, attachmentId) => {
    const reply = await invoke("attachmentsPreview", { sessionId, attachmentId, raw: true });
    if (!reply?.ok) return reply;
    return { ok: true, mime: reply.mime, bytes: Uint8Array.from(atob(reply.base64), character => character.charCodeAt(0)) };
  };
  globalThis.chatApi = Object.freeze(api);
  addEventListener("pagehide", () => {
    abort.abort();
    clearTimeout(reconnectTimer);
  }, { once: true });
  addEventListener("DOMContentLoaded", listen, { once: true });
})();
