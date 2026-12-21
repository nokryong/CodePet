(function attachRemoteRooms(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.codepetRemoteRooms = api;
})(globalThis, () => {
  function createRemoteRooms(ctx) {
    const { uiText, embedHost, store, dom, ui } = ctx;

    function renderProjectFilters(state) {
      const hasUngrouped = state.rooms.some((room) => !room.projectId && !room.projectName);
      if (!state.projects.length) {
        dom.projectFilterBar.hidden = true;
        dom.projectFilterBar.replaceChildren();
        return;
      }
      dom.projectFilterBar.hidden = false;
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
      dom.projectFilterBar.replaceChildren(...buttons);
    }

    function filteredRooms(state) {
      if (state.projectFilter === "all") return state.rooms;
      if (state.projectFilter === "none") return state.rooms.filter((room) => !room.projectId && !room.projectName);
      return state.rooms.filter((room) => room.projectId === state.projectFilter);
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
      if (!dom.pcSwitcherBar || embedHost) return;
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

        btn.append(dot, ui.createMonitorIcon(), name);
        btn.addEventListener("click", () => {
          if (pc.key === state.activePcKey && state.connection === "connected") return;
          void ctx.connection.switchToPc(pc.key);
        });
        return btn;
      });

      const addBtn = document.createElement("button");
      addBtn.type = "button";
      addBtn.className = "pc-pill pc-pill-add";
      addBtn.textContent = uiText("+ PC 추가");
      addBtn.addEventListener("click", () => ctx.connection.openAddPcView());
      pills.push(addBtn);

      dom.pcSwitcherBar.replaceChildren(...pills);
    }

    function renderSettingsPcList(state) {
      if (!dom.settingsPcList || embedHost) return;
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
          if (dom.sheetAppSettings) dom.sheetAppSettings.hidden = true;
          void ctx.connection.switchToPc(pc.key);
        });

        li.append(meta, actionBtn);
        return li;
      });
      dom.settingsPcList.replaceChildren(...rows);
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
        perm.textContent = ui.permissionText(room.permissionMode);
        meta.append(perm);
      }
      const time = document.createElement("span");
      time.textContent = ui.formatTime(room.updatedAt);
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
          stack.append(ui.createAvatarElement(ag.providerId || ag.id, ag.name, { small: true, avatarUrl: ag.avatarUrl }));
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
        dom.roomListEl.replaceChildren(...visibleRooms.map((room) => buildRoomRow(room)), ...archiveGroup(archived));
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
      const expanded = ctx.state.expandedProjectsByPc.get(pcKey) || new Set();
      ctx.state.expandedProjectsByPc.set(pcKey, expanded);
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
        label.append(ui.createFolderIcon(), document.createTextNode(group.name));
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

      dom.roomListEl.replaceChildren(...nodes, ...archiveGroup(archived));
    }

    function renderUsageMiniBar(state) {
      if (!dom.usageMiniBar) return;
      const items = Array.isArray(state.usageProviders)
        ? state.usageProviders.filter((item) => item && (item.label || item.id))
        : [];
      if (!items.length || state.connection !== "connected") {
        dom.usageMiniBar.hidden = true;
        dom.usageMiniBar.replaceChildren();
        return;
      }
      dom.usageMiniBar.hidden = false;
      const pills = items.map((item) => {
        const pill = document.createElement("span");
        const remaining = Number.isFinite(item.remaining) ? Math.max(0, Math.min(100, Math.round(item.remaining))) : null;
        pill.className = `usage-pill${item.stale ? " is-stale" : ""}${remaining !== null && remaining <= 20 ? " is-low" : ""}`;
        const label = document.createElement("span");
        label.textContent = item.label || ui.agentDisplayName(item.id);
        const val = document.createElement("strong");
        val.textContent = remaining !== null ? `${remaining}%` : "–";
        pill.append(label, val);
        return pill;
      });
      dom.usageMiniBar.replaceChildren(...pills);
    }

    async function refreshProjects() {
      const epoch = ctx.state.connectEpoch;
      try {
        const res = await ctx.state.client.listProjects();
        if (epoch === ctx.state.connectEpoch) store.setProjects(res.projects || []);
      } catch {
        // v1 서버에서는 /v1/projects가 없을 수 있어요.
      }
    }

    async function refreshUsage() {
      const epoch = ctx.state.connectEpoch;
      try {
        const res = await ctx.state.client.getUsage();
        if (epoch === ctx.state.connectEpoch) store.setUsageProviders(res.providers || []);
      } catch {
        // v1/v2 서버에서는 /v1/usage가 없을 수 있어요.
      }
    }

    async function refreshRooms() {
      const epoch = ctx.state.connectEpoch;
      const res = await ctx.state.client.listRooms();
      if (epoch === ctx.state.connectEpoch) store.setRooms(res.rooms || []);
    }

    async function openRoom(roomId) {
      const epoch = ctx.state.connectEpoch;
      store.setActiveRoom(roomId);
      ctx.setScreen("chat");
      ctx.showComposerError("");
      try {
        const res = await ctx.state.client.listMessages(roomId, { limit: 50 });
        if (epoch !== ctx.state.connectEpoch) return;
        store.setRoomMessages(roomId, res.messages || [], { hasMore: Boolean(res.hasMore) });
        ui.scrollToBottom();
      } catch (error) {
        if (epoch !== ctx.state.connectEpoch) return;
        ctx.showComposerError(error?.message || uiText("대화를 불러오지 못했어요."));
      }
      void ctx.state.client.getTurns(roomId).then((res) => {
        if (epoch === ctx.state.connectEpoch && res?.turns) store.setRoomTurnState(roomId, res.turns);
      }).catch(() => {});
      void ctx.state.client.listSkills(roomId).then((res) => {
        if (epoch === ctx.state.connectEpoch && Array.isArray(res?.skills)) store.setRoomSkills(roomId, res.skills);
      }).catch(() => {});
    }

    async function forkRoomAt(roomId, messageId, button) {
      const epoch = ctx.state.connectEpoch;
      if (!roomId || !messageId) return;
      button.disabled = true;
      ctx.showComposerError("");
      try {
        const reply = await ctx.state.client.invoke("sessionsFork", { sessionId: roomId, untilMessageId: messageId });
        if (epoch !== ctx.state.connectEpoch) return;
        // The host makes the fork this device's selected thread.
        const forkId = reply?.session?.meta?.id || reply?.activeSessionId;
        if (forkId) ctx.state.remoteSelection = { epoch, roomId: forkId };
        await refreshRooms();
        if (epoch === ctx.state.connectEpoch && forkId) await openRoom(forkId);
      } catch (error) {
        if (epoch !== ctx.state.connectEpoch) return;
        ctx.showComposerError(error?.message || uiText("대화를 분기하지 못했어요."));
      } finally {
        if (button.isConnected) button.disabled = false;
      }
    }

    async function loadOlderMessages() {
      const epoch = ctx.state.connectEpoch;
      const state = store.getState();
      const roomId = state.activeRoomId;
      if (!roomId || ctx.state.loadingMore) return;
      const messages = state.messagesByRoom[roomId] || [];
      const oldest = messages[0]?.id;
      if (!oldest) return;
      ctx.state.loadingMore = true;
      dom.loadMoreBtn.disabled = true;
      const prevHeight = dom.chatScrollEl.scrollHeight;
      try {
        const res = await ctx.state.client.listMessages(roomId, { before: oldest, limit: 50 });
        if (epoch !== ctx.state.connectEpoch) return;
        store.setRoomMessages(roomId, res.messages || [], { prepend: true, hasMore: Boolean(res.hasMore) });
        dom.chatScrollEl.scrollTop = dom.chatScrollEl.scrollHeight - prevHeight;
      } catch (error) {
        if (epoch !== ctx.state.connectEpoch) return;
        ctx.showComposerError(error?.message || uiText("이전 메시지를 불러오지 못했어요."));
      } finally {
        ctx.state.loadingMore = false;
        dom.loadMoreBtn.disabled = false;
      }
    }

    function openNewRoomSheet(presetProjectId = null) {
      dom.newRoomError.hidden = true;
      dom.newRoomTitle.value = "";
      const projects = store.getState().projects;
      const opts = [
        { value: "", label: uiText("프로젝트 없음 (일반 대화)") },
        ...projects.map((project) => ({ value: project.id, label: project.name })),
      ];
      dom.newRoomProject.replaceChildren(
        ...opts.map((item) => {
          const opt = document.createElement("option");
          opt.value = item.value;
          opt.textContent = item.label;
          return opt;
        })
      );
      const activeFilter = presetProjectId || store.getState().projectFilter;
      if (activeFilter && activeFilter !== "all" && activeFilter !== "none") {
        dom.newRoomProject.value = activeFilter;
      }
      dom.sheetNewRoom.hidden = false;
    }

    async function handleCreateRoom(event) {
      event.preventDefault();
      const epoch = ctx.state.connectEpoch;
      dom.newRoomError.hidden = true;
      dom.newRoomSubmitBtn.disabled = true;
      try {
        const projectId = dom.newRoomProject.value || null;
        const title = dom.newRoomTitle.value.trim();
        const res = await ctx.state.client.createRoom({ projectId, title: title || undefined });
        if (epoch !== ctx.state.connectEpoch) return;
        if (res?.room) {
          store.upsertRoom(res.room);
          dom.sheetNewRoom.hidden = true;
          await openRoom(res.room.id);
        }
      } catch (error) {
        if (epoch !== ctx.state.connectEpoch) return;
        dom.newRoomError.textContent = error?.message || uiText("대화방을 만들지 못했어요.");
        dom.newRoomError.hidden = false;
      } finally {
        dom.newRoomSubmitBtn.disabled = false;
      }
    }

    async function toggleRoomArchive() {
      const room = store.getState().rooms.find((r) => r.id === store.getState().activeRoomId);
      if (!room || typeof room.archived !== "boolean") return;
      const archived = !room.archived;
      await ctx.roomSettings.editRoom(ctx.state.roomEditor, async (roomId) => {
        await ctx.state.client.invoke("sessionsSetArchived", { sessionId: roomId, archived });
        return ctx.state.client.getRoom(roomId);
      });
      if (archived && store.getState().rooms.find((r) => r.id === room.id)?.archived === true) {
        dom.sheetRoomSettings.hidden = true;
        ctx.setScreen("rooms");
      }
    }

    return {
      renderProjectFilters,
      filteredRooms,
      resolvePcPillStatus,
      renderPcSwitcher,
      renderSettingsPcList,
      buildRoomRow,
      archiveGroup,
      renderRoomsList,
      renderUsageMiniBar,
      refreshProjects,
      refreshUsage,
      refreshRooms,
      openRoom,
      forkRoomAt,
      loadOlderMessages,
      openNewRoomSheet,
      handleCreateRoom,
      toggleRoomArchive,
    };
  }

  return { createRemoteRooms };
});
