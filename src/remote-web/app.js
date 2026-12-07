(() => {
  const STORAGE_KEY = "codepet.remote.session.v1";
  const { createRemoteClient, parsePairingQr, parseTailnetAddress, normalizeBaseUrl, MAX_MESSAGE_CHARS } = globalThis.codepetRemoteClient;
  const { renderMarkdownInto } = globalThis.codepetRemoteMarkdown;
  const { createRemoteState } = globalThis.codepetRemoteState;
  const uiText = globalThis.uiText;
  const androidBridge = globalThis.CodePetAndroid || null;

  const store = createRemoteState();
  const client = createRemoteClient({
    onUnauthorized: () => handleUnauthorized(),
  });

  let streamHandle = null;
  let scannerStream = null;
  let scannerRaf = null;
  let sending = false;
  let loadingMore = false;
  const busyApprovals = new Set();

  // DOM refs
  const viewPair = document.getElementById("view-pair");
  const viewRooms = document.getElementById("view-rooms");
  const viewChat = document.getElementById("view-chat");

  const tailnetBanner = document.getElementById("tailnet-banner");
  const tailnetBannerTitle = document.getElementById("tailnet-banner-title");
  const tailnetBannerText = document.getElementById("tailnet-banner-text");
  const tailnetLoginBtn = document.getElementById("btn-tailnet-login");

  const scanQrBtn = document.getElementById("btn-scan-qr");
  const pairForm = document.getElementById("pair-form");
  const pairInput = document.getElementById("pair-input");
  const pairDeviceName = document.getElementById("pair-device-name");
  const pairBaseUrl = document.getElementById("pair-base-url");
  const pairError = document.getElementById("pair-error");
  const pairSubmitBtn = document.getElementById("btn-pair-submit");

  const roomsConnDot = document.getElementById("rooms-conn-dot");
  const roomsPcName = document.getElementById("rooms-pc-name");
  const roomsConnLabel = document.getElementById("rooms-conn-label");
  const roomsRefreshBtn = document.getElementById("btn-rooms-refresh");
  const disconnectBtn = document.getElementById("btn-disconnect");
  const globalApprovalsEl = document.getElementById("global-approvals");
  const roomsEmptyEl = document.getElementById("rooms-empty");
  const roomListEl = document.getElementById("room-list");

  const chatBackBtn = document.getElementById("btn-chat-back");
  const chatConnDot = document.getElementById("chat-conn-dot");
  const chatRoomTitle = document.getElementById("chat-room-title");
  const chatRoomSubtitle = document.getElementById("chat-room-subtitle");
  const chatCancelBtn = document.getElementById("btn-chat-cancel");
  const roomApprovalsEl = document.getElementById("room-approvals");
  const chatScrollEl = document.getElementById("chat-scroll");
  const loadMoreBtn = document.getElementById("btn-load-more");
  const messageListEl = document.getElementById("message-list");
  const turnStatusBar = document.getElementById("turn-status-bar");

  const mentionChipsEl = document.getElementById("mention-chips");
  const composerError = document.getElementById("composer-error");
  const composerForm = document.getElementById("composer-form");
  const composerInput = document.getElementById("composer-input");
  const sendBtn = document.getElementById("btn-send");

  const scannerModal = document.getElementById("scanner-modal");
  const scannerCloseBtn = document.getElementById("btn-scanner-close");
  const scannerVideo = document.getElementById("scanner-video");
  const scannerHint = document.getElementById("scanner-hint");

  function loadSavedSession() {
    try {
      const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch {
      return null;
    }
  }

  function saveSession(data) {
    try {
      globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch {}
  }

  function clearSavedSession() {
    try {
      globalThis.localStorage?.removeItem(STORAGE_KEY);
    } catch {}
  }

  function defaultDeviceName() {
    if (typeof androidBridge?.getDeviceName === "function") {
      try {
        const name = androidBridge.getDeviceName();
        if (name) return String(name);
      } catch {}
    }
    const ua = String(navigator.userAgent || "");
    if (/Android/i.test(ua)) return "Android";
    if (/iPhone|iPad/i.test(ua)) return "iPhone";
    return "CodePet Mobile";
  }

  function defaultBaseUrl() {
    if (typeof androidBridge?.getLoopbackBaseUrl === "function") {
      try {
        const url = androidBridge.getLoopbackBaseUrl();
        if (url) return normalizeBaseUrl(url);
      } catch {}
    }
    if (location.protocol === "http:" || location.protocol === "https:") {
      return normalizeBaseUrl(location.origin);
    }
    return "http://127.0.0.1:7420";
  }

  function formatTime(ts) {
    if (!ts) return "";
    try {
      const date = new Date(ts);
      const now = new Date();
      if (date.toDateString() === now.toDateString()) {
        return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      }
      return date.toLocaleDateString([], { month: "short", day: "numeric" });
    } catch {
      return "";
    }
  }

  function connectionText(connection) {
    if (connection === "connected") return uiText("연결됨");
    if (connection === "connecting") return uiText("연결 중…");
    if (connection === "reconnecting") return uiText("다시 연결 중…");
    return uiText("연결 끊김");
  }

  function agentDisplayName(agent) {
    if (agent === "claude") return uiText("클");
    if (agent === "codex") return uiText("짚");
    if (agent === "agy") return uiText("젬");
    if (agent === "user") return uiText("나");
    return String(agent || "");
  }

  function showPairError(message) {
    pairError.textContent = message || "";
    pairError.hidden = !message;
  }

  function showComposerError(message) {
    composerError.textContent = message || "";
    composerError.hidden = !message;
  }

  function setScreen(screen) {
    viewPair.hidden = screen !== "pair";
    viewRooms.hidden = screen !== "rooms";
    viewChat.hidden = screen !== "chat";
  }

  function isNearBottom() {
    return chatScrollEl.scrollHeight - chatScrollEl.scrollTop - chatScrollEl.clientHeight < 72;
  }

  function scrollToBottom() {
    chatScrollEl.scrollTop = chatScrollEl.scrollHeight;
  }

  function renderApprovals(host, approvals) {
    if (!approvals.length) {
      host.hidden = true;
      host.replaceChildren();
      return;
    }
    host.hidden = false;
    const cards = approvals.map((approval) => {
      const card = document.createElement("div");
      card.className = "approval-card";
      card.dataset.approvalId = approval.approvalId;

      const head = document.createElement("div");
      head.className = "approval-head";
      const badge = document.createElement("span");
      badge.className = "approval-badge";
      badge.textContent = uiText("권한 승인 요청");
      const agent = document.createElement("span");
      agent.textContent = approval.agentName || agentDisplayName(approval.agent);
      head.append(badge, agent);

      const summary = document.createElement("p");
      summary.className = "approval-summary";
      summary.textContent = approval.summary || uiText("도구 실행을 승인해 주세요.");
      card.append(head, summary);

      if (approval.detail) {
        const details = document.createElement("details");
        details.className = "approval-detail";
        const sum = document.createElement("summary");
        sum.textContent = uiText("상세 내용 보기");
        const pre = document.createElement("pre");
        pre.textContent = String(approval.detail);
        details.append(sum, pre);
        card.append(details);
      }

      const actions = document.createElement("div");
      actions.className = "approval-actions";
      const pending = busyApprovals.has(approval.approvalId);

      const denyBtn = document.createElement("button");
      denyBtn.type = "button";
      denyBtn.className = "btn btn-danger";
      denyBtn.textContent = uiText("거부");
      denyBtn.disabled = pending;
      denyBtn.addEventListener("click", () => void handleApprovalDecision(approval.approvalId, "deny"));

      const approveBtn = document.createElement("button");
      approveBtn.type = "button";
      approveBtn.className = "btn btn-primary";
      approveBtn.textContent = uiText("승인");
      approveBtn.disabled = pending;
      approveBtn.addEventListener("click", () => void handleApprovalDecision(approval.approvalId, "approve"));

      actions.append(denyBtn, approveBtn);
      card.append(actions);
      return card;
    });
    host.replaceChildren(...cards);
  }

  function render(state) {
    const connClass = `conn-dot is-${state.connection}`;
    roomsConnDot.className = connClass;
    chatConnDot.className = connClass;
    roomsPcName.textContent = state.pcName || uiText("CodePet PC");
    roomsConnLabel.textContent = connectionText(state.connection);
    androidBridge?.onConnectionState?.(state.connection);

    // Rooms view
    renderApprovals(globalApprovalsEl, state.approvals);
    roomsEmptyEl.hidden = state.rooms.length > 0;
    const roomItems = state.rooms.map((room) => {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "room-card";
      btn.dataset.roomId = room.id;
      btn.addEventListener("click", () => void openRoom(room.id));

      const main = document.createElement("div");
      main.className = "room-card-main";
      const title = document.createElement("span");
      title.className = "room-card-title";
      title.textContent = room.title || uiText("새 스레드");
      const meta = document.createElement("div");
      meta.className = "room-card-meta";
      if (room.projectName) {
        const tag = document.createElement("span");
        tag.className = "room-project-tag";
        tag.textContent = room.projectName;
        meta.append(tag);
      }
      const time = document.createElement("span");
      time.textContent = formatTime(room.updatedAt);
      meta.append(time);
      main.append(title, meta);

      const side = document.createElement("div");
      side.className = "room-card-side";
      if (room.busy) {
        const busy = document.createElement("span");
        busy.className = "room-busy-pill";
        busy.textContent = uiText("작업 중");
        side.append(busy);
      }
      if (Number(room.unread) > 0) {
        const unread = document.createElement("span");
        unread.className = "room-unread-badge";
        unread.textContent = String(room.unread);
        side.append(unread);
      }

      btn.append(main, side);
      li.append(btn);
      return li;
    });
    roomListEl.replaceChildren(...roomItems);

    // Chat view
    if (!state.activeRoomId) return;
    const activeRoom = state.rooms.find((entry) => entry.id === state.activeRoomId);
    chatRoomTitle.textContent = activeRoom?.title || uiText("대화방");
    chatRoomSubtitle.textContent = activeRoom?.projectName || connectionText(state.connection);

    const activeTurns = state.turnsByRoom[state.activeRoomId] || {};
    const turnEntries = Object.entries(activeTurns);
    const isRoomBusy = Boolean(activeRoom?.busy || turnEntries.length > 0);
    chatCancelBtn.hidden = !isRoomBusy;

    const roomApprovals = state.approvals.filter((entry) => entry.sessionId === state.activeRoomId);
    renderApprovals(roomApprovalsEl, roomApprovals);

    const shouldStick = isNearBottom();
    const messages = state.messagesByRoom[state.activeRoomId] || [];
    loadMoreBtn.hidden = !state.hasMoreByRoom[state.activeRoomId];
    loadMoreBtn.disabled = loadingMore;

    const msgNodes = messages.map((msg) => {
      const li = document.createElement("li");
      const roleClass = msg.author === "user" ? "is-user" : msg.author === "system" ? "is-system" : "is-agent";
      li.className = `msg-row ${roleClass}${msg.status === "streaming" ? " is-streaming" : ""}${msg.status === "error" ? " is-error" : ""}`;
      li.dataset.messageId = msg.id;

      if (msg.author !== "user") {
        const head = document.createElement("div");
        head.className = "msg-head";
        const name = document.createElement("span");
        name.className = "msg-author-badge";
        name.textContent = msg.authorName || agentDisplayName(msg.author);
        const time = document.createElement("span");
        time.textContent = formatTime(msg.ts);
        head.append(name, time);
        li.append(head);
      }

      const bubble = document.createElement("div");
      bubble.className = "msg-bubble";
      renderMarkdownInto(bubble, msg.text || "", document);
      li.append(bubble);
      return li;
    });
    messageListEl.replaceChildren(...msgNodes);

    if (turnEntries.length > 0) {
      turnStatusBar.hidden = false;
      turnStatusBar.textContent = turnEntries
        .map(([agent, turnState]) => {
          const name = agentDisplayName(agent);
          return turnState === "thinking"
            ? uiText`${name} 생각하는 중…`
            : uiText`${name} 작업 중…`;
        })
        .join(" · ");
    } else {
      turnStatusBar.hidden = true;
      turnStatusBar.textContent = "";
    }

    if (shouldStick) scrollToBottom();
  }

  store.subscribe(render);

  async function refreshRooms() {
    const res = await client.listRooms();
    store.setRooms(res.rooms || []);
  }

  async function openRoom(roomId) {
    store.setActiveRoom(roomId);
    setScreen("chat");
    showComposerError("");
    try {
      const res = await client.listMessages(roomId, { limit: 50 });
      store.setRoomMessages(roomId, res.messages || [], { hasMore: Boolean(res.hasMore) });
      scrollToBottom();
    } catch (error) {
      showComposerError(error?.message || uiText("대화를 불러오지 못했어요."));
    }
  }

  async function loadOlderMessages() {
    const state = store.getState();
    const roomId = state.activeRoomId;
    if (!roomId || loadingMore) return;
    const messages = state.messagesByRoom[roomId] || [];
    const oldest = messages[0]?.id;
    if (!oldest) return;
    loadingMore = true;
    loadMoreBtn.disabled = true;
    const prevHeight = chatScrollEl.scrollHeight;
    try {
      const res = await client.listMessages(roomId, { before: oldest, limit: 50 });
      store.setRoomMessages(roomId, res.messages || [], { prepend: true, hasMore: Boolean(res.hasMore) });
      chatScrollEl.scrollTop = chatScrollEl.scrollHeight - prevHeight;
    } catch (error) {
      showComposerError(error?.message || uiText("이전 메시지를 불러오지 못했어요."));
    } finally {
      loadingMore = false;
      loadMoreBtn.disabled = false;
    }
  }

  async function handleApprovalDecision(approvalId, decision) {
    if (busyApprovals.has(approvalId)) return;
    busyApprovals.add(approvalId);
    render(store.getState());
    try {
      await client.respondApproval(approvalId, decision);
      store.removeApproval(approvalId);
    } catch (error) {
      showComposerError(error?.message || uiText("승인 응답을 보내지 못했어요."));
    } finally {
      busyApprovals.delete(approvalId);
      render(store.getState());
    }
  }

  function startEventStream() {
    streamHandle?.close();
    streamHandle = client.connectEvents({
      since: store.getState().lastEventSeq,
      onStateChange: (next) => store.setConnection(next),
      onEvent: (evt) => {
        store.applyEvent(evt);
        if (evt.event === "approval.requested" && evt.data?.summary) {
          androidBridge?.notify?.(
            uiText("CodePet 권한 승인 요청"),
            `${agentDisplayName(evt.data.agent)}: ${evt.data.summary}`,
            evt.data.sessionId || ""
          );
        } else if (evt.event === "message.done" && document.hidden && evt.data?.message?.author !== "user") {
          const msg = evt.data.message;
          androidBridge?.notify?.(
            msg.authorName || agentDisplayName(msg.author),
            String(msg.text || "").slice(0, 140),
            msg.sessionId || ""
          );
        }
      },
      onResync: async () => {
        try {
          await refreshRooms();
          const roomId = store.getState().activeRoomId;
          if (roomId) {
            const res = await client.listMessages(roomId, { limit: 50 });
            store.setRoomMessages(roomId, res.messages || [], { hasMore: Boolean(res.hasMore) });
          }
        } catch {}
      },
    });
  }

  function handleUnauthorized() {
    streamHandle?.close();
    streamHandle = null;
    clearSavedSession();
    store.reset();
    setScreen("pair");
    showPairError(uiText("기기 연결이 만료되었거나 해제되었어요. 다시 짝지어 주세요."));
  }

  function renderTailnetStatus(raw) {
    if (!tailnetBanner || !androidBridge) return;
    let info = raw;
    if (typeof raw === "string") {
      try { info = JSON.parse(raw); } catch { info = null; }
    }
    if (!info || typeof info !== "object") return;
    const state = String(info.state || "Starting");
    tailnetBanner.hidden = false;
    tailnetBanner.classList.toggle("is-ready", state === "Running");
    tailnetBanner.classList.toggle("is-error", state === "Error");

    if (state === "NeedsLogin") {
      tailnetBannerTitle.textContent = uiText("원격 연결 로그인 필요");
      tailnetBannerText.textContent = uiText("PC와 같은 GitHub 계정으로 로그인하면 어디서나 연결돼요.");
      tailnetLoginBtn.hidden = false;
    } else if (state === "Running") {
      tailnetBannerTitle.textContent = uiText("원격 연결 준비됨");
      tailnetBannerText.textContent = info.login
        ? uiText`${info.login} 계정으로 연결되어 있어요.`
        : uiText("집 PC의 QR 코드를 스캔해 짝지어 주세요.");
      tailnetLoginBtn.hidden = true;
    } else if (state === "Error") {
      tailnetBannerTitle.textContent = uiText("원격 연결 오류");
      tailnetBannerText.textContent = info.error || uiText("잠시 후 다시 시도해 주세요.");
      tailnetLoginBtn.hidden = true;
    } else {
      tailnetBannerTitle.textContent = uiText("내장 연결 준비 중");
      tailnetBannerText.textContent = uiText("원격 연결 모듈을 시작하고 있어요.");
      tailnetLoginBtn.hidden = true;
    }
  }

  async function resolveTailnetBaseUrl(host, port, fallbackUrl) {
    if (!host || typeof androidBridge?.connectTailnet !== "function") {
      return normalizeBaseUrl(fallbackUrl);
    }
    const raw = await androidBridge.connectTailnet(host, Number(port) || 7420);
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      if (trimmed.startsWith("{")) {
        const parsed = JSON.parse(trimmed);
        if (!parsed.ok || !parsed.url) {
          throw new Error(parsed.error || uiText("원격 연결 프록시를 열지 못했어요."));
        }
        return normalizeBaseUrl(parsed.url);
      }
      if (trimmed) return normalizeBaseUrl(trimmed);
    }
    return normalizeBaseUrl(fallbackUrl);
  }

  async function connectWithSaved(saved) {
    let baseUrl = normalizeBaseUrl(saved.baseUrl || defaultBaseUrl());
    try {
      baseUrl = await resolveTailnetBaseUrl(saved.host, saved.port || 7420, baseUrl);
    } catch (error) {
      store.setConnection("reconnecting");
      showPairError(error?.message || uiText("원격 연결 프록시를 열지 못했어요."));
    }
    client.setBaseUrl(baseUrl);
    client.setToken(saved.token);
    store.setIdentity({ pcName: saved.pcName, pcId: saved.pcId, deviceId: saved.deviceId });
    setScreen("rooms");
    try {
      const health = await client.health();
      if (health?.pcName) store.setIdentity({ pcName: health.pcName });
    } catch {}
    try {
      await refreshRooms();
      startEventStream();
    } catch (error) {
      if (error?.status !== 401) {
        store.setConnection("reconnecting");
        startEventStream();
      }
    }
  }

  async function submitPairing(rawInput) {
    showPairError("");
    const parsed = parsePairingQr(rawInput);
    if (!parsed.ok) {
      showPairError(uiText("올바른 8자리 연결 코드나 CodePet QR JSON을 입력해 주세요."));
      return;
    }

    let target = parsed;
    if (androidBridge?.connectTailnet && !target.host) {
      target = parseTailnetAddress(pairBaseUrl.value);
      if (!target) {
        showPairError(uiText("고급 연결 설정에 PC의 원격 주소를 입력하거나 QR 코드를 스캔해 주세요."));
        document.getElementById("pair-advanced").open = true;
        pairBaseUrl.focus();
        return;
      }
    }

    pairSubmitBtn.disabled = true;
    try {
      const baseUrl = await resolveTailnetBaseUrl(target.host, target.port, pairBaseUrl.value || defaultBaseUrl());
      client.setBaseUrl(baseUrl);
      const paired = await client.pair({
        code: parsed.code,
        deviceName: pairDeviceName.value.trim() || defaultDeviceName(),
      });
      const session = {
        baseUrl,
        token: paired.token,
        deviceId: paired.deviceId,
        pcId: paired.pcId,
        pcName: paired.pcName || uiText("CodePet PC"),
        host: target.host,
        port: target.port,
      };
      saveSession(session);
      pairInput.value = "";
      await connectWithSaved(session);
    } catch (error) {
      if (error?.status === 429) {
        showPairError(uiText("연결 시도가 너무 많아요. 1분 뒤 다시 시도해 주세요."));
      } else {
        showPairError(error?.message || uiText("PC에 연결하지 못했어요. 코드를 확인해 주세요."));
      }
    } finally {
      pairSubmitBtn.disabled = false;
    }
  }

  // Browser QR scanner fallback
  function stopScanner() {
    if (scannerRaf !== null) {
      cancelAnimationFrame(scannerRaf);
      scannerRaf = null;
    }
    if (scannerStream) {
      for (const track of scannerStream.getTracks()) track.stop();
      scannerStream = null;
    }
    scannerVideo.srcObject = null;
    scannerModal.hidden = true;
  }

  async function startQrScan() {
    showPairError("");
    if (typeof androidBridge?.scanQr === "function") {
      androidBridge.scanQr();
      return;
    }
    if (!("BarcodeDetector" in globalThis) || !navigator.mediaDevices?.getUserMedia) {
      showPairError(uiText("이 브라우저에서는 카메라 QR 스캔을 지원하지 않아요. 8자리 코드나 QR JSON을 붙여넣어 주세요."));
      pairInput.focus();
      return;
    }
    try {
      const detector = new globalThis.BarcodeDetector({ formats: ["qr_code"] });
      scannerStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
      scannerVideo.srcObject = scannerStream;
      scannerModal.hidden = false;
      await scannerVideo.play();
      const tick = async () => {
        if (!scannerStream) return;
        try {
          const codes = await detector.detect(scannerVideo);
          if (codes.length > 0 && codes[0].rawValue) {
            const raw = codes[0].rawValue;
            stopScanner();
            pairInput.value = raw;
            void submitPairing(raw);
            return;
          }
        } catch {}
        scannerRaf = requestAnimationFrame(() => void tick());
      };
      scannerRaf = requestAnimationFrame(() => void tick());
    } catch {
      stopScanner();
      showPairError(uiText("카메라를 열지 못했어요. 8자리 연결 코드를 직접 입력해 주세요."));
    }
  }

  // Event bindings
  tailnetLoginBtn?.addEventListener("click", () => {
    androidBridge?.openTailnetLogin?.();
  });
  scanQrBtn.addEventListener("click", () => void startQrScan());
  scannerCloseBtn.addEventListener("click", stopScanner);

  pairForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void submitPairing(pairInput.value);
  });

  roomsRefreshBtn.addEventListener("click", () => void refreshRooms().catch(() => {}));

  disconnectBtn.addEventListener("click", () => {
    if (!globalThis.confirm(uiText("이 기기의 연결을 해제할까요?"))) return;
    streamHandle?.close();
    streamHandle = null;
    clearSavedSession();
    store.reset();
    setScreen("pair");
  });

  chatBackBtn.addEventListener("click", () => {
    store.setActiveRoom(null);
    setScreen("rooms");
  });

  chatCancelBtn.addEventListener("click", async () => {
    const roomId = store.getState().activeRoomId;
    if (!roomId) return;
    chatCancelBtn.disabled = true;
    try {
      await client.cancelRoom(roomId);
    } catch (error) {
      showComposerError(error?.message || uiText("응답을 중단하지 못했어요."));
    } finally {
      chatCancelBtn.disabled = false;
    }
  });

  loadMoreBtn.addEventListener("click", () => void loadOlderMessages());

  mentionChipsEl.addEventListener("click", (event) => {
    const chip = event.target.closest("[data-mention]");
    if (!chip) return;
    const mention = chip.dataset.mention;
    const prefix = composerInput.value && !/\s$/.test(composerInput.value) ? " " : "";
    composerInput.value = `${composerInput.value}${prefix}${mention} `;
    composerInput.focus();
  });

  composerInput.addEventListener("input", () => {
    composerInput.style.height = "auto";
    composerInput.style.height = `${Math.min(composerInput.scrollHeight, 140)}px`;
  });

  composerForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const roomId = store.getState().activeRoomId;
    const text = composerInput.value.trim();
    if (!roomId || !text || sending) return;
    if (text.length > MAX_MESSAGE_CHARS) {
      showComposerError(uiText`메시지는 최대 ${MAX_MESSAGE_CHARS}자까지 보낼 수 있어요.`);
      return;
    }
    sending = true;
    sendBtn.disabled = true;
    showComposerError("");
    try {
      const res = await client.sendMessage(roomId, { text });
      if (res?.message) store.addOrUpdateMessage(res.message);
      composerInput.value = "";
      composerInput.style.height = "auto";
      scrollToBottom();
    } catch (error) {
      showComposerError(error?.message || uiText("메시지를 보내지 못했어요."));
    } finally {
      sending = false;
      sendBtn.disabled = false;
    }
  });

  // Expose native Android callbacks
  globalThis.codepetRemote = {
    onQrScanned: (raw) => {
      pairInput.value = String(raw || "");
      void submitPairing(raw);
    },
    onTailnetStatus: (statusJson) => {
      renderTailnetStatus(statusJson);
    },
    openRoom: (roomId) => {
      if (roomId && client.getToken()) void openRoom(roomId);
    },
    goBack: () => {
      if (!scannerModal.hidden) {
        stopScanner();
        return true;
      }
      if (!viewChat.hidden) {
        store.setActiveRoom(null);
        setScreen("rooms");
        return true;
      }
      return false;
    },
    reconnect: () => streamHandle?.reconnectNow(),
  };

  // Bootstrap
  pairDeviceName.value = defaultDeviceName();
  if (androidBridge?.connectTailnet) {
    pairBaseUrl.type = "text";
    pairBaseUrl.placeholder = "codepet-pc.example.ts.net";
    document.getElementById("pair-address-label").textContent = uiText("PC 원격 주소");
  } else {
    pairBaseUrl.value = defaultBaseUrl();
  }
  if (typeof androidBridge?.getTailnetStatus === "function") {
    try { renderTailnetStatus(androidBridge.getTailnetStatus()); } catch {}
  }
  const saved = loadSavedSession();
  if (saved?.token) {
    void connectWithSaved(saved);
  } else {
    setScreen("pair");
  }
})();
