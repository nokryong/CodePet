(function attachRemoteUi(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.codepetRemoteUi = api;
})(globalThis, () => {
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

  function createRemoteUi(ctx) {
    const { uiText, androidBridge, store, dom, constants, libs } = ctx;
    const { BUNDLED_AVATARS, EMOTE_FOLDER_BY_AGENT, INLINE_EMOTE_TAG, BUNDLED_EMOTES } = constants;
    const { normalizeBaseUrl, emoticonAssetPath } = libs;
    const expandedLiveStepKeys = new Set();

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

    function agentDisplayName(agent, room = null) {
      const participant = room?.agents?.find(entry => entry.id === agent);
      if (typeof participant?.name === "string" && participant.name.trim()) return participant.name;
      agent = participant?.providerId || agent;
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

    function hydrateAuthImage(img, relativeUrl, { auth = true, fallbackText = "", fallbackTarget = null } = {}) {
      if (!relativeUrl) return;
      img.dataset.assetUrl = relativeUrl;
      ctx.state.client.fetchBlobUrl(relativeUrl, { auth }).then((blobUrl) => {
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

    function openLightbox(src, title = "") {
      if (!src) return;
      dom.lightboxTitle.textContent = title || "";
      dom.lightboxImg.src = src;
      dom.lightboxModal.hidden = false;
    }

    function closeLightbox() {
      dom.lightboxModal.hidden = true;
      dom.lightboxImg.removeAttribute("src");
    }

    function isNearBottom() {
      return dom.chatScrollEl.scrollHeight - dom.chatScrollEl.scrollTop - dom.chatScrollEl.clientHeight < 84;
    }

    function scrollToBottom() {
      dom.chatScrollEl.scrollTop = dom.chatScrollEl.scrollHeight;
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

    async function handleApprovalDecision(approvalId, decision) {
      const epoch = ctx.state.connectEpoch;
      if (ctx.state.busyApprovals.has(approvalId)) return;
      ctx.state.busyApprovals.add(approvalId);
      ctx.chatRender.render(store.getState());
      try {
        await ctx.state.client.respondApproval(approvalId, decision);
        if (epoch === ctx.state.connectEpoch) store.removeApproval(approvalId);
      } catch (error) {
        if (epoch !== ctx.state.connectEpoch) return;
        ctx.showComposerError(error?.message || uiText("승인 응답을 보내지 못했어요."));
      } finally {
        ctx.state.busyApprovals.delete(approvalId);
        ctx.chatRender.render(store.getState());
      }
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
        if (!["command", "tool", "permissions", "retry"].includes(approval.retryScope)) {
          const warning = document.createElement("p");
          warning.className = "approval-summary";
          warning.textContent = uiText("이전 버전의 호스트에서는 이 턴 전체가 제한 없이 다시 실행될 수 있습니다.");
          card.append(warning);
        }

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
        const pending = ctx.state.busyApprovals.has(approval.approvalId);

        const denyBtn = document.createElement("button");
        denyBtn.type = "button";
        denyBtn.className = "btn btn-danger";
        denyBtn.textContent = uiText("거부");
        denyBtn.disabled = pending;
        denyBtn.addEventListener("click", () => void handleApprovalDecision(approval.approvalId, "deny"));

        const approveBtn = document.createElement("button");
        approveBtn.type = "button";
        approveBtn.className = "btn btn-primary";
        approveBtn.textContent = approval.retryScope === "permissions" ? uiText("이번 턴에만 허용")
          : approval.retryScope === "retry" ? uiText("같은 권한으로 재시도")
          : approval.retryScope === "command" ? uiText("이 명령만 승인")
          : approval.retryScope === "tool" ? uiText("이 작업만 승인") : uiText("승인");
        approveBtn.disabled = pending;
        approveBtn.addEventListener("click", () => void handleApprovalDecision(approval.approvalId, "approve"));

        actions.append(denyBtn, approveBtn);
        card.append(actions);
        return card;
      });
      host.replaceChildren(...cards);
    }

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

    return {
      createMonitorIcon,
      createFolderIcon,
      defaultDeviceName,
      defaultBaseUrl,
      formatTime,
      connectionText,
      permissionText,
      agentDisplayName,
      agentKeyFor,
      hydrateAuthImage,
      createAvatarElement,
      openLightbox,
      closeLightbox,
      isNearBottom,
      scrollToBottom,
      copyToClipboard,
      actionButton,
      participantField,
      handleApprovalDecision,
      renderApprovals,
      remoteStepVerb,
      normalizeRemoteStep,
      createStepSvg,
      buildRemoteStepRow,
      buildStepsDetails,
      extractFallbackEmoticons,
      resolveBundledEmoteSrc,
      appendChatEmoticons,
    };
  }

  return { createRemoteUi };
});
