(function attachChatMemoryPanel(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.chatMemoryPanel = api;
})(globalThis, () => {
  const uiText = typeof module === "object" && module.exports ? require("./ui-i18n").t : globalThis.uiText;
  const SEARCH_DEBOUNCE_MS = 180;
  const MEMORY_TYPE_OPTIONS = Object.freeze(["decision", "fact", "procedure", "preference", "error"]);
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
    const rawTs = Number(sourceObj?.ts ?? raw.sourceTs);
    const ts = Number.isFinite(rawTs) && rawTs > 0 ? rawTs : null;
    const excerpt = typeof sourceObj?.excerpt === "string" && sourceObj.excerpt.trim()
      ? sourceObj.excerpt.trim()
      : typeof raw.sourceExcerpt === "string" && raw.sourceExcerpt.trim()
        ? raw.sourceExcerpt.trim()
        : null;
    if (!sessionId && !messageId && !title && !author && !ts && !excerpt) return null;
    return { sessionId, messageId, title, author, ts, excerpt };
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
    const key = typeof raw.key === "string" && raw.key.trim() ? raw.key.trim() : null;
    const trust = typeof raw.trust === "string" && raw.trust.trim()
      ? raw.trust.trim().toLowerCase()
      : "conversation";
    const pinned = raw.pinned === true;
    const reason = typeof raw.reason === "string" && raw.reason.trim() ? raw.reason.trim() : null;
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
      key,
      text,
      kind,
      trust,
      pinned,
      reason,
      author,
      source,
      rev,
      createdAt: Number.isFinite(createdAt) && createdAt > 0 ? createdAt : null,
      updatedAt: Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : null,
      history,
    };
  }

  function sortMemories(items) {
    const pinned = [];
    const regular = [];
    for (const item of items) {
      if (item.pinned) pinned.push(item);
      else regular.push(item);
    }
    return [...pinned, ...regular];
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
        item.key || "",
        item.text,
        item.kind,
        kindLabel(item.kind),
        item.pinned ? uiText("고정") : "",
        item.trust === "inferred" ? uiText("추정") : "",
        item.reason || "",
        item.author || "",
        item.source?.title || "",
        item.source?.author || "",
        item.source?.excerpt || "",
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
    const deletingIds = new Set();
    const pinningIds = new Set();
    const savingIds = new Set();
    let editingId = null;
    let editDraftText = "";
    let editDraftType = "fact";

    function isBusy(id) {
      return deletingIds.has(id) || pinningIds.has(id) || savingIds.has(id);
    }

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
      const filtered = serverQuery === trimmedQuery ? items : filterMemories(items, query);
      const visible = sortMemories(filtered);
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

      for (const item of visible) {
        const isEditing = editingId === item.id;
        const card = doc.createElement("li");
        card.className = "memory-card";
        card.classList.toggle("is-pinned", item.pinned);
        card.classList.toggle("is-inferred", item.trust === "inferred");
        card.classList.toggle("is-editing", isEditing);
        card.dataset.memoryId = item.id;

        const head = doc.createElement("div");
        head.className = "memory-card-head";

        const badges = doc.createElement("div");
        badges.className = "memory-card-badges";

        const badge = doc.createElement("span");
        badge.className = `memory-kind is-${item.kind}`;
        badge.textContent = kindLabel(item.kind);
        badges.append(badge);

        if (item.pinned) {
          const pinBadge = doc.createElement("span");
          pinBadge.className = "memory-badge memory-pinned-badge";
          pinBadge.textContent = uiText("고정");
          badges.append(pinBadge);
        }

        if (item.trust === "inferred") {
          const inferredBadge = doc.createElement("span");
          inferredBadge.className = "memory-badge memory-inferred-badge";
          inferredBadge.textContent = uiText("추정");
          inferredBadge.title = uiText("대화 흐름에서 추정한 기억이에요. 수정하면 확정돼요.");
          badges.append(inferredBadge);
        }

        head.append(badges);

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

        card.append(head);

        if (isEditing) {
          const form = doc.createElement("div");
          form.className = "memory-edit-form";

          const typeSelect = doc.createElement("select");
          typeSelect.className = "memory-edit-type";
          typeSelect.setAttribute("aria-label", uiText("기억 유형"));
          const typeOptions = MEMORY_TYPE_OPTIONS.includes(editDraftType)
            ? MEMORY_TYPE_OPTIONS
            : [...MEMORY_TYPE_OPTIONS, editDraftType];
          for (const typeValue of typeOptions) {
            const opt = doc.createElement("option");
            opt.value = typeValue;
            opt.textContent = kindLabel(typeValue);
            opt.selected = typeValue === editDraftType;
            typeSelect.append(opt);
          }
          typeSelect.value = editDraftType;
          typeSelect.disabled = savingIds.has(item.id);
          typeSelect.addEventListener("change", () => {
            editDraftType = typeSelect.value;
          });

          const textInput = doc.createElement("textarea");
          textInput.className = "memory-edit-input";
          textInput.value = editDraftText;
          textInput.setAttribute("rows", "3");
          textInput.setAttribute("maxlength", String(MAX_MEMORY_TEXT_LENGTH));
          textInput.setAttribute("aria-label", uiText("기억 내용"));
          textInput.disabled = savingIds.has(item.id);
          textInput.addEventListener("input", () => {
            editDraftText = textInput.value;
          });
          textInput.addEventListener("keydown", (event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              editingId = null;
              setStatus("");
              render();
            } else if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
              event.preventDefault();
              void handleCorrect(item);
            }
          });

          const editActions = doc.createElement("div");
          editActions.className = "memory-edit-actions";

          const cancelBtn = doc.createElement("button");
          cancelBtn.type = "button";
          cancelBtn.className = "memory-action-btn memory-cancel-btn";
          cancelBtn.textContent = uiText("취소");
          cancelBtn.disabled = savingIds.has(item.id);
          cancelBtn.addEventListener("click", () => {
            editingId = null;
            setStatus("");
            render();
          });

          const saveBtn = doc.createElement("button");
          saveBtn.type = "button";
          saveBtn.className = "memory-action-btn memory-save-btn";
          saveBtn.textContent = uiText("저장");
          saveBtn.disabled = savingIds.has(item.id);
          saveBtn.addEventListener("click", () => {
            void handleCorrect(item);
          });

          editActions.append(cancelBtn, saveBtn);
          form.append(typeSelect, textInput, editActions);
          card.append(form);
        } else {
          const textEl = doc.createElement("p");
          textEl.className = "memory-card-text";
          appendHighlightedText(textEl, item.text, trimmedQuery);
          card.append(textEl);
        }

        const sourceRows = [];
        if (item.key) sourceRows.push([uiText("주제"), item.key]);
        if (item.source?.title || item.source?.sessionId) {
          sourceRows.push([uiText("대화"), item.source.title || item.source.sessionId]);
        }
        if (item.source?.author || item.author) {
          sourceRows.push([uiText("기록자"), item.source?.author || item.author]);
        }
        const sourceTime = formatRelativeTime(item.source?.ts || item.createdAt);
        if (sourceTime) sourceRows.push([uiText("기록 시각"), sourceTime]);
        if (item.trust === "inferred") {
          sourceRows.push([uiText("신뢰도"), uiText("추정 (수정·저장 시 확정)")]);
        }
        if (item.reason) sourceRows.push([uiText("사유"), item.reason]);
        if (item.source?.excerpt) sourceRows.push([uiText("근거"), item.source.excerpt]);

        if (sourceRows.length > 0) {
          const sourceDetails = doc.createElement("details");
          sourceDetails.className = "memory-source-details";
          const sourceSummary = doc.createElement("summary");
          sourceSummary.className = "memory-source-summary";
          sourceSummary.textContent = uiText("출처 보기");
          const sourceList = doc.createElement("dl");
          sourceList.className = "memory-source-list";
          for (const [label, value] of sourceRows) {
            const row = doc.createElement("div");
            row.className = "memory-source-row";
            const dt = doc.createElement("dt");
            dt.textContent = label;
            const dd = doc.createElement("dd");
            dd.textContent = value;
            row.append(dt, dd);
            sourceList.append(row);
          }
          sourceDetails.append(sourceSummary, sourceList);
          card.append(sourceDetails);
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

        const pinBtn = doc.createElement("button");
        pinBtn.type = "button";
        pinBtn.className = item.pinned ? "memory-action-btn memory-pin-btn is-active" : "memory-action-btn memory-pin-btn";
        pinBtn.textContent = item.pinned ? uiText("고정 해제") : uiText("고정");
        pinBtn.setAttribute("aria-pressed", String(item.pinned));
        pinBtn.disabled = readOnly || isBusy(item.id) || typeof api?.memoriesPin !== "function";
        pinBtn.addEventListener("click", () => {
          void handlePin(item);
        });

        const editBtn = doc.createElement("button");
        editBtn.type = "button";
        editBtn.className = "memory-action-btn memory-edit-btn";
        editBtn.textContent = uiText("수정");
        editBtn.disabled = readOnly || isEditing || isBusy(item.id) || typeof api?.memoriesCorrect !== "function";
        editBtn.addEventListener("click", () => {
          editingId = item.id;
          editDraftText = item.text;
          editDraftType = item.kind;
          setStatus("");
          render();
        });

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

        const deleteBtn = doc.createElement("button");
        deleteBtn.type = "button";
        deleteBtn.className = "memory-action-btn memory-delete-btn";
        deleteBtn.textContent = uiText("삭제");
        deleteBtn.disabled = readOnly || isBusy(item.id) || typeof api?.memoriesDelete !== "function";
        deleteBtn.addEventListener("click", () => {
          void handleDelete(item);
        });

        actions.append(pinBtn, editBtn, sourceBtn, deleteBtn);
        card.append(actions);
        list.append(card);
      }

      body.replaceChildren(list);
    }

    async function handleCorrect(item) {
      if (disposed || isBusy(item.id)) return;
      if (typeof api?.memoriesCorrect !== "function") {
        setStatus(uiText("기억을 수정할 수 없어요."), true);
        return;
      }
      const nextText = editDraftText.trim();
      if (!nextText) {
        setStatus(uiText("기억 내용을 입력해 주세요."), true);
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
          ...(item.rev !== undefined ? { rev: item.rev } : {}),
          text: nextText,
          type: editDraftType,
        });
        if (disposed || activeScope !== scope) return;
        if (!result?.ok) {
          setStatus(result?.error || uiText("기억을 수정하지 못했어요."), true);
          return;
        }
        const updated = result.memory ? normalizeMemoryItem(result.memory) : {
          ...item,
          text: nextText,
          kind: editDraftType,
          trust: "conversation",
        };
        items = items.map((entry) => (entry.id === item.id ? (updated || entry) : entry));
        editingId = null;
        setStatus(
          item.trust === "inferred" && nextText === item.text && editDraftType === item.kind
            ? uiText("기억을 확정했어요.")
            : uiText("기억을 수정했어요.")
        );
      } catch (error) {
        if (disposed) return;
        setStatus(error?.message || uiText("기억을 수정하지 못했어요."), true);
      } finally {
        savingIds.delete(item.id);
        if (!disposed) render();
      }
    }

    async function handlePin(item) {
      if (disposed || isBusy(item.id)) return;
      if (typeof api?.memoriesPin !== "function") {
        setStatus(uiText("기억 고정 상태를 바꿀 수 없어요."), true);
        return;
      }
      const nextPinned = !item.pinned;
      pinningIds.add(item.id);
      setStatus("");
      render();
      try {
        const activeScope = scope;
        const result = await api.memoriesPin({
          sessionId,
          projectId: activeScope === "project" ? currentProjectId : null,
          scope: activeScope,
          id: item.id,
          ...(item.rev !== undefined ? { rev: item.rev } : {}),
          pinned: nextPinned,
        });
        if (disposed || activeScope !== scope) return;
        if (!result?.ok) {
          setStatus(result?.error || uiText("기억 고정 상태를 바꾸지 못했어요."), true);
          return;
        }
        const updated = result.memory ? normalizeMemoryItem(result.memory) : { ...item, pinned: nextPinned };
        items = items.map((entry) => (entry.id === item.id ? (updated || entry) : entry));
        setStatus(nextPinned ? uiText("기억을 고정했어요.") : uiText("기억 고정을 해제했어요."));
      } catch (error) {
        if (disposed) return;
        setStatus(error?.message || uiText("기억 고정 상태를 바꾸지 못했어요."), true);
      } finally {
        pinningIds.delete(item.id);
        if (!disposed) render();
      }
    }

    async function handleDelete(item) {
      if (disposed || isBusy(item.id)) return;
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
        if (editingId === item.id) editingId = null;
        items = items.filter((entry) => entry.id !== item.id);
        setStatus(uiText("기억을 삭제했어요."));
      } catch (error) {
        if (disposed) return;
        setStatus(error?.message || uiText("기억을 삭제하지 못했어요."), true);
      } finally {
        deletingIds.delete(item.id);
        if (!disposed) render();
      }
    }

    async function load() {
      if (disposed) return;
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
        if (editingId && !items.some((entry) => entry.id === editingId)) editingId = null;
        setStatus("");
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
        void load();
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
