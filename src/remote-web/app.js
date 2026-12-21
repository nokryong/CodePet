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
  const constants = {
    BUNDLED_AVATARS: Object.freeze({
      claude: "./avatar-claude.png",
      codex: "./avatar-gpt.png",
      agy: "./avatar-gemini.png",
      gemini: "./avatar-gemini.png",
    }),
    EMOTE_FOLDER_BY_AGENT: Object.freeze({
      claude: "claude",
      codex: "gpt",
      agy: "gemini",
      gemini: "gemini",
    }),
    INLINE_EMOTE_TAG: /\[\[CODEPET_EMOTE:([^\]\r\n]{1,40})\]\]/g,
    BUNDLED_EMOTES,
    MAX_MESSAGE_CHARS,
    MAX_IMAGE_BYTES,
    ALLOWED_IMAGE_TYPES,
  };

  const store = createRemoteState();
  const byId = (id) => document.getElementById(id);

  // DOM refs
  const dom = {
    viewPair: byId("view-pair"),
    viewRooms: byId("view-rooms"),
    viewChat: byId("view-chat"),
    pairNav: byId("pair-nav"),
    pairCancelBtn: byId("btn-pair-cancel"),
    tailnetBanner: byId("tailnet-banner"),
    tailnetBannerTitle: byId("tailnet-banner-title"),
    tailnetBannerText: byId("tailnet-banner-text"),
    tailnetLoginBtn: byId("btn-tailnet-login"),
    scanQrBtn: byId("btn-scan-qr"),
    pairForm: byId("pair-form"),
    pairInput: byId("pair-input"),
    pairDeviceName: byId("pair-device-name"),
    pairBaseUrl: byId("pair-base-url"),
    pairError: byId("pair-error"),
    pairSubmitBtn: byId("btn-pair-submit"),
    desktopPeerSelect: byId("pair-desktop-peer"),
    desktopPeerStatus: byId("pair-desktop-status"),
    desktopRefreshBtn: byId("pair-desktop-refresh"),
    roomsConnDot: byId("rooms-conn-dot"),
    roomsPcName: byId("rooms-pc-name"),
    roomsConnLabel: byId("rooms-conn-label"),
    newRoomBtn: byId("btn-new-room"),
    openSearchBtn: byId("btn-open-search"),
    openMemoriesBtn: byId("btn-open-memories"),
    roomsRefreshBtn: byId("btn-rooms-refresh"),
    appSettingsBtn: byId("btn-app-settings"),
    disconnectBtn: byId("btn-disconnect"),
    sheetAppSettings: byId("sheet-app-settings"),
    themeModeGroup: byId("theme-mode-group"),
    settingsPcList: byId("settings-pc-list"),
    settingsAddPcBtn: byId("btn-settings-add-pc"),
    pcSwitcherBar: byId("pc-switcher-bar"),
    usageMiniBar: byId("usage-mini-bar"),
    projectFilterBar: byId("project-filter-bar"),
    globalApprovalsEl: byId("global-approvals"),
    pcOfflineCard: byId("pc-offline-card"),
    pcOfflineTitle: byId("pc-offline-title"),
    pcOfflineText: byId("pc-offline-text"),
    pcRetryBtn: byId("btn-pc-retry"),
    pcRepairBtn: byId("btn-pc-repair"),
    roomsEmptyEl: byId("rooms-empty"),
    roomListEl: byId("room-list"),
    chatBackBtn: byId("btn-chat-back"),
    chatConnDot: byId("chat-conn-dot"),
    chatRoomTitle: byId("chat-room-title"),
    chatRoomSubtitle: byId("chat-room-subtitle"),
    chatCancelBtn: byId("btn-chat-cancel"),
    chatDiscussBtn: byId("btn-chat-discuss"),
    chatTracesBtn: byId("btn-chat-traces"),
    chatMemoriesBtn: byId("btn-chat-memories"),
    chatSettingsBtn: byId("btn-chat-settings"),
    roomApprovalsEl: byId("room-approvals"),
    chatScrollEl: byId("chat-scroll"),
    loadMoreBtn: byId("btn-load-more"),
    messageListEl: byId("message-list"),
    liveStepsHost: byId("live-steps-host"),
    turnStatusBar: byId("turn-status-bar"),
    turnQueueBar: byId("turn-queue-bar"),
    replyBar: byId("reply-bar"),
    replyBarAuthor: byId("reply-bar-author"),
    replyBarExcerpt: byId("reply-bar-excerpt"),
    replyCancelBtn: byId("btn-reply-cancel"),
    attachmentStrip: byId("attachment-strip"),
    selectedSkillsStrip: byId("selected-skills-strip"),
    mentionChipsEl: byId("mention-chips"),
    composerError: byId("composer-error"),
    composerForm: byId("composer-form"),
    composerFileInput: byId("composer-file-input"),
    attachImageBtn: byId("btn-attach-image"),
    openCameraBtn: byId("btn-open-camera"),
    openSkillsBtn: byId("btn-open-skills"),
    composerInput: byId("composer-input"),
    sendBtn: byId("btn-send"),
    sheetSearch: byId("sheet-search"),
    globalSearchInput: byId("global-search-input"),
    searchError: byId("search-error"),
    searchEmpty: byId("search-empty"),
    searchResultList: byId("search-result-list"),
    sheetTraces: byId("sheet-traces"),
    traceBackBtn: byId("btn-trace-back"),
    tracesSheetTitle: byId("traces-sheet-title"),
    tracesError: byId("traces-error"),
    tracesEmpty: byId("traces-empty"),
    traceList: byId("trace-list"),
    traceDetail: byId("trace-detail"),
    traceEventsList: byId("trace-events-list"),
    traceMoreBtn: byId("btn-trace-more"),
    sheetSkills: byId("sheet-skills"),
    skillsEmpty: byId("skills-empty"),
    skillsList: byId("skills-list"),
    sheetNewRoom: byId("sheet-new-room"),
    newRoomForm: byId("new-room-form"),
    newRoomProject: byId("new-room-project"),
    newRoomTitle: byId("new-room-title"),
    newRoomError: byId("new-room-error"),
    newRoomSubmitBtn: byId("btn-new-room-submit"),
    sheetRoomSettings: byId("sheet-room-settings"),
    roomRenameForm: byId("room-rename-form"),
    settingsRoomTitle: byId("settings-room-title"),
    settingsPermissionGroup: byId("settings-permission-group"),
    settingsAgentList: byId("settings-agent-list"),
    roomSettingsError: byId("room-settings-error"),
    settingsRoomManage: byId("settings-room-manage"),
    roomChangesBtn: byId("btn-room-changes"),
    roomArchiveBtn: byId("btn-room-archive"),
    sheetChanges: byId("sheet-changes"),
    changesTitle: byId("changes-sheet-title"),
    changesBackBtn: byId("btn-changes-back"),
    changesError: byId("changes-error"),
    changesEmpty: byId("changes-empty"),
    changesFileList: byId("changes-file-list"),
    changesDiff: byId("changes-diff"),
    sheetMemories: byId("sheet-memories"),
    memoryScopeTabs: byId("memory-scope-tabs"),
    memoryProjectSelect: byId("memory-project-select"),
    memorySearchInput: byId("memory-search-input"),
    memoriesError: byId("memories-error"),
    memoriesEmpty: byId("memories-empty"),
    memoryList: byId("memory-list"),
    lightboxModal: byId("lightbox-modal"),
    lightboxTitle: byId("lightbox-title"),
    lightboxImg: byId("lightbox-img"),
    lightboxCloseBtn: byId("btn-lightbox-close"),
    lightboxStage: byId("lightbox-stage"),
    scannerModal: byId("scanner-modal"),
    scannerCloseBtn: byId("btn-scanner-close"),
    scannerVideo: byId("scanner-video"),
    updateSheet: byId("sheet-app-update"),
    updateStatus: byId("app-update-status"),
    installUpdateBtn: byId("btn-install-app-update"),
    cameraModal: byId("camera-modal"),
    cameraCloseBtn: byId("btn-camera-close"),
    cameraVideo: byId("camera-video"),
    cameraCaptureBtn: byId("btn-camera-capture"),
  };

  let sending = false;
  let checkingAppUpdate = false;
  let lastAppUpdateCheck = 0;
  let updateVersion = null;
  let appInstallStatus = "idle";

  const sheetConfirm = byId("sheet-confirm");
  const confirmSheetTitle = byId("confirm-sheet-title");
  const confirmSheetMessage = byId("confirm-sheet-message");
  const confirmCancelBtn = byId("btn-confirm-cancel");
  const confirmOkBtn = byId("btn-confirm-ok");
  const confirmCloseBtn = byId("btn-confirm-close");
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
    if (dom.themeModeGroup) {
      for (const btn of dom.themeModeGroup.querySelectorAll("[data-theme-mode]")) {
        btn.classList.toggle("is-active", btn.dataset.themeMode === clean);
      }
    }
  }

  const ctx = {
    uiText,
    androidBridge,
    isDesktop,
    embedHost,
    store,
    dom,
    constants,
    libs: {
      createRemoteClient,
      parsePairingQr,
      parseTailnetAddress,
      normalizeBaseUrl,
      emoticonAssetPath,
      renderMarkdownInto,
      getPairingKey,
      loadPcRegistry,
      savePcRegistry,
      upsertPcRecord,
      removePcRecord,
    },
    state: {
      registry: loadPcRegistry(globalThis.localStorage),
      connectEpoch: 0,
      offlineRetryTimer: null,
      sseReconnectFailures: 0,
      addingNewPc: false,
      activeConnectKey: null,
      desktopPeerIds: new Map(),
      client: createRemoteClient(),
      supportsRoomActions: false,
      supportsHostActions: false,
      streamHandle: null,
      loadingMore: false,
      remoteSelection: { epoch: -1, roomId: null },
      busyApprovals: new Set(),
      expandedProjectsByPc: new Map(),
      roomEditor: null,
    },
    remoteConfirm,
    remoteAlert,
    settleConfirmDialog,
    notifyAndroid(title, body, sessionId) {
      androidBridge?.notify?.(title, body, sessionId);
    },
    notifyConnectionState(connection) {
      androidBridge?.onConnectionState?.(connection);
    },
    syncRegistryStore() {
      savePcRegistry(globalThis.localStorage, ctx.state.registry);
      store.setPcs(ctx.state.registry.pcs, embedHost ? ctx.getActivePc()?.key : ctx.state.registry.activeKey);
    },
    latestRegistry() {
      return isDesktop ? loadPcRegistry(globalThis.localStorage) : ctx.state.registry;
    },
    getActivePc() {
      if (embedHost) return ctx.state.registry.pcs.find(pc => pc.host?.toLowerCase() === embedHost) || null;
      if (!ctx.state.registry.pcs.length) return null;
      return ctx.state.registry.pcs.find((pc) => pc.key === ctx.state.registry.activeKey) || ctx.state.registry.pcs[0];
    },
    clearOfflineRetry() {
      if (ctx.state.offlineRetryTimer !== null) {
        clearTimeout(ctx.state.offlineRetryTimer);
        ctx.state.offlineRetryTimer = null;
      }
    },
    showPairError(message) {
      dom.pairError.textContent = message || "";
      dom.pairError.hidden = !message;
    },
    showComposerError(message) {
      dom.composerError.textContent = message || "";
      dom.composerError.hidden = !message;
    },
    setScreen(screen) {
      if (screen !== "chat") ctx.workspace?.stopPhotoCamera();
      dom.viewPair.hidden = screen !== "pair";
      dom.viewRooms.hidden = screen !== "rooms";
      dom.viewChat.hidden = screen !== "chat";
    },
  };

  ctx.ui = globalThis.codepetRemoteUi.createRemoteUi(ctx);
  ctx.rooms = globalThis.codepetRemoteRooms.createRemoteRooms(ctx);
  ctx.roomSettings = globalThis.codepetRemoteRoomSettings.createRemoteRoomSettings(ctx);
  ctx.chatRender = globalThis.codepetRemoteChatRender.createRemoteChatRender(ctx);
  ctx.sheets = globalThis.codepetRemoteSheets.createRemoteSheets(ctx);
  ctx.workspace = globalThis.codepetRemoteWorkspace.createRemoteWorkspace(ctx);
  ctx.connection = globalThis.codepetRemoteConnection.createRemoteConnection(ctx);

  store.subscribe(ctx.chatRender.render);

  // Event bindings
  dom.tailnetLoginBtn?.addEventListener("click", () => {
    androidBridge?.openTailnetLogin?.();
  });
  dom.scanQrBtn.addEventListener("click", () => void ctx.connection.startQrScan());
  dom.scannerCloseBtn.addEventListener("click", ctx.connection.stopScanner);

  dom.pairForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void ctx.connection.submitPairing(dom.pairInput.value);
  });

  dom.newRoomBtn.addEventListener("click", () => ctx.rooms.openNewRoomSheet());
  dom.openSearchBtn?.addEventListener("click", ctx.sheets.openSearchSheet);
  dom.openMemoriesBtn.addEventListener("click", ctx.sheets.openMemoriesSheet);
  dom.chatDiscussBtn?.addEventListener("click", async () => {
    const roomId = store.getState().activeRoomId;
    if (!roomId) return;
    dom.chatDiscussBtn.disabled = true;
    ctx.showComposerError("");
    try {
      const activeRoom = store.getState().rooms.find((r) => r.id === roomId);
      const enabledIds = Array.isArray(activeRoom?.agents)
        ? activeRoom.agents.filter((a) => a.enabled !== false && a.available !== false).map((a) => a.id)
        : [];
      await ctx.state.client.startDiscussion(roomId, enabledIds.length ? enabledIds : null);
    } catch (error) {
      ctx.showComposerError(error?.message || uiText("토론을 시작하지 못했어요."));
    } finally {
      dom.chatDiscussBtn.disabled = false;
    }
  });
  dom.chatTracesBtn?.addEventListener("click", () => void ctx.sheets.openTracesSheet());
  dom.traceBackBtn?.addEventListener("click", ctx.sheets.showTracesListMode);
  dom.traceMoreBtn?.addEventListener("click", ctx.sheets.loadMoreTrace);
  dom.openSkillsBtn?.addEventListener("click", ctx.chatRender.openSkillsSheet);
  dom.globalSearchInput?.addEventListener("input", ctx.sheets.scheduleGlobalSearch);
  dom.chatMemoriesBtn.addEventListener("click", ctx.sheets.openMemoriesSheet);
  dom.chatSettingsBtn.addEventListener("click", ctx.roomSettings.openRoomSettingsSheet);
  dom.appSettingsBtn?.addEventListener("click", () => {
    ctx.rooms.renderSettingsPcList(store.getState());
    if (dom.sheetAppSettings) dom.sheetAppSettings.hidden = false;
  });
  dom.settingsAddPcBtn?.addEventListener("click", () => {
    if (dom.sheetAppSettings) dom.sheetAppSettings.hidden = true;
    ctx.connection.openAddPcView();
  });
  dom.themeModeGroup?.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-theme-mode]");
    if (!btn) return;
    applyThemeMode(btn.dataset.themeMode);
  });
  dom.pairCancelBtn?.addEventListener("click", () => ctx.connection.cancelAddPc());
  dom.pcRetryBtn?.addEventListener("click", () => {
    const activePc = ctx.getActivePc();
    if (activePc) void ctx.connection.connectToPc(activePc);
  });
  dom.pcRepairBtn?.addEventListener("click", () => {
    ctx.connection.openAddPcView(ctx.state.registry.pcs.length > 0);
  });
  dom.roomsRefreshBtn.addEventListener("click", () => {
    const state = store.getState();
    if (state.connection === "offline") {
      const activePc = ctx.getActivePc();
      if (activePc) void ctx.connection.connectToPc(activePc);
      return;
    }
    void ctx.rooms.refreshRooms().catch(() => {});
    void ctx.rooms.refreshProjects();
  });
  dom.disconnectBtn.addEventListener("click", () => void ctx.connection.disconnectActivePc());

  dom.chatBackBtn.addEventListener("click", () => {
    store.setActiveRoom(null);
    ctx.setScreen("rooms");
  });

  dom.chatCancelBtn.addEventListener("click", async () => {
    const epoch = ctx.state.connectEpoch;
    const roomId = store.getState().activeRoomId;
    if (!roomId) return;
    dom.chatCancelBtn.disabled = true;
    try {
      await ctx.state.client.cancelRoom(roomId);
    } catch (error) {
      if (epoch !== ctx.state.connectEpoch) return;
      ctx.showComposerError(error?.message || uiText("응답을 중단하지 못했어요."));
    } finally {
      dom.chatCancelBtn.disabled = false;
    }
  });

  dom.loadMoreBtn.addEventListener("click", () => void ctx.rooms.loadOlderMessages());
  dom.replyCancelBtn.addEventListener("click", () => {
    const roomId = store.getState().activeRoomId;
    if (roomId) store.setReplyTo(roomId, null);
  });

  dom.attachImageBtn.addEventListener("click", () => dom.composerFileInput.click());
  dom.openCameraBtn.hidden = !navigator.mediaDevices?.getUserMedia;
  dom.openCameraBtn.addEventListener("click", () => void ctx.workspace.openPhotoCamera());
  dom.cameraCloseBtn.addEventListener("click", ctx.workspace.stopPhotoCamera);
  dom.cameraCaptureBtn.addEventListener("click", () => void ctx.workspace.capturePhoto());
  window.addEventListener("pagehide", ctx.workspace.stopPhotoCamera);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      if (ctx.workspace.hasCameraStream()) ctx.workspace.stopPhotoCamera();
      return;
    }
    if (store.getState().connection === "offline" && dom.viewPair.hidden) {
      const activePc = ctx.getActivePc();
      if (activePc) void ctx.connection.connectToPc(activePc, { silent: true });
    }
  });

  dom.composerFileInput.addEventListener("change", () => {
    if (dom.composerFileInput.files?.length) {
      void ctx.workspace.handleImageFiles(dom.composerFileInput.files);
    }
  });

  dom.mentionChipsEl.addEventListener("click", (event) => {
    const chip = event.target.closest("[data-mention]");
    if (!chip) return;
    const mention = chip.dataset.mention;
    const prefix = dom.composerInput.value && !/\s$/.test(dom.composerInput.value) ? " " : "";
    dom.composerInput.value = `${dom.composerInput.value}${prefix}${mention} `;
    dom.composerInput.focus();
  });

  dom.messageListEl.addEventListener("click", (event) => {
    const copyBtn = event.target.closest(".rm-code-copy");
    if (!copyBtn) return;
    void ctx.ui.copyToClipboard(copyBtn.dataset.copyCode || "", copyBtn);
  });

  dom.composerInput.addEventListener("input", () => {
    dom.composerInput.style.height = "auto";
    dom.composerInput.style.height = `${Math.min(dom.composerInput.scrollHeight, 140)}px`;
  });

  dom.composerForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const epoch = ctx.state.connectEpoch;
    const state = store.getState();
    const roomId = state.activeRoomId;
    const text = dom.composerInput.value.trim();
    const pendingAtts = state.pendingAttachmentsByRoom[roomId] || [];
    const attachmentIds = pendingAtts.map((att) => att.id);
    const skillIds = state.selectedSkillIdsByRoom[roomId] || [];
    const replyTarget = state.replyToByRoom[roomId] || null;
    if (!roomId || (!text && attachmentIds.length === 0) || sending || ctx.workspace.isUploading()) return;
    if (text.length > MAX_MESSAGE_CHARS) {
      ctx.showComposerError(uiText`메시지는 최대 ${MAX_MESSAGE_CHARS}자까지 보낼 수 있어요.`);
      return;
    }
    sending = true;
    dom.sendBtn.disabled = true;
    ctx.showComposerError("");
    try {
      const replyPayload = replyTarget
        ? {
            messageId: replyTarget.messageId,
            author: replyTarget.author,
            authorType: replyTarget.authorType,
            excerpt: replyTarget.excerpt,
          }
        : null;
      const res = await ctx.state.client.sendMessage(roomId, { text, attachmentIds, replyTo: replyPayload, skillIds });
      if (epoch !== ctx.state.connectEpoch) return;
      if (res?.message) store.addOrUpdateMessage(res.message);
      dom.composerInput.value = "";
      dom.composerInput.style.height = "auto";
      store.setReplyTo(roomId, null);
      store.clearPendingAttachments(roomId);
      store.clearSelectedSkills(roomId);
      ctx.ui.scrollToBottom();
    } catch (error) {
      if (epoch !== ctx.state.connectEpoch) return;
      ctx.showComposerError(error?.message || uiText("메시지를 보내지 못했어요."));
    } finally {
      sending = false;
      dom.sendBtn.disabled = false;
    }
  });

  // Sheet controls & backdrop dismiss
  document.addEventListener("click", (event) => {
    const closeBtn = event.target.closest("[data-sheet-close]");
    if (closeBtn) {
      const sheet = byId(closeBtn.dataset.sheetClose);
      if (sheet) sheet.hidden = true;
      return;
    }
    if (event.target.classList?.contains("sheet-backdrop")) {
      event.target.hidden = true;
    }
  });

  dom.newRoomForm.addEventListener("submit", (event) => void ctx.rooms.handleCreateRoom(event));
  dom.roomChangesBtn.addEventListener("click", () => void ctx.workspace.openChangesSheet());
  dom.roomArchiveBtn.addEventListener("click", () => void ctx.rooms.toggleRoomArchive());
  dom.changesBackBtn.addEventListener("click", ctx.workspace.goBackChanges);

  dom.roomRenameForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const title = dom.settingsRoomTitle.value.trim();
    if (title) void ctx.roomSettings.updateRoomPatch({ title });
  });

  dom.settingsPermissionGroup.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-perm]");
    if (!btn) return;
    void ctx.roomSettings.updateRoomPatch({ permissionMode: btn.dataset.perm });
  });

  dom.memoryScopeTabs.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-scope]");
    if (!btn) return;
    ctx.sheets.setMemoryScope(btn.dataset.scope);
  });
  dom.memoryProjectSelect.addEventListener("change", () => void ctx.sheets.loadMemories());
  dom.memorySearchInput.addEventListener("input", ctx.sheets.scheduleMemorySearch);

  dom.lightboxCloseBtn.addEventListener("click", ctx.ui.closeLightbox);
  dom.lightboxStage.addEventListener("click", (event) => {
    if (event.target === dom.lightboxStage) ctx.ui.closeLightbox();
  });

  const hasAppUpdater = typeof androidBridge?.checkAppUpdate === "function" &&
    typeof androidBridge?.installAppUpdate === "function";

  function checkAppUpdate(manual = false) {
    if (!hasAppUpdater) return;
    if (manual) dom.updateSheet.hidden = false;
    if (checkingAppUpdate || ["starting", "downloading", "installing"].includes(appInstallStatus)) return;
    const now = Date.now();
    if (!manual && now - lastAppUpdateCheck < 6 * 60 * 60 * 1000) return;
    lastAppUpdateCheck = now;
    checkingAppUpdate = true;
    updateVersion = null;
    dom.installUpdateBtn.hidden = true;
    dom.updateStatus.textContent = uiText("업데이트 확인 중…");
    androidBridge.checkAppUpdate();
  }

  if (hasAppUpdater) {
    for (const button of document.querySelectorAll("[data-app-update]")) {
      button.hidden = false;
      button.addEventListener("click", () => checkAppUpdate(true));
    }
    dom.installUpdateBtn.addEventListener("click", () => {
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
        dom.updateSheet.hidden = false;
        appInstallStatus = "starting";
        dom.updateStatus.textContent = uiText`새 버전 ${result.version}을 사용할 수 있습니다.`;
        androidBridge.installAppUpdate(updateVersion, false);
        return;
      }
      dom.updateStatus.textContent = result.status === "up-to-date"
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
      dom.updateStatus.textContent = labels[status] || "";
      dom.installUpdateBtn.hidden = !updateVersion || !["permission", "cancelled", "failed"].includes(status);
      dom.installUpdateBtn.textContent = status === "permission" ? uiText("설치 권한 열기") : uiText("다시 시도");
    },
    onQrScanned: (raw) => {
      dom.pairInput.value = String(raw || "");
      void ctx.connection.submitPairing(raw);
    },
    onTailnetStatus: (statusJson) => {
      ctx.connection.renderTailnetStatus(statusJson);
    },
    openRoom: async (target) => {
      let roomId = target;
      if (typeof target === "string" && target.startsWith("{")) {
        let notification;
        try { notification = JSON.parse(target); } catch { return; }
        const { pcKey } = notification || {};
        roomId = notification?.roomId;
        if (!roomId || !ctx.state.registry.pcs.some(pc => pc.key === pcKey)) return;
        if (ctx.state.activeConnectKey !== pcKey || store.getState().connection !== "connected") {
          await ctx.connection.switchToPc(pcKey);
        }
        if (ctx.state.activeConnectKey !== pcKey) return;
      }
      if (roomId && store.getState().connection === "connected" && store.getState().rooms.some(room => room.id === roomId)) {
        void ctx.rooms.openRoom(roomId);
      }
    },
    goBack: () => {
      if (!dom.updateSheet.hidden) { dom.updateSheet.hidden = true; return true; }
      if (!dom.cameraModal.hidden) { ctx.workspace.stopPhotoCamera(); return true; }
      if (!dom.lightboxModal.hidden) { ctx.ui.closeLightbox(); return true; }
      if (dom.sheetSkills && !dom.sheetSkills.hidden) { dom.sheetSkills.hidden = true; return true; }
      if (dom.sheetTraces && !dom.sheetTraces.hidden) {
        if (ctx.sheets.hasActiveTrace()) ctx.sheets.showTracesListMode();
        else dom.sheetTraces.hidden = true;
        return true;
      }
      if (settleConfirmDialog(false)) return true;
      if (dom.sheetSearch && !dom.sheetSearch.hidden) { dom.sheetSearch.hidden = true; return true; }
      if (!dom.sheetMemories.hidden) { dom.sheetMemories.hidden = true; return true; }
      if (dom.sheetAppSettings && !dom.sheetAppSettings.hidden) { dom.sheetAppSettings.hidden = true; return true; }
      if (!dom.sheetRoomSettings.hidden) { dom.sheetRoomSettings.hidden = true; return true; }
      if (!dom.sheetNewRoom.hidden) { dom.sheetNewRoom.hidden = true; return true; }
      if (!dom.scannerModal.hidden) { ctx.connection.stopScanner(); return true; }
      if (!dom.viewPair.hidden && ctx.state.addingNewPc && ctx.state.registry.pcs.length > 0) {
        ctx.connection.cancelAddPc();
        return true;
      }
      if (!dom.viewChat.hidden) {
        store.setActiveRoom(null);
        ctx.setScreen("rooms");
        return true;
      }
      return false;
    },
    reconnect: () => {
      if (!dom.viewPair.hidden) return;
      if (store.getState().connection === "offline") {
        const activePc = ctx.getActivePc();
        if (activePc) void ctx.connection.connectToPc(activePc);
      } else {
        ctx.state.streamHandle?.reconnectNow();
      }
    },
  };

  // Bootstrap
  applyThemeMode(loadThemeMode());
  globalThis.matchMedia?.("(prefers-color-scheme: dark)")?.addEventListener?.("change", () => {
    if (loadThemeMode() === "system") applyThemeMode("system");
  });
  dom.pairDeviceName.value = isDesktop ? "CodePet PC" : ctx.ui.defaultDeviceName();
  if (embedHost) {
    document.documentElement.dataset.embed = "1";
    if (dom.pcSwitcherBar) dom.pcSwitcherBar.hidden = true;
    if (dom.settingsPcList) dom.settingsPcList.hidden = true;
    if (dom.settingsAddPcBtn) dom.settingsAddPcBtn.hidden = true;
    dom.desktopPeerSelect.closest("label").hidden = true;
    byId("pair-advanced").hidden = true;
  }
  if (isDesktop) {
    dom.scanQrBtn.hidden = true;
    byId("pair-desktop").hidden = false;
    dom.desktopRefreshBtn.addEventListener("click", () => void ctx.connection.refreshDesktopPeers());
  }
  if (isDesktop || androidBridge?.connectTailnet) {
    dom.pairBaseUrl.type = "text";
    dom.pairBaseUrl.placeholder = "codepet-pc.example.ts.net";
    byId("pair-address-label").textContent = uiText("PC 원격 주소");
  } else {
    dom.pairBaseUrl.value = ctx.ui.defaultBaseUrl();
  }
  if (typeof androidBridge?.getTailnetStatus === "function") {
    try { ctx.connection.renderTailnetStatus(androidBridge.getTailnetStatus()); } catch {}
  }
  const initialPc = ctx.getActivePc();
  store.setPcs(ctx.state.registry.pcs, embedHost ? initialPc?.key : ctx.state.registry.activeKey);
  if (initialPc?.token) {
    void ctx.connection.connectToPc(initialPc);
  } else {
    ctx.connection.openAddPcView(false);
  }
})();
