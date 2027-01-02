(function attachRemoteChatRender(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.codepetRemoteChatRender = api;
})(globalThis, () => {
  function createRemoteChatRender(ctx) {
    const { uiText, store, dom, ui, libs } = ctx;
    const { renderMarkdownInto } = libs;
    const pendingSends = new Set();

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
          ui.createAvatarElement(item.providerId, item.mention.slice(1), { extraSmall: true, avatarUrl: item.avatarUrl }),
          document.createTextNode(item.mention)
        );
        return btn;
      });
      dom.mentionChipsEl.replaceChildren(...buttons);
    }

    function renderTurnQueueBar(state) {
      if (!dom.turnQueueBar || !state.activeRoomId) return;
      const turnState = state.turnStateByRoom[state.activeRoomId];
      const queue = [
        ...(Array.isArray(turnState?.queue) ? turnState.queue : []),
        ...(Array.isArray(turnState?.deferred) ? turnState.deferred : []),
      ];
      const queuedUsers = Array.isArray(turnState?.queuedUserMessages)
        ? turnState.queuedUserMessages
        : (Array.isArray(turnState?.queued) ? turnState.queued : []);

      if (!queue.length && !queuedUsers.length) {
        dom.turnQueueBar.hidden = true;
        dom.turnQueueBar.replaceChildren();
        return;
      }
      dom.turnQueueBar.hidden = false;
      const chipsWrap = document.createElement("div");
      chipsWrap.className = "turn-queue-chips";
      const prefix = document.createElement("span");
      prefix.textContent = uiText("대기 중");
      chipsWrap.append(prefix);

      for (const item of queue) {
        const chip = document.createElement("span");
        chip.className = "turn-queue-chip";
        const label = document.createElement("span");
        label.textContent = ui.agentDisplayName(item.agentId, state.rooms.find(room => room.id === state.activeRoomId));
        chip.append(label);
        if (item.turnId) {
          const cancelBtn = document.createElement("button");
          cancelBtn.type = "button";
          cancelBtn.textContent = "×";
          cancelBtn.setAttribute("aria-label", uiText("대기 취소"));
          cancelBtn.addEventListener("click", async () => {
            try {
              await ctx.state.client.cancelTurn(state.activeRoomId, item.turnId);
              const refreshed = await ctx.state.client.getTurns(state.activeRoomId);
              if (refreshed?.turns) store.setRoomTurnState(state.activeRoomId, refreshed.turns);
            } catch (error) {
              ctx.showComposerError(error?.message || uiText("대기 취소하지 못했어요."));
            }
          });
          chip.append(cancelBtn);
        }
        chipsWrap.append(chip);
      }

      const epoch = ctx.state.connectEpoch;
      const sessionId = state.activeRoomId;
      for (const message of queuedUsers) {
        if (!ctx.state.supportsRoomActions || !message.messageId || !message.steerableAgentIds?.length) continue;
        const { messageId } = message;
        const key = JSON.stringify([epoch, sessionId, messageId]);
        const chip = document.createElement("span");
        chip.className = "turn-queue-chip";
        const original = state.messagesByRoom[sessionId]?.find(m => m.id === messageId);
        const label = original?.text?.slice(0, 36) || message.agentIds.map(id => ui.agentDisplayName(id, state.rooms.find(room => room.id === state.activeRoomId))).join(", ");
        const button = ui.actionButton(uiText("바로 보내기"), message.sendingNow || pendingSends.has(key), async () => {
          if (epoch !== ctx.state.connectEpoch || sessionId !== store.getState().activeRoomId || pendingSends.has(key)) return;
          pendingSends.add(key);
          button.disabled = true;
          try {
            await ctx.state.client.invoke("turnSendNow", { sessionId, messageId });
            if (epoch !== ctx.state.connectEpoch) return;
            const refreshed = await ctx.state.client.getTurns(sessionId);
            if (epoch === ctx.state.connectEpoch && refreshed?.turns) store.setRoomTurnState(sessionId, refreshed.turns);
          } catch (error) {
            if (epoch === ctx.state.connectEpoch && sessionId === store.getState().activeRoomId) {
              ctx.showComposerError(error?.message === "remote_action_failed" ? uiText("바로 보내지 못했어요.") : error.message);
            }
          } finally {
            pendingSends.delete(key);
            if (epoch === ctx.state.connectEpoch) renderTurnQueueBar(store.getState());
          }
        }, true);
        chip.append(label, button);
        chipsWrap.append(chip);
      }
      dom.turnQueueBar.replaceChildren(chipsWrap);
    }

    function renderSelectedSkills(state) {
      if (!dom.selectedSkillsStrip || !dom.openSkillsBtn || !state.activeRoomId) return;
      const roomSkills = state.skillsByRoom[state.activeRoomId] || [];
      dom.openSkillsBtn.hidden = roomSkills.length === 0;
      const selectedIds = state.selectedSkillIdsByRoom[state.activeRoomId] || [];
      const selected = selectedIds
        .map((id) => roomSkills.find((s) => s.id === id))
        .filter(Boolean);
      if (!selected.length) {
        dom.selectedSkillsStrip.hidden = true;
        dom.selectedSkillsStrip.replaceChildren();
        return;
      }
      dom.selectedSkillsStrip.hidden = false;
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
      dom.selectedSkillsStrip.replaceChildren(...chips);
    }

    function renderSkillsSheet(state) {
      if (!dom.sheetSkills || dom.sheetSkills.hidden || !state.activeRoomId) return;
      const roomSkills = state.skillsByRoom[state.activeRoomId] || [];
      const selectedIds = new Set(state.selectedSkillIdsByRoom[state.activeRoomId] || []);
      dom.skillsEmpty.hidden = roomSkills.length > 0;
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
      dom.skillsList.replaceChildren(...rows);
    }

    function openSkillsSheet() {
      if (!dom.sheetSkills) return;
      dom.sheetSkills.hidden = false;
      renderSkillsSheet(store.getState());
    }

    function buildMessageRow(msg, state, activeRoom, copyLabel) {
      const li = document.createElement("li");
      const roleClass = msg.author === "user" ? "is-user" : msg.author === "system" ? "is-system" : "is-agent";
      li.className = `msg-row ${roleClass}${msg.status === "streaming" ? " is-streaming" : ""}${msg.status === "error" ? " is-error" : ""}`;
      li.dataset.messageId = msg.id;

      const providerKey = ui.agentKeyFor(msg.author, activeRoom);
      const authorLabel = msg.author === "user" ? uiText("나") : (msg.authorName || ui.agentDisplayName(msg.author, activeRoom));

      const participant = activeRoom?.agents?.find((a) => a.id === msg.author);
      if (roleClass === "is-agent") {
        const agentMeta = participant || activeRoom?.agents?.find((a) => a.providerId === providerKey);
        li.append(ui.createAvatarElement(providerKey, authorLabel, { avatarUrl: agentMeta?.avatarUrl }));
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
        time.textContent = ui.formatTime(msg.ts);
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
        const fallback = ui.extractFallbackEmoticons(displayText, providerKey);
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
            : ui.agentDisplayName(msg.replyTo.author, activeRoom);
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
            ui.hydrateAuthImage(img, item.url, { auth: true });
            thumbBtn.addEventListener("click", () => {
              if (img.src) ui.openLightbox(img.src, item.name || "");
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

      ui.appendChatEmoticons(col, emoticonParts, providerKey, participant);

      if (Array.isArray(msg.steps) && msg.steps.length > 0) {
        col.append(ui.buildStepsDetails(msg.steps, { className: "msg-steps" }));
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
          dom.composerInput.focus();
        });

        actions.append(replyBtn);
        if (ctx.state.supportsRoomActions && msg.id) {
          const forkBtn = document.createElement("button");
          forkBtn.type = "button";
          forkBtn.className = "msg-action-btn";
          forkBtn.textContent = uiText("여기까지 분기");
          forkBtn.addEventListener("click", () => void ctx.rooms.forkRoomAt(state.activeRoomId, msg.id, forkBtn));
          actions.append(forkBtn);
        }
        if (String(msg.text || "").trim()) {
          const copyBtn = document.createElement("button");
          copyBtn.type = "button";
          copyBtn.className = "msg-action-btn";
          copyBtn.textContent = copyLabel;
          copyBtn.addEventListener("click", () => void ui.copyToClipboard(msg.text, copyBtn));
          actions.append(copyBtn);
        }
        col.append(actions);
      }

      li.append(col);
      return li;
    }

    function render(state) {
      const connClass = `conn-dot is-${state.connection}`;
      dom.roomsConnDot.className = connClass;
      dom.chatConnDot.className = connClass;
      dom.roomsPcName.textContent = state.pcName || uiText("CodePet PC");
      dom.roomsConnLabel.textContent = ui.connectionText(state.connection);
      ctx.notifyConnectionState(state.connection);

      // Rooms view
      ctx.rooms.renderPcSwitcher(state);
      ctx.rooms.renderUsageMiniBar(state);
      ctx.rooms.renderSettingsPcList(state);
      ctx.rooms.renderProjectFilters(state);
      ui.renderApprovals(dom.globalApprovalsEl, state.approvals);

      const isOffline = state.connection === "offline";
      const isUnauthorized = state.connection === "unauthorized";
      dom.newRoomBtn.disabled = state.connection !== "connected";
      if (dom.openSearchBtn) dom.openSearchBtn.disabled = state.connection !== "connected";
      dom.openMemoriesBtn.disabled = state.connection !== "connected";
      const showStatusCard = isOffline || isUnauthorized;
      dom.pcOfflineCard.hidden = !showStatusCard;
      if (isUnauthorized) {
        dom.pcOfflineTitle.textContent = uiText("이 PC의 연결이 만료되었어요");
        dom.pcOfflineText.textContent = uiText("PC에서 연결이 해제되었거나 만료되었어요. QR 코드로 다시 연결해 주세요.");
        dom.pcRetryBtn.hidden = true;
        dom.pcRepairBtn.hidden = false;
      } else if (isOffline) {
        dom.pcOfflineTitle.textContent = uiText("이 PC에 연결할 수 없어요");
        dom.pcOfflineText.textContent = uiText("PC가 꺼져 있거나 CodePet이 실행 중이 아니에요. PC를 켜면 자동으로 연결돼요.");
        dom.pcRetryBtn.hidden = false;
        dom.pcRepairBtn.hidden = true;
      }

      const visibleRooms = ctx.rooms.filteredRooms(state);
      dom.roomsEmptyEl.hidden = showStatusCard || state.connection === "connecting" || visibleRooms.length > 0;
      ctx.rooms.renderRoomsList(state, visibleRooms);

      // Chat view
      if (!state.activeRoomId) return;
      const activeRoom = state.rooms.find((entry) => entry.id === state.activeRoomId) || null;
      dom.chatRoomTitle.textContent = activeRoom?.title || uiText("대화방");
      const subParts = [];
      if (activeRoom?.projectName) subParts.push(activeRoom.projectName);
      if (activeRoom?.permissionMode) subParts.push(ui.permissionText(activeRoom.permissionMode));
      if (!subParts.length) subParts.push(ui.connectionText(state.connection));
      dom.chatRoomSubtitle.textContent = subParts.join(" · ");

      renderMentionChips(activeRoom);
      ctx.roomSettings.renderRoomSettingsSheet(activeRoom);
      renderTurnQueueBar(state);
      renderSelectedSkills(state);
      renderSkillsSheet(state);

      // Reply bar
      const replyTarget = state.replyToByRoom[state.activeRoomId] || null;
      if (replyTarget) {
        dom.replyBar.hidden = false;
        dom.replyBarAuthor.textContent = uiText`${replyTarget.authorName || ui.agentDisplayName(replyTarget.author, activeRoom)}에게 답장`;
        dom.replyBarExcerpt.textContent = replyTarget.excerpt || "";
      } else {
        dom.replyBar.hidden = true;
      }

      // Pending attachment previews
      const pendingAtts = state.pendingAttachmentsByRoom[state.activeRoomId] || [];
      if (pendingAtts.length > 0) {
        dom.attachmentStrip.hidden = false;
        const chips = pendingAtts.map((att) => {
          const chip = document.createElement("div");
          chip.className = "att-chip";
          const img = document.createElement("img");
          img.alt = att.name || "";
          if (att.previewUrl) {
            img.src = att.previewUrl;
          } else if (att.url) {
            ui.hydrateAuthImage(img, att.url, { auth: true });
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
        dom.attachmentStrip.replaceChildren(...chips);
      } else {
        dom.attachmentStrip.hidden = true;
        dom.attachmentStrip.replaceChildren();
      }

      const activeTurns = state.turnsByRoom[state.activeRoomId] || {};
      const activeTurnLabels = state.turnLabelsByRoom[state.activeRoomId] || {};
      const turnEntries = Object.entries(activeTurns);
      const isRoomBusy = Boolean(activeRoom?.busy || turnEntries.length > 0);
      dom.chatCancelBtn.hidden = !isRoomBusy;

      const roomApprovals = state.approvals.filter((entry) => entry.sessionId === state.activeRoomId);
      ui.renderApprovals(dom.roomApprovalsEl, roomApprovals);

      const shouldStick = ui.isNearBottom();
      const messages = state.messagesByRoom[state.activeRoomId] || [];
      dom.loadMoreBtn.hidden = !state.hasMoreByRoom[state.activeRoomId];
      dom.loadMoreBtn.disabled = ctx.state.loadingMore;

      const copyLabel = uiText("복사");
      dom.messageListEl.replaceChildren(...messages.map((msg) => buildMessageRow(msg, state, activeRoom, copyLabel)));

      // Live steps panel
      const liveStepsByAgent = state.stepsByRoom[state.activeRoomId] || {};
      const liveStepEntries = Object.entries(liveStepsByAgent).filter(([, list]) => Array.isArray(list) && list.length > 0);
      if (liveStepEntries.length > 0) {
        dom.liveStepsHost.hidden = false;
        const cards = liveStepEntries.map(([agent, steps]) => {
          const name = ui.agentDisplayName(agent, activeRoom);
          const title = uiText`${name} · ${steps.length}단계 진행 중`;
          return ui.buildStepsDetails(steps, {
            title,
            open: true,
            className: "steps-card",
            liveKey: `${state.activeRoomId}:${agent}`,
          });
        });
        dom.liveStepsHost.replaceChildren(...cards);
      } else {
        dom.liveStepsHost.hidden = true;
        dom.liveStepsHost.replaceChildren();
      }

      if (turnEntries.length > 0) {
        dom.turnStatusBar.hidden = false;
        dom.turnStatusBar.textContent = turnEntries
          .map(([agent, turnState]) => {
            const name = ui.agentDisplayName(agent, activeRoom);
            const customLabel = activeTurnLabels[agent];
            if (customLabel) return `${name}: ${customLabel}`;
            return turnState === "thinking"
              ? uiText`${name} 생각하는 중…`
              : uiText`${name} 작업 중…`;
          })
          .join(" · ");
      } else {
        dom.turnStatusBar.hidden = true;
        dom.turnStatusBar.textContent = "";
      }

      if (shouldStick) ui.scrollToBottom();
    }

    return {
      renderMentionChips,
      renderTurnQueueBar,
      renderSelectedSkills,
      renderSkillsSheet,
      openSkillsSheet,
      render,
    };
  }

  return { createRemoteChatRender };
});
