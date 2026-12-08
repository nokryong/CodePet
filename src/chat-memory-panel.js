(function attachChatMemoryPanel(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.chatMemoryPanel = api;
})(globalThis, () => {
  const uiText = typeof module === "object" && module.exports ? require("./ui-i18n").t : globalThis.uiText;
  const SEARCH_DEBOUNCE_MS = 180;
  const MAX_MEMORY_TEXT_LENGTH = 300;

  function kindLabel(kind) {
    const normalized = String(kind || "").trim().toLowerCase();
    if (normalized === "decision") return uiText("결정");
    if (normalized === "error" || normalized === "fix" || normalized === "solution") return uiText("해결법");
    if (normalized === "preference") return uiText("선호");
    if (normalized === "procedure" || normalized === "rule") return uiText("절차");
    if (normalized === "fact") return uiText("사실");
    return uiText("기억");
  }

  function normalizeSource(raw) {
    if (!raw || typeof raw !== "object") return null;
    const sourceObj = raw.source && typeof raw.source === "object"
      ? raw.source
      : raw.origin && typeof raw.origin === "object"
        ? raw.origin
        : null;
    const sessionId = typeof sourceObj?.sessionId === "string" && sourceObj.sessionId.trim()
      ? sourceObj.sessionId.trim()
      : typeof raw.sourceSessionId === "string" && raw.sourceSessionId.trim()
        ? raw.sourceSessionId.trim()
        : typeof raw.sessionId === "string" && raw.sessionId.trim()
          ? raw.sessionId.trim()
          : null;
    const messageId = typeof sourceObj?.messageId === "string" && sourceObj.messageId.trim()
      ? sourceObj.messageId.trim()
      : typeof raw.sourceMessageId === "string" && raw.sourceMessageId.trim()
        ? raw.sourceMessageId.trim()
        : typeof raw.messageId === "string" && raw.messageId.trim()
          ? raw.messageId.trim()
          : null;
    const title = typeof sourceObj?.title === "string" && sourceObj.title.trim()
      ? sourceObj.title.trim()
      : typeof raw.sourceTitle === "string" && raw.sourceTitle.trim()
        ? raw.sourceTitle.trim()
        : null;
    const author = typeof sourceObj?.author === "string" && sourceObj.author.trim()
      ? sourceObj.author.trim()
      : null;
    if (!sessionId && !messageId && !title && !author) return null;
    return { sessionId, messageId, title, author };
  }

  function normalizeHistoryEntry(entry) {
    if (typeof entry === "string") {
      const text = entry.trim();
      return text ? { text, updatedAt: null, source: null } : null;
    }
    if (!entry || typeof entry !== "object") return null;
    const text = String(entry.text ?? entry.content ?? entry.summary ?? entry.value ?? "").trim();
    if (!text) return null;
    const ts = Number(entry.updatedAt ?? entry.replacedAt ?? entry.createdAt ?? entry.ts);
    return {
      text,
      updatedAt: Number.isFinite(ts) && ts > 0 ? ts : null,
      source: normalizeSource(entry),
    };
  }

  function normalizeMemoryItem(raw) {
    if (!raw || typeof raw !== "object") return null;
    const id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : null;
    const text = String(raw.text ?? raw.content ?? raw.summary ?? "").trim();
    if (!id || !text) return null;
    const kind = String(raw.type ?? raw.kind ?? raw.category ?? "").trim().toLowerCase() || "fact";
    const source = normalizeSource(raw);
    const author = typeof raw.author === "string" && raw.author.trim()
      ? raw.author.trim()
      : typeof raw.createdBy === "string" && raw.createdBy.trim()
        ? raw.createdBy.trim()
        : source?.author || null;
    const createdAt = Number(raw.createdAt ?? raw.ts);
    const updatedAt = Number(raw.updatedAt ?? raw.createdAt ?? raw.ts);
    const rev = Number.isSafeInteger(raw.rev) ? raw.rev : undefined;
    const rawHistory = Array.isArray(raw.history)
      ? raw.history
      : Array.isArray(raw.revisions)
        ? raw.revisions
        : Array.isArray(raw.previous)
          ? raw.previous
          : [];
    const history = rawHistory.map(normalizeHistoryEntry).filter(Boolean);
    return {
      id,
      text,
      kind,
      author,
      source,
      rev,
      createdAt: Number.isFinite(createdAt) && createdAt > 0 ? createdAt : null,
      updatedAt: Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : null,
      history,
    };
  }

  function extractItems(result) {
    const list = Array.isArray(result?.items)
      ? result.items
      : Array.isArray(result?.memories)
        ? result.memories
        : Array.isArray(result)
          ? result
          : [];
    return list.map(normalizeMemoryItem).filter(Boolean);
  }

  function filterMemories(items, query) {
    const trimmed = String(query || "").trim().toLowerCase();
    if (!trimmed) return items;
    const tokens = trimmed.split(/\s+/u).filter(Boolean);
    return items.filter((item) => {
      const haystack = [
        item.text,
        item.kind,
        kindLabel(item.kind),
        item.author || "",
        item.source?.title || "",
        ...item.history.map((entry) => entry.text),
      ].join("\n").toLowerCase();
      return tokens.every((token) => haystack.includes(token));
    });
  }

  function defaultAppendHighlighted(container, value, query) {
    const text = String(value || "");
    const needle = String(query || "").trim();
    if (!needle) {
      container.textContent = text;
      return;
    }
    const lowerText = text.toLowerCase();
    const lowerNeedle = needle.toLowerCase();
    let offset = 0;
    let found = lowerText.indexOf(lowerNeedle, offset);
    if (found === -1) {
      container.textContent = text;
      return;
    }
    const doc = container.ownerDocument;
    while (found !== -1) {
      if (found > offset) container.append(doc.createTextNode(text.slice(offset, found)));
      const mark = doc.createElement("mark");
      mark.className = "memory-highlight";
      mark.textContent = text.slice(found, found + needle.length);
      container.append(mark);
      offset = found + needle.length;
      found = lowerText.indexOf(lowerNeedle, offset);
    }
    if (offset < text.length) container.append(doc.createTextNode(text.slice(offset)));
  }

  function defaultFormatTime(ts) {
    if (!ts) return "";
    try {
      const locale = globalThis.codepetI18n?.locale || "ko";
      return new Date(ts).toLocaleDateString(locale, { month: "short", day: "numeric" });
    } catch {
      return "";
    }
  }

  function mountMemoryPanel(panel, options = {}) {
    const {
      sessionId,
      projectId = null,
      initialScope = null,
      api = globalThis.chatApi,
      navigateToMessage = () => {},
      formatRelativeTime = defaultFormatTime,
      appendHighlightedText = defaultAppendHighlighted,
      confirmDelete = (message) => (typeof globalThis.confirm === "function" ? globalThis.confirm(message) : true),
      debounceMs = SEARCH_DEBOUNCE_MS,
    } = options;

    const doc = panel.ownerDocument || globalThis.document;
    let disposed = false;
    let currentProjectId = projectId || null;
    const hasProject = Boolean(currentProjectId);
    let scope = hasProject ? (initialScope === "user" ? "user" : "project") : "user";
    let query = "";
    let serverQuery = null;
    let items = [];
    let readOnly = false;
    let loading = false;
    let errorMessage = "";
    let requestSeq = 0;
    let searchTimer = null;
    let editingId = null;
    let editDraft = "";
    let reloadAfterEdit = false;
    const deletingIds = new Set();
    const savingIds = new Set();

    function clearTimer() {
      if (searchTimer !== null) {
        clearTimeout(searchTimer);
        searchTimer = null;
      }
    }

    function notice(text, isError = false) {
      const p = doc.createElement("p");
      p.className = isError ? "changes-empty memory-empty is-error" : "changes-empty memory-empty";
      p.textContent = text;
      return p;
    }

    if (!sessionId) {
      panel.replaceChildren(notice(uiText("먼저 스레드를 열어 주세요.")));
      return { reload: async () => {}, dispose: () => { disposed = true; } };
    }

    const container = doc.createElement("div");
    container.className = "memory-panel";

    const scopeBar = doc.createElement("div");
    scopeBar.className = "memory-scope-bar";
    scopeBar.setAttribute("role", "tablist");
    scopeBar.setAttribute("aria-label", uiText("기억 범위"));

    const scopeButtons = [];
    const scopeOptions = hasProject
      ? [
        { value: "user", label: uiText("내 기억") },
        { value: "project", label: uiText("이 프로젝트") },
      ]
      : [{ value: "user", label: uiText("내 기억") }];

    function updateScopeButtons() {
      for (const btn of scopeButtons) {
        const selected = btn.dataset.scope === scope;
        btn.classList.toggle("is-active", selected);
        btn.setAttribute("aria-selected", String(selected));
        btn.tabIndex = selected ? 0 : -1;
      }
    }

    for (const option of scopeOptions) {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "memory-scope-btn";
      btn.dataset.scope = option.value;
      btn.setAttribute("role", "tab");
      btn.textContent = option.label;
      btn.addEventListener("click", () => {
        if (scope === option.value) return;
        scope = option.value;
        items = [];
        serverQuery = null;
        editingId = null;
        editDraft = "";
        reloadAfterEdit = false;
        errorMessage = "";
        setStatus("");
        clearTimer();
        updateScopeButtons();
        void load();
      });
      scopeButtons.push(btn);
      scopeBar.append(btn);
    }
    updateScopeButtons();

    const toolbar = doc.createElement("div");
    toolbar.className = "memory-toolbar";

    const searchWrap = doc.createElement("div");
    searchWrap.className = "memory-search";
    const searchInput = doc.createElement("input");
    searchInput.className = "memory-search-input";
    searchInput.type = "search";
    searchInput.placeholder = uiText("기억 검색");
    searchInput.setAttribute("aria-label", uiText("기억 검색"));
    searchInput.autocomplete = "off";
    searchInput.spellcheck = false;
    searchWrap.append(searchInput);

    const refreshBtn = doc.createElement("button");
    refreshBtn.className = "memory-refresh-btn";
    refreshBtn.type = "button";
    refreshBtn.textContent = uiText("새로고침");
    refreshBtn.setAttribute("aria-label", uiText("기억 새로고침"));
    toolbar.append(searchWrap, refreshBtn);

    const metaBar = doc.createElement("div");
    metaBar.className = "memory-meta-bar";
    const countEl = doc.createElement("span");
    countEl.className = "memory-count";
    const statusEl = doc.createElement("span");
    statusEl.className = "memory-status";
    statusEl.setAttribute("role", "status");
    statusEl.setAttribute("aria-live", "polite");
    metaBar.append(countEl, statusEl);

    const body = doc.createElement("div");
    body.className = "memory-body";

    container.append(scopeBar, toolbar, metaBar, body);
    panel.replaceChildren(container);

    function setStatus(message, isError = false) {
      statusEl.textContent = message || "";
      statusEl.classList.toggle("is-error", Boolean(isError && message));
    }

    function render() {
      if (disposed) return;
      const trimmedQuery = query.trim();
      const visible = serverQuery === trimmedQuery ? items : filterMemories(items, query);
      body.setAttribute("aria-busy", String(loading));
      refreshBtn.disabled = loading;

      if (loading && items.length === 0) {
        countEl.textContent = "";
        body.replaceChildren(notice(uiText("기억을 불러오는 중이에요.")));
        return;
      }

      if (errorMessage && items.length === 0) {
        countEl.textContent = "";
        body.replaceChildren(notice(errorMessage, true));
        return;
      }

      countEl.textContent = trimmedQuery
        ? uiText`검색 결과 ${visible.length}개`
        : uiText`기억 ${visible.length}개`;

      if (visible.length === 0) {
        body.replaceChildren(
          notice(
            trimmedQuery
              ? uiText("일치하는 기억이 없어요.")
              : scope === "user"
                ? uiText("아직 저장된 개인 기억이 없어요. 평소처럼 대화하면 에이전트들이 취향과 규칙을 알아서 기억해요.")
                : uiText("아직 저장된 기억이 없어요. 대화하면 에이전트들이 중요한 내용을 알아서 기억해요.")
          )
        );
        return;
      }

      const list = doc.createElement("ul");
      list.className = "memory-list";
      list.setAttribute("aria-label", scope === "user" ? uiText("개인 기억 목록") : uiText("프로젝트 기억 목록"));
      let focusEditor = null;

      for (const item of visible) {
        const isEditing = !readOnly && editingId === item.id;
        const isBusy = deletingIds.has(item.id) || savingIds.has(item.id);
        const card = doc.createElement("li");
        card.className = isEditing ? "memory-card is-editing" : "memory-card";
        card.dataset.memoryId = item.id;

        const head = doc.createElement("div");
        head.className = "memory-card-head";

        const badge = doc.createElement("span");
        badge.className = `memory-kind is-${item.kind}`;
        badge.textContent = kindLabel(item.kind);
        head.append(badge);

        const metaParts = [];
        if (item.author) metaParts.push(item.author);
        const formattedTime = formatRelativeTime(item.updatedAt || item.createdAt);
        if (formattedTime) metaParts.push(formattedTime);
        if (metaParts.length > 0) {
          const meta = doc.createElement("span");
          meta.className = "memory-card-meta";
          meta.textContent = metaParts.join(" · ");
          head.append(meta);
        }

        if (isEditing) {
          const editBox = doc.createElement("div");
          editBox.className = "memory-edit-box";
          const textarea = doc.createElement("textarea");
          textarea.className = "memory-edit-input";
          textarea.rows = 3;
          textarea.setAttribute("maxlength", String(MAX_MEMORY_TEXT_LENGTH));
          textarea.setAttribute("aria-label", uiText("기억 내용 수정"));
          textarea.value = editDraft;
          textarea.disabled = isBusy;

          const editFoot = doc.createElement("div");
          editFoot.className = "memory-edit-foot";
          const counter = doc.createElement("span");
          counter.className = "memory-edit-count";
          const syncCounter = () => {
            const len = String(editDraft || "").trim().length;
            counter.textContent = `${len}/${MAX_MEMORY_TEXT_LENGTH}`;
            counter.classList.toggle("is-over", len > MAX_MEMORY_TEXT_LENGTH);
          };
          syncCounter();
          editFoot.append(counter);

          textarea.addEventListener("input", () => {
            editDraft = textarea.value;
            syncCounter();
          });
          textarea.addEventListener("keydown", (event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              cancelEdit();
            } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              void handleSaveEdit(item);
            }
          });

          editBox.append(textarea, editFoot);
          card.append(head, editBox);
          focusEditor = textarea;
        } else {
          const textEl = doc.createElement("p");
          textEl.className = "memory-card-text";
          appendHighlightedText(textEl, item.text, trimmedQuery);
          card.append(head, textEl);
        }

        if (item.history.length > 0) {
          const details = doc.createElement("details");
          details.className = "memory-history";
          const summary = doc.createElement("summary");
          summary.textContent = uiText`이전 내용 ${item.history.length}건`;
          const historyList = doc.createElement("ol");
          historyList.className = "memory-history-list";
          for (const prev of item.history) {
            const row = doc.createElement("li");
            row.className = "memory-history-item";
            const prevText = doc.createElement("span");
            prevText.className = "memory-history-text";
            prevText.textContent = prev.text;
            row.append(prevText);
            const prevTime = formatRelativeTime(prev.updatedAt);
            if (prevTime) {
              const timeEl = doc.createElement("span");
              timeEl.className = "memory-history-time";
              timeEl.textContent = prevTime;
              row.append(timeEl);
            }
            historyList.append(row);
          }
          details.append(summary, historyList);
          card.append(details);
        }

        const actions = doc.createElement("div");
        actions.className = "memory-card-actions";

        if (isEditing) {
          const cancelBtn = doc.createElement("button");
          cancelBtn.type = "button";
          cancelBtn.className = "memory-action-btn memory-cancel-btn";
          cancelBtn.textContent = uiText("취소");
          cancelBtn.disabled = isBusy;
          cancelBtn.addEventListener("click", () => {
            cancelEdit();
          });

          const saveBtn = doc.createElement("button");
          saveBtn.type = "button";
          saveBtn.className = "memory-action-btn memory-save-btn";
          saveBtn.textContent = uiText("저장");
          saveBtn.disabled = readOnly || isBusy;
          saveBtn.addEventListener("click", () => {
            void handleSaveEdit(item);
          });

          actions.append(cancelBtn, saveBtn);
        } else {
          const hasSource = Boolean(item.source?.sessionId && item.source?.messageId);
          const sourceBtn = doc.createElement("button");
          sourceBtn.type = "button";
          sourceBtn.className = "memory-action-btn memory-source-btn";
          sourceBtn.textContent = uiText("원문 보기");
          sourceBtn.disabled = !hasSource;
          sourceBtn.title = hasSource
            ? (item.source.title ? uiText`원문 스레드로 이동 · ${item.source.title}` : uiText("원문 메시지로 이동"))
            : uiText("연결된 원문 메시지가 없어요.");
          if (hasSource) {
            sourceBtn.addEventListener("click", () => {
              void navigateToMessage(item.source.sessionId, item.source.messageId);
            });
          }

          const editBtn = doc.createElement("button");
          editBtn.type = "button";
          editBtn.className = "memory-action-btn memory-edit-btn";
          editBtn.textContent = uiText("수정");
          editBtn.disabled = readOnly
            || isBusy
            || typeof api?.memoriesCorrect !== "function"
            || !Number.isSafeInteger(item.rev);
          editBtn.addEventListener("click", () => {
            startEdit(item);
          });

          const deleteBtn = doc.createElement("button");
          deleteBtn.type = "button";
          deleteBtn.className = "memory-action-btn memory-delete-btn";
          deleteBtn.textContent = uiText("삭제");
          deleteBtn.disabled = readOnly || isBusy || typeof api?.memoriesDelete !== "function";
          deleteBtn.addEventListener("click", () => {
            void handleDelete(item);
          });

          actions.append(sourceBtn, editBtn, deleteBtn);
        }

        card.append(actions);
        list.append(card);
      }

      body.replaceChildren(list);
      if (focusEditor && typeof focusEditor.focus === "function") focusEditor.focus();
    }

    function startEdit(item) {
      if (disposed || readOnly || deletingIds.has(item.id) || savingIds.has(item.id)) return;
      editingId = item.id;
      editDraft = item.text;
      setStatus("");
      render();
    }

    function finishEdit() {
      editingId = null;
      editDraft = "";
      if (reloadAfterEdit) void load({ preserveStatus: true });
    }

    function cancelEdit() {
      if (disposed || (editingId && savingIds.has(editingId))) return;
      setStatus("");
      finishEdit();
      render();
    }

    async function handleSaveEdit(item) {
      if (disposed || savingIds.has(item.id) || deletingIds.has(item.id)) return;
      if (typeof api?.memoriesCorrect !== "function" || !Number.isSafeInteger(item.rev)) {
        setStatus(uiText("기억을 수정할 수 없어요."), true);
        return;
      }
      const content = String(editDraft || "").trim();
      if (!content || content.length > MAX_MEMORY_TEXT_LENGTH) {
        setStatus(uiText("기억은 비밀값 없이 1~300자로 입력해 주세요."), true);
        return;
      }
      if (content === item.text) {
        setStatus("");
        finishEdit();
        render();
        return;
      }
      savingIds.add(item.id);
      setStatus("");
      render();
      try {
        const activeScope = scope;
        const result = await api.memoriesCorrect({
          sessionId,
          projectId: activeScope === "project" ? currentProjectId : null,
          scope: activeScope,
          id: item.id,
          rev: item.rev,
          text: content,
        });
        if (disposed || activeScope !== scope) return;
        if (!result?.ok) {
          setStatus(result?.error || uiText("기억을 수정하지 못했어요."), true);
          return;
        }
        const normalized = normalizeMemoryItem(result.memory);
        if (normalized) {
          const nextHistory = normalized.history.length > 0
            ? normalized.history
            : normalized.id !== item.id
              ? [...item.history, { text: item.text, updatedAt: item.updatedAt || item.createdAt, source: item.source }]
              : item.history;
          const updated = { ...normalized, history: nextHistory };
          items = items.map((entry) => (entry.id === item.id ? updated : entry));
        } else {
          items = items.map((entry) => (entry.id === item.id ? { ...entry, text: content } : entry));
        }
        setStatus(uiText("기억을 수정했어요."));
        finishEdit();
      } catch (error) {
        if (disposed) return;
        setStatus(error?.message || uiText("기억을 수정하지 못했어요."), true);
      } finally {
        savingIds.delete(item.id);
        if (!disposed) render();
      }
    }

    async function handleDelete(item) {
      if (disposed || deletingIds.has(item.id) || savingIds.has(item.id)) return;
      if (typeof api?.memoriesDelete !== "function") {
        setStatus(uiText("기억을 삭제할 수 없어요."), true);
        return;
      }
      if (!confirmDelete(uiText("이 기억을 삭제할까요?"))) return;
      deletingIds.add(item.id);
      setStatus("");
      render();
      try {
        const activeScope = scope;
        const result = await api.memoriesDelete({
          sessionId,
          projectId: activeScope === "project" ? currentProjectId : null,
          scope: activeScope,
          id: item.id,
          ...(item.rev !== undefined ? { rev: item.rev } : {}),
        });
        if (disposed || activeScope !== scope) return;
        if (!result?.ok) {
          setStatus(result?.error || uiText("기억을 삭제하지 못했어요."), true);
          return;
        }
        items = items.filter((entry) => entry.id !== item.id);
        if (editingId === item.id) {
          editingId = null;
          editDraft = "";
        }
        setStatus(uiText("기억을 삭제했어요."));
      } catch (error) {
        if (disposed) return;
        setStatus(error?.message || uiText("기억을 삭제하지 못했어요."), true);
      } finally {
        deletingIds.delete(item.id);
        if (!disposed) render();
      }
    }

    async function load({ preserveStatus = false } = {}) {
      if (disposed) return;
      if (preserveStatus && editingId) {
        reloadAfterEdit = true;
        return;
      }
      reloadAfterEdit = false;
      const seq = ++requestSeq;
      if (typeof api?.memoriesList !== "function") {
        loading = false;
        errorMessage = uiText("기억 기능을 준비하는 중이에요.");
        render();
        return;
      }
      loading = true;
      errorMessage = "";
      const activeScope = scope;
      const requestedQuery = query.trim();
      render();
      try {
        const result = await api.memoriesList({
          sessionId,
          projectId: activeScope === "project" ? currentProjectId : null,
          scope: activeScope,
          query: requestedQuery,
        });
        if (disposed || seq !== requestSeq || activeScope !== scope) return;
        loading = false;
        if (preserveStatus && editingId) {
          reloadAfterEdit = true;
          render();
          return;
        }
        if (!result?.ok) {
          errorMessage = result?.error || uiText("기억을 불러오지 못했어요.");
          if (items.length > 0) setStatus(errorMessage, true);
          render();
          return;
        }
        if (activeScope === "project" && typeof result.projectId === "string" && result.projectId) {
          currentProjectId = result.projectId;
        }
        readOnly = Boolean(result.readOnly);
        serverQuery = requestedQuery;
        items = extractItems(result);
        if (readOnly || (editingId && !items.some((entry) => entry.id === editingId))) {
          editingId = null;
          editDraft = "";
        }
        if (!preserveStatus) setStatus("");
        render();
      } catch (error) {
        if (disposed || seq !== requestSeq || activeScope !== scope) return;
        loading = false;
        errorMessage = error?.message || uiText("기억을 불러오지 못했어요.");
        if (items.length > 0) setStatus(errorMessage, true);
        render();
      }
    }

    searchInput.addEventListener("input", () => {
      query = searchInput.value;
      clearTimer();
      render();
      searchTimer = setTimeout(() => {
        searchTimer = null;
        void load();
      }, debounceMs);
    });

    searchInput.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && searchInput.value) {
        event.preventDefault();
        searchInput.value = "";
        query = "";
        clearTimer();
        void load();
      } else if (event.key === "Enter") {
        event.preventDefault();
        clearTimer();
        void load();
      }
    });

    refreshBtn.addEventListener("click", () => {
      clearTimer();
      void load();
    });

    const unsubscribe = typeof api?.onMemoriesUpdated === "function"
      ? api.onMemoriesUpdated((payload) => {
        if (disposed) return;
        const payloadScope = payload?.scope || (payload?.projectId === "user" ? "user" : null);
        if (scope === "user") {
          if (payloadScope && payloadScope !== "user") return;
          if (!payloadScope && payload?.projectId && payload.projectId !== "user") return;
        } else {
          if (payloadScope && payloadScope !== "project") return;
          if (payload?.projectId && currentProjectId && payload.projectId !== currentProjectId) return;
          if (!payload?.projectId && payload?.sessionId && payload.sessionId !== sessionId) return;
        }
        void load({ preserveStatus: true });
      })
      : () => {};

    void load();

    return {
      reload: () => load(),
      dispose: () => {
        if (disposed) return;
        disposed = true;
        clearTimer();
        if (typeof unsubscribe === "function") unsubscribe();
      },
    };
  }

  return {
    kindLabel,
    normalizeMemoryItem,
    filterMemories,
    mountMemoryPanel,
  };
});
