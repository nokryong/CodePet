(() => {
  const {
    createRemoteClient,
    parsePairingQr,
    parseTailnetAddress,
    normalizeBaseUrl,
    emoticonAssetPath,
    BUNDLED_EMOTES,
    MAX_MESSAGE_CHARS,
    MAX_IMAGE_BYTES,
    ALLOWED_IMAGE_TYPES,
  } = globalThis.codepetRemoteClient;
  const { renderMarkdownInto } = globalThis.codepetRemoteMarkdown;
  const {
    createRemoteState,
    getPairingKey,
    loadPcRegistry,
    savePcRegistry,
    upsertPcRecord,
    removePcRecord,
  } = globalThis.codepetRemoteState;
  const uiText = globalThis.uiText ?? ((strings, ...values) => Array.isArray(strings)
    ? strings.reduce((text, part, index) => text + part + (values[index] ?? ""), "")
    : String(strings ?? ""));
  const androidBridge = globalThis.CodePetAndroid || null;
  const isDesktop = location.protocol === "codepet-remote:" && location.host === "desktop";
  const query = new URLSearchParams(location.search);
  const embedHost = isDesktop && query.get("embed") === "1" ? parseTailnetAddress(query.get("pc"))?.host : null;
  const { selectAndroidUpdate } = globalThis.codepetRemoteAppUpdate;

  const THEME_STORAGE_KEY = "codepet.remote.theme.v1";
  const BUNDLED_AVATARS = Object.freeze({
    claude: "./avatar-claude.png",
    codex: "./avatar-gpt.png",
    agy: "./avatar-gemini.png",
    gemini: "./avatar-gemini.png",
  });
  const EMOTE_FOLDER_BY_AGENT = Object.freeze({
    claude: "claude",
    codex: "gpt",
    agy: "gemini",
    gemini: "gemini",
  });
  const INLINE_EMOTE_TAG = /\[\[CODEPET_EMOTE:([^\]\r\n]{1,40})\]\]/g;

  const store = createRemoteState();
  const expandedProjectsByPc = new Map();
  let registry = loadPcRegistry(globalThis.localStorage);
  let connectEpoch = 0;
  let offlineRetryTimer = null;
  let sseReconnectFailures = 0;
  let addingNewPc = false;
  let activeConnectKey = null;
  let desktopPeerIds = new Map();

  let client = createRemoteClient();
  let supportsRoomActions = false;
  let supportsHostActions = false;

  let streamHandle = null;
  let scannerStream = null;
  let scannerRaf = null;
  let cameraSession = null;
  let sending = false;
  let uploading = false;
  let loadingMore = false;
  let memoryScope = "user";
  let memorySearchTimer = null;
  let globalSearchTimer = null;
  let activeTraceId = null;
  let activeTraceOffset = 0;
  let activeTraceEvents = [];
  const busyApprovals = new Set();

  // DOM refs
  const viewPair = document.getElementById("view-pair");
  const viewRooms = document.getElementById("view-rooms");
  const viewChat = document.getElementById("view-chat");
  const viewDeviceRoom = document.getElementById("view-device-room");
  const deviceRoomEntryBtn = document.getElementById("btn-device-room");
  let deviceRoomView = null;
  let deviceRoomClient = null;

  const pairNav = document.getElementById("pair-nav");
  const pairCancelBtn = document.getElementById("btn-pair-cancel");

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
  const desktopPeerSelect = document.getElementById("pair-desktop-peer");
  const desktopPeerStatus = document.getElementById("pair-desktop-status");
  const desktopRefreshBtn = document.getElementById("pair-desktop-refresh");

  const roomsConnDot = document.getElementById("rooms-conn-dot");
  const roomsPcName = document.getElementById("rooms-pc-name");
  const roomsConnLabel = document.getElementById("rooms-conn-label");
  const newRoomBtn = document.getElementById("btn-new-room");
  const openSearchBtn = document.getElementById("btn-open-search");
  const openMemoriesBtn = document.getElementById("btn-open-memories");
  const roomsRefreshBtn = document.getElementById("btn-rooms-refresh");
  const appSettingsBtn = document.getElementById("btn-app-settings");
  const disconnectBtn = document.getElementById("btn-disconnect");
  const sheetAppSettings = document.getElementById("sheet-app-settings");
  const themeModeGroup = document.getElementById("theme-mode-group");
  const settingsPcList = document.getElementById("settings-pc-list");
  const settingsAddPcBtn = document.getElementById("btn-settings-add-pc");
  const pcSwitcherBar = document.getElementById("pc-switcher-bar");
  const usageMiniBar = document.getElementById("usage-mini-bar");
  const projectFilterBar = document.getElementById("project-filter-bar");
  const globalApprovalsEl = document.getElementById("global-approvals");
  const pcOfflineCard = document.getElementById("pc-offline-card");
  const pcOfflineTitle = document.getElementById("pc-offline-title");
  const pcOfflineText = document.getElementById("pc-offline-text");
  const pcRetryBtn = document.getElementById("btn-pc-retry");
  const pcRepairBtn = document.getElementById("btn-pc-repair");
  const roomsEmptyEl = document.getElementById("rooms-empty");
  const roomListEl = document.getElementById("room-list");

  const chatBackBtn = document.getElementById("btn-chat-back");
  const chatConnDot = document.getElementById("chat-conn-dot");
  const chatRoomTitle = document.getElementById("chat-room-title");
  const chatRoomSubtitle = document.getElementById("chat-room-subtitle");
  const chatCancelBtn = document.getElementById("btn-chat-cancel");
  const chatDiscussBtn = document.getElementById("btn-chat-discuss");
  const chatTracesBtn = document.getElementById("btn-chat-traces");
  const chatMemoriesBtn = document.getElementById("btn-chat-memories");
  const chatSettingsBtn = document.getElementById("btn-chat-settings");
  const roomApprovalsEl = document.getElementById("room-approvals");
  const chatScrollEl = document.getElementById("chat-scroll");
  const loadMoreBtn = document.getElementById("btn-load-more");
  const messageListEl = document.getElementById("message-list");
  const liveStepsHost = document.getElementById("live-steps-host");
  const turnStatusBar = document.getElementById("turn-status-bar");
  const turnQueueBar = document.getElementById("turn-queue-bar");

  const replyBar = document.getElementById("reply-bar");
  const replyBarAuthor = document.getElementById("reply-bar-author");
  const replyBarExcerpt = document.getElementById("reply-bar-excerpt");
  const replyCancelBtn = document.getElementById("btn-reply-cancel");
  const attachmentStrip = document.getElementById("attachment-strip");
  const selectedSkillsStrip = document.getElementById("selected-skills-strip");
  const mentionChipsEl = document.getElementById("mention-chips");
  const composerError = document.getElementById("composer-error");
  const composerForm = document.getElementById("composer-form");
  const composerFileInput = document.getElementById("composer-file-input");
  const attachImageBtn = document.getElementById("btn-attach-image");
  const openCameraBtn = document.getElementById("btn-open-camera");
  const openSkillsBtn = document.getElementById("btn-open-skills");
  const composerInput = document.getElementById("composer-input");
  const sendBtn = document.getElementById("btn-send");

  // Sheets & modals
  const sheetSearch = document.getElementById("sheet-search");
  const globalSearchInput = document.getElementById("global-search-input");
  const searchError = document.getElementById("search-error");
  const searchEmpty = document.getElementById("search-empty");
  const searchResultList = document.getElementById("search-result-list");

  const sheetTraces = document.getElementById("sheet-traces");
  const traceBackBtn = document.getElementById("btn-trace-back");
  const tracesSheetTitle = document.getElementById("traces-sheet-title");
  const tracesError = document.getElementById("traces-error");
  const tracesEmpty = document.getElementById("traces-empty");
  const traceList = document.getElementById("trace-list");
  const traceDetail = document.getElementById("trace-detail");
  const traceEventsList = document.getElementById("trace-events-list");
  const traceMoreBtn = document.getElementById("btn-trace-more");

  const sheetSkills = document.getElementById("sheet-skills");
  const skillsEmpty = document.getElementById("skills-empty");
  const skillsList = document.getElementById("skills-list");
  const sheetNewRoom = document.getElementById("sheet-new-room");
  const newRoomForm = document.getElementById("new-room-form");
  const newRoomProject = document.getElementById("new-room-project");
  const newRoomTitle = document.getElementById("new-room-title");
  const newRoomError = document.getElementById("new-room-error");
  const newRoomSubmitBtn = document.getElementById("btn-new-room-submit");

  const sheetRoomSettings = document.getElementById("sheet-room-settings");
  const roomRenameForm = document.getElementById("room-rename-form");
  const settingsRoomTitle = document.getElementById("settings-room-title");
  const settingsPermissionGroup = document.getElementById("settings-permission-group");
  const settingsAgentList = document.getElementById("settings-agent-list");
  const roomSettingsError = document.getElementById("room-settings-error");
  const settingsRoomManage = document.getElementById("settings-room-manage");
  const roomChangesBtn = document.getElementById("btn-room-changes");
  const roomArchiveBtn = document.getElementById("btn-room-archive");

  const sheetChanges = document.getElementById("sheet-changes");
  const changesTitle = document.getElementById("changes-sheet-title");
  const changesBackBtn = document.getElementById("btn-changes-back");
  const changesError = document.getElementById("changes-error");
  const changesEmpty = document.getElementById("changes-empty");
  const changesFileList = document.getElementById("changes-file-list");
  const changesDiff = document.getElementById("changes-diff");

  const sheetMemories = document.getElementById("sheet-memories");
  const memoryScopeTabs = document.getElementById("memory-scope-tabs");
  const memoryProjectSelect = document.getElementById("memory-project-select");
  const memorySearchInput = document.getElementById("memory-search-input");
  const memoriesError = document.getElementById("memories-error");
  const memoriesEmpty = document.getElementById("memories-empty");
  const memoryList = document.getElementById("memory-list");

  const lightboxModal = document.getElementById("lightbox-modal");
  const lightboxTitle = document.getElementById("lightbox-title");
  const lightboxImg = document.getElementById("lightbox-img");
  const lightboxCloseBtn = document.getElementById("btn-lightbox-close");
  const lightboxStage = document.getElementById("lightbox-stage");

  const scannerModal = document.getElementById("scanner-modal");
  const scannerCloseBtn = document.getElementById("btn-scanner-close");
  const scannerVideo = document.getElementById("scanner-video");
  const updateSheet = document.getElementById("sheet-app-update");
  const updateStatus = document.getElementById("app-update-status");
  const installUpdateBtn = document.getElementById("btn-install-app-update");
  let checkingAppUpdate = false;
  let lastAppUpdateCheck = 0;
  let updateVersion = null;
  let appInstallStatus = "idle";
  const cameraModal = document.getElementById("camera-modal");
  const cameraCloseBtn = document.getElementById("btn-camera-close");
  const cameraVideo = document.getElementById("camera-video");
  const cameraCaptureBtn = document.getElementById("btn-camera-capture");

  function syncRegistryStore() {
    savePcRegistry(globalThis.localStorage, registry);
    store.setPcs(registry.pcs, embedHost ? getActivePc()?.key : registry.activeKey);
  }

  function latestRegistry() {
    return isDesktop ? loadPcRegistry(globalThis.localStorage) : registry;
  }

  function getActivePc() {
    if (embedHost) return registry.pcs.find(pc => pc.host?.toLowerCase() === embedHost) || null;
    if (!registry.pcs.length) return null;
    return registry.pcs.find((pc) => pc.key === registry.activeKey) || registry.pcs[0];
  }

  function clearOfflineRetry() {
    if (offlineRetryTimer !== null) {
      clearTimeout(offlineRetryTimer);
      offlineRetryTimer = null;
    }
  }

  function createMonitorIcon() {
    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("viewBox", "0 0 20 20");
    svg.setAttribute("fill", "none");
    svg.setAttribute("aria-hidden", "true");
    svg.classList.add("pc-pill-icon");
    const screen = document.createElementNS(svgNS, "rect");
    screen.setAttribute("x", "2.5");
    screen.setAttribute("y", "3.5");
    screen.setAttribute("width", "15");
    screen.setAttribute("height", "10.5");
    screen.setAttribute("rx", "2");
    screen.setAttribute("stroke", "currentColor");
    screen.setAttribute("stroke-width", "1.6");
    const stand = document.createElementNS(svgNS, "path");
    stand.setAttribute("d", "M7 17h6M10 14v3");
    stand.setAttribute("stroke", "currentColor");
    stand.setAttribute("stroke-width", "1.6");
    stand.setAttribute("stroke-linecap", "round");
    svg.append(screen, stand);
    return svg;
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
    if (connection === "offline") return uiText("연결할 수 없음");
    if (connection === "unauthorized") return uiText("재연결 필요");
    return uiText("연결 끊김");
  }

  function permissionText(mode) {
    if (mode === "workspace-write") return uiText("수정 허용");
    if (mode === "workspace-read") return uiText("읽기 허용");
    return uiText("대화 전용");
  }

  function agentDisplayName(agent) {
    if (agent === "claude") return uiText("클");
    if (agent === "codex") return uiText("짚");
    if (agent === "agy") return uiText("젬");
    if (agent === "user") return uiText("나");
    return String(agent || "");
  }

  function agentKeyFor(author, room = null) {
    if (author === "claude" || author === "codex" || author === "agy") return author;
    const found = room?.agents?.find((entry) => entry.id === author || entry.providerId === author);
    if (found?.providerId) return found.providerId;
    return author || "";
  }

  function createAvatarElement(providerId, displayName, { small = false, extraSmall = false, avatarUrl = null } = {}) {
    const ring = document.createElement("span");
    const custom = avatarUrl && avatarUrl !== `v1/assets/avatars/${EMOTE_FOLDER_BY_AGENT[providerId]}.png`;
    const known = !custom && ["claude", "codex", "agy"].includes(providerId) ? ` avatar-${providerId}` : "";
    const sizeCls = extraSmall ? " avatar-xs" : small ? " avatar-sm" : "";
    ring.className = `avatar-ring${known}${sizeCls}`;
    ring.setAttribute("aria-hidden", "true");

    const bundled = custom ? null : BUNDLED_AVATARS[providerId];
    if (bundled) {
      const img = document.createElement("img");
      img.src = bundled;
      img.alt = "";
      img.addEventListener("error", () => {
        if (avatarUrl && !img.dataset.retriedRemote) {
          img.dataset.retriedRemote = "1";
          hydrateAuthImage(img, avatarUrl, {
            auth: false,
            fallbackText: String(displayName || providerId || "?").slice(0, 1),
            fallbackTarget: ring,
          });
          return;
        }
        img.remove();
        ring.textContent = String(displayName || providerId || "?").slice(0, 1);
      });
      ring.append(img);
      return ring;
    }

    if (avatarUrl) {
      const img = document.createElement("img");
      img.alt = "";
      ring.append(img);
      hydrateAuthImage(img, avatarUrl, { auth: false, fallbackText: String(displayName || "?").slice(0, 1), fallbackTarget: ring });
      return ring;
    }

    ring.textContent = String(displayName || providerId || "?").slice(0, 1);
    return ring;
  }

  function hydrateAuthImage(img, relativeUrl, { auth = true, fallbackText = "", fallbackTarget = null } = {}) {
    if (!relativeUrl) return;
    img.dataset.assetUrl = relativeUrl;
    client.fetchBlobUrl(relativeUrl, { auth }).then((blobUrl) => {
      if (img.dataset.assetUrl === relativeUrl) {
        img.src = blobUrl;
      }
    }).catch(() => {
      if (fallbackTarget) {
        img.remove();
        fallbackTarget.textContent = fallbackText;
      }
    });
  }

  function openLightbox(src, title = "") {
    if (!src) return;
    lightboxTitle.textContent = title || "";
    lightboxImg.src = src;
    lightboxModal.hidden = false;
  }

  function closeLightbox() {
    lightboxModal.hidden = true;
    lightboxImg.removeAttribute("src");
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
    if (screen !== "chat") stopPhotoCamera();
    if (screen !== "deviceRoom") deviceRoomView?.close();
    viewPair.hidden = screen !== "pair";
    viewRooms.hidden = screen !== "rooms";
    viewChat.hidden = screen !== "chat";
    if (viewDeviceRoom) viewDeviceRoom.hidden = screen !== "deviceRoom";
    if (screen === "rooms") updateDeviceRoomEntry();
  }

  const sheetConfirm = document.getElementById("sheet-confirm");
  const confirmSheetTitle = document.getElementById("confirm-sheet-title");
  const confirmSheetMessage = document.getElementById("confirm-sheet-message");
  const confirmCancelBtn = document.getElementById("btn-confirm-cancel");
  const confirmOkBtn = document.getElementById("btn-confirm-ok");
  const confirmCloseBtn = document.getElementById("btn-confirm-close");
  let activeConfirmResolver = null;

  function settleConfirmDialog(result) {
    if (!sheetConfirm || sheetConfirm.hidden) return false;
    sheetConfirm.hidden = true;
    const resolve = activeConfirmResolver;
    activeConfirmResolver = null;
    resolve?.(result);
    return true;
  }

  function openConfirmDialog({ title, message, confirmLabel = uiText("확인"), cancelLabel = uiText("취소"), danger = false, alertOnly = false } = {}) {
    if (!sheetConfirm || !confirmSheetMessage || !confirmOkBtn) {
      return Promise.resolve(false);
    }
    if (activeConfirmResolver) settleConfirmDialog(false);
    return new Promise((resolve) => {
      activeConfirmResolver = resolve;
      if (confirmSheetTitle) confirmSheetTitle.textContent = title || uiText("확인");
      confirmSheetMessage.textContent = String(message || "");
      confirmOkBtn.textContent = confirmLabel;
      confirmOkBtn.classList.toggle("btn-danger", Boolean(danger));
      confirmOkBtn.classList.toggle("btn-primary", !danger);
      if (confirmCancelBtn) {
        confirmCancelBtn.hidden = Boolean(alertOnly);
        confirmCancelBtn.textContent = cancelLabel;
      }
      sheetConfirm.hidden = false;
      confirmOkBtn.focus();
    });
  }

  function remoteConfirm(message, options = {}) {
    return openConfirmDialog({ ...options, message, alertOnly: false });
  }

  function remoteAlert(message, options = {}) {
    return openConfirmDialog({ ...options, message, alertOnly: true }).then(() => undefined);
  }

  confirmCancelBtn?.addEventListener("click", () => settleConfirmDialog(false));
  confirmCloseBtn?.addEventListener("click", () => settleConfirmDialog(false));
  confirmOkBtn?.addEventListener("click", () => settleConfirmDialog(true));
  sheetConfirm?.addEventListener("click", (event) => {
    if (event.target === sheetConfirm) settleConfirmDialog(false);
  });
  globalThis.codepetRemoteDialog = {
    confirm: (opts) => (typeof opts === "string" ? remoteConfirm(opts) : remoteConfirm(opts?.message || "", opts)),
    alert: (opts) => (typeof opts === "string" ? remoteAlert(opts) : remoteAlert(opts?.message || "", opts)),
  };

  function deviceRoomRequest() {
    if (deviceRoomClient) return deviceRoomClient;
    const factory = globalThis.createDeviceRoomClient;
    if (typeof factory !== "function") return null;
    const created = factory({ latestRegistry, resolveTailnetBaseUrl, createRemoteClient });
    if (typeof created === "function") {
      deviceRoomClient = created;
    } else if (typeof created?.request === "function") {
      const fn = created.request.bind(created);
      if (typeof created.subscribe === "function") fn.subscribe = created.subscribe.bind(created);
      deviceRoomClient = fn;
    } else {
      deviceRoomClient = null;
    }
    return deviceRoomClient;
  }

  function updateDeviceRoomEntry() {
    if (!deviceRoomEntryBtn) return;
    // The desktop window has its own sidebar entry, so only the phone shows this one.
    deviceRoomEntryBtn.hidden = isDesktop || Boolean(embedHost) || !viewDeviceRoom || !globalThis.codepetDeviceRoom
      || typeof globalThis.createDeviceRoomClient !== "function" || latestRegistry().pcs.length === 0;
  }

  function openDeviceRoom() {
    if (!viewDeviceRoom || !globalThis.codepetDeviceRoom) return;
    if (!deviceRoomView) {
      const request = deviceRoomRequest();
      if (!request) return;
      const subscribe = typeof request.subscribe === "function"
        ? (listener) => request.subscribe(listener)
        : null;
      deviceRoomView = globalThis.codepetDeviceRoom.mount({
        root: viewDeviceRoom,
        request,
        subscribe,
        onBack: () => setScreen("rooms"),
        platform: "mobile",
        renderMarkdown(node, text, message, agent) {
          const parts = message.contentParts;
          const body = Array.isArray(parts) ? parts.filter(p => p.type === "text").map(p => p.text).join("\n\n") : text;
          renderMarkdownInto(node, body, document, { copyLabel: uiText("복사") });
          if (Array.isArray(parts)) appendChatEmoticons(node, parts.filter(p => p.type === "emoticon").slice(0, 1), agent?.providerId, agent);
        },
      });
    }
    setScreen("deviceRoom");
    void deviceRoomView.open();
  }

  function isNearBottom() {
    return chatScrollEl.scrollHeight - chatScrollEl.scrollTop - chatScrollEl.clientHeight < 84;
  }

  function scrollToBottom() {
    chatScrollEl.scrollTop = chatScrollEl.scrollHeight;
  }

  async function copyToClipboard(text, buttonEl = null) {
    const value = String(text || "");
    if (!value) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      } else {
        const ta = document.createElement("textarea");
        ta.value = value;
        ta.className = "sr-only";
        document.body.append(ta);
        ta.select();
        document.execCommand("copy");
        ta.remove();
      }
      if (buttonEl) {
        const orig = buttonEl.textContent;
        buttonEl.textContent = uiText("복사됨");
        setTimeout(() => {
          buttonEl.textContent = orig;
        }, 1200);
      }
    } catch {}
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

  function renderProjectFilters(state) {
    const hasUngrouped = state.rooms.some((room) => !room.projectId && !room.projectName);
    if (!state.projects.length) {
      projectFilterBar.hidden = true;
      projectFilterBar.replaceChildren();
      return;
    }
    projectFilterBar.hidden = false;
    const chips = [
      { id: "all", label: uiText("전체") },
      ...state.projects.map((project) => ({ id: project.id, label: project.name })),
      ...(hasUngrouped ? [{ id: "none", label: uiText("일반") }] : []),
    ];
    const buttons = chips.map((item) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `filter-chip${state.projectFilter === item.id ? " is-active" : ""}`;
      btn.textContent = item.label;
      btn.addEventListener("click", () => store.setProjectFilter(item.id));
      return btn;
    });
    projectFilterBar.replaceChildren(...buttons);
  }

  function filteredRooms(state) {
    if (state.projectFilter === "all") return state.rooms;
    if (state.projectFilter === "none") return state.rooms.filter((room) => !room.projectId && !room.projectName);
    return state.rooms.filter((room) => room.projectId === state.projectFilter);
  }

  const STEP_SVG_NS = "http://www.w3.org/2000/svg";
  const LIVE_STEPS_PREVIEW = 3;
  const STEP_TYPE_ICONS = Object.freeze({
    read: ["M4 2.5h5.5L12.5 5.5v8a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1Z", "M9.5 2.5v3h3", "M5.5 8.5h5", "M5.5 11h3.5"],
    edit: ["M11.2 2.6a1.5 1.5 0 0 1 2.2 2.2L6.1 12.1 2.8 13.2 3.9 9.9 11.2 2.6Z", "M9.7 4.1 11.9 6.3"],
    write: ["M4 2.5h5.5L12.5 5.5v8a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1Z", "M8 7v4", "M6 9h4"],
    delete: ["M3 4.5h10", "M6 4.5V3.2a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.3", "M4.5 4.5 5.1 12.6a1.2 1.2 0 0 0 1.2 1.1h3.4a1.2 1.2 0 0 0 1.2-1.1l.6-8.1"],
    command: ["M3 4.5 6.8 8 3 11.5", "M8 11.5h5"],
    search: ["M7.2 11.7a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9Z", "M10.6 10.6 13.5 13.5"],
    web: ["M8 13.5a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11Z", "M2.5 8h11", "M8 2.5c1.7 1.6 2.5 3.4 2.5 5.5S9.7 11.9 8 13.5C6.3 11.9 5.5 10.1 5.5 8S6.3 4.1 8 2.5Z"],
    plan: ["M3.2 4.5h1.5", "M6.8 4.5h6", "M3.2 8h1.5", "M6.8 8h6", "M3.2 11.5h1.5", "M6.8 11.5h6"],
    agent: ["M6 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z", "M11 7.8a1.7 1.7 0 1 0 0-3.4 1.7 1.7 0 0 0 0 3.4Z", "M2.5 12.8c.4-1.9 1.8-3 3.5-3s3.1 1.1 3.5 3", "M9.5 12.8c.3-1.4 1.2-2.2 2.5-2.2.9 0 1.7.4 2.2 1.2"],
    think: ["M8 2.5a4 4 0 0 0-2.2 7.3c.5.4.7.9.7 1.5h3c0-.6.2-1.1.7-1.5A4 4 0 0 0 8 2.5Z", "M6.5 13.3h3"],
    tool: ["M10.8 2.7a3.2 3.2 0 0 0-3.8 4.2L3.1 10.8a1.5 1.5 0 0 0 2.1 2.1l3.9-3.9a3.2 3.2 0 0 0 4.2-3.8l-1.9 1.9-1.5-.4-.4-1.5 1.3-2.5Z"],
  });
  const expandedLiveStepKeys = new Set();

  function remoteStepVerb(type) {
    switch (type) {
      case "read": return uiText("읽음");
      case "edit": return uiText("수정");
      case "write": return uiText("작성");
      case "delete": return uiText("삭제");
      case "command": return uiText("실행");
      case "search": return uiText("검색");
      case "web": return uiText("웹");
      case "plan": return uiText("계획");
      case "agent": return uiText("하위 작업");
      case "think": return uiText("생각");
      default: return uiText("도구");
    }
  }

  function normalizeRemoteStep(raw, idx) {
    if (!raw || typeof raw !== "object") return null;
    const rawType = typeof raw.type === "string" ? raw.type.trim().toLowerCase() : "";
    const type = Object.hasOwn(STEP_TYPE_ICONS, rawType) ? rawType : "tool";
    const rawStatus = String(raw.status ?? raw.state ?? "").trim().toLowerCase();
    const status = rawStatus === "done" || rawStatus === "completed" || rawStatus === "ok"
      ? "done"
      : rawStatus === "failed" || rawStatus === "error" || rawStatus === "canceled" || rawStatus === "cancelled"
        ? "failed"
        : "running";
    const tool = typeof raw.tool === "string" && raw.tool.trim()
      ? raw.tool.trim()
      : typeof raw.toolName === "string" && raw.toolName.trim()
        ? raw.toolName.trim()
        : "";
    const target = typeof raw.target === "string" && raw.target.trim()
      ? raw.target.trim()
      : typeof raw.summary === "string" && raw.summary.trim()
        ? raw.summary.trim()
        : "";
    const detail = typeof raw.detail === "string" && raw.detail.trim() ? raw.detail.trim() : "";
    return { id: raw.id || `step-${idx}`, type, status, tool, target, detail };
  }

  function createStepSvg(className, paths, ariaLabel = null) {
    const svg = document.createElementNS(STEP_SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("class", className);
    if (ariaLabel) {
      svg.setAttribute("role", "img");
      svg.setAttribute("aria-label", ariaLabel);
    } else {
      svg.setAttribute("aria-hidden", "true");
    }
    for (const d of paths) {
      const p = document.createElementNS(STEP_SVG_NS, "path");
      p.setAttribute("d", d);
      svg.append(p);
    }
    return svg;
  }

  function buildRemoteStepRow(step) {
    const li = document.createElement("li");
    li.className = `step-item is-${step.status} is-type-${step.type}`;

    const badge = document.createElement("span");
    badge.className = `step-state is-${step.status}`;
    if (step.status === "running") {
      badge.append(createStepSvg("step-spinner", ["M8 2.2a5.8 5.8 0 1 1-4.9 2.7"], uiText("실행 중")));
    } else if (step.status === "failed") {
      badge.append(createStepSvg("step-state-svg", ["M4.5 4.5 11.5 11.5", "M11.5 4.5 4.5 11.5"], uiText("실패")));
    } else {
      badge.append(createStepSvg("step-state-svg", ["M3.2 8.3 6.5 11.5 12.8 4.8"], uiText("완료")));
    }

    const iconWrap = document.createElement("span");
    iconWrap.className = "step-type-icon";
    iconWrap.append(createStepSvg("step-type-svg", STEP_TYPE_ICONS[step.type] || STEP_TYPE_ICONS.tool));

    const verb = document.createElement("strong");
    verb.className = "step-verb";
    verb.textContent = remoteStepVerb(step.type);

    li.append(badge, iconWrap, verb);

    const displayTarget = step.target || step.tool;
    if (displayTarget) {
      const targetEl = document.createElement("span");
      targetEl.className = "step-summary";
      targetEl.textContent = displayTarget;
      targetEl.title = displayTarget;
      li.append(targetEl);
    }
    if (step.detail) {
      const detailEl = document.createElement("span");
      detailEl.className = "step-detail";
      detailEl.textContent = step.detail;
      li.append(detailEl);
    }
    return li;
  }

  function buildStepsDetails(rawSteps, { title = "", open = false, className = "msg-steps", liveKey = null } = {}) {
    const steps = (Array.isArray(rawSteps) ? rawSteps : []).map(normalizeRemoteStep).filter(Boolean);
    const failedCount = steps.filter((step) => step.status === "failed").length;

    if (liveKey) {
      const card = document.createElement("div");
      card.className = `${className}${failedCount > 0 ? " has-failed" : ""}`;
      card.setAttribute("role", "region");
      card.setAttribute("aria-label", title || uiText("진행 중인 작업 단계"));

      if (title) {
        const head = document.createElement("div");
        head.className = "steps-card-head";
        const label = document.createElement("span");
        label.textContent = title;
        head.append(label);
        card.append(head);
      }

      const list = document.createElement("ul");
      list.className = "steps-list";

      const renderLiveList = () => {
        const expanded = expandedLiveStepKeys.has(liveKey);
        const hasOverflow = steps.length > LIVE_STEPS_PREVIEW;
        const visible = !hasOverflow || expanded ? steps : steps.slice(-LIVE_STEPS_PREVIEW);
        list.replaceChildren(...visible.map(buildRemoteStepRow));
        if (toggleBtn) {
          toggleBtn.hidden = !hasOverflow;
          toggleBtn.setAttribute("aria-expanded", String(expanded));
          toggleBtn.textContent = expanded ? uiText("접기") : uiText`전체 보기 (${steps.length}단계)`;
        }
      };

      const toggleBtn = document.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "steps-toggle-btn";
      toggleBtn.addEventListener("click", () => {
        if (expandedLiveStepKeys.has(liveKey)) expandedLiveStepKeys.delete(liveKey);
        else expandedLiveStepKeys.add(liveKey);
        renderLiveList();
      });

      renderLiveList();
      card.append(list, toggleBtn);
      return card;
    }

    const details = document.createElement("details");
    details.className = `${className}${failedCount > 0 ? " has-failed" : ""}`;
    if (open) details.open = true;

    const summary = document.createElement("summary");
    const label = document.createElement("span");
    label.className = "steps-summary-label";
    label.textContent = title || uiText`${steps.length}단계 작업함`;
    summary.append(label);

    if (failedCount > 0) {
      const failPill = document.createElement("span");
      failPill.className = "steps-fail-pill";
      failPill.textContent = uiText`실패 ${failedCount}건`;
      summary.append(failPill);
    }

    const chevron = document.createElement("span");
    chevron.className = "steps-chevron";
    chevron.setAttribute("aria-hidden", "true");
    chevron.append(createStepSvg("steps-chevron-svg", ["M6 3.5 10.5 8 6 12.5"]));
    summary.append(chevron);

    const list = document.createElement("ul");
    list.className = "steps-list";
    for (const step of steps) {
      list.append(buildRemoteStepRow(step));
    }
    details.append(summary, list);
    return details;
  }

  function loadThemeMode() {
    try {
      const saved = globalThis.localStorage?.getItem(THEME_STORAGE_KEY);
      if (saved === "light" || saved === "dark" || saved === "system") return saved;
    } catch {}
    return "system";
  }

  // The Android app reports the device's light/dark mode directly. Its WebView may not update
  // prefers-color-scheme while the app stays open, so the native value wins when it is available.
  function nativeSystemDark() {
    const bridge = globalThis.CodePetAndroid;
    if (typeof bridge?.isSystemDark !== "function") return null;
    try { return Boolean(bridge.isSystemDark()); } catch { return null; }
  }

  function applyThemeMode(mode) {
    const clean = mode === "light" || mode === "dark" ? mode : "system";
    try {
      globalThis.localStorage?.setItem(THEME_STORAGE_KEY, clean);
    } catch {}
    const nativeDark = clean === "system" ? nativeSystemDark() : null;
    const isDark = clean === "dark" || (clean === "system" && (nativeDark ?? Boolean(globalThis.matchMedia?.("(prefers-color-scheme: dark)")?.matches)));
    if (clean === "system" && nativeDark === null) {
      delete document.documentElement.dataset.colorMode;
    } else {
      document.documentElement.dataset.colorMode = isDark ? "dark" : "light";
    }
    try { globalThis.CodePetAndroid?.setSystemBarsDark?.(isDark); } catch {}
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      const pageBg = getComputedStyle(document.documentElement).getPropertyValue("--page").trim();
      if (pageBg) metaTheme.setAttribute("content", pageBg);
    }
    if (themeModeGroup) {
      for (const btn of themeModeGroup.querySelectorAll("[data-theme-mode]")) {
        btn.classList.toggle("is-active", btn.dataset.themeMode === clean);
      }
    }
  }

  function createFolderIcon() {
    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("aria-hidden", "true");
    svg.classList.add("ui-icon");
    const path = document.createElementNS(svgNS, "path");
    path.setAttribute("d", "M2.2 4.2h4l1.2 1.5h6.4v6.6H2.2z");
    svg.append(path);
    return svg;
  }

  function extractFallbackEmoticons(rawText, providerKey) {
    const text = String(rawText || "");
    if (!text.includes("[[CODEPET_EMOTE:")) return { text, emoticons: [] };
    const folder = EMOTE_FOLDER_BY_AGENT[providerKey] || providerKey;
    const found = [];
    INLINE_EMOTE_TAG.lastIndex = 0;
    const stripped = text.replace(INLINE_EMOTE_TAG, (_match, rawKey) => {
      const key = String(rawKey || "").trim();
      if (key && found.length < 1) {
        found.push({ key, folder, file: `${key}.webp` });
      }
      return "";
    }).replace(/\n{3,}/g, "\n\n").trim();
    return { text: stripped, emoticons: found };
  }

  function resolveBundledEmoteSrc(emote, fallbackProvider) {
    const key = String(emote?.key || "").trim();
    const folder = emote?.folder || EMOTE_FOLDER_BY_AGENT[fallbackProvider];
    const bundled = BUNDLED_EMOTES.find(item => item.folder === folder && item.key === key);
    return bundled ? "./" + bundled.file : null;
  }

  function appendChatEmoticons(col, emoticonParts, providerKey, participant) {
    for (const saved of emoticonParts) {
      const character = participant?.character;
      const folder = EMOTE_FOLDER_BY_AGENT[character] || character;
      const emote = folder && saved.folder !== folder
        ? { key: saved.key, file: saved.file, folder } : saved;
      const bundledSrc = resolveBundledEmoteSrc(emote, providerKey);
      const assetPath = emoticonAssetPath(emote);
      if (!bundledSrc && !assetPath) continue;
      const wrap = document.createElement("div");
      wrap.className = "msg-emoticon-wrap";
      const img = document.createElement("img");
      img.className = "msg-emoticon-img";
      img.alt = emote.key || "";
      if (bundledSrc) {
        img.src = bundledSrc;
        if (assetPath) {
          img.addEventListener("error", () => {
            if (!img.dataset.retriedRemote) {
              img.dataset.retriedRemote = "1";
              hydrateAuthImage(img, assetPath, { auth: false });
            }
          });
        }
      } else {
        hydrateAuthImage(img, assetPath, { auth: false });
      }
      img.addEventListener("click", () => {
        if (img.src) openLightbox(img.src, emote.key || "");
      });
      wrap.append(img);
      col.append(wrap);
    }
  }

  function renderMentionChips(activeRoom) {
    const enabledAgents = Array.isArray(activeRoom?.agents)
      ? activeRoom.agents.filter((agent) => agent.enabled !== false)
      : [];
    const items = Array.isArray(activeRoom?.agents)
      ? enabledAgents.map((agent) => ({
          mention: `@${agent.mention || agent.name || agent.id}`,
          providerId: agent.providerId || agent.id,
          avatarUrl: agent.avatarUrl || null,
        }))
      : [
          { mention: "@클", providerId: "claude", avatarUrl: null },
          { mention: "@짚", providerId: "codex", avatarUrl: null },
          { mention: "@젬", providerId: "agy", avatarUrl: null },
        ];
    const buttons = items.map((item) => {
      const btn = document.createElement("button");
      btn.type = "button";
      const tone = ["claude", "codex", "agy"].includes(item.providerId) ? ` chip-${item.providerId}` : "";
      btn.className = `chip${tone}`;
      btn.dataset.mention = item.mention;
      btn.append(
        createAvatarElement(item.providerId, item.mention.slice(1), { extraSmall: true, avatarUrl: item.avatarUrl }),
        document.createTextNode(item.mention)
      );
      return btn;
    });
    mentionChipsEl.replaceChildren(...buttons);
  }

  let roomEditor = null;

  function effortName(id) {
    const labels = { default: uiText("CLI 설정"), minimal: uiText("최소"), low: uiText("낮음"),
      medium: uiText("중간"), high: uiText("높음"), xhigh: uiText("매우 높음"), max: uiText("최대"), ultra: uiText("극대") };
    return Object.hasOwn(labels, id) ? labels[id] : id;
  }

  function settingSwitch(label, on, action, hint = "", disabled = false) {
    const row = document.createElement("div");
    row.className = "room-setting-switch";
    const copy = document.createElement("div");
    copy.textContent = label;
    if (hint) {
      const note = document.createElement("small");
      note.textContent = hint;
      copy.append(note);
    }
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = `switch-btn${on ? " is-on" : ""}`;
    toggle.setAttribute("role", "switch");
    toggle.setAttribute("aria-label", label);
    toggle.setAttribute("aria-checked", String(on));
    toggle.textContent = on ? uiText("켜짐") : uiText("꺼짐");
    toggle.disabled = disabled;
    toggle.addEventListener("click", action);
    row.append(copy, toggle);
    return row;
  }

  function settingSelect(label, choices, current, inherited, change, disabled) {
    const field = document.createElement("label");
    field.className = "agent-config-field";
    const heading = document.createElement("span");
    heading.textContent = label;
    const select = document.createElement("select");
    if (inherited !== null) select.append(new Option(uiText`앱 기본값 따름 · ${inherited}`, ""));
    select.append(new Option(uiText("CLI 설정 따름"), "default"));
    for (const { id, label: title } of choices) {
      if (id && id !== "default") select.append(new Option(title || id, id));
    }
    if (current && current !== "default" && !choices.some(option => option.id === current)) {
      const stale = new Option(uiText`${current} (지원 확인 불가)`, current);
      stale.disabled = true;
      select.append(stale);
    }
    select.value = current;
    select.disabled = disabled;
    select.addEventListener("change", () => change(select.value));
    field.append(heading, select);
    return field;
  }

  function actionButton(label, disabled, action, primary = false) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `btn btn-compact ${primary ? "btn-primary" : "btn-ghost"}`;
    button.textContent = label;
    button.disabled = disabled;
    button.addEventListener("click", action);
    return button;
  }

  function participantField(label, control, locked) {
    const field = document.createElement("label");
    field.className = "agent-config-field";
    const title = document.createElement("span");
    title.textContent = label;
    control.disabled = locked;
    field.append(title, control);
    return field;
  }

  function renderParticipantPicker(editor, agents, locked) {
    const panel = document.getElementById("settings-participants");
    panel.hidden = !supportsRoomActions;
    panel.replaceChildren();
    if (panel.hidden) return;
    const actions = document.createElement("div");
    actions.className = "participant-actions";
    actions.append(actionButton(uiText("CLI 다시 탐지"), locked, () => void participantAction(editor, "providersRefresh")));
    if (!editor.accounts) {
      actions.append(actionButton(uiText("참가자 추가"), locked, () => void participantAction(editor, "accountsList"), true));
    } else {
      const accounts = editor.accounts.filter(account => !agents.some(agent => account.kind === "cli"
        ? agent.id === account.providerId
        : agent.providerId === (account.providerId || "codex") && agent.profileKey === account.key));
      if (accounts.length) {
        const select = document.createElement("select");
        accounts.forEach((account, index) => {
          const kind = account.kind === "cli" ? uiText("기본 CLI") : account.kind === "api" ? "API" : account.providerId;
          select.append(new Option(`${account.label || account.email || account.model || account.providerId} · ${kind}`, String(index)));
        });
        panel.append(participantField(uiText("참가자 추가 (CLI·로컬·API 모델)"), select, locked));
        actions.append(actionButton(uiText("추가"), locked, () => {
          const account = accounts[select.selectedIndex];
          if (account) void participantAction(editor, "agentAdd", {
            providerId: account.providerId || "codex", profileKey: account.kind === "cli" ? "" : account.key,
          });
        }, true));
      } else {
        const hint = document.createElement("small");
        hint.textContent = uiText("추가할 수 있는 참가자가 없어요.");
        panel.append(hint);
      }
      actions.append(actionButton(uiText("닫기"), locked, () => {
        editor.accounts = null;
        renderParticipantPicker(editor, agents, locked);
      }));
    }
    panel.append(actions);
  }

  function participantDetails(editor, agent, locked, expanded) {
    const details = document.createElement("details");
    details.dataset.agentId = "identity:" + agent.id;
    details.open = expanded.has(details.dataset.agentId);
    const summary = document.createElement("summary");
    summary.textContent = [uiText("이름 / 호출명"), uiText("캐릭터")].join(" · ");
    const fields = document.createElement("div");
    fields.className = "agent-config-row";
    const name = document.createElement("input");
    const mention = document.createElement("input");
    name.maxLength = mention.maxLength = 40;
    name.value = agent.name || "";
    mention.value = agent.mention || "";
    const character = document.createElement("select");
    character.append(new Option(uiText("기본 캐릭터 사용"), ""));
    for (const [id, label] of Object.entries(editor.access?.characterNames || {})) {
      character.append(new Option(uiText(label), id));
    }
    character.value = agent.characterOverride || "";
    const configure = patch => void participantAction(editor, "agentConfigure", { agentId: agent.id, patch });
    const actions = document.createElement("div");
    actions.className = "participant-actions";
    actions.append(actionButton(uiText("저장"), locked, () => {
      const patch = {};
      if (name.value !== (agent.name || "")) patch.name = name.value;
      if (mention.value !== (agent.mention || "")) patch.mention = mention.value;
      if (character.value !== (agent.characterOverride || "")) patch.character = character.value;
      if (Object.keys(patch).length) configure(patch);
    }, true));
    if (!agent.isMain) {
      if (agent.id === agent.providerId && agent.available && agent.providerId !== "local") {
        actions.append(actionButton(uiText("메인으로 지정"), locked, () => configure({ isMain: true })));
      }
      actions.append(actionButton(uiText("이 방에서 빼기"), locked,
        () => void participantAction(editor, "agentRemove", { agentId: agent.id })));
    }
    fields.append(participantField(uiText("표시 이름"), name, locked),
      participantField(uiText`${agent.name} 호출명 (@)`, mention, locked),
      participantField(uiText("캐릭터"), character, locked), actions);
    details.append(summary, fields);
    return details;
  }

  function renderRoomSettingsSheet(activeRoom) {
    const editor = roomEditor;
    if (sheetRoomSettings.hidden || !activeRoom || !editor || editor.epoch !== connectEpoch || editor.id !== activeRoom.id) return;
    if (document.activeElement !== settingsRoomTitle) settingsRoomTitle.value = activeRoom.title || "";
    const state = store.getState();
    const mode = activeRoom.permissionMode || "chat";
    const agents = activeRoom.agents || [];
    const providers = state.roomProvidersByRoom[activeRoom.id] || [];
    const locked = editor.busy || state.connection !== "connected";
    settingsRoomManage.hidden = !supportsRoomActions;
    if (settingsRoomManage && globalThis.codepetHostTools) {
      let tools = document.getElementById("btn-host-tools");
      if (!tools) {
        tools = document.createElement("button");
        tools.id = "btn-host-tools";
        tools.className = "btn btn-ghost btn-compact";
        tools.type = "button";
        tools.textContent = uiText("PC 도구");
        roomChangesBtn.parentElement.append(tools);
      }
      tools.hidden = !supportsHostActions;
      tools.disabled = locked;
      tools.onclick = () => {
        const epoch = connectEpoch, id = activeRoom.id, peer = client;
        const invoke = async (method, args) => {
          if (epoch !== connectEpoch || peer !== client || id !== store.getState().activeRoomId) throw new Error(uiText("이 PC에 연결할 수 없어요"));
          if (method === "hostTools" && args.op === "open") await peer.invoke("sessionsSelect", { sessionId: id });
          return peer.invoke(method, args);
        };
        void globalThis.codepetHostTools.open(state.pcName || state.activePcKey, "general", id, invoke);
      };
    }
    roomChangesBtn.disabled = state.connection !== "connected";
    // Older hosts do not report the archive state, so the toggle only appears when it is known.
    roomArchiveBtn.hidden = typeof activeRoom.archived !== "boolean";
    roomArchiveBtn.textContent = activeRoom.archived ? uiText("보관 해제") : uiText("보관하기");
    roomArchiveBtn.disabled = locked;
    const snapshot = JSON.stringify([mode, agents, providers, editor.access, locked]);
    if (editor.snapshot === snapshot) return;
    const expanded = new Set(editor.snapshot
      ? Array.from(settingsAgentList.querySelectorAll("details[open]"), details => details.dataset.agentId) : []);
    editor.snapshot = snapshot;
    for (const btn of settingsPermissionGroup.querySelectorAll("[data-perm]")) {
      btn.classList.toggle("is-active", btn.dataset.perm === mode);
      btn.setAttribute("aria-checked", String(btn.dataset.perm === mode));
      btn.disabled = locked;
    }
    roomRenameForm.querySelector("button").disabled = locked;
    const fast = document.getElementById("settings-fast-mode");
    fast.hidden = !editor.access?.fastMode;
    if (!fast.hidden) {
      const capable = agents.filter(a => a.enabled && a.available && a.fastModeSupported);
      const on = capable.some(a => a.fastMode);
      fast.replaceChildren(settingSwitch(uiText("고속 모드"), on,
        () => void updateRoomPatch({ fastMode: !on }, editor),
        capable.length ? uiText("고속 모드 · 사용량·요금이 더 높을 수 있습니다.") : uiText("고속 모드를 지원하는 모델을 선택하세요."),
        locked || !capable.length));
    }
    renderParticipantPicker(editor, agents, locked);
    if (!agents.length) {
      const emptyLi = document.createElement("li");
      emptyLi.className = "empty-state";
      emptyLi.textContent = uiText("이 방에서 에이전트 목록을 지원하지 않아요.");
      settingsAgentList.replaceChildren(emptyLi);
      return;
    }
    const rows = agents.map(agent => {
      const li = document.createElement("li");
      li.className = "agent-toggle-card";
      const providerId = agent.providerId || agent.id;
      const change = patch => void updateRoomPatch({ agentId: agent.id, ...patch }, editor);
      const name = agent.name || agentDisplayName(agent.id);
      const head = settingSwitch(name, agent.enabled !== false, () => change({ enabled: agent.enabled === false }),
        [agent.isMain ? uiText("메인") : "", agent.available === false ? uiText("사용 불가") : `@${agent.mention || name}`]
          .filter(Boolean).join(" · "), locked);
      head.classList.add("agent-toggle-head");
      head.prepend(createAvatarElement(providerId, name, { small: true, avatarUrl: agent.avatarUrl }));
      li.append(head);
      if (supportsRoomActions) li.append(participantDetails(editor, agent, locked, expanded));
      if (providerId === "local") return li;

      const provider = providers.find(p => p.id === agent.id) || providers.find(p => p.id === providerId);
      const models = (provider?.modelOptions || []).map(opt => typeof opt === "string"
        ? { id: opt } : { ...opt, id: opt.id || opt.value, label: opt.label || opt.name });
      const model = agent.model || "default";
      const selected = models.find(opt => opt.id === model);
      const efforts = (selected?.efforts ?? (editor.access ? [] : provider?.efforts || [])).map(opt => {
        const id = typeof opt === "string" ? opt : opt.id || opt.value;
        return { id, label: opt.label || effortName(id) };
      });
      const inherited = agent.defaultModel || "default";
      const inheritedName = models.find(opt => opt.id === inherited)?.label || (inherited === "default" ? uiText("CLI 설정") : inherited);
      const inheritedEffort = model === inherited ? agent.defaultEffort || "default" : "default";
      const details = document.createElement("details");
      details.dataset.agentId = agent.id;
      details.open = expanded.has(agent.id);
      const summary = document.createElement("summary");
      summary.textContent = [selected?.label || (model === "default" ? uiText("CLI 설정") : model),
        efforts.length ? effortName(agent.effort || "default") : ""].filter(Boolean).join(" · ");
      if (agent.autoApprove) {
        const badge = document.createElement("span");
        badge.className = "approval-badge";
        badge.textContent = uiText("도구 자동 승인");
        summary.append(badge);
      }
      details.append(summary);
      const config = document.createElement("div");
      config.className = "agent-config-row";
      const unavailable = locked || provider?.available === false;
      config.append(settingSelect(uiText("모델"), models, agent.modelOverride ?? model,
        agent.modelOverride === undefined ? null : inheritedName,
        value => change({ model: value, effort: "" }), unavailable || !models.length));
      config.append(settingSelect(uiText("추론 강도"), efforts, agent.effortOverride ?? (agent.effort || "default"),
        agent.effortOverride === undefined ? null : effortName(inheritedEffort),
        value => change({ effort: value }), unavailable || (!efforts.length && !agent.effortOverride)));
      if (!efforts.length) {
        const hint = document.createElement("small");
        hint.textContent = uiText("이 모델에서 CLI가 제공한 추론 선택지가 없습니다");
        config.append(hint);
      }
      details.append(config);
      const on = agent.autoApprove === true;
      const reason = !editor.access ? uiText("대상 PC의 CodePet을 업데이트해 주세요.")
        : on ? "" : mode !== "workspace-write" ? uiText("워크스페이스 쓰기 권한에서만 사용할 수 있습니다")
        : !editor.access.canEnableAutoApprove ? uiText("대상 PC의 원격 접속 설정에서 이 기기의 자동 승인 켜기를 허용해 주세요.")
        : agent.available === false ? uiText("사용 불가") : "";
      const approval = settingSwitch(uiText("도구 자동 승인"), on, async () => {
        if (on) return change({ autoApprove: false });
        const target = `${state.pcName || state.activePcKey} · ${activeRoom.title}\n\n`;
        const ok = await remoteConfirm(
          target + uiText`${name}의 도구 자동 승인을 켤까요?\n명령 실행과 파일 변경이 개별 확인 없이 진행됩니다. 신뢰하는 워크스페이스에서만 사용하세요.`,
          { title: uiText("도구 자동 승인"), confirmLabel: uiText("켜기"), danger: true },
        );
        if (ok) {
          change({ autoApprove: true, confirmAutoApprove: true });
        }
      }, reason, locked || Boolean(reason));
      approval.classList.add("agent-approval");
      details.append(approval);
      li.append(details);
      return li;
    });
    settingsAgentList.replaceChildren(...rows);
  }

  function resolvePcPillStatus(pc, state) {
    if (pc.key === state.activePcKey) {
      if (state.connection === "connected") return "online";
      if (state.connection === "connecting" || state.connection === "reconnecting") return "connecting";
      if (state.connection === "unauthorized") return "unauthorized";
      return "offline";
    }
    const hostKey = typeof pc.host === "string" ? pc.host.trim().toLowerCase() : "";
    if (hostKey && Object.prototype.hasOwnProperty.call(state.tailnetPeers, hostKey)) {
      return state.tailnetPeers[hostKey] ? "online" : "offline";
    }
    return state.pcStatusByKey[pc.key] || "offline";
  }

  function renderPcSwitcher(state) {
    if (!pcSwitcherBar || embedHost) return;
    const pills = state.pcs.map((pc) => {
      const btn = document.createElement("button");
      btn.type = "button";
      const isActive = pc.key === state.activePcKey;
      btn.className = `pc-pill${isActive ? " is-active" : ""}`;
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", isActive ? "true" : "false");

      const dot = document.createElement("span");
      dot.className = `pc-dot is-${resolvePcPillStatus(pc, state)}`;
      dot.setAttribute("aria-hidden", "true");

      const name = document.createElement("span");
      name.className = "pc-pill-name";
      name.textContent = pc.pcName || pc.host || uiText("CodePet PC");

      btn.append(dot, createMonitorIcon(), name);
      btn.addEventListener("click", () => {
        if (pc.key === state.activePcKey && state.connection === "connected") return;
        void switchToPc(pc.key);
      });
      return btn;
    });

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "pc-pill pc-pill-add";
    addBtn.textContent = uiText("+ PC 추가");
    addBtn.addEventListener("click", () => openAddPcView());
    pills.push(addBtn);

    pcSwitcherBar.replaceChildren(...pills);
  }

  function renderSettingsPcList(state) {
    if (!settingsPcList || embedHost) return;
    const rows = state.pcs.map((pc) => {
      const li = document.createElement("li");
      li.className = "settings-pc-row";

      const meta = document.createElement("div");
      meta.className = "settings-pc-meta";
      const dot = document.createElement("span");
      dot.className = `pc-dot is-${resolvePcPillStatus(pc, state)}`;
      const copy = document.createElement("div");
      copy.className = "settings-pc-copy";
      const title = document.createElement("strong");
      title.textContent = pc.pcName || pc.host || uiText("CodePet PC");
      const sub = document.createElement("small");
      sub.textContent = pc.host || pc.baseUrl || "";
      copy.append(title, sub);
      meta.append(dot, copy);

      const actionBtn = document.createElement("button");
      actionBtn.type = "button";
      const isActive = pc.key === state.activePcKey;
      actionBtn.className = isActive ? "btn btn-ghost btn-compact" : "btn btn-primary btn-compact";
      actionBtn.textContent = isActive ? uiText("사용 중") : uiText("전환");
      actionBtn.disabled = isActive && state.connection === "connected";
      actionBtn.addEventListener("click", () => {
        if (sheetAppSettings) sheetAppSettings.hidden = true;
        void switchToPc(pc.key);
      });

      li.append(meta, actionBtn);
      return li;
    });
    settingsPcList.replaceChildren(...rows);
  }

  function buildRoomRow(room, { hideProjectTag = false } = {}) {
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
    if (room.projectName && !hideProjectTag) {
      const tag = document.createElement("span");
      tag.className = "room-project-tag";
      tag.textContent = room.projectName;
      meta.append(tag);
    }
    if (room.permissionMode && room.permissionMode !== "chat") {
      const perm = document.createElement("span");
      perm.className = `room-perm-tag${room.permissionMode === "workspace-write" ? " is-write" : ""}`;
      perm.textContent = permissionText(room.permissionMode);
      meta.append(perm);
    }
    const time = document.createElement("span");
    time.textContent = formatTime(room.updatedAt);
    meta.append(time);
    main.append(title, meta);

    const side = document.createElement("div");
    side.className = "room-card-side";

    const activeAgents = Array.isArray(room.agents)
      ? room.agents.filter((a) => a.enabled !== false).slice(0, 3)
      : [];
    if (activeAgents.length > 0) {
      const stack = document.createElement("div");
      stack.className = "room-agent-stack";
      for (const ag of activeAgents) {
        stack.append(createAvatarElement(ag.providerId || ag.id, ag.name, { small: true, avatarUrl: ag.avatarUrl }));
      }
      side.append(stack);
    }

    if (room.busy) {
      const busy = document.createElement("span");
      busy.className = "room-busy-pill";
      busy.textContent = uiText("작업 중");
      side.append(busy);
    }
    if (room.unread === true) {
      const dot = document.createElement("span");
      dot.className = "room-unread-dot";
      dot.setAttribute("aria-label", uiText("읽지 않은 메시지"));
      side.append(dot);
    } else if (Number(room.unread) > 0) {
      const unread = document.createElement("span");
      unread.className = "room-unread-badge";
      unread.textContent = String(room.unread);
      side.append(unread);
    }

    btn.append(main, side);
    li.append(btn);
    return li;
  }

  function archiveGroup(rooms) {
    if (!rooms.length) return [];
    const li = document.createElement("li");
    li.className = "project-group is-archive";
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.className = "project-group-head";
    const label = document.createElement("span");
    label.className = "project-group-label";
    label.textContent = uiText`보관함 · ${rooms.length}`;
    summary.append(label);
    const ul = document.createElement("ul");
    ul.className = "project-group-items";
    ul.append(...rooms.map((room) => buildRoomRow(room)));
    details.append(summary, ul);
    li.append(details);
    return [li];
  }

  function renderRoomsList(state, allRooms) {
    const archived = allRooms.filter((room) => room.archived === true);
    const visibleRooms = allRooms.filter((room) => room.archived !== true);
    const shouldGroup = state.projectFilter === "all" && state.projects.length > 0;
    if (!shouldGroup) {
      roomListEl.replaceChildren(...visibleRooms.map((room) => buildRoomRow(room)), ...archiveGroup(archived));
      return;
    }

    const groups = new Map();
    for (const project of state.projects) {
      groups.set(project.id, { id: project.id, name: project.name, rooms: [] });
    }
    const generalRooms = [];
    for (const room of visibleRooms) {
      if (room.projectId && groups.has(room.projectId)) {
        groups.get(room.projectId).rooms.push(room);
      } else if (room.projectName) {
        const key = `name:${room.projectName}`;
        if (!groups.has(key)) groups.set(key, { id: null, name: room.projectName, rooms: [] });
        groups.get(key).rooms.push(room);
      } else {
        generalRooms.push(room);
      }
    }

    const pcKey = state.activePcKey || "";
    const expanded = expandedProjectsByPc.get(pcKey) || new Set();
    expandedProjectsByPc.set(pcKey, expanded);
    const nodes = [];
    for (const [groupKey, group] of groups) {
      if (!group.rooms.length) continue;
      const li = document.createElement("li");
      li.className = "project-group";
      const details = document.createElement("details");
      details.open = expanded.has(groupKey);

      const summary = document.createElement("summary");
      summary.className = "project-group-head";
      summary.addEventListener("click", () => {
        if (details.open) expanded.delete(groupKey);
        else expanded.add(groupKey);
      });
      const label = document.createElement("span");
      label.className = "project-group-label";
      label.append(createFolderIcon(), document.createTextNode(group.name));
      summary.append(label);

      if (group.id && state.connection === "connected") {
        const quickAdd = document.createElement("button");
        quickAdd.type = "button";
        quickAdd.className = "project-group-add";
        quickAdd.textContent = "+";
        quickAdd.setAttribute("aria-label", uiText("새 방"));
        quickAdd.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          openNewRoomSheet(group.id);
        });
        summary.append(quickAdd);
      }

      if (group.rooms.some(room => room.busy)) {
        const dot = document.createElement("span");
        dot.className = "project-running-dot";
        dot.setAttribute("role", "img");
        dot.setAttribute("aria-label", uiText("작업 중"));
        summary.append(dot);
      }
      const ul = document.createElement("ul");
      ul.className = "project-group-items";
      ul.append(...group.rooms.map((room) => buildRoomRow(room, { hideProjectTag: true })));
      details.append(summary, ul);
      li.append(details);
      nodes.push(li);
    }

    if (generalRooms.length > 0) {
      const li = document.createElement("li");
      li.className = "project-group";
      const details = document.createElement("details");
      details.open = true;
      const summary = document.createElement("summary");
      summary.className = "project-group-head";
      const label = document.createElement("span");
      label.className = "project-group-label";
      label.textContent = uiText("일반");
      summary.append(label);
      const ul = document.createElement("ul");
      ul.className = "project-group-items";
      ul.append(...generalRooms.map((room) => buildRoomRow(room, { hideProjectTag: true })));
      details.append(summary, ul);
      li.append(details);
      nodes.push(li);
    }

    roomListEl.replaceChildren(...nodes, ...archiveGroup(archived));
  }

  function renderUsageMiniBar(state) {
    if (!usageMiniBar) return;
    const items = Array.isArray(state.usageProviders)
      ? state.usageProviders.filter((item) => item && (item.label || item.id))
      : [];
    if (!items.length || state.connection !== "connected") {
      usageMiniBar.hidden = true;
      usageMiniBar.replaceChildren();
      return;
    }
    usageMiniBar.hidden = false;
    const pills = items.map((item) => {
      const pill = document.createElement("span");
      const remaining = Number.isFinite(item.remaining) ? Math.max(0, Math.min(100, Math.round(item.remaining))) : null;
      pill.className = `usage-pill${item.stale ? " is-stale" : ""}${remaining !== null && remaining <= 20 ? " is-low" : ""}`;
      const label = document.createElement("span");
      label.textContent = item.label || agentDisplayName(item.id);
      const val = document.createElement("strong");
      val.textContent = remaining !== null ? `${remaining}%` : "–";
      pill.append(label, val);
      return pill;
    });
    usageMiniBar.replaceChildren(...pills);
  }

  const pendingSends = new Set();
  function renderTurnQueueBar(state) {
    if (!turnQueueBar || !state.activeRoomId) return;
    const turnState = state.turnStateByRoom[state.activeRoomId];
    const queue = [
      ...(Array.isArray(turnState?.queue) ? turnState.queue : []),
      ...(Array.isArray(turnState?.deferred) ? turnState.deferred : []),
    ];
    const queuedUsers = Array.isArray(turnState?.queuedUserMessages)
      ? turnState.queuedUserMessages
      : (Array.isArray(turnState?.queued) ? turnState.queued : []);

    if (!queue.length && !queuedUsers.length) {
      turnQueueBar.hidden = true;
      turnQueueBar.replaceChildren();
      return;
    }
    turnQueueBar.hidden = false;
    const chipsWrap = document.createElement("div");
    chipsWrap.className = "turn-queue-chips";
    const prefix = document.createElement("span");
    prefix.textContent = uiText("대기 중");
    chipsWrap.append(prefix);

    for (const item of queue) {
      const chip = document.createElement("span");
      chip.className = "turn-queue-chip";
      const label = document.createElement("span");
      label.textContent = agentDisplayName(item.agentId);
      chip.append(label);
      if (item.turnId) {
        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.textContent = "×";
        cancelBtn.setAttribute("aria-label", uiText("대기 취소"));
        cancelBtn.addEventListener("click", async () => {
          try {
            await client.cancelTurn(state.activeRoomId, item.turnId);
            const refreshed = await client.getTurns(state.activeRoomId);
            if (refreshed?.turns) store.setRoomTurnState(state.activeRoomId, refreshed.turns);
          } catch (error) {
            showComposerError(error?.message || uiText("대기 취소하지 못했어요."));
          }
        });
        chip.append(cancelBtn);
      }
      chipsWrap.append(chip);
    }

    const epoch = connectEpoch;
    const sessionId = state.activeRoomId;
    for (const message of queuedUsers) {
      if (!supportsRoomActions || !message.messageId || !message.steerableAgentIds?.length) continue;
      const { messageId } = message;
      const key = JSON.stringify([epoch, sessionId, messageId]);
      const chip = document.createElement("span");
      chip.className = "turn-queue-chip";
      const original = state.messagesByRoom[sessionId]?.find(m => m.id === messageId);
      const label = original?.text?.slice(0, 36) || message.agentIds.map(agentDisplayName).join(", ");
      const button = actionButton(uiText("바로 보내기"), message.sendingNow || pendingSends.has(key), async () => {
        if (epoch !== connectEpoch || sessionId !== store.getState().activeRoomId || pendingSends.has(key)) return;
        pendingSends.add(key);
        button.disabled = true;
        try {
          await client.invoke("turnSendNow", { sessionId, messageId });
          if (epoch !== connectEpoch) return;
          const refreshed = await client.getTurns(sessionId);
          if (epoch === connectEpoch && refreshed?.turns) store.setRoomTurnState(sessionId, refreshed.turns);
        } catch (error) {
          if (epoch === connectEpoch && sessionId === store.getState().activeRoomId) {
            showComposerError(error?.message === "remote_action_failed" ? uiText("바로 보내지 못했어요.") : error.message);
          }
        } finally {
          pendingSends.delete(key);
          if (epoch === connectEpoch) renderTurnQueueBar(store.getState());
        }
      }, true);
      chip.append(label, button);
      chipsWrap.append(chip);
    }
    turnQueueBar.replaceChildren(chipsWrap);
  }

  function renderSelectedSkills(state) {
    if (!selectedSkillsStrip || !openSkillsBtn || !state.activeRoomId) return;
    const roomSkills = state.skillsByRoom[state.activeRoomId] || [];
    openSkillsBtn.hidden = roomSkills.length === 0;
    const selectedIds = state.selectedSkillIdsByRoom[state.activeRoomId] || [];
    const selected = selectedIds
      .map((id) => roomSkills.find((s) => s.id === id))
      .filter(Boolean);
    if (!selected.length) {
      selectedSkillsStrip.hidden = true;
      selectedSkillsStrip.replaceChildren();
      return;
    }
    selectedSkillsStrip.hidden = false;
    const chips = selected.map((skill) => {
      const chip = document.createElement("span");
      chip.className = "skill-chip";
      chip.append(document.createTextNode(`$${skill.name || skill.id}`));
      const rm = document.createElement("button");
      rm.type = "button";
      rm.textContent = "×";
      rm.setAttribute("aria-label", uiText("스킬 제거"));
      rm.addEventListener("click", () => store.toggleSelectedSkill(state.activeRoomId, skill.id));
      chip.append(rm);
      return chip;
    });
    selectedSkillsStrip.replaceChildren(...chips);
  }

  function renderSkillsSheet(state) {
    if (!sheetSkills || sheetSkills.hidden || !state.activeRoomId) return;
    const roomSkills = state.skillsByRoom[state.activeRoomId] || [];
    const selectedIds = new Set(state.selectedSkillIdsByRoom[state.activeRoomId] || []);
    skillsEmpty.hidden = roomSkills.length > 0;
    const rows = roomSkills.map((skill) => {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      const isSelected = selectedIds.has(skill.id);
      btn.className = `skill-row-btn${isSelected ? " is-selected" : ""}`;
      const head = document.createElement("div");
      head.className = "skill-row-head";
      const title = document.createElement("strong");
      title.textContent = `$${skill.name || skill.id}`;
      const status = document.createElement("span");
      status.textContent = isSelected ? uiText("선택됨") : "";
      head.append(title, status);
      btn.append(head);
      if (skill.description) {
        const desc = document.createElement("p");
        desc.className = "skill-row-desc";
        desc.textContent = skill.description;
        btn.append(desc);
      }
      btn.addEventListener("click", () => store.toggleSelectedSkill(state.activeRoomId, skill.id));
      li.append(btn);
      return li;
    });
    skillsList.replaceChildren(...rows);
  }

  function render(state) {
    const connClass = `conn-dot is-${state.connection}`;
    roomsConnDot.className = connClass;
    chatConnDot.className = connClass;
    roomsPcName.textContent = state.pcName || uiText("CodePet PC");
    roomsConnLabel.textContent = connectionText(state.connection);
    androidBridge?.onConnectionState?.(state.connection);

    // Rooms view
    renderPcSwitcher(state);
    renderUsageMiniBar(state);
    renderSettingsPcList(state);
    renderProjectFilters(state);
    renderApprovals(globalApprovalsEl, state.approvals);

    const isOffline = state.connection === "offline";
    const isUnauthorized = state.connection === "unauthorized";
    newRoomBtn.disabled = state.connection !== "connected";
    if (openSearchBtn) openSearchBtn.disabled = state.connection !== "connected";
    openMemoriesBtn.disabled = state.connection !== "connected";
    const showStatusCard = isOffline || isUnauthorized;
    pcOfflineCard.hidden = !showStatusCard;
    if (isUnauthorized) {
      pcOfflineTitle.textContent = uiText("이 PC의 연결이 만료되었어요");
      pcOfflineText.textContent = uiText("PC에서 연결이 해제되었거나 만료되었어요. QR 코드로 다시 연결해 주세요.");
      pcRetryBtn.hidden = true;
      pcRepairBtn.hidden = false;
    } else if (isOffline) {
      pcOfflineTitle.textContent = uiText("이 PC에 연결할 수 없어요");
      pcOfflineText.textContent = uiText("PC가 꺼져 있거나 CodePet이 실행 중이 아니에요. PC를 켜면 자동으로 연결돼요.");
      pcRetryBtn.hidden = false;
      pcRepairBtn.hidden = true;
    }

    const visibleRooms = filteredRooms(state);
    roomsEmptyEl.hidden = showStatusCard || state.connection === "connecting" || visibleRooms.length > 0;
    renderRoomsList(state, visibleRooms);

    // Chat view
    if (!state.activeRoomId) return;
    const activeRoom = state.rooms.find((entry) => entry.id === state.activeRoomId) || null;
    chatRoomTitle.textContent = activeRoom?.title || uiText("대화방");
    const subParts = [];
    if (activeRoom?.projectName) subParts.push(activeRoom.projectName);
    if (activeRoom?.permissionMode) subParts.push(permissionText(activeRoom.permissionMode));
    if (!subParts.length) subParts.push(connectionText(state.connection));
    chatRoomSubtitle.textContent = subParts.join(" · ");

    renderMentionChips(activeRoom);
    renderRoomSettingsSheet(activeRoom);
    renderTurnQueueBar(state);
    renderSelectedSkills(state);
    renderSkillsSheet(state);

    // Reply bar
    const replyTarget = state.replyToByRoom[state.activeRoomId] || null;
    if (replyTarget) {
      replyBar.hidden = false;
      replyBarAuthor.textContent = uiText`${replyTarget.authorName || agentDisplayName(replyTarget.author)}에게 답장`;
      replyBarExcerpt.textContent = replyTarget.excerpt || "";
    } else {
      replyBar.hidden = true;
    }

    // Pending attachment previews
    const pendingAtts = state.pendingAttachmentsByRoom[state.activeRoomId] || [];
    if (pendingAtts.length > 0) {
      attachmentStrip.hidden = false;
      const chips = pendingAtts.map((att) => {
        const chip = document.createElement("div");
        chip.className = "att-chip";
        const img = document.createElement("img");
        img.alt = att.name || "";
        if (att.previewUrl) {
          img.src = att.previewUrl;
        } else if (att.url) {
          hydrateAuthImage(img, att.url, { auth: true });
        }
        const rm = document.createElement("button");
        rm.type = "button";
        rm.className = "att-chip-remove";
        rm.textContent = "×";
        rm.setAttribute("aria-label", uiText("첨부 제거"));
        rm.addEventListener("click", () => store.removePendingAttachment(state.activeRoomId, att.id));
        if (att.isImage === false) {
          chip.classList.add("text-attachment");
          chip.append(att.name, rm);
        } else chip.append(img, rm);
        return chip;
      });
      attachmentStrip.replaceChildren(...chips);
    } else {
      attachmentStrip.hidden = true;
      attachmentStrip.replaceChildren();
    }

    const activeTurns = state.turnsByRoom[state.activeRoomId] || {};
    const activeTurnLabels = state.turnLabelsByRoom[state.activeRoomId] || {};
    const turnEntries = Object.entries(activeTurns);
    const isRoomBusy = Boolean(activeRoom?.busy || turnEntries.length > 0);
    chatCancelBtn.hidden = !isRoomBusy;

    const roomApprovals = state.approvals.filter((entry) => entry.sessionId === state.activeRoomId);
    renderApprovals(roomApprovalsEl, roomApprovals);

    const shouldStick = isNearBottom();
    const messages = state.messagesByRoom[state.activeRoomId] || [];
    loadMoreBtn.hidden = !state.hasMoreByRoom[state.activeRoomId];
    loadMoreBtn.disabled = loadingMore;

    const copyLabel = uiText("복사");
    const msgNodes = messages.map((msg) => {
      const li = document.createElement("li");
      const roleClass = msg.author === "user" ? "is-user" : msg.author === "system" ? "is-system" : "is-agent";
      li.className = `msg-row ${roleClass}${msg.status === "streaming" ? " is-streaming" : ""}${msg.status === "error" ? " is-error" : ""}`;
      li.dataset.messageId = msg.id;

      const providerKey = agentKeyFor(msg.author, activeRoom);
      const authorLabel = msg.author === "user" ? uiText("나") : (msg.authorName || agentDisplayName(msg.author));

      const participant = activeRoom?.agents?.find((a) => a.id === msg.author);
      if (roleClass === "is-agent") {
        const agentMeta = participant || activeRoom?.agents?.find((a) => a.providerId === providerKey);
        li.append(createAvatarElement(providerKey, authorLabel, { avatarUrl: agentMeta?.avatarUrl }));
      }

      const col = document.createElement("div");
      col.className = "msg-col";

      if (msg.author !== "user") {
        const head = document.createElement("div");
        head.className = "msg-head";
        const name = document.createElement("span");
        const colorCls = ["claude", "codex", "agy"].includes(providerKey) ? ` msg-author-${providerKey}` : "";
        name.className = `msg-author-badge${colorCls}`;
        name.textContent = authorLabel;
        const time = document.createElement("span");
        time.textContent = formatTime(msg.ts);
        head.append(name, time);
        col.append(head);
      }

      const parts = Array.isArray(msg.parts) && msg.parts.length > 0 ? msg.parts : null;
      const textParts = parts ? parts.filter((p) => p.type === "text" && String(p.text || "").trim()) : [];
      let emoticonParts = parts
        ? parts.filter((p) => p.type === "emoticon")
        : (Array.isArray(msg.emoticons) ? msg.emoticons : []);

      let displayText = parts
        ? textParts.map((p) => p.text).join("\n\n")
        : String(msg.text || "");

      if (roleClass === "is-agent" && !emoticonParts.length && displayText.includes("[[CODEPET_EMOTE:")) {
        const fallback = extractFallbackEmoticons(displayText, providerKey);
        displayText = fallback.text;
        emoticonParts = fallback.emoticons;
      }

      const attachments = Array.isArray(msg.attachments) ? msg.attachments.filter((a) => a && a.isImage && a.url) : [];
      const documents = Array.isArray(msg.attachments) ? msg.attachments.filter(a => a && !a.isImage && a.name) : [];
      const respImages = Array.isArray(msg.images) ? msg.images.filter((i) => i && i.url) : [];
      const allImages = [...attachments, ...respImages];

      const hasBubbleText = Boolean(displayText.trim());
      if (hasBubbleText || allImages.length > 0 || documents.length || msg.replyTo || msg.status === "streaming") {
        const bubble = document.createElement("div");
        bubble.className = "msg-bubble";

        if (msg.replyTo) {
          const quote = document.createElement("div");
          quote.className = "msg-reply-quote";
          const qAuthor = document.createElement("strong");
          qAuthor.textContent = msg.replyTo.authorType === "user"
            ? uiText("나")
            : agentDisplayName(msg.replyTo.author);
          const qText = document.createElement("span");
          qText.textContent = String(msg.replyTo.excerpt || "").slice(0, 120);
          quote.append(qAuthor, qText);
          bubble.append(quote);
        }

        if (hasBubbleText || msg.status === "streaming") {
          const mdHost = document.createElement("div");
          renderMarkdownInto(mdHost, displayText, document, { copyLabel });
          bubble.append(mdHost);
        }

        if (allImages.length > 0) {
          const grid = document.createElement("div");
          grid.className = "msg-images-grid";
          for (const item of allImages) {
            const thumbBtn = document.createElement("button");
            thumbBtn.type = "button";
            thumbBtn.className = "msg-thumb-btn";
            const img = document.createElement("img");
            img.className = "msg-thumb-img";
            img.alt = item.name || uiText("첨부 이미지");
            hydrateAuthImage(img, item.url, { auth: true });
            thumbBtn.addEventListener("click", () => {
              if (img.src) openLightbox(img.src, item.name || "");
            });
            thumbBtn.append(img);
            grid.append(thumbBtn);
          }
          bubble.append(grid);
        }

        for (const file of documents) {
          const label = document.createElement("div");
          label.className = "text-attachment";
          label.textContent = file.name;
          bubble.append(label);
        }
        col.append(bubble);
      }

      appendChatEmoticons(col, emoticonParts, providerKey, participant);

      if (Array.isArray(msg.steps) && msg.steps.length > 0) {
        col.append(buildStepsDetails(msg.steps, { className: "msg-steps" }));
      }

      if (msg.status !== "streaming" && msg.author !== "system") {
        const actions = document.createElement("div");
        actions.className = "msg-actions";

        const replyBtn = document.createElement("button");
        replyBtn.type = "button";
        replyBtn.className = "msg-action-btn";
        replyBtn.textContent = uiText("답장");
        replyBtn.addEventListener("click", () => {
          store.setReplyTo(state.activeRoomId, {
            messageId: msg.id,
            author: msg.author,
            authorType: msg.author === "user" ? "user" : "agent",
            authorName: authorLabel,
            excerpt: String(msg.text || "").replace(/\s+/g, " ").trim().slice(0, 120),
          });
          composerInput.focus();
        });

        actions.append(replyBtn);
        if (supportsRoomActions && msg.id) {
          const forkBtn = document.createElement("button");
          forkBtn.type = "button";
          forkBtn.className = "msg-action-btn";
          forkBtn.textContent = uiText("여기까지 분기");
          forkBtn.addEventListener("click", () => void forkRoomAt(state.activeRoomId, msg.id, forkBtn));
          actions.append(forkBtn);
        }
        if (String(msg.text || "").trim()) {
          const copyBtn = document.createElement("button");
          copyBtn.type = "button";
          copyBtn.className = "msg-action-btn";
          copyBtn.textContent = copyLabel;
          copyBtn.addEventListener("click", () => void copyToClipboard(msg.text, copyBtn));
          actions.append(copyBtn);
        }
        col.append(actions);
      }

      li.append(col);
      return li;
    });
    messageListEl.replaceChildren(...msgNodes);

    // Live steps panel
    const liveStepsByAgent = state.stepsByRoom[state.activeRoomId] || {};
    const liveStepEntries = Object.entries(liveStepsByAgent).filter(([, list]) => Array.isArray(list) && list.length > 0);
    if (liveStepEntries.length > 0) {
      liveStepsHost.hidden = false;
      const cards = liveStepEntries.map(([agent, steps]) => {
        const name = agentDisplayName(agent);
        const title = uiText`${name} · ${steps.length}단계 진행 중`;
        return buildStepsDetails(steps, {
          title,
          open: true,
          className: "steps-card",
          liveKey: `${state.activeRoomId}:${agent}`,
        });
      });
      liveStepsHost.replaceChildren(...cards);
    } else {
      liveStepsHost.hidden = true;
      liveStepsHost.replaceChildren();
    }

    if (turnEntries.length > 0) {
      turnStatusBar.hidden = false;
      turnStatusBar.textContent = turnEntries
        .map(([agent, turnState]) => {
          const name = agentDisplayName(agent);
          const customLabel = activeTurnLabels[agent];
          if (customLabel) return `${name}: ${customLabel}`;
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

  async function refreshProjects() {
    const epoch = connectEpoch;
    try {
      const res = await client.listProjects();
      if (epoch === connectEpoch) store.setProjects(res.projects || []);
    } catch {
      // v1 서버에서는 /v1/projects가 없을 수 있어요.
    }
  }

  async function refreshUsage() {
    const epoch = connectEpoch;
    try {
      const res = await client.getUsage();
      if (epoch === connectEpoch) store.setUsageProviders(res.providers || []);
    } catch {
      // v1/v2 서버에서는 /v1/usage가 없을 수 있어요.
    }
  }

  async function refreshRooms() {
    const epoch = connectEpoch;
    const res = await client.listRooms();
    if (epoch === connectEpoch) store.setRooms(res.rooms || []);
  }

  async function openRoom(roomId) {
    const epoch = connectEpoch;
    store.setActiveRoom(roomId);
    setScreen("chat");
    showComposerError("");
    try {
      const res = await client.listMessages(roomId, { limit: 50 });
      if (epoch !== connectEpoch) return;
      store.setRoomMessages(roomId, res.messages || [], { hasMore: Boolean(res.hasMore) });
      scrollToBottom();
    } catch (error) {
      if (epoch !== connectEpoch) return;
      showComposerError(error?.message || uiText("대화를 불러오지 못했어요."));
    }
    void client.getTurns(roomId).then((res) => {
      if (epoch === connectEpoch && res?.turns) store.setRoomTurnState(roomId, res.turns);
    }).catch(() => {});
    void client.listSkills(roomId).then((res) => {
      if (epoch === connectEpoch && Array.isArray(res?.skills)) store.setRoomSkills(roomId, res.skills);
    }).catch(() => {});
  }

  async function forkRoomAt(roomId, messageId, button) {
    const epoch = connectEpoch;
    if (!roomId || !messageId) return;
    button.disabled = true;
    showComposerError("");
    try {
      const reply = await client.invoke("sessionsFork", { sessionId: roomId, untilMessageId: messageId });
      if (epoch !== connectEpoch) return;
      // The host makes the fork this device's selected thread.
      const forkId = reply?.session?.meta?.id || reply?.activeSessionId;
      if (forkId) remoteSelection = { epoch, roomId: forkId };
      await refreshRooms();
      if (epoch === connectEpoch && forkId) await openRoom(forkId);
    } catch (error) {
      if (epoch !== connectEpoch) return;
      showComposerError(error?.message || uiText("대화를 분기하지 못했어요."));
    } finally {
      if (button.isConnected) button.disabled = false;
    }
  }

  async function loadOlderMessages() {
    const epoch = connectEpoch;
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
      if (epoch !== connectEpoch) return;
      store.setRoomMessages(roomId, res.messages || [], { prepend: true, hasMore: Boolean(res.hasMore) });
      chatScrollEl.scrollTop = chatScrollEl.scrollHeight - prevHeight;
    } catch (error) {
      if (epoch !== connectEpoch) return;
      showComposerError(error?.message || uiText("이전 메시지를 불러오지 못했어요."));
    } finally {
      loadingMore = false;
      loadMoreBtn.disabled = false;
    }
  }

  async function handleApprovalDecision(approvalId, decision) {
    const epoch = connectEpoch;
    if (busyApprovals.has(approvalId)) return;
    busyApprovals.add(approvalId);
    render(store.getState());
    try {
      await client.respondApproval(approvalId, decision);
      if (epoch === connectEpoch) store.removeApproval(approvalId);
    } catch (error) {
      if (epoch !== connectEpoch) return;
      showComposerError(error?.message || uiText("승인 응답을 보내지 못했어요."));
    } finally {
      busyApprovals.delete(approvalId);
      render(store.getState());
    }
  }

  // --- New Room Sheet ---
  function openNewRoomSheet(presetProjectId = null) {
    newRoomError.hidden = true;
    newRoomTitle.value = "";
    const projects = store.getState().projects;
    const opts = [
      { value: "", label: uiText("프로젝트 없음 (일반 대화)") },
      ...projects.map((project) => ({ value: project.id, label: project.name })),
    ];
    newRoomProject.replaceChildren(
      ...opts.map((item) => {
        const opt = document.createElement("option");
        opt.value = item.value;
        opt.textContent = item.label;
        return opt;
      })
    );
    const activeFilter = presetProjectId || store.getState().projectFilter;
    if (activeFilter && activeFilter !== "all" && activeFilter !== "none") {
      newRoomProject.value = activeFilter;
    }
    sheetNewRoom.hidden = false;
  }

  async function handleCreateRoom(event) {
    event.preventDefault();
    const epoch = connectEpoch;
    newRoomError.hidden = true;
    newRoomSubmitBtn.disabled = true;
    try {
      const projectId = newRoomProject.value || null;
      const title = newRoomTitle.value.trim();
      const res = await client.createRoom({ projectId, title: title || undefined });
      if (epoch !== connectEpoch) return;
      if (res?.room) {
        store.upsertRoom(res.room);
        sheetNewRoom.hidden = true;
        await openRoom(res.room.id);
      }
    } catch (error) {
      if (epoch !== connectEpoch) return;
      newRoomError.textContent = error?.message || uiText("대화방을 만들지 못했어요.");
      newRoomError.hidden = false;
    } finally {
      newRoomSubmitBtn.disabled = false;
    }
  }

  // --- Room Settings Sheet ---
  function openRoomSettingsSheet() {
    const epoch = connectEpoch;
    const state = store.getState();
    const room = state.rooms.find((r) => r.id === state.activeRoomId);
    if (!room) return;
    const editor = roomEditor = { id: room.id, epoch, busy: true };
    roomSettingsError.hidden = true;
    sheetRoomSettings.hidden = false;
    renderRoomSettingsSheet(room);
    void client.getRoom(room.id).then((res) => {
      if (roomEditor !== editor || epoch !== connectEpoch || res?.room?.id !== room.id) return;
      editor.access = res.agentSettings || null;
      if (Array.isArray(res.room.providers)) {
        store.setRoomProviders(room.id, res.room.providers);
      }
      store.upsertRoom(res.room);
    }).catch(error => {
      if (roomEditor !== editor || epoch !== connectEpoch) return;
      roomSettingsError.textContent = error?.message || uiText("이 PC에 연결할 수 없어요");
      roomSettingsError.hidden = false;
    }).finally(() => {
      if (roomEditor !== editor || epoch !== connectEpoch) return;
      editor.busy = false;
      renderRoomSettingsSheet(store.getState().rooms.find(r => r.id === room.id));
    });
  }

  // --- Global Search Sheet ---
  function openSearchSheet() {
    if (!sheetSearch) return;
    searchError.hidden = true;
    searchEmpty.hidden = true;
    globalSearchInput.value = "";
    searchResultList.replaceChildren();
    sheetSearch.hidden = false;
    globalSearchInput.focus();
  }

  async function runGlobalSearch() {
    const epoch = connectEpoch;
    const q = globalSearchInput.value.trim();
    searchError.hidden = true;
    if (!q) {
      searchEmpty.hidden = true;
      searchResultList.replaceChildren();
      return;
    }
    try {
      const res = await client.searchMessages(q);
      if (epoch !== connectEpoch) return;
      const hits = Array.isArray(res?.results) ? res.results : [];
      searchEmpty.hidden = hits.length > 0;
      const rows = hits.map((hit) => {
        const li = document.createElement("li");
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "search-hit-btn";
        const head = document.createElement("div");
        head.className = "search-hit-head";
        const title = document.createElement("strong");
        title.textContent = hit.title || uiText("대화방");
        const meta = document.createElement("small");
        meta.textContent = [hit.projectName, formatTime(hit.ts)].filter(Boolean).join(" · ");
        head.append(title, meta);
        const snippet = document.createElement("p");
        snippet.className = "search-hit-snippet";
        snippet.textContent = hit.snippet || "";
        btn.append(head, snippet);
        btn.addEventListener("click", () => {
          sheetSearch.hidden = true;
          if (hit.sessionId) void openRoom(hit.sessionId);
        });
        li.append(btn);
        return li;
      });
      searchResultList.replaceChildren(...rows);
    } catch (error) {
      if (epoch !== connectEpoch) return;
      searchError.textContent = error?.message || uiText("검색하지 못했어요.");
      searchError.hidden = false;
    }
  }

  // --- Work Traces Sheet ---
  function traceStatusLabel(status) {
    if (status === "running") return uiText("작업 중");
    if (status === "completed") return uiText("완료");
    if (status === "failed" || status === "error") return uiText("오류");
    if (status === "interrupted") return uiText("중단됨");
    return String(status || "");
  }

  function showTracesListMode() {
    activeTraceId = null;
    activeTraceOffset = 0;
    activeTraceEvents = [];
    traceBackBtn.hidden = true;
    tracesSheetTitle.textContent = uiText("작업 기록");
    traceList.hidden = false;
    traceDetail.hidden = true;
  }

  async function openTracesSheet() {
    const epoch = connectEpoch;
    const roomId = store.getState().activeRoomId;
    if (!roomId || !sheetTraces) return;
    showTracesListMode();
    tracesError.hidden = true;
    tracesEmpty.hidden = true;
    traceList.replaceChildren();
    sheetTraces.hidden = false;
    try {
      const res = await client.listTraces(roomId);
      if (epoch !== connectEpoch) return;
      const items = Array.isArray(res?.traces) ? res.traces : [];
      tracesEmpty.hidden = items.length > 0;
      const rows = items.map((item) => {
        const li = document.createElement("li");
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "trace-row-btn";
        const head = document.createElement("div");
        head.className = "trace-row-head";
        const left = document.createElement("strong");
        left.textContent = `${agentDisplayName(item.agentId)} · ${traceStatusLabel(item.status)}`;
        const right = document.createElement("small");
        right.textContent = formatTime(item.ts);
        head.append(left, right);
        btn.append(head);
        if (Number.isFinite(item.count)) {
          const sub = document.createElement("p");
          sub.className = "skill-row-desc";
          sub.textContent = uiText`이벤트 ${item.count}건`;
          btn.append(sub);
        }
        btn.addEventListener("click", () => void openTraceDetail(item.id, item.agentId));
        li.append(btn);
        return li;
      });
      traceList.replaceChildren(...rows);
    } catch (error) {
      if (epoch !== connectEpoch) return;
      tracesError.textContent = error?.message || uiText("작업 기록을 불러오지 못했어요.");
      tracesError.hidden = false;
    }
  }

  function renderTraceEvents() {
    const cards = activeTraceEvents.map((ev) => {
      const li = document.createElement("li");
      li.className = "trace-event-card";
      const head = document.createElement("strong");
      head.textContent = [ev.kind, ev.tool, ev.state].filter(Boolean).join(" · ") || "event";
      li.append(head);
      const bodyText = ev.command || ev.output || ev.text || ev.data || ev.error || "";
      if (bodyText) {
        const pre = document.createElement("pre");
        pre.textContent = typeof bodyText === "string" ? bodyText : JSON.stringify(bodyText, null, 2);
        li.append(pre);
      }
      return li;
    });
    traceEventsList.replaceChildren(...cards);
  }

  async function showTraceHandoff(sessionId, id, epoch) {
    const panel = document.getElementById("trace-handoff");
    panel.replaceChildren();
    if (!supportsRoomActions) return;
    const current = () => epoch === connectEpoch && activeTraceId === id && store.getState().activeRoomId === sessionId;
    try {
      const detail = await client.invoke("workTrace", { sessionId, id });
      if (!current() || !detail.canContinue) return;
      const room = store.getState().rooms.find(r => r.id === sessionId);
      const targets = room?.agents?.filter(a => a.id !== detail.agentId && a.available && a.enabled !== false);
      if (!targets?.length) return;
      const picker = document.createElement("select");
      for (const target of targets) picker.append(new Option(target.name || target.id, target.id));
      const buttons = document.createElement("div");
      buttons.className = "participant-actions";
      const status = document.createElement("small");
      async function submit(stopFirst) {
        if (!current() || picker.disabled) return;
        picker.disabled = true;
        for (const button of buttons.children) button.disabled = true;
        status.textContent = uiText("진행 중인 작업이 끝나면 이어서 맡깁니다.");
        try {
          await client.invoke("continueWork", { sessionId, id, targetId: picker.value, stopFirst });
          if (current()) status.textContent = uiText("이어받기를 시작했습니다.");
        } catch (error) {
          if (!current()) return;
          status.textContent = error.message;
          picker.disabled = false;
          for (const button of buttons.children) button.disabled = false;
        }
      }
      buttons.append(actionButton(uiText("이어서 맡기기"), false, () => void submit(false), true));
      if (detail.status === "running") {
        buttons.append(actionButton(uiText("중지하고 이어 맡기기"), false, () => void submit(true)));
      }
      panel.append(participantField(uiText("이어받을 참가자"), picker, false), buttons, status);
    } catch (error) {
      if (current()) panel.textContent = error.message;
    }
  }

  async function openTraceDetail(traceId, agentId, { append = false } = {}) {
    const epoch = connectEpoch;
    const roomId = store.getState().activeRoomId;
    if (!roomId || !traceId) return;
    tracesError.hidden = true;
    if (!append) {
      activeTraceId = traceId;
      activeTraceOffset = 0;
      activeTraceEvents = [];
      traceBackBtn.hidden = false;
      tracesSheetTitle.textContent = agentId ? `${agentDisplayName(agentId)} · ${uiText("작업 기록")}` : uiText("작업 기록");
      traceList.hidden = true;
      traceDetail.hidden = false;
      traceEventsList.replaceChildren();
      void showTraceHandoff(roomId, traceId, epoch);
    }
    try {
      const page = await client.readTrace(roomId, traceId, { offset: activeTraceOffset });
      if (epoch !== connectEpoch || activeTraceId !== traceId || store.getState().activeRoomId !== roomId) return;
      const incoming = Array.isArray(page?.events) ? page.events : [];
      activeTraceEvents = append ? [...activeTraceEvents, ...incoming] : incoming;
      const nextOffset = Number.isInteger(page?.nextOffset) ? page.nextOffset : null;
      if (nextOffset !== null && nextOffset > activeTraceOffset) {
        activeTraceOffset = nextOffset;
        traceMoreBtn.hidden = false;
      } else {
        traceMoreBtn.hidden = true;
      }
      renderTraceEvents();
    } catch (error) {
      if (epoch !== connectEpoch) return;
      tracesError.textContent = error?.message || uiText("작업 기록을 불러오지 못했어요.");
      tracesError.hidden = false;
    }
  }

  // --- Skills Sheet ---
  function openSkillsSheet() {
    if (!sheetSkills) return;
    sheetSkills.hidden = false;
    renderSkillsSheet(store.getState());
  }

  async function participantAction(editor, method, args = {}) {
    if (!supportsRoomActions) return;
    return editRoom(editor, async roomId => {
      const remote = client;
      const reply = await remote.invoke(method, { sessionId: roomId, ...args });
      if (editor !== roomEditor || editor.epoch !== connectEpoch || roomId !== store.getState().activeRoomId) return;
      editor.accounts = method === "accountsList" ? reply.accounts : null;
      if (method !== "accountsList") return remote.getRoom(roomId);
    });
  }

  // Thread-scoped v4 actions (memories, workspace review) act on the thread this device selected on
  // the PC. The selection is per device, so it never moves the PC user's own active thread.
  let remoteSelection = { epoch: -1, roomId: null };
  async function withRemoteRoom(roomId, action) {
    const epoch = connectEpoch;
    try {
      if (remoteSelection.epoch !== epoch || remoteSelection.roomId !== roomId) {
        await client.invoke("sessionsSelect", { sessionId: roomId });
        if (epoch === connectEpoch) remoteSelection = { epoch, roomId };
      }
      return await action();
    } catch (error) {
      remoteSelection = { epoch: -1, roomId: null };
      throw error;
    }
  }

  function updateRoomPatch(patch, editor = roomEditor) {
    return editRoom(editor, roomId => client.updateRoom(roomId, patch));
  }

  async function editRoom(editor, apply) {
    const epoch = connectEpoch;
    const roomId = store.getState().activeRoomId;
    if (!roomId || !editor || editor !== roomEditor || editor.busy || editor.epoch !== epoch || editor.id !== roomId) return;
    editor.busy = true;
    renderRoomSettingsSheet(store.getState().rooms.find(r => r.id === roomId));
    roomSettingsError.hidden = true;
    try {
      const res = await apply(roomId);
      if (epoch !== connectEpoch || editor !== roomEditor || res?.room?.id !== roomId) return;
      if (res.agentSettings) editor.access = res.agentSettings;
      if (Array.isArray(res.room.providers)) store.setRoomProviders(roomId, res.room.providers);
      store.upsertRoom(res.room);
    } catch (error) {
      if (epoch !== connectEpoch || editor !== roomEditor) return;
      roomSettingsError.textContent = error?.message || uiText("설정을 변경하지 못했어요.");
      roomSettingsError.hidden = false;
    } finally {
      if (epoch === connectEpoch && editor === roomEditor) {
        editor.busy = false;
        renderRoomSettingsSheet(store.getState().rooms.find(r => r.id === roomId));
      }
    }
  }

  async function toggleRoomArchive() {
    const room = store.getState().rooms.find((r) => r.id === store.getState().activeRoomId);
    if (!room || typeof room.archived !== "boolean") return;
    const archived = !room.archived;
    await editRoom(roomEditor, async (roomId) => {
      await client.invoke("sessionsSetArchived", { sessionId: roomId, archived });
      return client.getRoom(roomId);
    });
    if (archived && store.getState().rooms.find((r) => r.id === room.id)?.archived === true) {
      sheetRoomSettings.hidden = true;
      setScreen("rooms");
    }
  }

  // --- Changes Sheet (workspace review) ---
  let changesView = null;

  function changesNotice(message) {
    changesError.textContent = message;
    changesError.hidden = !message;
  }

  async function openChangesSheet() {
    const roomId = store.getState().activeRoomId;
    if (!roomId || !supportsRoomActions) return;
    sheetRoomSettings.hidden = true;
    sheetChanges.hidden = false;
    await loadChanges(roomId);
  }

  async function loadChanges(roomId) {
    const view = changesView = { epoch: connectEpoch, roomId, path: null };
    changesTitle.textContent = uiText("변경 사항");
    changesBackBtn.hidden = true;
    changesDiff.hidden = true;
    changesDiff.replaceChildren();
    changesFileList.hidden = false;
    changesFileList.replaceChildren();
    changesEmpty.hidden = true;
    changesNotice("");
    try {
      const res = await withRemoteRoom(roomId, () => client.invoke("workspaceChanges", { sessionId: roomId }));
      if (view !== changesView || view.epoch !== connectEpoch) return;
      if (res.isRepo === false) {
        changesEmpty.textContent = uiText("이 작업 폴더는 Git 저장소가 아니에요.");
        changesEmpty.hidden = false;
        return;
      }
      const files = Array.isArray(res.files) ? res.files : [];
      changesEmpty.textContent = uiText("변경된 파일이 없어요.");
      changesEmpty.hidden = files.length > 0;
      changesFileList.replaceChildren(...files.map((file) => {
        const li = document.createElement("li");
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "trace-row-btn change-row-btn";
        const head = document.createElement("span");
        head.className = "trace-row-head";
        const name = document.createElement("strong");
        name.textContent = file.path;
        const stat = document.createElement("small");
        const counts = [Number.isFinite(file.added) ? `+${file.added}` : "", Number.isFinite(file.removed) ? `-${file.removed}` : ""]
          .filter(Boolean).join(" ");
        stat.textContent = [file.status, counts].filter(Boolean).join(" · ");
        head.append(name, stat);
        btn.append(head);
        btn.addEventListener("click", () => void openDiff(view, file.path));
        li.append(btn);
        return li;
      }));
      if (res.truncated) changesNotice(uiText("변경 파일이 많아 일부만 표시했어요."));
    } catch (error) {
      if (view !== changesView || view.epoch !== connectEpoch) return;
      changesNotice(error?.message || uiText("변경 사항을 불러오지 못했어요."));
    }
  }

  async function openDiff(view, path) {
    if (view !== changesView) return;
    view.path = path;
    changesFileList.hidden = true;
    changesEmpty.hidden = true;
    changesBackBtn.hidden = false;
    changesTitle.textContent = path;
    changesDiff.hidden = false;
    changesDiff.setAttribute("aria-busy", "true");
    changesNotice("");
    try {
      const diff = await withRemoteRoom(view.roomId, () => client.invoke("workspaceDiff", { sessionId: view.roomId, path }));
      if (view !== changesView || view.path !== path || view.epoch !== connectEpoch) return;
      renderDiff(view, diff);
    } catch (error) {
      if (view !== changesView || view.path !== path) return;
      changesDiff.replaceChildren();
      changesNotice(error?.message || uiText("변경 내용을 불러오지 못했어요."));
    } finally {
      if (view === changesView) changesDiff.removeAttribute("aria-busy");
    }
  }

  function diffButton(label, onClick, className = "btn btn-ghost btn-compact") {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = className;
    btn.textContent = label;
    btn.addEventListener("click", onClick);
    return btn;
  }

  // Same rules as the desktop diff panel: hunks of the working diff can be staged or reverted with
  // the review token, and changed or context lines take comments with the comment token.
  function renderDiff(view, diff) {
    const scope = diff.kind === "staged" ? "staged" : "working";
    const lines = String(diff.diff || "").split("\n");
    const positions = scope === "working" && diff.review?.token ? diff.review.positions || [] : [];
    const commentToken = diff.commentTokens?.[scope] || "";
    const comments = (Array.isArray(diff.comments) ? diff.comments : []).filter((comment) => comment.scope === scope);
    const nodes = [];
    if (scope === "staged") nodes.push(Object.assign(document.createElement("p"), {
      className: "room-settings-note", textContent: uiText("스테이지된 변경이에요. 코멘트만 남길 수 있어요."),
    }));
    const pre = document.createElement("div");
    pre.className = "diff-lines";
    for (const [row, text] of lines.entries()) {
      const hunk = positions.indexOf(row);
      if (hunk !== -1) {
        const bar = document.createElement("div");
        bar.className = "diff-hunk-bar";
        const label = document.createElement("span");
        label.textContent = uiText`변경 묶음 ${hunk + 1}`;
        bar.append(label,
          diffButton(uiText("스테이지"), () => void applyHunk(view, diff, hunk, "stage")),
          diffButton(uiText("되돌리기"), () => void applyHunk(view, diff, hunk, "revert")));
        pre.append(bar);
      }
      const line = document.createElement("div");
      const kind = text.startsWith("@@") ? "hunk" : /^(diff |index |--- |\+\+\+ |new file|deleted file|similarity|rename )/.test(text)
        ? "meta" : text.startsWith("+") ? "add" : text.startsWith("-") ? "del" : "ctx";
      line.className = `diff-line is-${kind}`;
      line.textContent = text || " ";
      if (commentToken && ["add", "del", "ctx"].includes(kind) && row < 2500) {
        line.tabIndex = 0;
        line.setAttribute("role", "button");
        line.setAttribute("aria-label", uiText`${row + 1}번째 줄에 코멘트`);
        line.addEventListener("click", () => openCommentForm(view, diff, scope, commentToken, row, line));
      }
      pre.append(line);
      for (const comment of comments.filter((entry) => entry.row === row)) {
        const note = document.createElement("div");
        note.className = "diff-comment";
        const body = document.createElement("span");
        body.textContent = comment.text;
        note.append(body, diffButton(uiText("삭제"), () => void commentAction(view, diff.path || view.path, { removeId: comment.id }), "text-btn"));
        pre.append(note);
      }
    }
    nodes.push(pre);
    if (diff.truncated) nodes.push(Object.assign(document.createElement("p"), {
      className: "room-settings-note", textContent: uiText("변경 내용이 길어 일부만 표시했어요."),
    }));
    changesDiff.replaceChildren(...nodes);
  }

  function openCommentForm(view, diff, scope, token, row, line) {
    if (line.nextElementSibling?.classList.contains("diff-comment-form")) return;
    const form = document.createElement("form");
    form.className = "diff-comment-form";
    const input = document.createElement("textarea");
    input.rows = 2;
    input.maxLength = 2000;
    input.setAttribute("aria-label", uiText("코멘트"));
    const row2 = document.createElement("div");
    row2.className = "memory-edit-actions";
    const save = document.createElement("button");
    save.type = "submit";
    save.className = "btn btn-primary btn-compact";
    save.textContent = uiText("저장");
    row2.append(diffButton(uiText("취소"), () => form.remove()), save);
    form.append(input, row2);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!input.value.trim()) return;
      save.disabled = true;
      void commentAction(view, diff.path || view.path, { scope, token, row, text: input.value })
        .finally(() => { if (form.isConnected) save.disabled = false; });
    });
    line.after(form);
    input.focus();
  }

  async function commentAction(view, path, comment) {
    if (view !== changesView) return;
    changesNotice("");
    try {
      const res = await withRemoteRoom(view.roomId, () => client.invoke("commentWorkspaceDiff", { sessionId: view.roomId, path, comment }));
      if (view !== changesView) return;
      if (res?.stale) changesNotice(uiText("파일이 바뀌었어요. 다시 불러왔어요."));
      await openDiff(view, view.path);
    } catch (error) {
      if (view === changesView) changesNotice(error?.message || uiText("코멘트를 저장하지 못했어요."));
    }
  }

  async function applyHunk(view, diff, hunk, action) {
    if (view !== changesView || changesDiff.getAttribute("aria-busy") === "true") return;
    if (action === "revert") {
      const ok = await remoteConfirm(
        uiText`‘${view.path}’의 변경 묶음 ${hunk + 1}을 되돌릴까요?`,
        { title: uiText("변경 되돌리기"), confirmLabel: uiText("되돌리기"), danger: true },
      );
      if (!ok) return;
    }
    changesDiff.setAttribute("aria-busy", "true");
    for (const button of changesDiff.querySelectorAll("button")) button.disabled = true;
    changesNotice("");
    try {
      const res = await withRemoteRoom(view.roomId, () => client.invoke("applyWorkspaceHunk", {
        sessionId: view.roomId, path: view.path, token: diff.review.token, hunk, action,
      }));
      if (view !== changesView) return;
      // Staging or reverting can drop the file from the change list, and the PC only serves diffs
      // for files in this device's latest listing, so refresh the list before reopening the file.
      const path = view.path;
      const list = await withRemoteRoom(view.roomId, () => client.invoke("workspaceChanges", { sessionId: view.roomId }));
      if (view !== changesView) return;
      if ((list?.files || []).some((file) => file.path === path)) await openDiff(view, path);
      else await loadChanges(view.roomId);
      if (res?.stale && view === changesView) changesNotice(uiText("파일이 바뀌었어요. 다시 불러왔어요."));
    } catch (error) {
      if (view !== changesView) return;
      changesNotice(error?.message || uiText("변경 묶음을 반영하지 못했어요."));
      for (const button of changesDiff.querySelectorAll("button")) button.disabled = false;
    } finally {
      if (view === changesView) changesDiff.removeAttribute("aria-busy");
    }
  }

  // --- Memories Sheet ---
  function openMemoriesSheet() {
    memoriesError.hidden = true;
    const state = store.getState();
    const activeRoom = state.rooms.find((r) => r.id === state.activeRoomId);
    memoryProjectSelect.replaceChildren(
      ...state.projects.map((project) => {
        const opt = document.createElement("option");
        opt.value = project.id;
        opt.textContent = project.name;
        return opt;
      })
    );
    if (activeRoom?.projectId && state.projects.some((p) => p.id === activeRoom.projectId)) {
      memoryProjectSelect.value = activeRoom.projectId;
      memoryScope = "project";
    } else {
      memoryScope = "user";
    }
    syncMemoryScopeUi();
    sheetMemories.hidden = false;
    void loadMemories();
  }

  function syncMemoryScopeUi() {
    for (const btn of memoryScopeTabs.querySelectorAll("[data-scope]")) {
      btn.classList.toggle("is-active", btn.dataset.scope === memoryScope);
    }
    memoryProjectSelect.hidden = memoryScope !== "project" || memoryProjectSelect.options.length === 0;
  }

  async function loadMemories() {
    const epoch = connectEpoch;
    const scope = memoryScope;
    memoriesError.hidden = true;
    const projectId = memoryScope === "project" ? memoryProjectSelect.value : null;
    if (memoryScope === "project" && !projectId) {
      memoriesEmpty.hidden = false;
      memoryList.replaceChildren();
      return;
    }
    try {
      const res = await client.listMemories({
        scope,
        projectId,
        query: memorySearchInput.value.trim(),
      });
      if (epoch !== connectEpoch) return;
      const items = Array.isArray(res?.memories) ? res.memories : [];
      const readOnly = Boolean(res?.readOnly);
      const room = readOnly ? null : memoryRoomFor(scope, projectId);
      memoriesEmpty.hidden = items.length > 0;
      const nodes = items.map((mem) => {
        const li = document.createElement("li");
        li.className = "memory-card";

        const head = document.createElement("div");
        head.className = "memory-card-head";
        const tags = document.createElement("div");
        tags.className = "memory-card-tags";
        if (mem.key) {
          const badge = document.createElement("span");
          badge.className = "memory-badge";
          badge.textContent = mem.key;
          tags.append(badge);
        }
        if (mem.type) {
          const typeTag = document.createElement("small");
          typeTag.textContent = mem.type;
          tags.append(typeTag);
        }
        if (mem.pinned) {
          const pinTag = document.createElement("small");
          pinTag.className = "memory-pin-tag";
          pinTag.textContent = uiText("고정됨");
          tags.append(pinTag);
        }
        head.append(tags);
        const actions = document.createElement("div");
        actions.className = "memory-card-actions";
        head.append(actions);

        const body = document.createElement("p");
        body.className = "memory-text";
        body.textContent = mem.text || "";

        if (room && mem.id) {
          const base = { scope, id: mem.id, ...(mem.rev !== undefined ? { rev: mem.rev } : {}) };
          const pinBtn = document.createElement("button");
          pinBtn.type = "button";
          pinBtn.className = "text-btn";
          pinBtn.textContent = mem.pinned ? uiText("고정 해제") : uiText("고정");
          pinBtn.addEventListener("click", () => {
            pinBtn.disabled = true;
            void memoryAction(epoch, room, "memoriesPin", { ...base, pinned: !mem.pinned }, uiText("기억을 고정하지 못했어요."));
          });
          const editBtn = document.createElement("button");
          editBtn.type = "button";
          editBtn.className = "text-btn";
          editBtn.textContent = uiText("수정");
          editBtn.addEventListener("click", () => {
            const form = document.createElement("form");
            form.className = "memory-edit-form";
            const input = document.createElement("textarea");
            input.rows = 4;
            input.value = mem.text || "";
            input.setAttribute("aria-label", uiText("기억 내용"));
            const row = document.createElement("div");
            row.className = "memory-edit-actions";
            const cancel = document.createElement("button");
            cancel.type = "button";
            cancel.className = "btn btn-ghost btn-compact";
            cancel.textContent = uiText("취소");
            cancel.addEventListener("click", () => { form.replaceWith(body); editBtn.disabled = false; });
            const save = document.createElement("button");
            save.type = "submit";
            save.className = "btn btn-primary btn-compact";
            save.textContent = uiText("저장");
            row.append(cancel, save);
            form.append(input, row);
            form.addEventListener("submit", (event) => {
              event.preventDefault();
              save.disabled = true;
              void memoryAction(epoch, room, "memoriesCorrect", { ...base, text: input.value, type: mem.type },
                uiText("기억을 수정하지 못했어요.")).finally(() => { if (form.isConnected) save.disabled = false; });
            });
            editBtn.disabled = true;
            body.replaceWith(form);
            input.focus();
          });
          actions.append(pinBtn, editBtn);
        }

        if (!readOnly && mem.id) {
          const delBtn = document.createElement("button");
          delBtn.type = "button";
          delBtn.className = "text-btn";
          delBtn.textContent = uiText("삭제");
          delBtn.addEventListener("click", async () => {
            if (epoch !== connectEpoch) return;
            try {
              await client.deleteMemory(mem.id, { scope, projectId, rev: mem.rev });
              if (epoch === connectEpoch) await loadMemories();
            } catch (error) {
              if (epoch !== connectEpoch) return;
              memoriesError.textContent = error?.message || uiText("기억을 삭제하지 못했어요.");
              memoriesError.hidden = false;
            }
          });
          actions.append(delBtn);
        }

        li.append(head, body);
        return li;
      });
      memoryList.replaceChildren(...nodes);
    } catch (error) {
      if (epoch !== connectEpoch) return;
      memoriesError.textContent = error?.message || uiText("기억을 불러오지 못했어요.");
      memoriesError.hidden = false;
    }
  }

  // Correcting or pinning needs a thread in the same scope: any thread for personal memories,
  // a thread of that project for project memories. Older hosts keep the read-and-delete sheet.
  function memoryRoomFor(scope, projectId) {
    if (!supportsRoomActions) return null;
    const { rooms, activeRoomId } = store.getState();
    const matches = room => scope === "user" || (room.projectId ?? null) === (projectId ?? null);
    return rooms.find(room => room.id === activeRoomId && matches(room)) || rooms.find(matches) || null;
  }

  async function memoryAction(epoch, room, method, args, fallback) {
    if (epoch !== connectEpoch) return;
    memoriesError.hidden = true;
    try {
      await withRemoteRoom(room.id, () => client.invoke(method, {
        sessionId: room.id, projectId: args.scope === "project" ? room.projectId ?? null : null, ...args,
      }));
      if (epoch === connectEpoch) await loadMemories();
    } catch (error) {
      if (epoch !== connectEpoch) return;
      memoriesError.textContent = error?.message || fallback;
      memoriesError.hidden = false;
      await loadMemories();
    }
  }

  // --- Image Attachments ---
  function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || "");
        const comma = result.indexOf(",");
        resolve({
          dataUrl: result,
          dataBase64: comma !== -1 ? result.slice(comma + 1) : result,
        });
      };
      reader.onerror = () => reject(new Error("read_failed"));
      reader.readAsDataURL(file);
    });
  }

  async function handleImageFiles(files) {
    const epoch = connectEpoch;
    const roomId = store.getState().activeRoomId;
    if (!roomId || !files?.length || uploading) return;
    uploading = true;
    attachImageBtn.disabled = true;
    openCameraBtn.disabled = true;
    showComposerError("");
    try {
      for (const file of Array.from(files).slice(0, 6)) {
        const mime = String(file.type || "").toLowerCase();
        const textFile = !ALLOWED_IMAGE_TYPES.has(mime);
        if (textFile && !supportsRoomActions) {
          showComposerError(uiText("PNG, JPEG, WebP, GIF 이미지만 첨부할 수 있어요."));
          continue;
        }
        if (file.size > MAX_IMAGE_BYTES) {
          showComposerError(uiText`파일이 너무 큽니다. (최대 ${5}MiB)`);
          continue;
        }
        const { dataUrl, dataBase64 } = await readFileAsBase64(file);
        if (epoch !== connectEpoch) return;
        const uploaded = await client.uploadAttachment(roomId, {
          name: file.name || "phone-image",
          textFile,
          mime,
          dataBase64,
        });
        if (epoch !== connectEpoch) return;
        if (uploaded?.attachment) {
          store.addPendingAttachment(roomId, {
            ...uploaded.attachment,
            previewUrl: textFile ? null : dataUrl,
          });
        }
      }
    } catch (error) {
      if (epoch !== connectEpoch) return;
      showComposerError(error?.message || uiText("이미지를 업로드하지 못했어요."));
    } finally {
      uploading = false;
      attachImageBtn.disabled = false;
      openCameraBtn.disabled = false;
      composerFileInput.value = "";
    }
  }

  function stopPhotoCamera() {
    for (const track of cameraSession?.stream?.getTracks() || []) track.stop();
    cameraSession = null;
    cameraVideo.srcObject = null;
    cameraCaptureBtn.disabled = true;
    cameraModal.hidden = true;
  }

  async function openPhotoCamera() {
    const roomId = store.getState().activeRoomId;
    if (!roomId || cameraSession || uploading) return;
    const current = { roomId, stream: null };
    cameraSession = current;
    cameraModal.hidden = false;
    showComposerError("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1600 }, height: { ideal: 1200 } },
      });
      if (cameraSession !== current) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      current.stream = stream;
      if (document.hidden) {
        stopPhotoCamera();
        return;
      }
      cameraVideo.srcObject = stream;
      await cameraVideo.play();
      if (cameraSession === current) cameraCaptureBtn.disabled = false;
    } catch {
      if (cameraSession !== current) return;
      stopPhotoCamera();
      showComposerError(uiText("카메라를 열지 못했어요. 카메라 권한을 확인해 주세요."));
    }
  }

  async function capturePhoto() {
    const current = cameraSession;
    const { videoWidth, videoHeight } = cameraVideo;
    if (!current?.stream || !videoWidth || !videoHeight) return;
    cameraCaptureBtn.disabled = true;
    try {
      const canvas = document.createElement("canvas");
      const scale = Math.min(1, 1600 / Math.max(videoWidth, videoHeight));
      canvas.width = Math.round(videoWidth * scale);
      canvas.height = Math.round(videoHeight * scale);
      canvas.getContext("2d").drawImage(cameraVideo, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", 0.86));
      if (cameraSession !== current) return;
      stopPhotoCamera();
      if (current.roomId !== store.getState().activeRoomId) return;
      if (!blob) throw new Error("photo_encoding_failed");
      await handleImageFiles([new File([blob], "photo.jpg", { type: blob.type })]);
    } catch {
      if (cameraSession === current) stopPhotoCamera();
      showComposerError(uiText("사진을 첨부하지 못했어요."));
    }
  }

  function startEventStream(epoch, pcKey) {
    streamHandle?.close();
    sseReconnectFailures = 0;
    streamHandle = client.connectEvents({
      since: store.getState().lastEventSeq,
      onStateChange: (next) => {
        if (epoch !== connectEpoch) return;
        if (next === "connected") {
          const wasOffline = store.getState().connection === "offline";
          sseReconnectFailures = 0;
          store.setConnection("connected");
          store.setPcStatus(pcKey, "online");
          if (wasOffline) {
            void Promise.all([refreshRooms(), refreshProjects()]).catch(() => {});
          }
          return;
        }
        if (next === "reconnecting") {
          sseReconnectFailures += 1;
          if (sseReconnectFailures >= 2) {
            store.setConnection("offline");
            store.setPcStatus(pcKey, "offline");
            return;
          }
        }
        store.setConnection(next);
      },
      onEvent: (evt) => {
        if (epoch !== connectEpoch) return;
        if (evt.event === "rooms.changed") {
          void refreshRooms().catch(() => {});
          void refreshProjects();
          return;
        }
        store.applyEvent(evt);
        if (evt.event === "approval.requested" && evt.data?.summary) {
          androidBridge?.notify?.(
            uiText("CodePet 권한 승인 요청"),
            `${agentDisplayName(evt.data.agent)}: ${evt.data.summary}`,
            JSON.stringify({ pcKey, roomId: evt.data.sessionId || "" })
          );
        } else if (evt.event === "message.done" && document.hidden && evt.data?.message?.author !== "user") {
          const msg = evt.data.message;
          androidBridge?.notify?.(
            msg.authorName || agentDisplayName(msg.author),
            String(msg.text || "").slice(0, 140),
            JSON.stringify({ pcKey, roomId: msg.sessionId || "" })
          );
        }
      },
      onResync: async (event) => {
        if (epoch !== connectEpoch) return;
        store.applyEvent(event);
        try {
          await refreshProjects();
          await refreshRooms();
          const roomId = store.getState().activeRoomId;
          if (roomId) {
            const res = await client.listMessages(roomId, { limit: 50 });
            if (epoch !== connectEpoch) return;
            store.setRoomMessages(roomId, res.messages || [], { hasMore: Boolean(res.hasMore) });
          }
        } catch {}
      },
    });
  }

  function handleUnauthorized(pcKey = activeConnectKey) {
    connectEpoch += 1;
    streamHandle?.close();
    streamHandle = null;
    clearOfflineRetry();
    client.revokeBlobUrls();
    if (pcKey) {
      store.clearRoomState();
      store.setConnection("unauthorized");
      store.setPcStatus(pcKey, "unauthorized");
      setScreen("rooms");
      return;
    }
    store.reset();
    store.setPcs(registry.pcs, registry.activeKey);
    openAddPcView(false);
    showPairError(uiText("기기 연결이 만료되었거나 해제되었어요. 다시 짝지어 주세요."));
  }

  function renderTailnetStatus(raw) {
    if (!tailnetBanner || !androidBridge) return;
    let info = raw;
    if (typeof raw === "string") {
      try { info = JSON.parse(raw); } catch { info = null; }
    }
    if (!info || typeof info !== "object") return;
    if (Array.isArray(info.peers)) {
      const prevPeers = store.getState().tailnetPeers;
      store.setTailnetPeers(info.peers);
      const activePc = getActivePc();
      const activeHost = activePc?.host ? activePc.host.toLowerCase() : "";
      if (activeHost && viewPair.hidden && store.getState().connection === "offline") {
        const nowOnline = store.getState().tailnetPeers[activeHost] === true;
        if (nowOnline && prevPeers[activeHost] !== true) {
          void connectToPc(activePc);
        }
      }
    } else if (info.state !== "Running" && Object.keys(store.getState().tailnetPeers).length > 0) {
      store.setTailnetPeers([]);
    }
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
    if (isDesktop) {
      const target = parseTailnetAddress(host);
      if (!target || Number(port) !== target.port) throw new Error(uiText("연결할 PC를 선택해 주세요."));
      return `codepet-remote://desktop/pc/${target.host}`;
    }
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

  function scheduleOfflineRetry(record, epoch, attempt = 0) {
    clearOfflineRetry();
    const delay = Math.min(15000, 5000 + attempt * 2500);
    offlineRetryTimer = setTimeout(async () => {
      offlineRetryTimer = null;
      if (epoch !== connectEpoch || !viewPair.hidden) return;
      await connectToPc(record, { silent: true, attempt: attempt + 1 });
    }, delay);
  }

  async function healthWithTimeout(targetClient, timeoutMs = 6000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await targetClient.health(controller.signal);
    } finally {
      clearTimeout(timer);
    }
  }

  async function refreshDesktopPeers() {
    if (desktopRefreshBtn.disabled) return;
    desktopRefreshBtn.disabled = true;
    desktopPeerStatus.textContent = uiText("연결할 PC를 찾는 중이에요.");
    const selected = desktopPeerSelect.value;
    try {
      const { state, ready, pcName } = await (await fetch("/local/status", { signal: AbortSignal.timeout(6000) })).json();
      if (pcName && pairDeviceName.value === "CodePet PC") pairDeviceName.value = pcName.slice(0, 60);
      if (!ready) {
        desktopPeerSelect.replaceChildren(new Option(uiText("연결할 PC를 선택해 주세요."), ""));
        desktopPeerIds = new Map();
        desktopPeerStatus.textContent = state === "Disabled" || state === "NeedsLogin"
          ? uiText("이 PC의 원격 접속 설정에서 연결을 켜고 로그인해 주세요.")
          : uiText("원격 연결 모듈에 연결하지 못했어요.");
        return;
      }
      const response = await fetch("/peers", { signal: AbortSignal.timeout(6000) });
      if (!response.ok) throw new Error();
      const { peers } = await response.json();
      const allowedPeers = (peers || []).filter(peer => !embedHost || peer.host === embedHost);
      const candidates = await Promise.all(allowedPeers.map(async ({ host, online }) => {
        let health;
        if (online) {
          try {
            const baseUrl = await resolveTailnetBaseUrl(host, 7420);
            health = await healthWithTimeout(createRemoteClient({ baseUrl }), 3000);
          } catch {}
        }
        return { host, name: String(health?.pcName || host).slice(0, 160), pcId: health?.pcId, online };
      }));
      desktopPeerIds = new Map(candidates.map(({ host, pcId }) => [host, pcId]));
      desktopPeerSelect.replaceChildren(new Option(uiText("연결할 PC를 선택해 주세요."), ""));
      for (const peer of candidates) {
        const label = peer.name === peer.host ? peer.name : `${peer.name} (${peer.host})`;
        desktopPeerSelect.add(new Option(peer.online ? label : `${label} · ${uiText("오프라인")}`, peer.host));
      }
      const desiredHost = embedHost || selected;
      desktopPeerSelect.value = desktopPeerIds.has(desiredHost) ? desiredHost : "";
      desktopPeerStatus.textContent = candidates.length
        ? uiText("대상 PC의 설정에서 ‘새 기기 연결’을 눌러 8자리 코드를 확인하세요.")
        : uiText("같은 계정에 연결된 다른 CodePet PC가 없어요.");
    } catch {
      desktopPeerStatus.textContent = uiText("원격 연결 모듈에 연결하지 못했어요.");
    } finally {
      desktopRefreshBtn.disabled = false;
    }
  }

  function openAddPcView(canCancel = registry.pcs.length > 0) {
    connectEpoch += 1;
    clearOfflineRetry();
    streamHandle?.close();
    streamHandle = null;
    addingNewPc = Boolean(canCancel && (!embedHost || getActivePc()));
    if (pairNav) pairNav.hidden = !addingNewPc;
    showPairError("");
    pairInput.value = "";
    setScreen("pair");
    if (isDesktop) void refreshDesktopPeers();
  }

  function cancelAddPc() {
    const activePc = getActivePc();
    if (activePc) void connectToPc(activePc);
  }

  async function switchToPc(pcKey) {
    const target = embedHost ? getActivePc() : registry.pcs.find((entry) => entry.key === pcKey);
    if (!target || target.key !== pcKey) return;
    if (!embedHost) {
      registry = { ...latestRegistry(), activeKey: target.key };
      syncRegistryStore();
    }
    await connectToPc(target);
  }

  async function connectToPc(saved, { silent = false, attempt = 0 } = {}) {
    if (!saved?.token) {
      openAddPcView(false);
      return;
    }
    const epoch = ++connectEpoch;
    const differentPc = activeConnectKey !== saved.key;
    activeConnectKey = saved.key;
    addingNewPc = false;
    clearOfflineRetry();
    streamHandle?.close();
    streamHandle = null;
    client.revokeBlobUrls();
    supportsRoomActions = false;
    client = createRemoteClient({
      onUnauthorized: () => {
        if (epoch === connectEpoch) handleUnauthorized(saved.key);
      },
    });

    if (!silent) {
      sheetNewRoom.hidden = true;
      sheetRoomSettings.hidden = true;
      sheetMemories.hidden = true;
      if (sheetSearch) sheetSearch.hidden = true;
      if (sheetTraces) sheetTraces.hidden = true;
      if (sheetSkills) sheetSkills.hidden = true;
      clearTimeout(memorySearchTimer);
      clearTimeout(globalSearchTimer);
      closeLightbox();
      if (differentPc) {
        composerInput.value = "";
        composerInput.style.height = "auto";
      }
      store.clearRoomState();
      store.setIdentity({ pcName: saved.pcName, pcId: saved.pcId, deviceId: saved.deviceId });
      store.setPcs(registry.pcs, saved.key);
      store.setConnection("connecting");
      store.setPcStatus(saved.key, "connecting");
      setScreen("rooms");
    }

    let baseUrl = normalizeBaseUrl(saved.baseUrl || defaultBaseUrl());
    try {
      baseUrl = await resolveTailnetBaseUrl(saved.host, saved.port || 7420, baseUrl);
    } catch {
      if (epoch !== connectEpoch) return;
      store.setConnection("offline");
      store.setPcStatus(saved.key, "offline");
      scheduleOfflineRetry(saved, epoch, attempt);
      return;
    }
    if (epoch !== connectEpoch) return;

    client.setBaseUrl(baseUrl);

    try {
      const health = await healthWithTimeout(client);
      if (epoch !== connectEpoch) return;
      if (saved.pcId && health?.pcId !== saved.pcId) {
        handleUnauthorized(saved.key);
        return;
      }
      supportsRoomActions = health?.roomActions === true;
      supportsHostActions = health?.hostActions === true;
      composerFileInput.accept = supportsRoomActions
        ? "image/png,image/jpeg,image/webp,image/gif,text/*,application/json,application/javascript,application/xml,application/octet-stream"
        : "image/png,image/jpeg,image/webp,image/gif";
      attachImageBtn.title = supportsRoomActions ? uiText("파일 첨부") : uiText("이미지 첨부");
      attachImageBtn.setAttribute("aria-label", attachImageBtn.title);
      client.setToken(saved.token);
      if (health?.pcName && health.pcName !== saved.pcName) {
        const latest = latestRegistry();
        if (latest.pcs.some(pc => pc.key === saved.key && pc.token === saved.token)) {
          registry = { ...latest, pcs: latest.pcs.map(pc =>
            pc.key === saved.key ? { ...pc, baseUrl, pcName: health.pcName } : pc) };
          syncRegistryStore();
        }
        store.setIdentity({ pcName: health.pcName });
      }
      await Promise.all([refreshRooms(), refreshProjects(), refreshUsage()]);
      if (epoch !== connectEpoch) return;
      store.setConnection("connected");
      store.setPcStatus(saved.key, "online");
      startEventStream(epoch, saved.key);
    } catch (error) {
      if (epoch !== connectEpoch) return;
      if (error?.status === 401) return;
      store.setConnection("offline");
      store.setPcStatus(saved.key, "offline");
      scheduleOfflineRetry(saved, epoch, attempt);
    }
  }

  async function submitPairing(rawInput) {
    if (pairSubmitBtn.disabled || viewPair.hidden) return;
    showPairError("");
    const parsed = parsePairingQr(rawInput);
    if (!parsed.ok) {
      showPairError(uiText("올바른 8자리 연결 코드나 CodePet QR JSON을 입력해 주세요."));
      return;
    }

    let target = parsed;
    if (embedHost) {
      if ((parsed.host && parsed.host.toLowerCase() !== embedHost) || parsed.port !== 7420) {
        showPairError(uiText("대상 PC의 정보가 바뀌었어요. 연결 정보를 다시 확인해 주세요."));
        return;
      }
      target = { host: embedHost, port: 7420 };
    } else if ((isDesktop || androidBridge?.connectTailnet) && !target.host) {
      target = parseTailnetAddress((isDesktop && desktopPeerSelect.value) || pairBaseUrl.value);
      if (!target) {
        if (isDesktop) {
          showPairError(uiText("연결할 PC를 선택해 주세요."));
          desktopPeerSelect.focus();
          return;
        }
        showPairError(uiText("고급 연결 설정에 PC의 원격 주소를 입력하거나 QR 코드를 스캔해 주세요."));
        document.getElementById("pair-advanced").open = true;
        pairBaseUrl.focus();
        return;
      }
    }

    const epoch = connectEpoch;
    pairSubmitBtn.disabled = true;
    try {
      const baseUrl = await resolveTailnetBaseUrl(target.host, target.port, pairBaseUrl.value || defaultBaseUrl());
      if (epoch !== connectEpoch) return;
      const pairingClient = createRemoteClient({ baseUrl });
      const health = await healthWithTimeout(pairingClient);
      if (epoch !== connectEpoch) return;
      const expectedPcId = parsed.fp || (isDesktop && desktopPeerIds.get(target.host));
      if (expectedPcId && health?.pcId !== expectedPcId) {
        throw new Error(isDesktop ? uiText("대상 PC의 정보가 바뀌었어요. 연결 정보를 다시 확인해 주세요.")
          : uiText("PC가 일치하지 않아요. 해당 PC의 QR 코드를 다시 스캔해 주세요."));
      }
      const previous = latestRegistry().pcs.find(pc => pc.pcId && pc.pcId === health?.pcId);
      const sameAddress = previous && (target.host
        ? target.host.toLowerCase() === previous.host?.toLowerCase() && target.port === previous.port
        : !previous.host && normalizeBaseUrl(previous.baseUrl) === baseUrl);
      if (sameAddress) pairingClient.setToken(previous.token);
      const paired = await pairingClient.pair({
        code: parsed.code,
        deviceName: pairDeviceName.value.trim() || defaultDeviceName(),
        pairingKey: getPairingKey(globalThis.localStorage, health?.pcId),
      });
      if (epoch !== connectEpoch) return;
      const session = {
        baseUrl,
        token: paired.token,
        deviceId: paired.deviceId,
        pcId: paired.pcId,
        pcName: paired.pcName || uiText("CodePet PC"),
        host: target.host,
        port: target.port,
      };
      const latest = latestRegistry();
      registry = upsertPcRecord(latest, session);
      if (embedHost && registry.pcs.some(pc => pc.key === latest.activeKey)) registry.activeKey = latest.activeKey;
      syncRegistryStore();
      pairInput.value = "";
      if (embedHost && health.desktopMirror === 4) {
        location.replace(`/chat/?embed=1&pc=${embedHost}`);
        return;
      }
      const activePc = getActivePc();
      await connectToPc(activePc);
    } catch (error) {
      if (epoch !== connectEpoch) return;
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

  newRoomBtn.addEventListener("click", () => openNewRoomSheet());
  openSearchBtn?.addEventListener("click", openSearchSheet);
  openMemoriesBtn.addEventListener("click", openMemoriesSheet);
  chatDiscussBtn?.addEventListener("click", async () => {
    const roomId = store.getState().activeRoomId;
    if (!roomId) return;
    chatDiscussBtn.disabled = true;
    showComposerError("");
    try {
      const activeRoom = store.getState().rooms.find((r) => r.id === roomId);
      const enabledIds = Array.isArray(activeRoom?.agents)
        ? activeRoom.agents.filter((a) => a.enabled !== false && a.available !== false).map((a) => a.id)
        : [];
      await client.startDiscussion(roomId, enabledIds.length ? enabledIds : null);
    } catch (error) {
      showComposerError(error?.message || uiText("토론을 시작하지 못했어요."));
    } finally {
      chatDiscussBtn.disabled = false;
    }
  });
  chatTracesBtn?.addEventListener("click", () => void openTracesSheet());
  traceBackBtn?.addEventListener("click", showTracesListMode);
  traceMoreBtn?.addEventListener("click", () => {
    if (activeTraceId) void openTraceDetail(activeTraceId, null, { append: true });
  });
  openSkillsBtn?.addEventListener("click", openSkillsSheet);
  globalSearchInput?.addEventListener("input", () => {
    clearTimeout(globalSearchTimer);
    globalSearchTimer = setTimeout(() => void runGlobalSearch(), 220);
  });
  chatMemoriesBtn.addEventListener("click", openMemoriesSheet);
  chatSettingsBtn.addEventListener("click", openRoomSettingsSheet);
  appSettingsBtn?.addEventListener("click", () => {
    renderSettingsPcList(store.getState());
    if (sheetAppSettings) sheetAppSettings.hidden = false;
  });
  settingsAddPcBtn?.addEventListener("click", () => {
    if (sheetAppSettings) sheetAppSettings.hidden = true;
    openAddPcView();
  });
  themeModeGroup?.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-theme-mode]");
    if (!btn) return;
    applyThemeMode(btn.dataset.themeMode);
  });
  pairCancelBtn?.addEventListener("click", () => {
    cancelAddPc();
  });

  pcRetryBtn?.addEventListener("click", () => {
    const activePc = getActivePc();
    if (activePc) void connectToPc(activePc);
  });

  pcRepairBtn?.addEventListener("click", () => {
    openAddPcView(registry.pcs.length > 0);
  });

  roomsRefreshBtn.addEventListener("click", () => {
    const state = store.getState();
    if (state.connection === "offline") {
      const activePc = getActivePc();
      if (activePc) void connectToPc(activePc);
      return;
    }
    void refreshRooms().catch(() => {});
    void refreshProjects();
  });

  disconnectBtn.addEventListener("click", async () => {
    const activePc = getActivePc();
    const label = activePc?.pcName || uiText("CodePet PC");
    const prompt = registry.pcs.length > 1
      ? uiText`${label}의 연결을 해제할까요?`
      : uiText("이 기기의 연결을 해제할까요?");
    const ok = await remoteConfirm(prompt, { title: uiText("연결 해제"), confirmLabel: uiText("해제"), danger: true });
    if (!ok) return;
    if (sheetAppSettings) sheetAppSettings.hidden = true;
    connectEpoch += 1;
    clearOfflineRetry();
    streamHandle?.close();
    streamHandle = null;
    client.revokeBlobUrls();
    if (activePc) {
      if (!isDesktop && activePc.pcId) {
        let complete = true;
        disconnectBtn.disabled = true;
        try {
          const result = await deviceRoomRequest()?.({ action: "unpair", deviceId: activePc.pcId });
          complete = result?.ok !== false;
        } catch { complete = false; }
        finally { disconnectBtn.disabled = false; }
        if (!complete) await remoteAlert(uiText("일부 PC에 연결 해제를 전달하지 못했어요. 해당 PC의 기기간 대화에서 참여 상태를 확인해 주세요."), { title: uiText("연결 해제") });
      }
      const latest = latestRegistry();
      registry = latest.pcs.some(pc => pc.key === activePc.key && pc.token === activePc.token)
        ? removePcRecord(latest, activePc.key) : latest;
      syncRegistryStore();
      // Close the phone's own proxy to the unpaired PC so other PCs stay connected.
      if (activePc.host) {
        try { androidBridge?.disconnectTailnet?.(activePc.host); } catch {}
      }
    }
    updateDeviceRoomEntry();
    const nextPc = getActivePc();
    if (nextPc) {
      void connectToPc(nextPc);
    } else {
      activeConnectKey = null;
      store.reset();
      openAddPcView(false);
    }
  });

  chatBackBtn.addEventListener("click", () => {
    store.setActiveRoom(null);
    setScreen("rooms");
  });

  chatCancelBtn.addEventListener("click", async () => {
    const epoch = connectEpoch;
    const roomId = store.getState().activeRoomId;
    if (!roomId) return;
    chatCancelBtn.disabled = true;
    try {
      await client.cancelRoom(roomId);
    } catch (error) {
      if (epoch !== connectEpoch) return;
      showComposerError(error?.message || uiText("응답을 중단하지 못했어요."));
    } finally {
      chatCancelBtn.disabled = false;
    }
  });

  loadMoreBtn.addEventListener("click", () => void loadOlderMessages());

  replyCancelBtn.addEventListener("click", () => {
    const roomId = store.getState().activeRoomId;
    if (roomId) store.setReplyTo(roomId, null);
  });

  attachImageBtn.addEventListener("click", () => {
    composerFileInput.click();
  });
  openCameraBtn.hidden = !navigator.mediaDevices?.getUserMedia;
  openCameraBtn.addEventListener("click", () => void openPhotoCamera());
  cameraCloseBtn.addEventListener("click", stopPhotoCamera);
  cameraCaptureBtn.addEventListener("click", () => void capturePhoto());
  window.addEventListener("pagehide", stopPhotoCamera);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      if (cameraSession?.stream) stopPhotoCamera();
      return;
    }
    if (store.getState().connection === "offline" && viewPair.hidden) {
      const activePc = getActivePc();
      if (activePc) void connectToPc(activePc, { silent: true });
    }
  });

  composerFileInput.addEventListener("change", () => {
    if (composerFileInput.files?.length) {
      void handleImageFiles(composerFileInput.files);
    }
  });

  mentionChipsEl.addEventListener("click", (event) => {
    const chip = event.target.closest("[data-mention]");
    if (!chip) return;
    const mention = chip.dataset.mention;
    const prefix = composerInput.value && !/\s$/.test(composerInput.value) ? " " : "";
    composerInput.value = `${composerInput.value}${prefix}${mention} `;
    composerInput.focus();
  });

  // Code block copy button delegation
  messageListEl.addEventListener("click", (event) => {
    const copyBtn = event.target.closest(".rm-code-copy");
    if (!copyBtn) return;
    void copyToClipboard(copyBtn.dataset.copyCode || "", copyBtn);
  });

  composerInput.addEventListener("input", () => {
    composerInput.style.height = "auto";
    composerInput.style.height = `${Math.min(composerInput.scrollHeight, 140)}px`;
  });

  composerForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const epoch = connectEpoch;
    const state = store.getState();
    const roomId = state.activeRoomId;
    const text = composerInput.value.trim();
    const pendingAtts = state.pendingAttachmentsByRoom[roomId] || [];
    const attachmentIds = pendingAtts.map((att) => att.id);
    const skillIds = state.selectedSkillIdsByRoom[roomId] || [];
    const replyTarget = state.replyToByRoom[roomId] || null;
    if (!roomId || (!text && attachmentIds.length === 0) || sending || uploading) return;
    if (text.length > MAX_MESSAGE_CHARS) {
      showComposerError(uiText`메시지는 최대 ${MAX_MESSAGE_CHARS}자까지 보낼 수 있어요.`);
      return;
    }
    sending = true;
    sendBtn.disabled = true;
    showComposerError("");
    try {
      const replyPayload = replyTarget
        ? {
            messageId: replyTarget.messageId,
            author: replyTarget.author,
            authorType: replyTarget.authorType,
            excerpt: replyTarget.excerpt,
          }
        : null;
      const res = await client.sendMessage(roomId, { text, attachmentIds, replyTo: replyPayload, skillIds });
      if (epoch !== connectEpoch) return;
      if (res?.message) store.addOrUpdateMessage(res.message);
      composerInput.value = "";
      composerInput.style.height = "auto";
      store.setReplyTo(roomId, null);
      store.clearPendingAttachments(roomId);
      store.clearSelectedSkills(roomId);
      scrollToBottom();
    } catch (error) {
      if (epoch !== connectEpoch) return;
      showComposerError(error?.message || uiText("메시지를 보내지 못했어요."));
    } finally {
      sending = false;
      sendBtn.disabled = false;
    }
  });

  // Sheet controls & backdrop dismiss
  document.addEventListener("click", (event) => {
    const closeBtn = event.target.closest("[data-sheet-close]");
    if (closeBtn) {
      const sheet = document.getElementById(closeBtn.dataset.sheetClose);
      if (sheet) sheet.hidden = true;
      return;
    }
    if (event.target.classList?.contains("sheet-backdrop")) {
      event.target.hidden = true;
    }
  });

  newRoomForm.addEventListener("submit", (event) => void handleCreateRoom(event));

  roomChangesBtn.addEventListener("click", () => void openChangesSheet());
  roomArchiveBtn.addEventListener("click", () => void toggleRoomArchive());
  changesBackBtn.addEventListener("click", () => {
    if (changesView) void loadChanges(changesView.roomId);
  });

  roomRenameForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const title = settingsRoomTitle.value.trim();
    if (title) void updateRoomPatch({ title });
  });

  settingsPermissionGroup.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-perm]");
    if (!btn) return;
    void updateRoomPatch({ permissionMode: btn.dataset.perm });
  });

  memoryScopeTabs.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-scope]");
    if (!btn) return;
    memoryScope = btn.dataset.scope;
    syncMemoryScopeUi();
    void loadMemories();
  });

  memoryProjectSelect.addEventListener("change", () => void loadMemories());
  memorySearchInput.addEventListener("input", () => {
    clearTimeout(memorySearchTimer);
    memorySearchTimer = setTimeout(() => void loadMemories(), 220);
  });

  lightboxCloseBtn.addEventListener("click", closeLightbox);
  lightboxStage.addEventListener("click", (event) => {
    if (event.target === lightboxStage) closeLightbox();
  });

  const hasAppUpdater = typeof androidBridge?.checkAppUpdate === "function" &&
    typeof androidBridge?.installAppUpdate === "function";

  function checkAppUpdate(manual = false) {
    if (!hasAppUpdater) return;
    if (manual) updateSheet.hidden = false;
    if (checkingAppUpdate || ["starting", "downloading", "installing"].includes(appInstallStatus)) return;
    const now = Date.now();
    if (!manual && now - lastAppUpdateCheck < 6 * 60 * 60 * 1000) return;
    lastAppUpdateCheck = now;
    checkingAppUpdate = true;
    updateVersion = null;
    installUpdateBtn.hidden = true;
    updateStatus.textContent = uiText("업데이트 확인 중…");
    androidBridge.checkAppUpdate();
  }

  if (hasAppUpdater) {
    for (const button of document.querySelectorAll("[data-app-update]")) {
      button.hidden = false;
      button.addEventListener("click", () => checkAppUpdate(true));
    }
    installUpdateBtn.addEventListener("click", () => {
      if (updateVersion) androidBridge.installAppUpdate(updateVersion, true);
    });
  }

  // Expose native Android callbacks
  globalThis.codepetRemote = {
    checkAppUpdate,
    onSystemTheme: () => applyThemeMode(loadThemeMode()),
    onAppUpdate: (currentVersion, rawReleases) => {
      checkingAppUpdate = false;
      let releases;
      try { releases = JSON.parse(rawReleases); } catch {}
      const result = selectAndroidUpdate(currentVersion, releases);
      updateVersion = result.version || null;
      if (updateVersion) {
        updateSheet.hidden = false;
        appInstallStatus = "starting";
        updateStatus.textContent = uiText`새 버전 ${result.version}을 사용할 수 있습니다.`;
        androidBridge.installAppUpdate(updateVersion, false);
        return;
      }
      updateStatus.textContent = result.status === "up-to-date"
        ? uiText("최신 버전입니다.")
        : uiText("업데이트를 확인하지 못했습니다. 연결을 확인한 뒤 다시 시도해 주세요.");
    },
    onAppInstallStatus: (status) => {
      if (status === "idle") return;
      appInstallStatus = status;
      const labels = {
        permission: uiText("처음 한 번만 Android 설정에서 CodePet의 앱 설치를 허용해 주세요."),
        downloading: uiText("업데이트를 다운로드하는 중…"),
        installing: uiText("Android 설치 화면에서 업데이트를 확인해 주세요."),
        cancelled: uiText("업데이트 설치를 취소했습니다."),
        failed: uiText("업데이트를 설치하지 못했습니다. 다시 시도해 주세요."),
        complete: uiText("최신 버전입니다."),
      };
      updateStatus.textContent = labels[status] || "";
      installUpdateBtn.hidden = !updateVersion || !["permission", "cancelled", "failed"].includes(status);
      installUpdateBtn.textContent = status === "permission" ? uiText("설치 권한 열기") : uiText("다시 시도");
    },
    onQrScanned: (raw) => {
      pairInput.value = String(raw || "");
      void submitPairing(raw);
    },
    onTailnetStatus: (statusJson) => {
      renderTailnetStatus(statusJson);
    },
    openRoom: async (target) => {
      let roomId = target;
      if (typeof target === "string" && target.startsWith("{")) {
        let notification;
        try { notification = JSON.parse(target); } catch { return; }
        const { pcKey } = notification || {};
        roomId = notification?.roomId;
        if (!roomId || !registry.pcs.some(pc => pc.key === pcKey)) return;
        if (activeConnectKey !== pcKey || store.getState().connection !== "connected") await switchToPc(pcKey);
        if (activeConnectKey !== pcKey) return;
      }
      if (roomId && store.getState().connection === "connected" && store.getState().rooms.some(room => room.id === roomId)) void openRoom(roomId);
    },
    goBack: () => {
      if (!updateSheet.hidden) {
        updateSheet.hidden = true;
        return true;
      }
      if (!cameraModal.hidden) {
        stopPhotoCamera();
        return true;
      }
      if (!lightboxModal.hidden) {
        closeLightbox();
        return true;
      }
      if (sheetSkills && !sheetSkills.hidden) {
        sheetSkills.hidden = true;
        return true;
      }
      if (sheetTraces && !sheetTraces.hidden) {
        if (activeTraceId) {
          showTracesListMode();
        } else {
          sheetTraces.hidden = true;
        }
        return true;
      }
      if (settleConfirmDialog(false)) {
        return true;
      }
      if (sheetSearch && !sheetSearch.hidden) {
        sheetSearch.hidden = true;
        return true;
      }
      if (!sheetMemories.hidden) {
        sheetMemories.hidden = true;
        return true;
      }
      if (sheetAppSettings && !sheetAppSettings.hidden) {
        sheetAppSettings.hidden = true;
        return true;
      }
      if (!sheetRoomSettings.hidden) {
        sheetRoomSettings.hidden = true;
        return true;
      }
      if (!sheetNewRoom.hidden) {
        sheetNewRoom.hidden = true;
        return true;
      }
      if (!scannerModal.hidden) {
        stopScanner();
        return true;
      }
      if (!viewPair.hidden && addingNewPc && registry.pcs.length > 0) {
        cancelAddPc();
        return true;
      }
      if (!viewChat.hidden) {
        store.setActiveRoom(null);
        setScreen("rooms");
        return true;
      }
      if (viewDeviceRoom && !viewDeviceRoom.hidden) {
        setScreen("rooms");
        return true;
      }
      return false;
    },
    reconnect: () => {
      if (!viewPair.hidden) return;
      if (viewDeviceRoom && !viewDeviceRoom.hidden) {
        void deviceRoomView?.refresh();
        return;
      }
      if (store.getState().connection === "offline") {
        const activePc = getActivePc();
        if (activePc) void connectToPc(activePc);
      } else {
        streamHandle?.reconnectNow();
      }
    },
  };

  // Bootstrap
  applyThemeMode(loadThemeMode());
  globalThis.matchMedia?.("(prefers-color-scheme: dark)")?.addEventListener?.("change", () => {
    if (loadThemeMode() === "system") applyThemeMode("system");
  });
  pairDeviceName.value = isDesktop ? "CodePet PC" : defaultDeviceName();
  if (embedHost) {
    document.documentElement.dataset.embed = "1";
    if (pcSwitcherBar) pcSwitcherBar.hidden = true;
    if (settingsPcList) settingsPcList.hidden = true;
    if (settingsAddPcBtn) settingsAddPcBtn.hidden = true;
    desktopPeerSelect.closest("label").hidden = true;
    document.getElementById("pair-advanced").hidden = true;
  }
  if (isDesktop) {
    scanQrBtn.hidden = true;
    document.getElementById("pair-desktop").hidden = false;
    desktopRefreshBtn.addEventListener("click", () => void refreshDesktopPeers());
  }
  if (isDesktop || androidBridge?.connectTailnet) {
    pairBaseUrl.type = "text";
    pairBaseUrl.placeholder = "codepet-pc.example.ts.net";
    document.getElementById("pair-address-label").textContent = uiText("PC 원격 주소");
  } else {
    pairBaseUrl.value = defaultBaseUrl();
  }
  if (typeof androidBridge?.getTailnetStatus === "function") {
    try { renderTailnetStatus(androidBridge.getTailnetStatus()); } catch {}
  }
  deviceRoomEntryBtn?.addEventListener("click", openDeviceRoom);
  updateDeviceRoomEntry();
  const initialPc = getActivePc();
  store.setPcs(registry.pcs, embedHost ? initialPc?.key : registry.activeKey);
  if (initialPc?.token) {
    void connectToPc(initialPc);
  } else {
    openAddPcView(false);
  }
})();
