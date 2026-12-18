// Shared screen for the cross-device room. The desktop chat window and the
// Android app both mount it and pass their own `request` / `subscribe` hooks,
// reusing the existing CodePet chat visual hierarchy without duplicating styles.
(function attachDeviceRoomView(root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.codepetDeviceRoom = api;
})(globalThis, (root) => {
  const uiText = (...args) => (typeof root.uiText === "function" ? root.uiText(...args) : fallbackText(...args));
  const POLL_MS = 3000;
  const RECOVERY_POLL_MS = 15000;
  const MAX_INLINE_CHIPS_DESKTOP = 4;
  const MAX_INLINE_CHIPS_MOBILE = 3;

  function fallbackText(source, ...values) {
    if (typeof source === "string") return source;
    return source.reduce((result, part, index) => result + (index > 0 ? String(values[index - 1]) : "") + part, "");
  }

  const STATUS = {
    sending: { label: () => uiText("보내는 중"), tone: "muted" },
    unsent: { label: () => uiText("보내지 못함"), tone: "danger" },
    outbox: { label: () => uiText("보내지 못함"), tone: "danger" },
    stored: { label: () => uiText("전달 대기"), tone: "warn", cancel: true },
    queued: { label: () => uiText("전달 대기"), tone: "warn", cancel: true },
    held: { label: () => uiText("전달 대기"), tone: "warn", cancel: true },
    pending: { label: () => uiText("전달 대기"), tone: "warn", cancel: true },
    delivered: { label: () => uiText("접수됨"), tone: "ok", cancel: true },
    accepted: { label: () => uiText("접수됨"), tone: "ok", cancel: true },
    running: { label: () => uiText("실행 중"), tone: "ok", cancel: true },
    approval: { label: () => uiText("승인 대기"), tone: "warn", cancel: true },
    stale: { label: () => uiText("재확인 필요"), tone: "warn", confirm: true, cancel: true },
    confirm: { label: () => uiText("재확인 필요"), tone: "warn", confirm: true, cancel: true },
    "needs-confirm": { label: () => uiText("재확인 필요"), tone: "warn", confirm: true, cancel: true },
    unknown: { label: () => uiText("상태 확인 불가"), tone: "warn" },
    late: { label: () => uiText("늦게 도착"), tone: "muted" },
    failed: { label: () => uiText("실패"), tone: "danger" },
    error: { label: () => uiText("실패"), tone: "danger" },
    cancelled: { label: () => uiText("취소됨"), tone: "muted" },
    canceled: { label: () => uiText("취소됨"), tone: "muted" },
    rejected: { label: () => uiText("방에서 빠진 참가자예요"), tone: "muted" },
    done: null,
    completed: null,
    sent: null,
  };

  function statusInfo(status) {
    if (!status) return null;
    const key = String(status).toLowerCase();
    if (Object.hasOwn(STATUS, key)) return STATUS[key];
    return { label: () => String(status), tone: "muted" };
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function button(className, text, onClick, { title, disabled } = {}) {
    const node = el("button", className, text);
    node.type = "button";
    if (title) node.title = title;
    if (disabled) node.disabled = true;
    node.addEventListener("click", onClick);
    return node;
  }

  function formatTime(ts) {
    const date = new Date(Number(ts) || 0);
    if (!Number.isFinite(date.getTime()) || !ts) return "";
    const now = new Date();
    const locale = root.codepetI18n?.locale || undefined;
    const time = date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
    if (date.toDateString() === now.toDateString()) return time;
    return `${date.toLocaleDateString(locale, { month: "numeric", day: "numeric" })} ${time}`;
  }

  function newClientId() {
    const random = root.crypto?.randomUUID?.();
    return random || `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  }

  function inferProviderKey(hint) {
    const raw = String(hint || "").toLowerCase();
    if (raw.includes("claude") || raw.includes("클")) return "claude";
    if (raw.includes("codex") || raw.includes("gpt") || raw.includes("짚")) return "codex";
    if (raw.includes("agy") || raw.includes("gemini") || raw.includes("젬")) return "agy";
    if (raw.includes("deepseek")) return "deepseek";
    if (raw.includes("exaone")) return "exaone";
    return "";
  }

  function defaultAvatar(hint, platform) {
    const key = inferProviderKey(hint);
    if (!key) return { key: "", src: "" };
    if (platform === "desktop") {
      const art = root.codepetChatArtwork?.avatarArtwork?.(key);
      if (art?.src) return { key, src: art.src };
      const folder = key === "codex" ? "gpt" : key === "agy" ? "gemini" : key;
      return { key, src: `./chat-assets/${folder}.png` };
    }
    const mobileFile = { claude: "./avatar-claude.png", codex: "./avatar-gpt.png", agy: "./avatar-gemini.png" }[key] || "";
    return { key, src: mobileFile };
  }

  function buildAvatarNode(name, hint, { platform, resolveAvatar, small = false } = {}) {
    const resolved = typeof resolveAvatar === "function"
      ? (resolveAvatar({ name, hint }) || defaultAvatar(hint || name, platform))
      : defaultAvatar(hint || name, platform);
    const providerClass = resolved.key ? ` is-provider-${resolved.key}` : "";
    const sizeClass = small ? " is-sm" : "";
    const wrap = el("span", `device-room-avatar${providerClass}${sizeClass}`);
    wrap.setAttribute("aria-hidden", "true");
    const initial = String(name || "?").trim().slice(0, 1).toUpperCase() || "?";
    wrap.setAttribute("data-initial", initial);
    if (resolved.src) {
      const img = el("img");
      img.src = resolved.src;
      img.alt = "";
      img.addEventListener("error", () => {
        img.remove?.();
        wrap.textContent = initial;
      }, { once: true });
      wrap.append(img);
    } else {
      wrap.textContent = initial;
    }
    return wrap;
  }

  function normalizeState(raw) {
    const state = raw && typeof raw === "object" ? raw : {};
    const devices = (Array.isArray(state.devices) ? state.devices : []).map((device) => ({
      id: String(device?.id || ""),
      name: String(device?.name || device?.id || ""),
      online: device?.online === true,
      joined: device?.joined === true,
      self: device?.self === true,
      unsupported: typeof device?.unsupported === "string" && device.unsupported ? device.unsupported : device?.unsupported === true,
      agents: (Array.isArray(device?.agents) ? device.agents : []).map((agent) => ({
        id: String(agent?.id || ""),
        name: String(agent?.name || agent?.id || ""),
        mention: String(agent?.mention || agent?.name || agent?.id || "").replace(/^@+/, ""),
        providerId: String(agent?.providerId || ""),
        available: agent?.available !== false,
        enabled: agent?.enabled === true,
      })).filter((agent) => agent.id),
    })).filter((device) => device.id);
    return {
      joined: state.joined === true,
      devices,
      mainId: String(state.mainId || ""),
      messages: (Array.isArray(state.messages) ? state.messages : []).filter((message) => message && message.id),
      approvals: (Array.isArray(state.approvals) ? state.approvals : []).filter((approval) => approval && approval.id),
      hasWorkspace: Object.hasOwn(state, "workspace"),
      workspace: typeof state.workspace === "string" ? state.workspace : "",
    };
  }

  function agentLabel(device, agent) {
    return device ? `${agent.name} · ${device.name}` : agent.name;
  }

  function renderTextContent(node, message, renderMarkdown, agent) {
    const text = message.text;
    const value = String(text || "");
    if (!value) {
      node.textContent = "";
      return;
    }
    if (typeof renderMarkdown === "function" && typeof document.createTextNode === "function") {
      try {
        node.replaceChildren();
        renderMarkdown(node, value, message, agent);
        return;
      } catch {
        // Fall through to plain text if markdown rendering fails.
      }
    }
    if (typeof root.codepetRemoteMarkdown?.renderMarkdownInto === "function" && typeof document.createTextNode === "function") {
      try {
        node.replaceChildren();
        root.codepetRemoteMarkdown.renderMarkdownInto(node, value, document, { copyLabel: uiText("복사") });
        return;
      } catch {
        // Fall through to plain text if markdown rendering fails.
      }
    }
    node.textContent = value;
  }

  function mount({
    root: container,
    request,
    subscribe = null,
    onBack = null,
    onError = null,
    platform = "desktop",
    renderMarkdown = null,
    resolveAvatar = null,
  } = {}) {
    if (!container || typeof request !== "function") throw new Error("device room view needs a container and request function");
    let state = normalizeState(null);
    let loaded = false;
    let open = false;
    let timer = null;
    let unsubscribe = null;
    let resizeObserver = null;
    let inflight = null;
    let busy = false;
    let settingsOpen = false;
    let moreOpen = false;
    let mentionQuery = null;
    let mentionIndex = 0;
    let draftConfig = null;
    let lastError = "";
    let lastMessageKey = "";
    let lastSnapshot;
    let rows = new Map();
    let rowContext;
    let overflowAgents = [];
    const outbox = [];

    container.classList.add("device-room", `device-room-${platform}`);
    container.replaceChildren();

    const header = el("header", "device-room-head");
    if (onBack && platform === "mobile") {
      const back = button("device-room-icon-btn device-room-back", "", () => onBack(), { title: uiText("뒤로") });
      back.setAttribute("aria-label", uiText("뒤로"));
      back.innerHTML = '<svg class="ui-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="m9.5 3.5-4 4.5 4 4.5"/></svg>';
      header.append(back);
    }
    const titleBox = el("div", "device-room-title");
    const title = el("strong", "", uiText("기기간 대화"));
    const titleSep = el("span", "device-room-title-sep", "/");
    titleSep.setAttribute("aria-hidden", "true");
    const subtitle = el("small", "device-room-subtitle");
    if (platform === "desktop") titleBox.append(title, titleSep, subtitle);
    else titleBox.append(title, subtitle);

    const settingsBtn = button("device-room-text-btn", uiText("참가자 설정"), () => toggleSettings());
    settingsBtn.setAttribute("aria-expanded", "false");
    header.append(titleBox, settingsBtn);

    const deviceStrip = el("div", "device-room-devices");
    deviceStrip.setAttribute("role", "list");
    deviceStrip.setAttribute("aria-label", uiText("참여 기기"));

    const notice = el("p", "device-room-notice");
    notice.setAttribute("role", "status");
    notice.setAttribute("aria-live", "polite");
    notice.hidden = true;

    const joinBanner = el("div", "device-room-banner");
    joinBanner.hidden = true;

    const approvalsBox = el("section", "device-room-approvals");
    approvalsBox.setAttribute("aria-label", uiText("승인 요청"));
    approvalsBox.hidden = true;

    const scroll = el("div", "device-room-scroll");
    const list = el("ol", "device-room-messages");
    list.setAttribute("aria-label", uiText("기기간 대화 메시지"));
    const empty = el("div", "device-room-empty");
    empty.append(
      el("h2", "device-room-empty-title", uiText("기기간 대화")),
      el("p", "device-room-empty-copy", uiText("아직 대화가 없어요. 참여한 기기의 AI를 @로 불러 보세요.")),
    );
    scroll.append(empty, list);

    const composer = el("form", "device-room-composer");
    const composerBox = el("div", "device-room-composer-box");
    const mentionPopup = el("div", "device-room-mention-popup");
    mentionPopup.setAttribute("role", "listbox");
    mentionPopup.hidden = true;

    const morePopover = el("div", "device-room-more-popover");
    morePopover.setAttribute("role", "dialog");
    morePopover.setAttribute("aria-label", uiText("참가자 목록"));
    morePopover.hidden = true;

    const inputRow = el("div", "device-room-input-row");
    const input = el("textarea", "device-room-input");
    input.rows = 1;
    input.maxLength = 16000;
    input.setAttribute("aria-label", uiText("메시지 입력"));
    inputRow.append(input);

    const toolbar = el("div", "device-room-toolbar");
    const pillsWrap = el("div", "device-room-pills");
    const mentionRow = el("div", "device-room-mentions");
    mentionRow.setAttribute("role", "group");
    mentionRow.setAttribute("aria-label", uiText("AI 호출"));
    const moreBtn = button("device-room-more-btn", "", () => {
      moreOpen = !moreOpen;
      renderMorePopover();
    }, { title: uiText("더 많은 참가자") });
    moreBtn.setAttribute("aria-expanded", "false");
    moreBtn.hidden = true;
    pillsWrap.append(mentionRow, moreBtn);

    const sendBtn = el("button", "device-room-send");
    sendBtn.type = "submit";
    sendBtn.setAttribute("aria-label", uiText("보내기"));
    sendBtn.innerHTML = '<svg class="ui-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 12.5V3.75M4.25 7.25 8 3.5l3.75 3.75" /></svg>';
    sendBtn.append(el("span", "", uiText("보내기")));

    toolbar.append(pillsWrap, sendBtn);
    composerBox.append(mentionPopup, morePopover, inputRow, toolbar);
    composer.append(composerBox);

    const settingsBackdrop = el("div", "device-room-settings-backdrop");
    settingsBackdrop.setAttribute("role", "dialog");
    settingsBackdrop.setAttribute("aria-modal", "true");
    settingsBackdrop.setAttribute("aria-label", uiText("참가자 설정"));
    settingsBackdrop.hidden = true;
    const settingsPanel = el("section", "device-room-settings");
    settingsPanel.setAttribute("aria-label", uiText("참가자 설정"));
    settingsPanel.hidden = true;
    settingsBackdrop.append(settingsPanel);
    settingsBackdrop.addEventListener("click", (event) => {
      if (event.target === settingsBackdrop) toggleSettings(false);
    });

    container.append(header, deviceStrip, notice, joinBanner, approvalsBox, scroll, composer, settingsBackdrop);

    composer.addEventListener("submit", (event) => {
      event.preventDefault();
      void send();
    });
    input.addEventListener("keydown", (event) => {
      if (!mentionPopup.hidden) {
        const matches = filteredMentionAgents();
        if (matches.length > 0) {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            mentionIndex = (mentionIndex + 1) % matches.length;
            renderMentionPopup();
            return;
          }
          if (event.key === "ArrowUp") {
            event.preventDefault();
            mentionIndex = (mentionIndex - 1 + matches.length) % matches.length;
            renderMentionPopup();
            return;
          }
          if (event.key === "Enter" || event.key === "Tab") {
            event.preventDefault();
            const chosen = matches[mentionIndex] || matches[0];
            if (chosen) applyMentionCompletion(chosen.agent.mention);
            return;
          }
          if (event.key === "Escape") {
            event.preventDefault();
            mentionQuery = null;
            renderMentionPopup();
            return;
          }
        }
      }
      if (event.key !== "Enter" || event.shiftKey || event.isComposing || platform === "mobile") return;
      event.preventDefault();
      void send();
    });
    input.addEventListener("input", () => {
      autoGrow();
      updateMentionQuery();
    });

    function autoGrow() {
      const lines = String(input.value || "").split("\n").length;
      const estimated = Math.max(lines, Math.ceil((input.value || "").length / 64));
      input.rows = Math.max(1, Math.min(6, estimated));
    }

    function updateMentionQuery() {
      const cursor = typeof input.selectionStart === "number" ? input.selectionStart : input.value.length;
      const before = String(input.value || "").slice(0, cursor);
      const match = /(?:^|\s)@([^\s@]*)$/.exec(before);
      mentionQuery = match ? match[1].toLowerCase() : null;
      mentionIndex = 0;
      renderMentionPopup();
    }

    function filteredMentionAgents() {
      if (mentionQuery === null) return [];
      const agents = enabledAgents();
      if (!mentionQuery) return agents;
      return agents.filter(({ device, agent }) => (
        agent.mention.toLowerCase().includes(mentionQuery)
        || agent.name.toLowerCase().includes(mentionQuery)
        || device.name.toLowerCase().includes(mentionQuery)
      ));
    }

    function applyMentionCompletion(handle) {
      const value = String(input.value || "");
      const cursor = typeof input.selectionStart === "number" ? input.selectionStart : value.length;
      const before = value.slice(0, cursor);
      const after = value.slice(cursor);
      const replaced = before.replace(/(^|\s)@[^\s@]*$/, `$1@${handle} `);
      input.value = replaced + after;
      mentionQuery = null;
      renderMentionPopup();
      input.focus();
      autoGrow();
    }

    function insertMention(handle) {
      const prefix = input.value && !/\s$/.test(input.value) ? " " : "";
      input.value = `${input.value}${prefix}@${handle} `;
      mentionQuery = null;
      moreOpen = false;
      renderMentionPopup();
      renderMorePopover();
      input.focus();
      autoGrow();
    }

    function setNotice(message) {
      lastError = message || "";
      notice.textContent = lastError;
      notice.hidden = !lastError;
      if (lastError) onError?.(lastError);
    }

    function findAgent(agentId) {
      for (const device of state.devices) {
        const agent = device.agents.find((item) => item.id === agentId);
        if (agent) return { device, agent };
      }
      return null;
    }

    function findAgentByAuthor(authorName) {
      const target = String(authorName || "").trim();
      if (!target) return null;
      for (const device of state.devices) {
        for (const agent of device.agents) {
          if (agent.name === target || agent.mention === target || agentLabel(device, agent) === target) {
            return { device, agent };
          }
        }
      }
      return null;
    }

    function enabledAgents() {
      const result = [];
      for (const device of state.devices) {
        if (!device.joined || device.unsupported) continue;
        for (const agent of device.agents) if (agent.enabled) result.push({ device, agent });
      }
      return result;
    }

    function orderedAgents(agents) {
      const mainIndex = agents.findIndex(({ agent }) => agent.id === state.mainId);
      if (mainIndex <= 0) return agents;
      const copy = [...agents];
      const [main] = copy.splice(mainIndex, 1);
      copy.unshift(main);
      return copy;
    }

    function selfDevice() {
      return state.devices.find((device) => device.self) || null;
    }

    async function call(inputPayload) {
      busy = true;
      render();
      try {
        const response = await request(inputPayload);
        if (!response || response.ok === false) {
          setNotice(response?.error || uiText("요청을 처리하지 못했어요."));
          if (response?.devices) apply(response);
          return null;
        }
        setNotice("");
        apply(response);
        if (settingsOpen && ["join", "leave"].includes(inputPayload.action)) toggleSettings(true);
        return response;
      } catch (error) {
        setNotice(error?.message || uiText("요청을 처리하지 못했어요."));
        return null;
      } finally {
        busy = false;
        render();
      }
    }

    function apply(response) {
      if (response.instance && response.instance === lastSnapshot?.instance &&
          response.revision < lastSnapshot.revision) return;
      lastSnapshot = { instance: response.instance, revision: response.revision };
      const prior = state;
      state = normalizeState(response);
      const onlyMessagesChanged = loaded && !outbox.length && !response.unsent?.length &&
        JSON.stringify({ ...prior, messages: null }) === JSON.stringify({ ...state, messages: null });
      loaded = true;
      if (onlyMessagesChanged) {
        renderMessages();
        return;
      }
      for (const entry of response.unsent || []) {
        if (!outbox.some((item) => item.clientId === entry.clientId)) outbox.push({ ...entry, failed: true });
      }
      for (let index = outbox.length - 1; index >= 0; index--) {
        if (state.messages.some((message) => message.clientId === outbox[index].clientId || message.id === outbox[index].clientId)) {
          outbox.splice(index, 1);
        }
      }
      render();
    }

    async function refresh() {
      if (inflight) return inflight;
      inflight = (async () => {
        try {
          const response = await request({ action: "state" });
          if (!response || response.ok === false) {
            setNotice(response?.error || uiText("기기간 대화를 불러오지 못했어요."));
            if (response?.devices) apply(response);
            return;
          }
          if (lastError && !busy) setNotice("");
          apply(response);
        } catch (error) {
          setNotice(error?.message || uiText("기기간 대화를 불러오지 못했어요."));
        } finally {
          inflight = null;
        }
      })();
      return inflight;
    }

    function schedule() {
      clearInterval(timer);
      timer = null;
      if (!open || (typeof document !== "undefined" && document.hidden)) return;
      const interval = unsubscribe ? RECOVERY_POLL_MS : POLL_MS;
      timer = setInterval(() => {
        if (!busy) void refresh();
      }, interval);
    }

    function onVisibility() {
      if (!open) return;
      if (!document.hidden) void refresh();
      schedule();
    }

    function onKeyDown(event) {
      if (event.key !== "Escape" || !open) return;
      if (settingsOpen) {
        event.preventDefault();
        toggleSettings(false);
        return;
      }
      if (moreOpen) {
        event.preventDefault();
        moreOpen = false;
        renderMorePopover();
      }
    }

    async function send(retry = null) {
      const text = retry ? retry.text : input.value.trim();
      if (!text || busy) return;
      const entry = retry || { clientId: newClientId(), text, ts: Date.now() };
      if (!retry) {
        outbox.push(entry);
        input.value = "";
        mentionQuery = null;
        autoGrow();
      }
      entry.failed = false;
      entry.sending = true;
      render();
      const response = await call({ action: "send", text: entry.text, clientId: entry.clientId });
      entry.sending = false;
      if (response) {
        const index = outbox.indexOf(entry);
        if (index >= 0) outbox.splice(index, 1);
      } else {
        entry.failed = true;
      }
      render();
      if (response) scrollToBottom();
    }

    function discardOutbox(entry) {
      const index = outbox.indexOf(entry);
      if (index >= 0) outbox.splice(index, 1);
      if (platform === "mobile") void call({ action: "discard", clientId: entry.clientId });
      if (!input.value.trim()) {
        input.value = entry.text;
        autoGrow();
      }
      render();
    }

    function toggleSettings(force) {
      settingsOpen = typeof force === "boolean" ? force : !settingsOpen;
      if (settingsOpen) moreOpen = false;
      draftConfig = settingsOpen ? {
        mainId: state.mainId,
        agentIds: new Set(enabledAgents().map(({ agent }) => agent.id)),
      } : null;
      render();
    }

    async function saveConfig() {
      if (!draftConfig) return;
      const agentIds = [...draftConfig.agentIds];
      let mainId = draftConfig.mainId;
      if (!agentIds.includes(mainId)) mainId = agentIds[0] || "";
      const response = await call({ action: "configure", mainId, agentIds });
      if (response) toggleSettings(false);
    }

    function isNearBottom() {
      return scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 80;
    }

    function scrollToBottom() {
      scroll.scrollTop = scroll.scrollHeight;
    }

    function render() {
      const joinedDevices = state.devices.filter((device) => device.joined);
      const agents = enabledAgents();
      subtitle.textContent = loaded
        ? uiText`참여 기기 ${joinedDevices.length}대 · AI ${agents.length}명`
        : uiText("불러오는 중…");
      settingsBtn.setAttribute("aria-expanded", String(settingsOpen));
      settingsBtn.classList.toggle("is-active", settingsOpen);
      renderDevices();
      renderJoinBanner();
      renderSettings();
      renderApprovals();
      renderMessages();
      renderComposer(agents);
      renderMentionPopup();
      renderMorePopover(agents);
    }

    function deviceStatus(device) {
      if (device.unsupported) return { label: uiText("업데이트 필요"), tone: "warn" };
      if (!device.joined) return { label: uiText("참여 안 함"), tone: "muted" };
      if (device.online) return { label: uiText("연결됨"), tone: "ok" };
      return { label: uiText("꺼짐"), tone: "off" };
    }

    function renderDevices() {
      const chips = state.devices.map((device, index) => {
        const status = deviceStatus(device);
        const chip = el("span", `device-room-chip is-${status.tone}`);
        chip.setAttribute("role", "listitem");
        const dot = el("span", "device-room-dot");
        dot.setAttribute("aria-hidden", "true");
        const name = el("span", "device-room-chip-name", state.devices.length > 1 ? `${index + 1} · ${device.name}` : device.name);
        const label = el("small", "", status.label);
        chip.title = `${device.name} · ${status.label}${typeof device.unsupported === "string" ? ` · ${device.unsupported}` : ""}`;
        chip.append(dot, name, label);
        return chip;
      });
      deviceStrip.replaceChildren(...chips);
      deviceStrip.hidden = chips.length === 0;
    }

    function renderJoinBanner() {
      const self = selfDevice();
      const show = loaded && !state.joined;
      joinBanner.hidden = !show;
      if (!show) return;
      const text = el("p", "", uiText("이 기기는 아직 기기간 대화에 참여하지 않았어요. 참여하면 대화 기록을 이 기기에도 보관해요."));
      const action = self
        ? button("device-room-btn device-room-btn-primary", uiText("참여하기"), () => void call({ action: "join", deviceId: self.id }), { disabled: busy })
        : button("device-room-btn", uiText("참가자 설정"), () => toggleSettings(true), { disabled: busy });
      joinBanner.replaceChildren(text, action);
    }

    function renderSettings() {
      settingsBackdrop.hidden = !settingsOpen;
      settingsPanel.hidden = !settingsOpen;
      if (!settingsOpen || !draftConfig) {
        settingsPanel.replaceChildren();
        return;
      }
      const nodes = [];
      const head = el("div", "device-room-settings-head");
      head.append(
        el("strong", "", uiText("참가자 설정")),
        button("device-room-icon-btn", "×", () => toggleSettings(false), { title: uiText("닫기") }),
      );
      nodes.push(head);

      const body = el("div", "device-room-settings-body");
      body.append(el("p", "device-room-hint", uiText("메인 AI는 멘션 없이 보낸 메시지를 받아요. 각 AI는 자기 기기의 작업 폴더에서 일해요.")));
      if (state.devices.length === 0) {
        body.append(el("p", "device-room-hint", uiText("연결된 기기가 없어요. 먼저 원격 접속에서 기기를 연결해 주세요.")));
      }
      for (const device of state.devices) {
        const group = el("section", "device-room-device");
        group.setAttribute("aria-label", device.name);
        const legend = el("div", "device-room-device-head");
        const status = deviceStatus(device);
        const nameBox = el("span", "device-room-device-name");
        nameBox.append(el("strong", "", device.name), el("small", `device-room-tag is-${status.tone}`, status.label));
        legend.append(nameBox);
        if (!device.unsupported && (platform === "mobile" || device.self)) {
          legend.append(device.joined
            ? button("device-room-btn device-room-btn-quiet", uiText("나가기"), () => void call({ action: "leave", deviceId: device.id }), { disabled: busy })
            : button("device-room-btn", uiText("참여시키기"), () => void call({ action: "join", deviceId: device.id }), { disabled: busy }));
        }
        group.append(legend);
        if (device.agents.length === 0) {
          group.append(el("p", "device-room-hint", uiText("이 기기에서 쓸 수 있는 AI가 없어요.")));
        }
        for (const agent of device.agents) {
          const usable = device.joined && !device.unsupported && agent.available;
          const row = el("div", `device-room-agent${usable ? "" : " is-disabled"}`);

          const checkLabel = el("label", "device-room-agent-check");
          const avatar = buildAvatarNode(agent.name, agent.providerId || agent.id || agent.name, {
            platform,
            resolveAvatar,
            small: true,
          });
          const check = el("input", "device-room-switch-input");
          check.type = "checkbox";
          check.checked = draftConfig.agentIds.has(agent.id);
          check.disabled = !usable || busy;
          check.addEventListener("change", () => {
            if (check.checked) draftConfig.agentIds.add(agent.id);
            else draftConfig.agentIds.delete(agent.id);
            if (!draftConfig.agentIds.has(draftConfig.mainId)) draftConfig.mainId = [...draftConfig.agentIds][0] || "";
            render();
          });
          const track = el("i", "device-room-switch-track");
          track.setAttribute("aria-hidden", "true");
          const copy = el("span", "device-room-agent-name", agent.name);
          checkLabel.append(avatar, copy);
          if (!agent.available) checkLabel.append(el("small", "device-room-tag is-muted", uiText("사용 불가")));

          const controls = el("div", "device-room-agent-controls");
          const mainSelected = draftConfig.mainId === agent.id;
          const mainLabel = el("label", `device-room-agent-main${mainSelected ? " is-selected" : ""}`);
          const radio = el("input", "device-room-main-input");
          radio.type = "radio";
          radio.name = "device-room-main";
          radio.checked = mainSelected;
          radio.disabled = !usable || !draftConfig.agentIds.has(agent.id) || busy;
          radio.addEventListener("change", () => {
            draftConfig.mainId = agent.id;
            render();
          });
          mainLabel.append(radio, el("span", "", uiText("메인")));

          const switchWrap = el("label", "device-room-switch");
          switchWrap.setAttribute("aria-label", agent.name);
          switchWrap.append(check, track);

          controls.append(mainLabel, switchWrap);
          row.append(checkLabel, controls);
          group.append(row);
        }
        body.append(group);
      }
      if (state.hasWorkspace) {
        const row = el("div", "device-room-workspace");
        const copy = el("div", "device-room-workspace-copy");
        copy.append(el("strong", "", uiText("이 PC의 작업 폴더")));
        const path = el("span", "device-room-workspace-path", state.workspace || uiText("지정 안 함 · 대화만 해요"));
        if (state.workspace) path.title = state.workspace;
        copy.append(path);
        const actions = el("div", "device-room-actions");
        actions.append(button("device-room-btn", uiText("폴더 선택"), () => void call({ action: "workspace" }), { disabled: busy }));
        if (state.workspace) {
          actions.append(button("device-room-btn device-room-btn-quiet", uiText("해제"), () => void call({ action: "clearWorkspace" }), { disabled: busy }));
        }
        row.append(copy, actions);
        body.append(row);
      }
      nodes.push(body);

      const footer = el("div", "device-room-actions device-room-settings-actions");
      footer.append(
        button("device-room-btn device-room-btn-quiet", uiText("취소"), () => toggleSettings(false), { disabled: busy }),
        button("device-room-btn device-room-btn-primary", uiText("저장"), () => void saveConfig(), { disabled: busy || draftConfig.agentIds.size === 0 }),
      );
      nodes.push(footer);
      settingsPanel.replaceChildren(...nodes);
    }

    function renderApprovals() {
      approvalsBox.hidden = state.approvals.length === 0;
      approvalsBox.replaceChildren(...state.approvals.map((approval) => {
        const card = el("article", "device-room-approval");
        const head = el("div", "device-room-approval-head");
        head.append(el("strong", "", approval.summary || uiText("승인 요청")));
        if (approval.deviceName) head.append(el("small", "device-room-tag is-warn", approval.deviceName));
        card.append(head);
        if (approval.detail) {
          const detail = el("details", "device-room-approval-detail");
          detail.append(el("summary", "", uiText("자세히")), el("pre", "", approval.detail));
          card.append(detail);
        }
        const actions = el("div", "device-room-actions");
        actions.append(
          button("device-room-btn device-room-btn-quiet", uiText("거부"), () => void call({ action: "approve", id: approval.id, decision: "deny" }), { disabled: busy }),
          button("device-room-btn device-room-btn-primary", uiText("승인"), () => void call({ action: "approve", id: approval.id, decision: "approve" }), { disabled: busy }),
        );
        card.append(actions);
        return card;
      }));
    }

    function messageNode(message, { pendingEntry = null } = {}) {
      const isMine = Boolean(pendingEntry || message.mine);
      const isStreaming = Boolean(!pendingEntry && message.streaming === true);
      const item = el("li", `device-room-message${isMine ? " is-mine" : " is-agent"}${isStreaming ? " is-streaming" : ""}`);

      const matched = !isMine ? (findAgent(message.agentId) || findAgentByAuthor(message.authorName)) : null;
      const authorDisplay = matched?.agent?.name || message.authorName || "";
      const deviceBadgeName = message.deviceName || matched?.device?.name || "";

      if (!isMine) {
        const avatar = buildAvatarNode(authorDisplay, matched?.agent?.providerId || matched?.agent?.id || message.agentId || authorDisplay, {
          platform,
          resolveAvatar,
        });
        item.append(avatar);
      }

      const body = el("div", "device-room-message-body");
      const meta = el("div", "device-room-message-meta");
      if (!isMine && authorDisplay) {
        meta.append(el("strong", "device-room-author-name", authorDisplay));
      }
      if (!isMine && deviceBadgeName) {
        const badge = el("span", "device-room-device-badge", deviceBadgeName);
        badge.title = deviceBadgeName;
        meta.append(badge);
      }
      const time = formatTime(message.ts);
      if (time) meta.append(el("time", "", time));
      const info = pendingEntry
        ? (pendingEntry.failed ? statusInfo("unsent") : statusInfo("sending"))
        : statusInfo(message.status);
      if (info) meta.append(el("span", `device-room-tag is-${info.tone}`, info.label()));
      if (meta.childElementCount) body.append(meta);

      const textNode = el("div", "device-room-message-text");
      if (isMine) {
        textNode.textContent = String(message.text || "");
      } else {
        renderTextContent(textNode, message, renderMarkdown, matched?.agent);
      }
      body.append(textNode);

      if (message.detail && !pendingEntry) {
        body.append(el("p", `device-room-message-detail is-${info?.tone || "muted"}`, message.detail));
      }
      const actions = el("div", "device-room-actions");
      if (pendingEntry?.failed) {
        actions.append(
          button("device-room-btn device-room-btn-quiet", uiText("지우기"), () => discardOutbox(pendingEntry), { disabled: busy }),
          button("device-room-btn device-room-btn-primary", uiText("다시 보내기"), () => void send(pendingEntry), { disabled: busy }),
        );
      } else if (!pendingEntry && info && message.requestId) {
        if (info.confirm) {
          actions.append(button("device-room-btn device-room-btn-primary", uiText("지금 실행"), () => void call({ action: "confirm", requestId: message.requestId }), { disabled: busy }));
        }
        if (info.cancel) {
          actions.append(button("device-room-btn device-room-btn-quiet", uiText("요청 취소"), () => void call({ action: "cancel", requestId: message.requestId }), { disabled: busy }));
        }
      }
      if (actions.childElementCount) body.append(actions);
      if (info?.confirm) item.classList.add("needs-confirm");
      item.append(body);
      return item;
    }

    function renderMessages() {
      const stick = isNearBottom();
      const last = state.messages.at(-1);
      const key = `${state.messages.length}:${last?.id || ""}:${String(last?.text || "").length}:${last?.streaming ? 1 : 0}:${outbox.length}`;
      // Keep settled Markdown, images, text selection and scroll anchors mounted
      // while another agent streams. Rebuild controls when the roster changes.
      const context = JSON.stringify([state.devices, busy]);
      if (context !== rowContext) rows.clear();
      rowContext = context;
      const next = new Map();
      const nodes = state.messages.map(message => {
        const previous = rows.get(message.id);
        const signature = JSON.stringify(message);
        let node = previous?.node;
        if (!node || previous.signature !== signature) {
          const fresh = messageNode(message);
          if (node) {
            node.className = fresh.className;
            node.replaceChildren(...fresh.children);
          } else node = fresh;
        }
        next.set(message.id, { node, signature });
        return node;
      });
      rows = next;
      for (const entry of outbox) {
        nodes.push(messageNode({ id: entry.clientId, authorName: uiText("나"), text: entry.text, ts: entry.ts, mine: true }, { pendingEntry: entry }));
      }
      if (list.children.length !== nodes.length || nodes.some((node, index) => node !== list.children[index])) {
        list.replaceChildren(...nodes);
      }
      empty.hidden = !loaded || nodes.length > 0;
      if (key !== lastMessageKey && (stick || !lastMessageKey)) scrollToBottom();
      lastMessageKey = key;
    }

    function buildMentionChip({ device, agent }, { canSend, showDeviceBadge, compact = false }) {
      const offline = !device.online;
      const isMain = agent.id === state.mainId;
      const chip = button(
        `device-room-mention${isMain ? " is-main" : ""}${offline ? " is-offline" : ""}${compact ? " is-compact" : ""}`,
        "",
        () => insertMention(agent.mention),
        {
          disabled: !canSend,
          title: `${agentLabel(device, agent)} (@${agent.mention})${offline ? ` · ${uiText("꺼짐")}` : ""}`,
        },
      );
      chip.setAttribute("data-mention", agent.mention);
      chip.setAttribute("aria-label", agentLabel(device, agent));
      const avatar = buildAvatarNode(agent.name, agent.providerId || agent.id || agent.name, {
        platform,
        resolveAvatar,
        small: true,
      });
      chip.append(avatar);
      if (!compact) chip.append(el("span", "device-room-mention-name", agent.name));
      if (showDeviceBadge) {
        const badge = el("small", "device-room-device-badge", String(state.devices.indexOf(device) + 1));
        badge.setAttribute("aria-hidden", "true");
        chip.append(badge);
      }
      return chip;
    }

    function updateComposerPlaceholder(agents) {
      const main = findAgent(state.mainId);
      const narrow = platform === "mobile" || (container.clientWidth > 0 && container.clientWidth < 600);
      input.placeholder = !loaded
        ? uiText("불러오는 중…")
        : !state.joined
          ? uiText("참여한 뒤에 메시지를 보낼 수 있어요.")
          : agents.length === 0
            ? uiText("참가자 설정에서 AI를 추가해 주세요.")
            : main
              ? (narrow
                ? uiText`@로 AI를 불러요. 멘션이 없으면 ${main.agent.name}에게 가요.`
                : uiText`@로 AI를 불러요. 멘션이 없으면 ${agentLabel(main.device, main.agent)}에게 가요.`)
              : uiText("@로 AI를 불러요.");
    }

    function applyInlineChips(visible, overflow, { canSend, showDeviceBadge, compactNonMain = false }) {
      overflowAgents = overflow;
      mentionRow.replaceChildren(...visible.map((entry) => buildMentionChip(entry, {
        canSend,
        showDeviceBadge,
        compact: compactNonMain && entry.agent.id !== state.mainId,
      })));
      mentionRow.hidden = visible.length === 0;
      if (overflow.length > 0) {
        moreBtn.hidden = false;
        moreBtn.disabled = !canSend;
        moreBtn.textContent = `+${overflow.length}`;
        moreBtn.setAttribute("aria-expanded", String(moreOpen));
      } else {
        moreBtn.hidden = true;
        moreOpen = false;
      }
    }

    function fitsPills() {
      const available = pillsWrap.clientWidth;
      if (!available) return true;
      const moreWidth = moreBtn.hidden ? 0 : (moreBtn.offsetWidth || 34) + 5;
      return mentionRow.scrollWidth <= Math.max(0, available - moreWidth);
    }

    function layoutMentionChips(agents = enabledAgents()) {
      const canSend = loaded && state.joined && agents.length > 0;
      const ordered = orderedAgents(agents);
      const deviceCount = new Set(ordered.map(({ device }) => device.id)).size;
      const showDeviceBadge = deviceCount > 1;
      const available = pillsWrap.clientWidth || 0;

      if (ordered.length === 0) {
        applyInlineChips([], [], { canSend, showDeviceBadge });
        return;
      }

      // Headless unit test fallback when layout metrics are unavailable.
      if (!available) {
        const maxInline = platform === "mobile" ? MAX_INLINE_CHIPS_MOBILE : MAX_INLINE_CHIPS_DESKTOP;
        const visible = ordered.slice(0, maxInline);
        const overflow = ordered.slice(maxInline);
        applyInlineChips(visible, overflow, {
          canSend,
          showDeviceBadge,
          compactNonMain: visible.length >= maxInline,
        });
        return;
      }

      // Step 1: full chips with name and device badge.
      applyInlineChips(ordered, [], { canSend, showDeviceBadge });
      if (fitsPills()) return;

      // Step 2: keep main label, collapse non-main chips to avatars.
      applyInlineChips(ordered, [], { canSend, showDeviceBadge, compactNonMain: true });
      if (fitsPills()) return;

      // Keep the main name and device IDs legible. Find the largest prefix
      // that fits alongside +N, without measuring every possible roster.
      const show = count => applyInlineChips(ordered.slice(0, count), ordered.slice(count),
        { canSend, showDeviceBadge, compactNonMain: true });
      let low = 0, high = ordered.length - 1;
      while (low < high) {
        const count = Math.ceil((low + high) / 2);
        show(count);
        if (fitsPills()) low = count;
        else high = count - 1;
      }
      show(low);
    }

    function renderComposer(agents) {
      const canSend = loaded && state.joined && agents.length > 0;
      input.disabled = !canSend;
      sendBtn.disabled = !canSend || busy;
      updateComposerPlaceholder(agents);
      layoutMentionChips(agents);
    }

    function renderMorePopover(agents = enabledAgents()) {
      const overflow = overflowAgents.length > 0 || pillsWrap.clientWidth > 0
        ? overflowAgents
        : orderedAgents(agents).slice(platform === "mobile" ? MAX_INLINE_CHIPS_MOBILE : MAX_INLINE_CHIPS_DESKTOP);
      if (!moreOpen || overflow.length === 0) {
        morePopover.hidden = true;
        morePopover.replaceChildren();
        moreBtn.setAttribute("aria-expanded", "false");
        return;
      }
      const listEl = el("div", "device-room-more-list");
      for (const { device, agent } of overflow) {
        const offline = !device.online;
        const row = button(`device-room-more-row${offline ? " is-offline" : ""}`, "", () => insertMention(agent.mention), {
          title: `${agentLabel(device, agent)} (@${agent.mention})`,
        });
        row.append(
          buildAvatarNode(agent.name, agent.providerId || agent.id || agent.name, { platform, resolveAvatar, small: true }),
          (() => {
            const copy = el("span", "device-room-more-copy");
            copy.append(
              el("strong", "", agent.name),
              el("small", "", `${device.name}${offline ? ` · ${uiText("꺼짐")}` : ""}`),
            );
            return copy;
          })(),
        );
        listEl.append(row);
      }
      morePopover.replaceChildren(listEl);
      morePopover.hidden = false;
      moreBtn.setAttribute("aria-expanded", "true");
    }

    function renderMentionPopup() {
      const matches = filteredMentionAgents();
      if (mentionQuery === null || matches.length === 0) {
        mentionPopup.hidden = true;
        mentionPopup.replaceChildren();
        return;
      }
      if (mentionIndex >= matches.length) mentionIndex = 0;
      const items = matches.map(({ device, agent }, index) => {
        const item = button(
          `device-room-mention-option${index === mentionIndex ? " is-active" : ""}${!device.online ? " is-offline" : ""}`,
          "",
          () => applyMentionCompletion(agent.mention),
          { title: `${agentLabel(device, agent)} (@${agent.mention})` },
        );
        item.setAttribute("role", "option");
        item.setAttribute("aria-selected", String(index === mentionIndex));
        item.append(
          buildAvatarNode(agent.name, agent.providerId || agent.id || agent.name, { platform, resolveAvatar, small: true }),
          el("strong", "", agent.name),
          el("small", "device-room-device-badge", device.name),
        );
        return item;
      });
      mentionPopup.replaceChildren(...items);
      mentionPopup.hidden = false;
    }

    function openView() {
      if (open) return refresh();
      open = true;
      container.hidden = false;
      if (typeof document !== "undefined") {
        document.addEventListener("visibilitychange", onVisibility);
        document.addEventListener("keydown", onKeyDown);
      }
      if (typeof root.ResizeObserver === "function" && !resizeObserver) {
        resizeObserver = new root.ResizeObserver(() => {
          if (!open) return;
          const agents = enabledAgents();
          updateComposerPlaceholder(agents);
          layoutMentionChips(agents);
          if (moreOpen) renderMorePopover(agents);
        });
        resizeObserver.observe(pillsWrap);
        resizeObserver.observe(container);
      }
      if (typeof subscribe === "function" && !unsubscribe) {
        try {
          const stop = subscribe((nextState) => {
            if (!open || !nextState) return;
            if (nextState.ok === false) {
              setNotice(nextState.error || uiText("기기간 대화를 불러오지 못했어요."));
              if (nextState.devices) apply(nextState);
              return;
            }
            if (lastError && !busy) setNotice("");
            apply(nextState);
          });
          if (typeof stop === "function") unsubscribe = stop;
        } catch {
          unsubscribe = null;
        }
      }
      render();
      schedule();
      const pending = refresh();
      if (platform !== "mobile") setTimeout(() => input.focus(), 0);
      return pending;
    }

    function closeView() {
      open = false;
      clearInterval(timer);
      timer = null;
      if (typeof unsubscribe === "function") {
        try { unsubscribe(); } catch {}
        unsubscribe = null;
      }
      if (resizeObserver) {
        try { resizeObserver.disconnect(); } catch {}
        resizeObserver = null;
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
        document.removeEventListener("keydown", onKeyDown);
      }
      settingsOpen = false;
      moreOpen = false;
      mentionQuery = null;
      draftConfig = null;
    }

    render();
    return {
      open: openView,
      close: closeView,
      refresh,
      get isOpen() { return open; },
      get state() { return state; },
    };
  }

  return { mount, normalizeState, statusInfo, POLL_MS, RECOVERY_POLL_MS };
});
