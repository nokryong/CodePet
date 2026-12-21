(function attachRemoteConnection(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.codepetRemoteConnection = api;
})(globalThis, () => {
  function createRemoteConnection(ctx) {
    const { uiText, androidBridge, isDesktop, embedHost, store, dom, ui, libs } = ctx;
    const {
      createRemoteClient,
      parsePairingQr,
      parseTailnetAddress,
      normalizeBaseUrl,
      getPairingKey,
      upsertPcRecord,
      removePcRecord,
    } = libs;
    let scannerStream = null;
    let scannerRaf = null;

    function startEventStream(epoch, pcKey) {
      ctx.state.streamHandle?.close();
      ctx.state.sseReconnectFailures = 0;
      ctx.state.streamHandle = ctx.state.client.connectEvents({
        since: store.getState().lastEventSeq,
        onStateChange: (next) => {
          if (epoch !== ctx.state.connectEpoch) return;
          if (next === "connected") {
            const wasOffline = store.getState().connection === "offline";
            ctx.state.sseReconnectFailures = 0;
            store.setConnection("connected");
            store.setPcStatus(pcKey, "online");
            if (wasOffline) {
              void Promise.all([ctx.rooms.refreshRooms(), ctx.rooms.refreshProjects()]).catch(() => {});
            }
            return;
          }
          if (next === "reconnecting") {
            ctx.state.sseReconnectFailures += 1;
            if (ctx.state.sseReconnectFailures >= 2) {
              store.setConnection("offline");
              store.setPcStatus(pcKey, "offline");
              return;
            }
          }
          store.setConnection(next);
        },
        onEvent: (evt) => {
          if (epoch !== ctx.state.connectEpoch) return;
          if (evt.event === "rooms.changed") {
            void ctx.rooms.refreshRooms().catch(() => {});
            void ctx.rooms.refreshProjects();
            return;
          }
          store.applyEvent(evt);
          if (evt.event === "approval.requested" && evt.data?.summary) {
            ctx.notifyAndroid(
              uiText("CodePet 권한 승인 요청"),
              `${ui.agentDisplayName(evt.data.agent)}: ${evt.data.summary}`,
              JSON.stringify({ pcKey, roomId: evt.data.sessionId || "" })
            );
          } else if (evt.event === "message.done" && document.hidden && evt.data?.message?.author !== "user") {
            const msg = evt.data.message;
            ctx.notifyAndroid(
              msg.authorName || ui.agentDisplayName(msg.author),
              String(msg.text || "").slice(0, 140),
              JSON.stringify({ pcKey, roomId: msg.sessionId || "" })
            );
          }
        },
        onResync: async (event) => {
          if (epoch !== ctx.state.connectEpoch) return;
          store.applyEvent(event);
          try {
            await ctx.rooms.refreshProjects();
            await ctx.rooms.refreshRooms();
            const roomId = store.getState().activeRoomId;
            if (roomId) {
              const res = await ctx.state.client.listMessages(roomId, { limit: 50 });
              if (epoch !== ctx.state.connectEpoch) return;
              store.setRoomMessages(roomId, res.messages || [], { hasMore: Boolean(res.hasMore) });
            }
          } catch {}
        },
      });
    }

    function handleUnauthorized(pcKey = ctx.state.activeConnectKey) {
      ctx.state.connectEpoch += 1;
      ctx.state.streamHandle?.close();
      ctx.state.streamHandle = null;
      ctx.clearOfflineRetry();
      ctx.state.client.revokeBlobUrls();
      if (pcKey) {
        store.clearRoomState();
        store.setConnection("unauthorized");
        store.setPcStatus(pcKey, "unauthorized");
        ctx.setScreen("rooms");
        return;
      }
      store.reset();
      store.setPcs(ctx.state.registry.pcs, ctx.state.registry.activeKey);
      openAddPcView(false);
      ctx.showPairError(uiText("기기 연결이 만료되었거나 해제되었어요. 다시 짝지어 주세요."));
    }

    function renderTailnetStatus(raw) {
      if (!dom.tailnetBanner || !androidBridge) return;
      let info = raw;
      if (typeof raw === "string") {
        try { info = JSON.parse(raw); } catch { info = null; }
      }
      if (!info || typeof info !== "object") return;
      if (Array.isArray(info.peers)) {
        const prevPeers = store.getState().tailnetPeers;
        store.setTailnetPeers(info.peers);
        const activePc = ctx.getActivePc();
        const activeHost = activePc?.host ? activePc.host.toLowerCase() : "";
        if (activeHost && dom.viewPair.hidden && store.getState().connection === "offline") {
          const nowOnline = store.getState().tailnetPeers[activeHost] === true;
          if (nowOnline && prevPeers[activeHost] !== true) {
            void connectToPc(activePc);
          }
        }
      } else if (info.state !== "Running" && Object.keys(store.getState().tailnetPeers).length > 0) {
        store.setTailnetPeers([]);
      }
      const state = String(info.state || "Starting");
      dom.tailnetBanner.hidden = false;
      dom.tailnetBanner.classList.toggle("is-ready", state === "Running");
      dom.tailnetBanner.classList.toggle("is-error", state === "Error");

      if (state === "NeedsLogin") {
        dom.tailnetBannerTitle.textContent = uiText("원격 연결 로그인 필요");
        dom.tailnetBannerText.textContent = uiText("PC와 같은 GitHub 계정으로 로그인하면 어디서나 연결돼요.");
        dom.tailnetLoginBtn.hidden = false;
      } else if (state === "Running") {
        dom.tailnetBannerTitle.textContent = uiText("원격 연결 준비됨");
        dom.tailnetBannerText.textContent = info.login
          ? uiText`${info.login} 계정으로 연결되어 있어요.`
          : uiText("집 PC의 QR 코드를 스캔해 짝지어 주세요.");
        dom.tailnetLoginBtn.hidden = true;
      } else if (state === "Error") {
        dom.tailnetBannerTitle.textContent = uiText("원격 연결 오류");
        dom.tailnetBannerText.textContent = info.error || uiText("잠시 후 다시 시도해 주세요.");
        dom.tailnetLoginBtn.hidden = true;
      } else {
        dom.tailnetBannerTitle.textContent = uiText("내장 연결 준비 중");
        dom.tailnetBannerText.textContent = uiText("원격 연결 모듈을 시작하고 있어요.");
        dom.tailnetLoginBtn.hidden = true;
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
      ctx.clearOfflineRetry();
      const delay = Math.min(15000, 5000 + attempt * 2500);
      ctx.state.offlineRetryTimer = setTimeout(async () => {
        ctx.state.offlineRetryTimer = null;
        if (epoch !== ctx.state.connectEpoch || !dom.viewPair.hidden) return;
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
      if (dom.desktopRefreshBtn.disabled) return;
      dom.desktopRefreshBtn.disabled = true;
      dom.desktopPeerStatus.textContent = uiText("연결할 PC를 찾는 중이에요.");
      const selected = dom.desktopPeerSelect.value;
      try {
        const { state, ready, pcName } = await (await fetch("/local/status", { signal: AbortSignal.timeout(6000) })).json();
        if (pcName && dom.pairDeviceName.value === "CodePet PC") dom.pairDeviceName.value = pcName.slice(0, 60);
        if (!ready) {
          dom.desktopPeerSelect.replaceChildren(new Option(uiText("연결할 PC를 선택해 주세요."), ""));
          ctx.state.desktopPeerIds = new Map();
          dom.desktopPeerStatus.textContent = state === "Disabled" || state === "NeedsLogin"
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
        ctx.state.desktopPeerIds = new Map(candidates.map(({ host, pcId }) => [host, pcId]));
        dom.desktopPeerSelect.replaceChildren(new Option(uiText("연결할 PC를 선택해 주세요."), ""));
        for (const peer of candidates) {
          const label = peer.name === peer.host ? peer.name : `${peer.name} (${peer.host})`;
          dom.desktopPeerSelect.add(new Option(peer.online ? label : `${label} · ${uiText("오프라인")}`, peer.host));
        }
        const desiredHost = embedHost || selected;
        dom.desktopPeerSelect.value = ctx.state.desktopPeerIds.has(desiredHost) ? desiredHost : "";
        dom.desktopPeerStatus.textContent = candidates.length
          ? uiText("대상 PC의 설정에서 ‘새 기기 연결’을 눌러 8자리 코드를 확인하세요.")
          : uiText("같은 계정에 연결된 다른 CodePet PC가 없어요.");
      } catch {
        dom.desktopPeerStatus.textContent = uiText("원격 연결 모듈에 연결하지 못했어요.");
      } finally {
        dom.desktopRefreshBtn.disabled = false;
      }
    }

    function openAddPcView(canCancel = ctx.state.registry.pcs.length > 0) {
      ctx.state.connectEpoch += 1;
      ctx.clearOfflineRetry();
      ctx.state.streamHandle?.close();
      ctx.state.streamHandle = null;
      ctx.state.addingNewPc = Boolean(canCancel && (!embedHost || ctx.getActivePc()));
      if (dom.pairNav) dom.pairNav.hidden = !ctx.state.addingNewPc;
      ctx.showPairError("");
      dom.pairInput.value = "";
      ctx.setScreen("pair");
      if (isDesktop) void refreshDesktopPeers();
    }

    function cancelAddPc() {
      const activePc = ctx.getActivePc();
      if (activePc) void connectToPc(activePc);
    }

    async function switchToPc(pcKey) {
      const target = embedHost ? ctx.getActivePc() : ctx.state.registry.pcs.find((entry) => entry.key === pcKey);
      if (!target || target.key !== pcKey) return;
      if (!embedHost) {
        ctx.state.registry = { ...ctx.latestRegistry(), activeKey: target.key };
        ctx.syncRegistryStore();
      }
      await connectToPc(target);
    }

    async function connectToPc(saved, { silent = false, attempt = 0 } = {}) {
      if (!saved?.token) {
        openAddPcView(false);
        return;
      }
      const epoch = ++ctx.state.connectEpoch;
      const differentPc = ctx.state.activeConnectKey !== saved.key;
      ctx.state.activeConnectKey = saved.key;
      ctx.state.addingNewPc = false;
      ctx.clearOfflineRetry();
      ctx.state.streamHandle?.close();
      ctx.state.streamHandle = null;
      ctx.state.client.revokeBlobUrls();
      ctx.state.supportsRoomActions = false;
      ctx.state.client = createRemoteClient({
        onUnauthorized: () => {
          if (epoch === ctx.state.connectEpoch) handleUnauthorized(saved.key);
        },
      });

      if (!silent) {
        dom.sheetNewRoom.hidden = true;
        dom.sheetRoomSettings.hidden = true;
        dom.sheetMemories.hidden = true;
        if (dom.sheetSearch) dom.sheetSearch.hidden = true;
        if (dom.sheetTraces) dom.sheetTraces.hidden = true;
        if (dom.sheetSkills) dom.sheetSkills.hidden = true;
        ctx.sheets.clearTimers();
        ui.closeLightbox();
        if (differentPc) {
          dom.composerInput.value = "";
          dom.composerInput.style.height = "auto";
        }
        store.clearRoomState();
        store.setIdentity({ pcName: saved.pcName, pcId: saved.pcId, deviceId: saved.deviceId });
        store.setPcs(ctx.state.registry.pcs, saved.key);
        store.setConnection("connecting");
        store.setPcStatus(saved.key, "connecting");
        ctx.setScreen("rooms");
      }

      let baseUrl = normalizeBaseUrl(saved.baseUrl || ui.defaultBaseUrl());
      try {
        baseUrl = await resolveTailnetBaseUrl(saved.host, saved.port || 7420, baseUrl);
      } catch {
        if (epoch !== ctx.state.connectEpoch) return;
        store.setConnection("offline");
        store.setPcStatus(saved.key, "offline");
        scheduleOfflineRetry(saved, epoch, attempt);
        return;
      }
      if (epoch !== ctx.state.connectEpoch) return;

      ctx.state.client.setBaseUrl(baseUrl);

      try {
        const health = await healthWithTimeout(ctx.state.client);
        if (epoch !== ctx.state.connectEpoch) return;
        if (saved.pcId && health?.pcId !== saved.pcId) {
          handleUnauthorized(saved.key);
          return;
        }
        ctx.state.supportsRoomActions = health?.roomActions === true;
        ctx.state.supportsHostActions = health?.hostActions === true;
        dom.composerFileInput.accept = ctx.state.supportsRoomActions
          ? "image/png,image/jpeg,image/webp,image/gif,text/*,application/json,application/javascript,application/xml,application/octet-stream"
          : "image/png,image/jpeg,image/webp,image/gif";
        dom.attachImageBtn.title = ctx.state.supportsRoomActions ? uiText("파일 첨부") : uiText("이미지 첨부");
        dom.attachImageBtn.setAttribute("aria-label", dom.attachImageBtn.title);
        ctx.state.client.setToken(saved.token);
        if (health?.pcName && health.pcName !== saved.pcName) {
          const latest = ctx.latestRegistry();
          if (latest.pcs.some(pc => pc.key === saved.key && pc.token === saved.token)) {
            ctx.state.registry = {
              ...latest,
              pcs: latest.pcs.map(pc => (pc.key === saved.key ? { ...pc, baseUrl, pcName: health.pcName } : pc)),
            };
            ctx.syncRegistryStore();
          }
          store.setIdentity({ pcName: health.pcName });
        }
        await Promise.all([ctx.rooms.refreshRooms(), ctx.rooms.refreshProjects(), ctx.rooms.refreshUsage()]);
        if (epoch !== ctx.state.connectEpoch) return;
        store.setConnection("connected");
        store.setPcStatus(saved.key, "online");
        startEventStream(epoch, saved.key);
      } catch (error) {
        if (epoch !== ctx.state.connectEpoch) return;
        if (error?.status === 401) return;
        store.setConnection("offline");
        store.setPcStatus(saved.key, "offline");
        scheduleOfflineRetry(saved, epoch, attempt);
      }
    }

    async function submitPairing(rawInput) {
      if (dom.pairSubmitBtn.disabled || dom.viewPair.hidden) return;
      ctx.showPairError("");
      const parsed = parsePairingQr(rawInput);
      if (!parsed.ok) {
        ctx.showPairError(uiText("올바른 8자리 연결 코드나 CodePet QR JSON을 입력해 주세요."));
        return;
      }

      let target = parsed;
      if (embedHost) {
        if ((parsed.host && parsed.host.toLowerCase() !== embedHost) || parsed.port !== 7420) {
          ctx.showPairError(uiText("대상 PC의 정보가 바뀌었어요. 연결 정보를 다시 확인해 주세요."));
          return;
        }
        target = { host: embedHost, port: 7420 };
      } else if ((isDesktop || androidBridge?.connectTailnet) && !target.host) {
        target = parseTailnetAddress((isDesktop && dom.desktopPeerSelect.value) || dom.pairBaseUrl.value);
        if (!target) {
          if (isDesktop) {
            ctx.showPairError(uiText("연결할 PC를 선택해 주세요."));
            dom.desktopPeerSelect.focus();
            return;
          }
          ctx.showPairError(uiText("고급 연결 설정에 PC의 원격 주소를 입력하거나 QR 코드를 스캔해 주세요."));
          document.getElementById("pair-advanced").open = true;
          dom.pairBaseUrl.focus();
          return;
        }
      }

      const epoch = ctx.state.connectEpoch;
      dom.pairSubmitBtn.disabled = true;
      try {
        const baseUrl = await resolveTailnetBaseUrl(target.host, target.port, dom.pairBaseUrl.value || ui.defaultBaseUrl());
        if (epoch !== ctx.state.connectEpoch) return;
        const pairingClient = createRemoteClient({ baseUrl });
        const health = await healthWithTimeout(pairingClient);
        if (epoch !== ctx.state.connectEpoch) return;
        const expectedPcId = parsed.fp || (isDesktop && ctx.state.desktopPeerIds.get(target.host));
        if (expectedPcId && health?.pcId !== expectedPcId) {
          throw new Error(isDesktop ? uiText("대상 PC의 정보가 바뀌었어요. 연결 정보를 다시 확인해 주세요.")
            : uiText("PC가 일치하지 않아요. 해당 PC의 QR 코드를 다시 스캔해 주세요."));
        }
        const previous = ctx.latestRegistry().pcs.find(pc => pc.pcId && pc.pcId === health?.pcId);
        const sameAddress = previous && (target.host
          ? target.host.toLowerCase() === previous.host?.toLowerCase() && target.port === previous.port
          : !previous.host && normalizeBaseUrl(previous.baseUrl) === baseUrl);
        if (sameAddress) pairingClient.setToken(previous.token);
        const paired = await pairingClient.pair({
          code: parsed.code,
          deviceName: dom.pairDeviceName.value.trim() || ui.defaultDeviceName(),
          pairingKey: getPairingKey(globalThis.localStorage, health?.pcId),
        });
        if (epoch !== ctx.state.connectEpoch) return;
        const session = {
          baseUrl,
          token: paired.token,
          deviceId: paired.deviceId,
          pcId: paired.pcId,
          pcName: paired.pcName || uiText("CodePet PC"),
          host: target.host,
          port: target.port,
        };
        const latest = ctx.latestRegistry();
        ctx.state.registry = upsertPcRecord(latest, session);
        if (embedHost && ctx.state.registry.pcs.some(pc => pc.key === latest.activeKey)) {
          ctx.state.registry.activeKey = latest.activeKey;
        }
        ctx.syncRegistryStore();
        dom.pairInput.value = "";
        if (embedHost && health.desktopMirror === 4) {
          location.replace(`/chat/?embed=1&pc=${embedHost}`);
          return;
        }
        const activePc = ctx.getActivePc();
        await connectToPc(activePc);
      } catch (error) {
        if (epoch !== ctx.state.connectEpoch) return;
        if (error?.status === 429) {
          ctx.showPairError(uiText("연결 시도가 너무 많아요. 1분 뒤 다시 시도해 주세요."));
        } else {
          ctx.showPairError(error?.message || uiText("PC에 연결하지 못했어요. 코드를 확인해 주세요."));
        }
      } finally {
        dom.pairSubmitBtn.disabled = false;
      }
    }

    async function disconnectActivePc() {
      const activePc = ctx.getActivePc();
      const label = activePc?.pcName || uiText("CodePet PC");
      const prompt = ctx.state.registry.pcs.length > 1
        ? uiText`${label}의 연결을 해제할까요?`
        : uiText("이 기기의 연결을 해제할까요?");
      const ok = await ctx.remoteConfirm(prompt, { title: uiText("연결 해제"), confirmLabel: uiText("해제"), danger: true });
      if (!ok) return;
      if (dom.sheetAppSettings) dom.sheetAppSettings.hidden = true;
      ctx.state.connectEpoch += 1;
      ctx.clearOfflineRetry();
      ctx.state.streamHandle?.close();
      ctx.state.streamHandle = null;
      ctx.state.client.revokeBlobUrls();
      if (activePc) {
        const latest = ctx.latestRegistry();
        ctx.state.registry = latest.pcs.some(pc => pc.key === activePc.key && pc.token === activePc.token)
          ? removePcRecord(latest, activePc.key) : latest;
        ctx.syncRegistryStore();
        // Close the phone's own proxy to the unpaired PC so other PCs stay connected.
        if (activePc.host) {
          try { androidBridge?.disconnectTailnet?.(activePc.host); } catch {}
        }
      }
      const nextPc = ctx.getActivePc();
      if (nextPc) {
        void connectToPc(nextPc);
      } else {
        ctx.state.activeConnectKey = null;
        store.reset();
        openAddPcView(false);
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
      dom.scannerVideo.srcObject = null;
      dom.scannerModal.hidden = true;
    }

    async function startQrScan() {
      ctx.showPairError("");
      if (typeof androidBridge?.scanQr === "function") {
        androidBridge.scanQr();
        return;
      }
      if (!("BarcodeDetector" in globalThis) || !navigator.mediaDevices?.getUserMedia) {
        ctx.showPairError(uiText("이 브라우저에서는 카메라 QR 스캔을 지원하지 않아요. 8자리 코드나 QR JSON을 붙여넣어 주세요."));
        dom.pairInput.focus();
        return;
      }
      try {
        const detector = new globalThis.BarcodeDetector({ formats: ["qr_code"] });
        scannerStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        dom.scannerVideo.srcObject = scannerStream;
        dom.scannerModal.hidden = false;
        await dom.scannerVideo.play();
        const tick = async () => {
          if (!scannerStream) return;
          try {
            const codes = await detector.detect(dom.scannerVideo);
            if (codes.length > 0 && codes[0].rawValue) {
              const raw = codes[0].rawValue;
              stopScanner();
              dom.pairInput.value = raw;
              void submitPairing(raw);
              return;
            }
          } catch {}
          scannerRaf = requestAnimationFrame(() => void tick());
        };
        scannerRaf = requestAnimationFrame(() => void tick());
      } catch {
        stopScanner();
        ctx.showPairError(uiText("카메라를 열지 못했어요. 8자리 연결 코드를 직접 입력해 주세요."));
      }
    }

    return {
      startEventStream,
      handleUnauthorized,
      renderTailnetStatus,
      resolveTailnetBaseUrl,
      scheduleOfflineRetry,
      healthWithTimeout,
      refreshDesktopPeers,
      openAddPcView,
      cancelAddPc,
      switchToPc,
      connectToPc,
      submitPairing,
      disconnectActivePc,
      stopScanner,
      startQrScan,
    };
  }

  return { createRemoteConnection };
});
