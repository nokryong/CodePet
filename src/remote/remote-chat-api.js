(() => {
  const { methods, events, unsupported } = globalThis.codepetDesktopChat;
  const { loadPcRegistry, savePcRegistry, upsertPcRecord, getPairingKey } = globalThis.codepetRemoteState;
  const { parseSseBuffer, createRemoteClient, parsePairingQr } = globalThis.codepetRemoteClient;
  const { createLegacyDesktopChat } = globalThis.codepetDesktopChatLegacy;
  const host = new URLSearchParams(location.search).get("pc");
  const validHost = /^codepet-[a-f0-9]{8}(?:-[0-9]+)?\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ts\.net$/u.test(host || "") && host.length <= 253;
  let record = validHost && loadPcRegistry(localStorage).pcs.find(pc => pc.host?.toLowerCase() === host);
  const prefix = validHost ? `/pc/${host}` : "";
  const baseUrl = validHost ? "codepet-remote://desktop" + prefix : "";
  const abort = new AbortController();
  const listeners = new Map();
  let reconnectTimer = null;
  let retry = 800;
  let connected = false;
  let needsResync = false;
  let mode = null;
  let pairing = null;
  let pcName = record?.pcName || host || "CodePet";
  const localSettings = globalThis.codepetMirrorWindow?.openSettings;
  const localMethods = new Set(localSettings ? ["openSettings", "openAccountSettings", "openUsage"] : []);
  const baseUnsupported = unsupported.filter(method => !localMethods.has(method));
  let reportedUnsupported = Object.freeze(baseUnsupported);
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

  let hostActions = false;
  let roomActions = false;
  function setMode(next, hasRoomActions = false, hasHostActions = false) {
    if (mode === next && roomActions === hasRoomActions && hostActions === hasHostActions) return;
    hostActions = hasHostActions;
    mode = next;
    roomActions = hasRoomActions;
    reportedUnsupported = Object.freeze(next === "legacy"
      ? [...baseUnsupported, ...Object.keys(methods).filter(method => !legacy.methods.has(method))]
      : next === "v4" && !roomActions
      ? [...baseUnsupported, "accountsList", "agentAdd", "agentRemove", "providersRefresh", "continueWork",
        "applyWorkspaceHunk", "commentWorkspaceDiff", "foldersCreate", "foldersRename", "foldersSetCollapsed",
        "foldersDelete", "sessionsSetFolder", "sessionsSetArchived"]
      : baseUnsupported);
    const adapted = ["openSettings", "openAccountSettings", "openUsage", "workspacePty", "runWorkspaceCommand", "stopWorkspaceCommand", "workspaceBrowser"];
    reportedUnsupported = Object.freeze(hostActions
      ? reportedUnsupported.filter(key => !adapted.includes(key))
      : [...new Set([...reportedUnsupported, ...globalThis.codepetDesktopChat.hostActions])]);
    dispatchEvent(new Event("codepet-remote-capabilities"));
  }

  function requiredPairing() {
    if (!validHost || abort.signal.aborted || pairing) return;
    setMode(null);
    legacy.close();
    client.setToken("");
    const panel = document.createElement("div");
    panel.className = "approval-backdrop";
    const form = document.createElement("form");
    form.className = "approval-dialog";
    form.setAttribute("role", "dialog");
    form.setAttribute("aria-modal", "true");
    const title = document.createElement("h2");
    title.textContent = text("PC에 연결");
    form.setAttribute("aria-label", title.textContent);
    const description = document.createElement("p");
    description.textContent = text("대상 PC의 설정에서 ‘새 기기 연결’을 눌러 8자리 코드를 확인하세요.");
    const code = document.createElement("input");
    code.type = "text";
    code.maxLength = 512;
    code.required = true;
    code.autocomplete = "off";
    code.setAttribute("aria-label", text("연결 코드 또는 QR 데이터"));
    const submit = document.createElement("button");
    submit.type = "submit";
    submit.textContent = text("PC에 연결");
    const error = document.createElement("p");
    error.setAttribute("role", "alert");
    form.append(title, description, code, submit, error);
    panel.append(form);
    document.body.append(panel);
    code.focus();
    pairing = panel;
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (submit.disabled) return;
      error.textContent = "";
      submit.disabled = true;
      try {
        const parsed = parsePairingQr(code.value);
        if (!parsed?.code || (parsed.host && parsed.host !== host) || (parsed.port && parsed.port !== 7420)) throw new Error("invalid_pairing");
        const status = await client.health(AbortSignal.any([abort.signal, AbortSignal.timeout(5000)]));
        if (!status?.pcId || (parsed.fp && parsed.fp !== status.pcId)) throw new Error("invalid_pc");
        if (record?.pcId === status.pcId) client.setToken(record.token);
        const paired = await client.pair({
          code: parsed.code,
          deviceName: "CodePet Desktop",
          pairingKey: getPairingKey(localStorage, status.pcId),
        }, AbortSignal.any([abort.signal, AbortSignal.timeout(8000)]));
        if (status.pcId !== paired.pcId || !paired.token) throw new Error("invalid_peer");
        record = { ...paired, host, port: 7420 };
        const registry = loadPcRegistry(localStorage);
        const next = upsertPcRecord(registry, record);
        if (registry.activeKey && next.pcs.some(pc => pc.key === registry.activeKey)) next.activeKey = registry.activeKey;
        savePcRegistry(localStorage, next);
        panel.remove();
        pairing = null;
        pcName = record.pcName || pcName;
        setMode(status.desktopMirror === 4 ? "v4" : "legacy", status.roomActions === true, status.hostActions === true);
        client.setToken(record.token);
        firstVerification = Promise.resolve(true);
        needsResync = true;
        void listen();
      } catch {
        client.setToken("");
        error.textContent = text("PC에 연결하지 못했어요. 코드를 확인해 주세요.");
      } finally {
        submit.disabled = false;
      }
    });
  }

  const client = createRemoteClient({
    baseUrl,
    token: record?.token,
    onUnauthorized: requiredPairing,
  });
  const legacy = createLegacyDesktopChat(client, {
    emit: (channel, payload) => {
      if (channel === "chat:approval-request") return approvalRequested(payload);
      if (channel === "chat:approval-resolved") {
        const pending = deliveredApprovals.get(payload.approvalId);
        deliveredApprovals.delete(payload.approvalId);
        if (pending) emit(channel, { ...payload, sessionId: pending.sessionId });
        return;
      }
      emit(channel, payload);
    },
    connectionRestored: () => emit("mirror:resync"),
    requestImage,
    unavailable,
    localize: text,
  });

  async function verifiedHost() {
    if (pairing || abort.signal.aborted || !validHost) return false;
    if (!record?.pcId || !record.token) {
      requiredPairing();
      return false;
    }
    const status = await client.health(AbortSignal.any([abort.signal, AbortSignal.timeout(5000)]));
    if (status.pcId !== record.pcId) {
      requiredPairing();
      return false;
    }
    pcName = status.pcName || pcName;
    setMode(status.desktopMirror === 4 ? "v4" : "legacy", status.roomActions === true, status.hostActions === true);
    client.setToken(record.token);
    return true;
  }

  let pendingHealth = null;
  function verify() {
    pendingHealth ||= verifiedHost().catch(() => false).finally(() => { pendingHealth = null; });
    return pendingHealth;
  }
  let firstVerification = verify();

  async function invoke(method, args = {}) {
    if (!(await firstVerification) || !mode || abort.signal.aborted) return offline();
    try {
      if (mode === "legacy") return await legacy.invoke(method, args);
      const response = await fetch(prefix + "/v4/invoke" + (method === "attachmentsAddPasted" ? "?upload=1" : ""), {
        method: "POST",
        headers: { Authorization: `Bearer ${record.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ method, args }),
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(45_000)]),
      });
      if (response.status === 401) requiredPairing();
      if (response.status === 404) {
        setMode("legacy");
        legacy.listen();
        return await legacy.invoke(method, args);
      }
      const value = await response.json();
      return response.ok ? value : { ok: false, error: value.message || offline().error };
    } catch (error) {
      return error.status === 401 ? offline() : { ok: false, error: error.message || offline().error };
    }
  }

  function approvalRequested(payload) {
    if (!payload?.approvalId || deliveredApprovals.has(payload.approvalId)) return;
    deliveredApprovals.set(payload.approvalId, payload);
    emit("chat:approval-request", payload);
  }

  function clearApprovals(keep = new Set()) {
    for (const [id, approval] of deliveredApprovals) {
      if (!keep.has(id)) {
        deliveredApprovals.delete(id);
        emit("chat:approval-resolved", approval);
      }
    }
  }

  function eventReceived({ data }) {
    const { channel, payload } = data || {};
    if (channel === "snapshot") {
      const approvals = Array.isArray(payload?.approvals) ? payload.approvals : [];
      const pending = new Set(approvals.map(approval => approval.approvalId));
      clearApprovals(pending);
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
    if (pairing || abort.signal.aborted || reconnectTimer !== null) return;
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
    if (!mode) return;
    if (mode === "legacy") {
      legacy.listen();
      if (needsResync) emit("mirror:resync");
      needsResync = false;
      return;
    }
    try {
      const response = await fetch(prefix + "/v4/events", {
        headers: { Accept: "text/event-stream", Authorization: `Bearer ${record.token}` },
        signal: abort.signal,
      });
      if (response.status === 401) return requiredPairing();
      if (response.status === 404) {
        setMode("legacy");
        legacy.listen();
        emit("mirror:resync");
        return;
      }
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

  async function requestImage(sessionId, attachmentId, image) {
    if (!image) return { ok: false, missing: true };
    const response = await fetch(`${prefix}/v1/rooms/${encodeURIComponent(sessionId)}/attachments/${encodeURIComponent(attachmentId)}`, {
      headers: { Authorization: `Bearer ${record.token}` },
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(10_000)]),
    });
    if (response.status === 401) requiredPairing();
    if (!response.ok) return { ...offline(), missing: response.status === 404 };
    return { mime: response.headers.get("Content-Type"), base64: encodeBytes(await response.arrayBuffer()) };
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
        const reply = await invoke("attachmentsAddPasted", { sessionId, [key]: [{ name, mime: item.mime || item.type, base64: encodeBytes(data) }] });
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

  const api = {
    get pcTarget() { return Object.freeze({ remote: true, pcName, unsupported: reportedUnsupported }); },
    async remoteAgentSettings(sessionId) {
      if (!(await firstVerification) || mode !== "v4") return null;
      const result = await client.getRoom(sessionId, AbortSignal.any([abort.signal, AbortSignal.timeout(5000)]));
      return result.room?.id === sessionId ? result.agentSettings || null : null;
    },
  };
  for (const [method, [, ...keys]] of Object.entries(methods)) {
    api[method] = (...args) => invoke(method, keys[0] === "*" ? args[0] : Object.fromEntries(keys.map((key, i) => [key, args[i]])));
  }
  for (const [method, channel] of Object.entries(events)) api[method] = handler => subscribe(channel, handler);
  for (const method of unsupported) api[method] = async () => unavailable();
  if (localSettings) {
    api.openSettings = () => localSettings("general");
    api.openAccountSettings = () => localSettings("accounts");
    api.openUsage = () => localSettings("usage");
  }
  async function checked(method, args) {
    const result = await invoke(method, args);
    if (!result?.ok) throw new Error(result?.error || unavailable().error);
    return result;
  }
  const hostCall = input => checked("hostTools", input);
  for (const method of ["projectsCreate", "projectsChooseFolder", "workspaceChoose"]) {
    const send = api[method];
    api[method] = async (...args) => {
      if (!hostActions) return unavailable();
      const folder = await globalThis.codepetHostTools.pickFolder(hostCall, pcName);
      if (!folder) return { ok: true, canceled: true };
      return method === "projectsCreate" ? send(folder) : send(args[0], folder);
    };
  }
  api.sessionExport = async sessionId => {
    const result = await invoke("sessionExport", { sessionId });
    if (result.ok) globalThis.codepetHostTools.save(result);
    return result;
  };
  for (const [method, page] of Object.entries({ openSettings: "general", openAccountSettings: "accounts", openUsage: "usage" })) {
    api[method] = async () => {
      if (!hostActions) return localSettings?.(page) || unavailable();
      const state = await invoke("state");
      return globalThis.codepetHostTools.open(pcName, page, state.activeSessionId, checked);
    };
  }
  api.mountHostTool = (panel, tab, sessionId) => globalThis.codepetHostTools.mount(panel, tab, sessionId, hostCall);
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
    legacy.close();
    clearTimeout(reconnectTimer);
  }, { once: true });
  addEventListener("DOMContentLoaded", listen, { once: true });
})();
