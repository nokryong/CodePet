(function attachChatRemotePcs(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.chatRemotePcs = api;
})(globalThis, () => {
  const uiText = typeof module === "object" && module.exports ? require("./ui-i18n").t : globalThis.uiText;

  function normalizeSelf(raw) {
    if (!raw || typeof raw !== "object") return { pcId: "", pcName: "" };
    const pcId = typeof raw.pcId === "string" ? raw.pcId.trim() : "";
    const pcName = typeof raw.pcName === "string" ? raw.pcName.trim() : "";
    return { pcId, pcName };
  }

  function normalizePeer(raw) {
    if (!raw || typeof raw !== "object") return null;
    const host = typeof raw.host === "string" ? raw.host.trim() : "";
    if (!host) return null;
    const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : host;
    return { host, name, online: Boolean(raw.online) };
  }

  function normalizeRemotePcState(payload) {
    if (!payload || typeof payload !== "object") {
      return { self: { pcId: "", pcName: "" }, peers: [] };
    }
    const source = payload.data && typeof payload.data === "object" ? payload.data : payload;
    const self = normalizeSelf(source.self);
    const seen = new Set();
    const peers = [];
    for (const entry of Array.isArray(source.peers) ? source.peers : []) {
      const peer = normalizePeer(entry);
      if (!peer || seen.has(peer.host)) continue;
      seen.add(peer.host);
      peers.push(peer);
    }
    return { self, peers };
  }

  function formatBounds(rect) {
    if (!rect || typeof rect !== "object") return null;
    const x = Math.max(0, Math.round(Number(rect.left ?? rect.x ?? 0)));
    const y = Math.max(0, Math.round(Number(rect.top ?? rect.y ?? 0)));
    const width = Math.max(0, Math.round(Number(rect.width ?? 0)));
    const height = Math.max(0, Math.round(Number(rect.height ?? 0)));
    if (!Number.isFinite(x) || !Number.isFinite(y) || width <= 0 || height <= 0) return null;
    return { x, y, width, height };
  }

  function mountRemotePcSwitcher(options = {}) {
    const {
      switcherEl,
      listEl,
      badgeEl,
      badgeTextEl,
      workspaceEl,
      stageEl,
      stageLabelEl = null,
      api = globalThis.chatApi?.remotePcs,
      win = globalThis.window,
      ResizeObserverCtor = globalThis.ResizeObserver,
      onError = () => {},
    } = options;

    if (!switcherEl || !listEl || !workspaceEl || !stageEl || !api || typeof api.list !== "function") {
      return {
        reload: async () => {},
        syncBounds: () => {},
        showLocal: async () => {},
        dispose: () => {},
      };
    }

    const doc = switcherEl.ownerDocument || globalThis.document;
    let disposed = false;
    let state = { self: { pcId: "", pcName: "" }, peers: [] };
    let activeHost = null;
    let busy = false;
    let lastBoundsKey = "";
    let boundsRaf = null;
    let resizeObserver = null;

    function activePeer() {
      if (!activeHost) return null;
      return state.peers.find((peer) => peer.host === activeHost) || { host: activeHost, name: activeHost, online: false };
    }

    function sendBounds(force = false) {
      if (disposed || !activeHost || typeof api.setBounds !== "function") return;
      const rect = typeof stageEl.getBoundingClientRect === "function" ? stageEl.getBoundingClientRect() : null;
      const bounds = formatBounds(rect);
      if (!bounds) return;
      const key = `${bounds.x},${bounds.y},${bounds.width},${bounds.height}`;
      if (!force && key === lastBoundsKey) return;
      lastBoundsKey = key;
      try {
        const res = api.setBounds(bounds);
        if (res && typeof res.catch === "function") res.catch(() => {});
      } catch {
        // Ignore transient bounds sync errors during window teardown
      }
    }

    function scheduleBounds(force = false) {
      if (disposed || !activeHost) return;
      if (force || typeof win?.requestAnimationFrame !== "function") {
        sendBounds(force);
        return;
      }
      if (boundsRaf !== null) return;
      boundsRaf = win.requestAnimationFrame(() => {
        boundsRaf = null;
        sendBounds(false);
      });
    }

    function updateBadge() {
      const peer = activePeer();
      if (!badgeEl) return;
      if (!peer) {
        badgeEl.hidden = true;
        if (badgeTextEl) badgeTextEl.textContent = "";
        return;
      }
      badgeEl.hidden = false;
      const label = uiText`원격 · ${peer.name}`;
      if (badgeTextEl) badgeTextEl.textContent = label;
      else badgeEl.textContent = label;
      const dot = typeof badgeEl.querySelector === "function" ? badgeEl.querySelector(".pc-status-dot") : null;
      if (dot) {
        dot.classList.toggle("is-online", Boolean(peer.online));
        dot.classList.toggle("is-offline", !peer.online);
      }
    }

    function render() {
      if (disposed) return;
      const hasPeers = state.peers.length > 0;
      const isRemote = Boolean(activeHost);
      switcherEl.hidden = !hasPeers && !isRemote;
      workspaceEl.classList.toggle("is-remote-pc", isRemote);
      stageEl.hidden = !isRemote;
      if (stageLabelEl) {
        stageLabelEl.textContent = isRemote ? uiText("원격 PC에 연결하는 중...") : "";
      }
      updateBadge();

      const buttons = [];
      const localBtn = doc.createElement("button");
      localBtn.type = "button";
      localBtn.className = isRemote ? "pc-switch-btn" : "pc-switch-btn is-active";
      localBtn.dataset.pcLocal = "true";
      localBtn.dataset.pcHost = "";
      localBtn.setAttribute("role", "tab");
      localBtn.setAttribute("aria-selected", String(!isRemote));
      localBtn.tabIndex = !isRemote ? 0 : -1;
      localBtn.title = state.self.pcName ? uiText`이 PC · ${state.self.pcName}` : uiText("이 PC");
      const localDot = doc.createElement("span");
      localDot.className = "pc-status-dot is-online";
      localDot.setAttribute("aria-hidden", "true");
      const localName = doc.createElement("span");
      localName.className = "pc-switch-name";
      localName.textContent = uiText("이 PC");
      localBtn.append(localDot, localName);
      localBtn.addEventListener("click", () => {
        void selectLocal();
      });
      buttons.push(localBtn);

      for (const peer of state.peers) {
        const selected = activeHost === peer.host;
        const offline = !peer.online;
        const btn = doc.createElement("button");
        btn.type = "button";
        btn.className = [
          "pc-switch-btn",
          selected ? "is-active" : "",
          offline ? "is-offline" : "",
        ].filter(Boolean).join(" ");
        btn.dataset.pcHost = peer.host;
        btn.setAttribute("role", "tab");
        btn.setAttribute("aria-selected", String(selected));
        btn.tabIndex = selected ? 0 : -1;
        btn.disabled = offline;
        if (offline) btn.setAttribute("aria-disabled", "true");
        btn.title = offline ? uiText`${peer.name} · 꺼져 있어요` : peer.name;

        const dot = doc.createElement("span");
        dot.className = offline ? "pc-status-dot is-offline" : "pc-status-dot is-online";
        dot.setAttribute("aria-hidden", "true");

        const nameEl = doc.createElement("span");
        nameEl.className = "pc-switch-name";
        nameEl.textContent = peer.name;
        btn.append(dot, nameEl);

        if (offline) {
          const stateEl = doc.createElement("span");
          stateEl.className = "pc-switch-state";
          stateEl.textContent = uiText("꺼져 있어요");
          btn.append(stateEl);
        }

        btn.addEventListener("click", () => {
          if (btn.disabled) return;
          void selectPeer(peer.host);
        });
        buttons.push(btn);
      }

      listEl.replaceChildren(...buttons);
    }

    async function selectLocal() {
      if (disposed || busy) return;
      if (!activeHost) return;
      busy = true;
      try {
        activeHost = null;
        lastBoundsKey = "";
        render();
        if (typeof api.showLocal === "function") {
          const res = await api.showLocal();
          if (res && res.ok === false) {
            onError(res.error || uiText("원격 PC 화면을 열지 못했어요."));
          }
        }
      } catch (error) {
        onError(error?.message || uiText("원격 PC 화면을 열지 못했어요."));
      } finally {
        busy = false;
      }
    }

    async function selectPeer(host) {
      if (disposed || busy || !host) return;
      const peer = state.peers.find((entry) => entry.host === host);
      if (!peer || !peer.online) return;
      const prevHost = activeHost === host ? null : activeHost;
      busy = true;
      activeHost = host;
      lastBoundsKey = "";
      render();
      sendBounds(true);
      try {
        if (typeof api.show === "function") {
          const res = await api.show({ host });
          if (disposed) return;
          if (res && res.ok === false) {
            activeHost = prevHost;
            lastBoundsKey = "";
            render();
            if (prevHost) sendBounds(true);
            onError(res.error || uiText("원격 PC 화면을 열지 못했어요."));
            return;
          }
        }
        if (!disposed && activeHost === host) scheduleBounds(true);
      } catch (error) {
        if (disposed) return;
        activeHost = prevHost;
        lastBoundsKey = "";
        render();
        if (prevHost) sendBounds(true);
        onError(error?.message || uiText("원격 PC 화면을 열지 못했어요."));
      } finally {
        busy = false;
      }
    }

    async function reload() {
      if (disposed) return;
      try {
        const result = await api.list();
        if (disposed) return;
        if (result && result.ok === false) return;
        state = normalizeRemotePcState(result);
        render();
        if (activeHost) scheduleBounds(false);
      } catch {
        // Keep current switcher state when sidecar is unavailable
      }
    }

    function getTabButtons() {
      if (typeof listEl.querySelectorAll === "function") {
        return [...listEl.querySelectorAll(".pc-switch-btn")];
      }
      return Array.isArray(listEl.children) ? listEl.children.filter((el) => el?.classList?.contains?.("pc-switch-btn")) : [];
    }

    function handleKeydown(event) {
      const enabled = getTabButtons().filter((btn) => !btn.disabled);
      if (enabled.length === 0) return;
      const current = event.target;
      const idx = enabled.indexOf(current);
      if (event.key === "Escape" && activeHost) {
        event.preventDefault();
        void selectLocal();
        return;
      }
      let nextIdx = -1;
      if (event.key === "ArrowRight" || event.key === "ArrowDown") {
        nextIdx = idx >= 0 ? (idx + 1) % enabled.length : 0;
      } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
        nextIdx = idx >= 0 ? (idx - 1 + enabled.length) % enabled.length : enabled.length - 1;
      } else if (event.key === "Home") {
        nextIdx = 0;
      } else if (event.key === "End") {
        nextIdx = enabled.length - 1;
      } else if ((event.key === "Enter" || event.key === " ") && idx >= 0) {
        event.preventDefault();
        const target = enabled[idx];
        if (target.dataset?.pcLocal === "true") void selectLocal();
        else if (target.dataset?.pcHost) void selectPeer(target.dataset.pcHost);
        return;
      }
      if (nextIdx >= 0) {
        event.preventDefault();
        for (const btn of enabled) btn.tabIndex = -1;
        const target = enabled[nextIdx];
        target.tabIndex = 0;
        if (typeof target.focus === "function") target.focus();
      }
    }

    listEl.addEventListener("keydown", handleKeydown);

    const onWindowResize = () => scheduleBounds(false);
    if (win && typeof win.addEventListener === "function") {
      win.addEventListener("resize", onWindowResize);
    }

    if (typeof ResizeObserverCtor === "function") {
      try {
        resizeObserver = new ResizeObserverCtor(() => scheduleBounds(false));
        resizeObserver.observe(stageEl);
        resizeObserver.observe(workspaceEl);
      } catch {
        resizeObserver = null;
      }
    }

    const unsubscribe = typeof api.onChange === "function"
      ? api.onChange((payload) => {
        if (disposed) return;
        if (payload && typeof payload === "object" && (payload.activeHost === null || payload.viewClosed === true || payload.crashed === true)) {
          activeHost = null;
          lastBoundsKey = "";
          render();
        }
        if (payload && typeof payload === "object" && (Array.isArray(payload.peers) || Array.isArray(payload.data?.peers))) {
          state = normalizeRemotePcState(payload);
          render();
          if (activeHost) scheduleBounds(false);
        } else {
          void reload();
        }
      })
      : () => {};

    render();
    void reload();

    return {
      reload,
      syncBounds: () => sendBounds(true),
      showLocal: selectLocal,
      getActiveHost: () => activeHost,
      dispose: () => {
        if (disposed) return;
        disposed = true;
        if (boundsRaf !== null && typeof win?.cancelAnimationFrame === "function") {
          win.cancelAnimationFrame(boundsRaf);
          boundsRaf = null;
        }
        if (resizeObserver && typeof resizeObserver.disconnect === "function") {
          resizeObserver.disconnect();
        }
        if (win && typeof win.removeEventListener === "function") {
          win.removeEventListener("resize", onWindowResize);
        }
        if (typeof listEl.removeEventListener === "function") {
          listEl.removeEventListener("keydown", handleKeydown);
        }
        if (typeof unsubscribe === "function") unsubscribe();
      },
    };
  }

  return {
    normalizeRemotePcState,
    formatBounds,
    mountRemotePcSwitcher,
  };
});
