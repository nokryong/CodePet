(function attachRemoteSheets(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.codepetRemoteSheets = api;
})(globalThis, () => {
  function createRemoteSheets(ctx) {
    const { uiText, store, dom, ui } = ctx;
    let memoryScope = "user";
    let memorySearchTimer = null;
    let globalSearchTimer = null;
    let activeTraceId = null;
    let activeTraceOffset = 0;
    let activeTraceEvents = [];

    function clearTimers() {
      clearTimeout(memorySearchTimer);
      clearTimeout(globalSearchTimer);
    }

    // --- Global Search Sheet ---
    function openSearchSheet() {
      if (!dom.sheetSearch) return;
      dom.searchError.hidden = true;
      dom.searchEmpty.hidden = true;
      dom.globalSearchInput.value = "";
      dom.searchResultList.replaceChildren();
      dom.sheetSearch.hidden = false;
      dom.globalSearchInput.focus();
    }

    function scheduleGlobalSearch() {
      clearTimeout(globalSearchTimer);
      globalSearchTimer = setTimeout(() => void runGlobalSearch(), 220);
    }

    async function runGlobalSearch() {
      const epoch = ctx.state.connectEpoch;
      const q = dom.globalSearchInput.value.trim();
      dom.searchError.hidden = true;
      if (!q) {
        dom.searchEmpty.hidden = true;
        dom.searchResultList.replaceChildren();
        return;
      }
      try {
        const res = await ctx.state.client.searchMessages(q);
        if (epoch !== ctx.state.connectEpoch) return;
        const hits = Array.isArray(res?.results) ? res.results : [];
        dom.searchEmpty.hidden = hits.length > 0;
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
          meta.textContent = [hit.projectName, ui.formatTime(hit.ts)].filter(Boolean).join(" · ");
          head.append(title, meta);
          const snippet = document.createElement("p");
          snippet.className = "search-hit-snippet";
          snippet.textContent = hit.snippet || "";
          btn.append(head, snippet);
          btn.addEventListener("click", () => {
            dom.sheetSearch.hidden = true;
            if (hit.sessionId) void ctx.rooms.openRoom(hit.sessionId);
          });
          li.append(btn);
          return li;
        });
        dom.searchResultList.replaceChildren(...rows);
      } catch (error) {
        if (epoch !== ctx.state.connectEpoch) return;
        dom.searchError.textContent = error?.message || uiText("검색하지 못했어요.");
        dom.searchError.hidden = false;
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
      dom.traceBackBtn.hidden = true;
      dom.tracesSheetTitle.textContent = uiText("작업 기록");
      dom.traceList.hidden = false;
      dom.traceDetail.hidden = true;
    }

    async function openTracesSheet() {
      const epoch = ctx.state.connectEpoch;
      const roomId = store.getState().activeRoomId;
      if (!roomId || !dom.sheetTraces) return;
      showTracesListMode();
      dom.tracesError.hidden = true;
      dom.tracesEmpty.hidden = true;
      dom.traceList.replaceChildren();
      dom.sheetTraces.hidden = false;
      try {
        const res = await ctx.state.client.listTraces(roomId);
        if (epoch !== ctx.state.connectEpoch) return;
        const items = Array.isArray(res?.traces) ? res.traces : [];
        dom.tracesEmpty.hidden = items.length > 0;
        const rows = items.map((item) => {
          const li = document.createElement("li");
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "trace-row-btn";
          const head = document.createElement("div");
          head.className = "trace-row-head";
          const left = document.createElement("strong");
          left.textContent = `${ui.agentDisplayName(item.agentId)} · ${traceStatusLabel(item.status)}`;
          const right = document.createElement("small");
          right.textContent = ui.formatTime(item.ts);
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
        dom.traceList.replaceChildren(...rows);
      } catch (error) {
        if (epoch !== ctx.state.connectEpoch) return;
        dom.tracesError.textContent = error?.message || uiText("작업 기록을 불러오지 못했어요.");
        dom.tracesError.hidden = false;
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
      dom.traceEventsList.replaceChildren(...cards);
    }

    async function showTraceHandoff(sessionId, id, epoch) {
      const panel = document.getElementById("trace-handoff");
      panel.replaceChildren();
      if (!ctx.state.supportsRoomActions) return;
      const current = () => epoch === ctx.state.connectEpoch && activeTraceId === id && store.getState().activeRoomId === sessionId;
      try {
        const detail = await ctx.state.client.invoke("workTrace", { sessionId, id });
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
            await ctx.state.client.invoke("continueWork", { sessionId, id, targetId: picker.value, stopFirst });
            if (current()) status.textContent = uiText("이어받기를 시작했습니다.");
          } catch (error) {
            if (!current()) return;
            status.textContent = error.message;
            picker.disabled = false;
            for (const button of buttons.children) button.disabled = false;
          }
        }
        buttons.append(ui.actionButton(uiText("이어서 맡기기"), false, () => void submit(false), true));
        if (detail.status === "running") {
          buttons.append(ui.actionButton(uiText("중지하고 이어 맡기기"), false, () => void submit(true)));
        }
        panel.append(ui.participantField(uiText("이어받을 참가자"), picker, false), buttons, status);
      } catch (error) {
        if (current()) panel.textContent = error.message;
      }
    }

    async function openTraceDetail(traceId, agentId, { append = false } = {}) {
      const epoch = ctx.state.connectEpoch;
      const roomId = store.getState().activeRoomId;
      if (!roomId || !traceId) return;
      dom.tracesError.hidden = true;
      if (!append) {
        activeTraceId = traceId;
        activeTraceOffset = 0;
        activeTraceEvents = [];
        dom.traceBackBtn.hidden = false;
        dom.tracesSheetTitle.textContent = agentId ? `${ui.agentDisplayName(agentId)} · ${uiText("작업 기록")}` : uiText("작업 기록");
        dom.traceList.hidden = true;
        dom.traceDetail.hidden = false;
        dom.traceEventsList.replaceChildren();
        void showTraceHandoff(roomId, traceId, epoch);
      }
      try {
        const page = await ctx.state.client.readTrace(roomId, traceId, { offset: activeTraceOffset });
        if (epoch !== ctx.state.connectEpoch || activeTraceId !== traceId || store.getState().activeRoomId !== roomId) return;
        const incoming = Array.isArray(page?.events) ? page.events : [];
        activeTraceEvents = append ? [...activeTraceEvents, ...incoming] : incoming;
        const nextOffset = Number.isInteger(page?.nextOffset) ? page.nextOffset : null;
        if (nextOffset !== null && nextOffset > activeTraceOffset) {
          activeTraceOffset = nextOffset;
          dom.traceMoreBtn.hidden = false;
        } else {
          dom.traceMoreBtn.hidden = true;
        }
        renderTraceEvents();
      } catch (error) {
        if (epoch !== ctx.state.connectEpoch) return;
        dom.tracesError.textContent = error?.message || uiText("작업 기록을 불러오지 못했어요.");
        dom.tracesError.hidden = false;
      }
    }

    function hasActiveTrace() {
      return Boolean(activeTraceId);
    }

    function loadMoreTrace() {
      if (activeTraceId) void openTraceDetail(activeTraceId, null, { append: true });
    }

    // --- Memories Sheet ---
    function openMemoriesSheet() {
      dom.memoriesError.hidden = true;
      const state = store.getState();
      const activeRoom = state.rooms.find((r) => r.id === state.activeRoomId);
      dom.memoryProjectSelect.replaceChildren(
        ...state.projects.map((project) => {
          const opt = document.createElement("option");
          opt.value = project.id;
          opt.textContent = project.name;
          return opt;
        })
      );
      if (activeRoom?.projectId && state.projects.some((p) => p.id === activeRoom.projectId)) {
        dom.memoryProjectSelect.value = activeRoom.projectId;
        memoryScope = "project";
      } else {
        memoryScope = "user";
      }
      syncMemoryScopeUi();
      dom.sheetMemories.hidden = false;
      void loadMemories();
    }

    function syncMemoryScopeUi() {
      for (const btn of dom.memoryScopeTabs.querySelectorAll("[data-scope]")) {
        btn.classList.toggle("is-active", btn.dataset.scope === memoryScope);
      }
      dom.memoryProjectSelect.hidden = memoryScope !== "project" || dom.memoryProjectSelect.options.length === 0;
    }

    function setMemoryScope(scope) {
      memoryScope = scope;
      syncMemoryScopeUi();
      void loadMemories();
    }

    function scheduleMemorySearch() {
      clearTimeout(memorySearchTimer);
      memorySearchTimer = setTimeout(() => void loadMemories(), 220);
    }

    // Correcting or pinning needs a thread in the same scope: any thread for personal memories,
    // a thread of that project for project memories. Older hosts keep the read-and-delete sheet.
    function memoryRoomFor(scope, projectId) {
      if (!ctx.state.supportsRoomActions) return null;
      const { rooms, activeRoomId } = store.getState();
      const matches = room => scope === "user" || (room.projectId ?? null) === (projectId ?? null);
      return rooms.find(room => room.id === activeRoomId && matches(room)) || rooms.find(matches) || null;
    }

    async function memoryAction(epoch, room, method, args, fallback) {
      if (epoch !== ctx.state.connectEpoch) return;
      dom.memoriesError.hidden = true;
      try {
        await ctx.roomSettings.withRemoteRoom(room.id, () => ctx.state.client.invoke(method, {
          sessionId: room.id, projectId: args.scope === "project" ? room.projectId ?? null : null, ...args,
        }));
        if (epoch === ctx.state.connectEpoch) await loadMemories();
      } catch (error) {
        if (epoch !== ctx.state.connectEpoch) return;
        dom.memoriesError.textContent = error?.message || fallback;
        dom.memoriesError.hidden = false;
        await loadMemories();
      }
    }

    async function loadMemories() {
      const epoch = ctx.state.connectEpoch;
      const scope = memoryScope;
      dom.memoriesError.hidden = true;
      const projectId = memoryScope === "project" ? dom.memoryProjectSelect.value : null;
      if (memoryScope === "project" && !projectId) {
        dom.memoriesEmpty.hidden = false;
        dom.memoryList.replaceChildren();
        return;
      }
      try {
        const res = await ctx.state.client.listMemories({
          scope,
          projectId,
          query: dom.memorySearchInput.value.trim(),
        });
        if (epoch !== ctx.state.connectEpoch) return;
        const items = Array.isArray(res?.memories) ? res.memories : [];
        const readOnly = Boolean(res?.readOnly);
        const room = readOnly ? null : memoryRoomFor(scope, projectId);
        dom.memoriesEmpty.hidden = items.length > 0;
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
              if (epoch !== ctx.state.connectEpoch) return;
              try {
                await ctx.state.client.deleteMemory(mem.id, { scope, projectId, rev: mem.rev });
                if (epoch === ctx.state.connectEpoch) await loadMemories();
              } catch (error) {
                if (epoch !== ctx.state.connectEpoch) return;
                dom.memoriesError.textContent = error?.message || uiText("기억을 삭제하지 못했어요.");
                dom.memoriesError.hidden = false;
              }
            });
            actions.append(delBtn);
          }

          li.append(head, body);
          return li;
        });
        dom.memoryList.replaceChildren(...nodes);
      } catch (error) {
        if (epoch !== ctx.state.connectEpoch) return;
        dom.memoriesError.textContent = error?.message || uiText("기억을 불러오지 못했어요.");
        dom.memoriesError.hidden = false;
      }
    }

    return {
      clearTimers,
      openSearchSheet,
      scheduleGlobalSearch,
      runGlobalSearch,
      traceStatusLabel,
      showTracesListMode,
      openTracesSheet,
      renderTraceEvents,
      showTraceHandoff,
      openTraceDetail,
      hasActiveTrace,
      loadMoreTrace,
      openMemoriesSheet,
      syncMemoryScopeUi,
      setMemoryScope,
      scheduleMemorySearch,
      loadMemories,
      memoryRoomFor,
      memoryAction,
    };
  }

  return { createRemoteSheets };
});
