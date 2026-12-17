// Shared screen for the cross-device room. The desktop chat window and the
// Android app both mount it and pass their own `request` function, so the
// screen never talks to the network or IPC directly.
(function attachDeviceRoomView(root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.codepetDeviceRoom = api;
})(globalThis, (root) => {
  const uiText = (...args) => (typeof root.uiText === "function" ? root.uiText(...args) : fallbackText(...args));
  const POLL_MS = 3000;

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

  function mount({ root: container, request, onBack = null, onError = null, platform = "desktop" } = {}) {
    if (!container || typeof request !== "function") throw new Error("device room view needs a container and request function");
    let state = normalizeState(null);
    let loaded = false;
    let open = false;
    let timer = null;
    let inflight = null;
    let busy = false;
    let settingsOpen = false;
    let draftConfig = null;
    let lastError = "";
    let lastMessageKey = "";
    const outbox = [];

    container.classList.add("device-room", `device-room-${platform}`);
    container.replaceChildren();

    const header = el("header", "device-room-head");
    if (onBack) {
      const back = button("device-room-icon-btn device-room-back", "", () => onBack(), { title: uiText("뒤로") });
      back.setAttribute("aria-label", uiText("뒤로"));
      back.innerHTML = '<svg class="ui-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="m9.5 3.5-4 4.5 4 4.5"/></svg>';
      header.append(back);
    }
    const titleBox = el("div", "device-room-title");
    const title = el("strong", "", uiText("기기간 대화"));
    const subtitle = el("small", "device-room-subtitle");
    titleBox.append(title, subtitle);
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

    const settingsPanel = el("section", "device-room-settings");
    settingsPanel.setAttribute("aria-label", uiText("참가자 설정"));
    settingsPanel.hidden = true;

    const approvalsBox = el("section", "device-room-approvals");
    approvalsBox.setAttribute("aria-label", uiText("승인 요청"));
    approvalsBox.hidden = true;

    const scroll = el("div", "device-room-scroll");
    const list = el("ol", "device-room-messages");
    list.setAttribute("aria-label", uiText("기기간 대화 메시지"));
    const empty = el("p", "device-room-empty", uiText("아직 대화가 없어요. 참여한 기기의 AI를 @로 불러 보세요."));
    scroll.append(empty, list);

    const composer = el("form", "device-room-composer");
    const mentionRow = el("div", "device-room-mentions");
    mentionRow.setAttribute("aria-label", uiText("AI 호출"));
    const inputRow = el("div", "device-room-input-row");
    const input = el("textarea", "device-room-input");
    input.rows = 1;
    input.maxLength = 16000;
    input.setAttribute("aria-label", uiText("메시지 입력"));
    const sendBtn = el("button", "device-room-send", uiText("보내기"));
    sendBtn.type = "submit";
    inputRow.append(input, sendBtn);
    composer.append(mentionRow, inputRow);

    container.append(header, deviceStrip, notice, joinBanner, settingsPanel, approvalsBox, scroll, composer);

    composer.addEventListener("submit", (event) => {
      event.preventDefault();
      void send();
    });
    input.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing || platform === "mobile") return;
      event.preventDefault();
      void send();
    });
    input.addEventListener("input", autoGrow);

    function autoGrow() {
      input.style.height = "auto";
      input.style.height = `${Math.min(input.scrollHeight, 160)}px`;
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

    function enabledAgents() {
      const result = [];
      for (const device of state.devices) {
        if (!device.joined || device.unsupported) continue;
        for (const agent of device.agents) if (agent.enabled) result.push({ device, agent });
      }
      return result;
    }

    function selfDevice() {
      return state.devices.find((device) => device.self) || null;
    }

    async function call(input) {
      busy = true;
      render();
      try {
        const response = await request(input);
        if (!response || response.ok === false) {
          setNotice(response?.error || uiText("요청을 처리하지 못했어요."));
          if (response?.devices) apply(response);
          return null;
        }
        setNotice("");
        apply(response);
        if (settingsOpen && ["join", "leave"].includes(input.action)) toggleSettings(true);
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
      state = normalizeState(response);
      loaded = true;
      for (const entry of response.unsent || []) {
        if (!outbox.some(item => item.clientId === entry.clientId)) outbox.push({ ...entry, failed: true });
      }
      for (let index = outbox.length - 1; index >= 0; index--) {
        if (state.messages.some((message) => message.clientId === outbox[index].clientId || message.id === outbox[index].clientId)) outbox.splice(index, 1);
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
      timer = setInterval(() => {
        if (!busy) void refresh();
      }, POLL_MS);
    }

    function onVisibility() {
      if (!open) return;
      if (!document.hidden) void refresh();
      schedule();
    }

    async function send(retry = null) {
      const text = retry ? retry.text : input.value.trim();
      if (!text || busy) return;
      const entry = retry || { clientId: newClientId(), text, ts: Date.now() };
      if (!retry) {
        outbox.push(entry);
        input.value = "";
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
    }

    function deviceStatus(device) {
      if (device.unsupported) return { label: uiText("업데이트 필요"), tone: "warn" };
      if (!device.joined) return { label: uiText("참여 안 함"), tone: "muted" };
      if (device.online) return { label: uiText("연결됨"), tone: "ok" };
      return { label: uiText("꺼짐"), tone: "off" };
    }

    function renderDevices() {
      const chips = state.devices.map((device) => {
        const status = deviceStatus(device);
        const chip = el("span", `device-room-chip is-${status.tone}`);
        chip.setAttribute("role", "listitem");
        const dot = el("span", "device-room-dot");
        dot.setAttribute("aria-hidden", "true");
        const name = el("span", "device-room-chip-name", device.name);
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
      settingsPanel.hidden = !settingsOpen;
      if (!settingsOpen || !draftConfig) {
        settingsPanel.replaceChildren();
        return;
      }
      const nodes = [];
      const intro = el("p", "device-room-hint", uiText("메인 AI는 멘션 없이 보낸 메시지를 받아요. 각 AI는 자기 기기의 작업 폴더에서 일해요."));
      nodes.push(intro);
      if (state.devices.length === 0) nodes.push(el("p", "device-room-hint", uiText("연결된 기기가 없어요. 먼저 원격 접속에서 기기를 연결해 주세요.")));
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
        if (device.agents.length === 0) group.append(el("p", "device-room-hint", uiText("이 기기에서 쓸 수 있는 AI가 없어요.")));
        for (const agent of device.agents) {
          const usable = device.joined && !device.unsupported && agent.available;
          const row = el("div", `device-room-agent${usable ? "" : " is-disabled"}`);
          const checkLabel = el("label", "device-room-agent-check");
          const check = el("input");
          check.type = "checkbox";
          check.checked = draftConfig.agentIds.has(agent.id);
          check.disabled = !usable || busy;
          check.addEventListener("change", () => {
            if (check.checked) draftConfig.agentIds.add(agent.id);
            else draftConfig.agentIds.delete(agent.id);
            if (!draftConfig.agentIds.has(draftConfig.mainId)) draftConfig.mainId = [...draftConfig.agentIds][0] || "";
            render();
          });
          checkLabel.append(check, el("span", "", agent.name));
          if (!agent.available) checkLabel.append(el("small", "device-room-tag is-muted", uiText("사용 불가")));
          const mainLabel = el("label", "device-room-agent-main");
          const radio = el("input");
          radio.type = "radio";
          radio.name = "device-room-main";
          radio.checked = draftConfig.mainId === agent.id;
          radio.disabled = !usable || !draftConfig.agentIds.has(agent.id) || busy;
          radio.addEventListener("change", () => {
            draftConfig.mainId = agent.id;
            render();
          });
          mainLabel.append(radio, el("span", "", uiText("메인")));
          row.append(checkLabel, mainLabel);
          group.append(row);
        }
        nodes.push(group);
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
        if (state.workspace) actions.append(button("device-room-btn device-room-btn-quiet", uiText("해제"), () => void call({ action: "clearWorkspace" }), { disabled: busy }));
        row.append(copy, actions);
        nodes.push(row);
      }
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
      const item = el("li", "device-room-message");
      const meta = el("div", "device-room-message-meta");
      meta.append(el("strong", "", message.authorName || ""));
      const time = formatTime(message.ts);
      if (time) meta.append(el("time", "", time));
      const info = pendingEntry
        ? (pendingEntry.failed ? statusInfo("unsent") : statusInfo("sending"))
        : statusInfo(message.status);
      if (info) meta.append(el("span", `device-room-tag is-${info.tone}`, info.label()));
      item.append(meta, el("div", "device-room-message-text", message.text || ""));
      if (message.detail && !pendingEntry) item.append(el("p", `device-room-message-detail is-${info?.tone || "muted"}`, message.detail));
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
      if (actions.childElementCount) item.append(actions);
      if (info?.confirm) item.classList.add("needs-confirm");
      if (pendingEntry || message.mine) item.classList.add("is-mine");
      return item;
    }

    function renderMessages() {
      const stick = isNearBottom();
      const key = `${state.messages.length}:${state.messages.at(-1)?.id || ""}:${outbox.length}`;
      const nodes = state.messages.map((message) => messageNode(message));
      for (const entry of outbox) {
        nodes.push(messageNode({ id: entry.clientId, authorName: uiText("나"), text: entry.text, ts: entry.ts }, { pendingEntry: entry }));
      }
      list.replaceChildren(...nodes);
      empty.hidden = !loaded || nodes.length > 0;
      if (key !== lastMessageKey && (stick || !lastMessageKey)) scrollToBottom();
      lastMessageKey = key;
    }

    function renderComposer(agents) {
      const main = findAgent(state.mainId);
      const canSend = loaded && state.joined && agents.length > 0;
      input.disabled = !canSend;
      sendBtn.disabled = !canSend || busy;
      input.placeholder = !loaded
        ? uiText("불러오는 중…")
        : !state.joined
          ? uiText("참여한 뒤에 메시지를 보낼 수 있어요.")
          : agents.length === 0
            ? uiText("참가자 설정에서 AI를 추가해 주세요.")
            : main
              ? uiText`@로 AI를 불러요. 멘션이 없으면 ${agentLabel(main.device, main.agent)}에게 가요.`
              : uiText("@로 AI를 불러요.");
      mentionRow.replaceChildren(...agents.map(({ device, agent }) => {
        const offline = !device.online;
        const chip = button(`device-room-mention${agent.id === state.mainId ? " is-main" : ""}${offline ? " is-offline" : ""}`, `@${agent.mention}`, () => {
          const prefix = input.value && !/\s$/.test(input.value) ? " " : "";
          input.value = `${input.value}${prefix}@${agent.mention} `;
          input.focus();
          autoGrow();
        }, { disabled: !canSend, title: `${agentLabel(device, agent)}${offline ? ` · ${uiText("꺼짐")}` : ""}` });
        if (!agent.mention.includes(device.name)) chip.append(el("small", "", device.name));
        return chip;
      }));
      mentionRow.hidden = agents.length === 0;
    }

    function openView() {
      if (open) return refresh();
      open = true;
      container.hidden = false;
      if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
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
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
      // Drop unsaved participant edits without re-rendering a screen that is going away.
      settingsOpen = false;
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

  return { mount, normalizeState, statusInfo, POLL_MS };
});
