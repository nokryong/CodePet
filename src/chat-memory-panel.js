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

  function sleepActionLabel(action) {
    const normalized = String(action || "").trim().toLowerCase();
    if (normalized === "merge" || normalized === "merged") return uiText("병합");
    if (normalized === "promote" || normalized === "promoted") return uiText("승격");
    if (normalized === "correct" || normalized === "corrected" || normalized === "update" || normalized === "updated") return uiText("정정");
    if (normalized === "archive" || normalized === "archived" || normalized === "sleep") return uiText("잠듦");
    if (normalized === "restore" || normalized === "restored" || normalized === "unarchive") return uiText("되살림");
    return uiText("정리");
  }

  function normalizeScore(raw) {
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0) return null;
    if (value > 1) return Math.min(1, value / 100);
    return Math.max(0, value);
  }

  function clarityInfo(item) {
    if (!item || typeof item !== "object") return null;
    if (item.status === "archived") {
      return {
        tier: "dormant",
        label: uiText("잠듦"),
        percent: item.score !== null && item.score !== undefined ? Math.round(item.score * 100) : 0,
      };
    }
    if (item.pinned) {
      return {
        tier: "pinned",
        label: uiText("선명함"),
        percent: 100,
      };
    }
    if (item.score === null || item.score === undefined) return null;
    const percent = Math.round(item.score * 100);
    if (item.score >= 0.7) return { tier: "vivid", label: uiText("선명함"), percent };
    if (item.score >= 0.35) return { tier: "moderate", label: uiText("보통"), percent };
    return { tier: "fading", label: uiText("희미함"), percent };
  }

  function normalizeSleepTime(value) {
    if (typeof value !== "string") return "04:00";
    const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
    if (!match) return "04:00";
    return `${match[1].padStart(2, "0")}:${match[2]}`;
  }

  function normalizeSleepEntry(raw, index) {
    if (!raw || typeof raw !== "object") return null;
    const action = String(raw.action ?? raw.type ?? raw.op ?? raw.kind ?? "consolidate").trim().toLowerCase() || "consolidate";
    const id = typeof raw.id === "string" && raw.id.trim()
      ? raw.id.trim()
      : typeof raw.entryId === "string" && raw.entryId.trim()
        ? raw.entryId.trim()
        : `entry-${index}`;
    const text = String(
      raw.summary ?? raw.text ?? raw.description ?? raw.after?.text ?? raw.title ?? raw.key ?? ""
    ).trim();
    const detail = String(raw.reason ?? raw.detail ?? "").trim() || null;
    const scope = typeof raw.scope === "string" && raw.scope.trim() ? raw.scope.trim() : null;
    const memoryIds = Array.isArray(raw.memoryIds)
      ? raw.memoryIds.filter((value) => typeof value === "string" && value.trim())
      : Array.isArray(raw.ids)
        ? raw.ids.filter((value) => typeof value === "string" && value.trim())
        : typeof raw.memoryId === "string" && raw.memoryId.trim()
          ? [raw.memoryId.trim()]
          : [];
    return {
      id,
      action,
      scope,
      text: text || sleepActionLabel(action),
      detail,
      memoryIds,
      undone: Boolean(raw.undone || raw.reverted),
    };
  }

  function normalizeSleepReport(raw) {
    if (!raw || typeof raw !== "object") return null;
    const date = typeof raw.date === "string" && raw.date.trim() ? raw.date.trim() : null;
    const runId = typeof raw.runId === "string" && raw.runId.trim()
      ? raw.runId.trim()
      : typeof raw.id === "string" && raw.id.trim()
        ? raw.id.trim()
        : date;
    const rawEntries = Array.isArray(raw.entries)
      ? raw.entries
      : Array.isArray(raw.actions)
        ? raw.actions
        : Array.isArray(raw.changes)
          ? raw.changes
          : Array.isArray(raw.operations)
            ? raw.operations
            : [];
    const entries = rawEntries.map(normalizeSleepEntry).filter(Boolean);
    const ranAt = Number(raw.ranAt ?? raw.finishedAt ?? raw.completedAt ?? raw.startedAt ?? raw.ts ?? raw.updatedAt);
    const pcName = typeof raw.pcName === "string" && raw.pcName.trim()
      ? raw.pcName.trim()
      : typeof raw.deviceName === "string" && raw.deviceName.trim()
        ? raw.deviceName.trim()
        : null;
    const summaryText = typeof raw.summary === "string" && raw.summary.trim() ? raw.summary.trim() : null;
    const counts = raw.counts && typeof raw.counts === "object" ? { ...raw.counts } : null;
    const status = typeof raw.status === "string" && raw.status.trim() ? raw.status.trim().toLowerCase() : null;
    if (!date && !runId && entries.length === 0 && !summaryText && !counts) return null;
    return {
      date,
      runId,
      status,
      ranAt: Number.isFinite(ranAt) && ranAt > 0 ? ranAt : null,
      pcName,
      summaryText,
      counts,
      entries,
      undone: Boolean(raw.undone || raw.reverted || raw.undoneAt),
    };
  }

  function scopeShareInfo(scopeKey, shareMode = null) {
    const key = typeof scopeKey === "string" ? scopeKey.trim().toLowerCase() : "";
    const mode = typeof shareMode === "string" ? shareMode.trim().toLowerCase() : "";
    if (key.startsWith("shared-") || mode === "shared" || mode === "folder" || mode === "sync-folder") {
      return {
        kind: "shared",
        label: uiText("폴더 이름표로 공유"),
        description: uiText("이 폴더의 .codepet/project.json으로 구글 드라이브 등 동기화 폴더의 다른 PC와 기억을 함께 써요."),
      };
    }
    if (key.startsWith("git-") || mode === "git") {
      return {
        kind: "git",
        label: uiText("Git 저장소로 공유"),
        description: uiText("같은 Git 저장소를 여는 다른 PC와 기억이 자동으로 합쳐져요."),
      };
    }
    if (key.startsWith("local-") || mode === "local") {
      return {
        kind: "local",
        label: uiText("이 PC 전용"),
        description: uiText("Git 저장소나 폴더 이름표가 없어 이 PC에서만 기억을 보관해요."),
      };
    }
    return null;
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
    const rawStatus = typeof raw.status === "string" && raw.status.trim()
      ? raw.status.trim().toLowerCase()
      : raw.archived === true
        ? "archived"
        : "active";
    const status = rawStatus === "archived" ? "archived" : rawStatus;
    const score = normalizeScore(raw.score ?? raw.clarity ?? raw.weight);
    const rawUsageCount = Number(raw.usage?.count ?? raw.usageCount ?? raw.hits);
    const usageCount = Number.isFinite(rawUsageCount) && rawUsageCount >= 0 ? Math.floor(rawUsageCount) : null;
    const rawLastUsedAt = Number(raw.usage?.lastUsedAt ?? raw.lastUsedAt);
    const lastUsedAt = Number.isFinite(rawLastUsedAt) && rawLastUsedAt > 0 ? rawLastUsedAt : null;
    const rawArchivedAt = Number(raw.archivedAt);
    const archivedAt = Number.isFinite(rawArchivedAt) && rawArchivedAt > 0 ? rawArchivedAt : null;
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
      status,
      trust,
      pinned,
      score,
      usageCount,
      lastUsedAt,
      archivedAt,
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
    const archivedList = Array.isArray(result?.archived) ? result.archived : [];
    const seen = new Set();
    const combined = [];
    for (const entry of list) {
      const normalized = normalizeMemoryItem(entry);
      if (!normalized || seen.has(normalized.id)) continue;
      seen.add(normalized.id);
      combined.push(normalized);
    }
    for (const entry of archivedList) {
      const normalized = normalizeMemoryItem(
        entry && typeof entry === "object" && !entry.status ? { ...entry, status: "archived" } : entry
      );
      if (!normalized || seen.has(normalized.id)) continue;
      seen.add(normalized.id);
      combined.push(normalized);
    }
    return combined;
  }

  function filterMemories(items, query) {
    const trimmed = String(query || "").trim().toLowerCase();
    if (!trimmed) return items;
    const tokens = trimmed.split(/\s+/u).filter(Boolean);
    return items.filter((item) => {
      const clarity = clarityInfo(item);
      const haystack = [
        item.key || "",
        item.text,
        item.kind,
        kindLabel(item.kind),
        item.status === "archived" ? uiText("잠듦") : "",
        clarity?.label || "",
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
      confirmDelete = (message) => globalThis.codepetDialog?.confirm(message, { confirmLabel: uiText("삭제"), danger: true }) ?? false,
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
    const restoringIds = new Set();
    const undoingSleepIds = new Set();
    let editingId = null;
    let editDraftText = "";
    let editDraftType = "fact";
    let scopeKey = null;
    let shareMode = null;
    let sleepEnabled = true;
    let sleepTime = "04:00";
    let sleepRunning = false;
    let sleepSaving = false;
    let sleepSyncEnabled = null;
    let sleepError = null;
    let sleepSupported = Boolean(
      typeof api?.memorySleep?.getStatus === "function"
      || typeof api?.memorySleep?.configure === "function"
      || typeof api?.memorySleep?.runNow === "function"
      || typeof api?.memoriesSleepStatus === "function"
      || typeof api?.memoriesSleepConfigure === "function"
      || typeof api?.memoriesSleepSetSchedule === "function"
      || typeof api?.memoriesSleepRun === "function"
    );
    let sleepReport = null;
    let archivedOpen = false;
    let sleepReportOpen = false;

    function isBusy(id) {
      return deletingIds.has(id) || pinningIds.has(id) || savingIds.has(id) || restoringIds.has(id);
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
        scopeKey = null;
        shareMode = null;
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

    const sleepBar = doc.createElement("section");
    sleepBar.className = "memory-sleep-bar";
    sleepBar.setAttribute("aria-label", uiText("기억 정리 설정"));
    sleepBar.hidden = !sleepSupported;

    const sleepRow = doc.createElement("div");
    sleepRow.className = "memory-sleep-row";

    const sleepScheduleWrap = doc.createElement("div");
    sleepScheduleWrap.className = "memory-sleep-schedule";

    const sleepToggleLabel = doc.createElement("label");
    sleepToggleLabel.className = "memory-sleep-toggle-label";
    const sleepToggle = doc.createElement("input");
    sleepToggle.type = "checkbox";
    sleepToggle.className = "memory-sleep-toggle";
    sleepToggle.checked = sleepEnabled;
    const sleepToggleText = doc.createElement("span");
    sleepToggleText.textContent = uiText("매일 정리");
    sleepToggleLabel.append(sleepToggle, sleepToggleText);

    const sleepTimeInput = doc.createElement("input");
    sleepTimeInput.type = "time";
    sleepTimeInput.className = "memory-sleep-time";
    sleepTimeInput.value = sleepTime;
    sleepTimeInput.setAttribute("aria-label", uiText("매일 기억 정리 시각"));
    sleepScheduleWrap.append(sleepToggleLabel, sleepTimeInput);

    const sleepRunBtn = doc.createElement("button");
    sleepRunBtn.type = "button";
    sleepRunBtn.className = "memory-action-btn memory-sleep-run-btn";
    sleepRunBtn.textContent = uiText("지금 정리");
    sleepRow.append(sleepScheduleWrap, sleepRunBtn);

    const sleepMetaEl = doc.createElement("div");
    sleepMetaEl.className = "memory-sleep-meta";
    sleepBar.append(sleepRow, sleepMetaEl);

    const shareBar = doc.createElement("div");
    shareBar.className = "memory-share-bar";
    shareBar.hidden = true;
    const shareBadge = doc.createElement("span");
    shareBadge.className = "memory-badge memory-share-badge";
    const shareNote = doc.createElement("span");
    shareNote.className = "memory-share-note";
    shareBar.append(shareBadge, shareNote);

    const body = doc.createElement("div");
    body.className = "memory-body";

    container.append(scopeBar, shareBar, toolbar, sleepBar, metaBar, body);
    panel.replaceChildren(container);

    function setStatus(message, isError = false) {
      statusEl.textContent = message || "";
      statusEl.classList.toggle("is-error", Boolean(isError && message));
    }

    function sleepStatusApi() {
      if (typeof api?.memorySleep?.getStatus === "function") return api.memorySleep.getStatus;
      if (typeof api?.memoriesSleepStatus === "function") return api.memoriesSleepStatus;
      return null;
    }

    function sleepConfigureApi() {
      if (typeof api?.memorySleep?.configure === "function") return api.memorySleep.configure;
      if (typeof api?.memoriesSleepConfigure === "function") return api.memoriesSleepConfigure;
      if (typeof api?.memoriesSleepSetSchedule === "function") return api.memoriesSleepSetSchedule;
      return null;
    }

    function sleepRunApi() {
      if (typeof api?.memorySleep?.runNow === "function") return api.memorySleep.runNow;
      if (typeof api?.memoriesSleepRun === "function") return api.memoriesSleepRun;
      return null;
    }

    function sleepUndoApi() {
      if (typeof api?.memorySleep?.undo === "function") return api.memorySleep.undo;
      if (typeof api?.memoriesSleepUndo === "function") return api.memoriesSleepUndo;
      return null;
    }

    function sleepSupportsEntryUndo() {
      return typeof api?.memoriesSleepUndo === "function" && typeof api?.memorySleep?.undo !== "function";
    }

    function sleepSubscribeApi() {
      if (typeof api?.memorySleep?.onChange === "function") return api.memorySleep.onChange;
      if (typeof api?.onMemorySleepUpdated === "function") return api.onMemorySleepUpdated;
      return null;
    }

    function restoreApi() {
      if (typeof api?.memoriesRestore === "function") return api.memoriesRestore;
      if (typeof api?.memoriesUnarchive === "function") return api.memoriesUnarchive;
      return null;
    }

    function applySleepState(raw) {
      if (!raw || typeof raw !== "object") return;
      sleepSupported = true;
      if (typeof raw.enabled === "boolean") sleepEnabled = raw.enabled;
      const rawTime = raw.time ?? raw.scheduleTime ?? raw.hourMinute;
      if (typeof rawTime === "string" && rawTime.trim()) sleepTime = normalizeSleepTime(rawTime);
      if (typeof raw.running === "boolean") sleepRunning = raw.running;
      if (typeof raw.syncEnabled === "boolean") sleepSyncEnabled = raw.syncEnabled;
      if (raw.error !== undefined) {
        sleepError = typeof raw.error === "string" && raw.error.trim() ? raw.error.trim() : null;
      }
      const rawReport = raw.lastReport ?? raw.report ?? raw.latestReport;
      if (rawReport !== undefined) {
        sleepReport = normalizeSleepReport(rawReport);
      } else if (Array.isArray(raw.history)) {
        const latest = raw.history.find((entry) => entry && (entry.status === "done" || entry.status === "failed"))
          || raw.history[0]
          || null;
        sleepReport = normalizeSleepReport(latest);
      }
    }

    function updateShareBar() {
      const info = scope === "project" ? scopeShareInfo(scopeKey, shareMode) : null;
      shareBar.hidden = !info;
      if (!info) return;
      shareBar.dataset.shareKind = info.kind;
      shareBadge.className = `memory-badge memory-share-badge is-${info.kind}`;
      shareBadge.textContent = info.label;
      shareNote.textContent = info.description;
    }

    function updateSleepBar() {
      sleepBar.hidden = !sleepSupported;
      if (!sleepSupported) return;
      const canConfigure = !readOnly && !sleepSaving && typeof sleepConfigureApi() === "function";
      const canRun = !readOnly && !sleepRunning && typeof sleepRunApi() === "function";
      sleepToggle.checked = sleepEnabled;
      sleepToggle.disabled = !canConfigure;
      sleepTimeInput.value = sleepTime;
      sleepTimeInput.disabled = !canConfigure || !sleepEnabled;
      sleepRunBtn.disabled = !canRun;
      sleepRunBtn.textContent = sleepRunning ? uiText("정리 중…") : uiText("지금 정리");
      sleepRunBtn.classList.toggle("is-running", sleepRunning);

      const metaParts = [];
      metaParts.push(sleepEnabled ? uiText`매일 ${sleepTime} 자동 정리` : uiText("매일 자동 정리 꺼짐"));
      if (sleepSyncEnabled === false) metaParts.push(uiText("일정과 내역은 이 PC에만 저장해요."));
      metaParts.push(uiText("AI 정리 시 후보 기억을 Codex CLI에 보내요."));
      if (sleepReport?.date) {
        metaParts.push(uiText`최근 정리 ${sleepReport.date}`);
      }
      if (sleepError) {
        metaParts.push(sleepError);
      }
      sleepMetaEl.textContent = metaParts.join(" · ");
      sleepMetaEl.classList.toggle("is-error", Boolean(sleepError));
    }

    function buildSleepReportCard() {
      if (!sleepReport) return null;
      const details = doc.createElement("details");
      details.className = "memory-sleep-report";
      if (sleepReport.undone) details.classList.add("is-undone");
      details.open = sleepReportOpen;
      details.addEventListener("toggle", () => {
        sleepReportOpen = Boolean(details.open);
      });

      const summary = doc.createElement("summary");
      summary.className = "memory-sleep-report-summary";

      const titleSpan = doc.createElement("span");
      titleSpan.className = "memory-sleep-report-title";
      titleSpan.textContent = sleepReport.date
        ? uiText`어젯밤 정리 내역 · ${sleepReport.date}`
        : uiText("어젯밤 정리 내역");
      summary.append(titleSpan);

      const countsWrap = doc.createElement("span");
      countsWrap.className = "memory-sleep-report-counts";
      if (sleepReport.undone) {
        const badge = doc.createElement("span");
        badge.className = "memory-badge memory-sleep-undone-badge";
        badge.textContent = uiText("되돌림 완료");
        countsWrap.append(badge);
      } else {
        const countsMap = new Map();
        if (sleepReport.counts) {
          for (const [key, val] of Object.entries(sleepReport.counts)) {
            const num = Number(val);
            if (Number.isFinite(num) && num > 0) countsMap.set(key, Math.floor(num));
          }
        }
        if (countsMap.size === 0) {
          for (const entry of sleepReport.entries) {
            countsMap.set(entry.action, (countsMap.get(entry.action) || 0) + 1);
          }
        }
        for (const [action, count] of countsMap.entries()) {
          const pill = doc.createElement("span");
          pill.className = "memory-badge memory-sleep-count-badge";
          const label = sleepActionLabel(action);
          pill.textContent = uiText`${label} ${count}건`;
          countsWrap.append(pill);
        }
      }
      summary.append(countsWrap);
      details.append(summary);

      const reportBody = doc.createElement("div");
      reportBody.className = "memory-sleep-report-body";

      if (sleepReport.summaryText) {
        const summaryP = doc.createElement("p");
        summaryP.className = "memory-sleep-report-note";
        summaryP.textContent = sleepReport.summaryText;
        reportBody.append(summaryP);
      }

      if (sleepReport.entries.length === 0) {
        const emptyP = doc.createElement("p");
        emptyP.className = "memory-sleep-report-note";
        emptyP.textContent = uiText("정리 내역이 없어요.");
        reportBody.append(emptyP);
      } else {
        const entryList = doc.createElement("ul");
        entryList.className = "memory-sleep-entry-list";
        const canUndoEntry = !readOnly && sleepSupportsEntryUndo();

        for (const entry of sleepReport.entries) {
          const row = doc.createElement("li");
          row.className = "memory-sleep-entry";
          row.classList.toggle("is-undone", entry.undone || sleepReport.undone);
          row.dataset.sleepEntryId = entry.id;

          const rowMain = doc.createElement("div");
          rowMain.className = "memory-sleep-entry-main";

          const actionBadge = doc.createElement("span");
          actionBadge.className = `memory-badge memory-sleep-action is-${entry.action}`;
          actionBadge.textContent = sleepActionLabel(entry.action);
          rowMain.append(actionBadge);

          const textSpan = doc.createElement("span");
          textSpan.className = "memory-sleep-entry-text";
          textSpan.textContent = entry.text;
          rowMain.append(textSpan);

          if (entry.undone && !sleepReport.undone) {
            const undoneTag = doc.createElement("span");
            undoneTag.className = "memory-badge memory-sleep-undone-badge";
            undoneTag.textContent = uiText("되돌림");
            rowMain.append(undoneTag);
          }

          row.append(rowMain);

          if (canUndoEntry && !sleepReport.undone && !entry.undone) {
            const undoEntryBtn = doc.createElement("button");
            undoEntryBtn.type = "button";
            undoEntryBtn.className = "memory-action-btn memory-sleep-undo-entry-btn";
            undoEntryBtn.textContent = uiText("되돌리기");
            undoEntryBtn.disabled = undoingSleepIds.has(entry.id) || undoingSleepIds.has("__all__");
            undoEntryBtn.addEventListener("click", () => {
              void handleSleepUndo(entry.id);
            });
            row.append(undoEntryBtn);
          }

          entryList.append(row);
        }
        reportBody.append(entryList);
      }

      if (!readOnly && !sleepReport.undone && typeof sleepUndoApi() === "function") {
        const footer = doc.createElement("div");
        footer.className = "memory-sleep-report-actions";
        const undoAllBtn = doc.createElement("button");
        undoAllBtn.type = "button";
        undoAllBtn.className = "memory-action-btn memory-sleep-undo-all-btn";
        undoAllBtn.textContent = uiText("전체 되돌리기");
        undoAllBtn.disabled = undoingSleepIds.size > 0;
        undoAllBtn.addEventListener("click", () => {
          void handleSleepUndo(null);
        });
        footer.append(undoAllBtn);
        reportBody.append(footer);
      }

      details.append(reportBody);
      return details;
    }

    function buildMemoryCard(item, trimmedQuery) {
      const isArchived = item.status === "archived";
      const isEditing = !isArchived && editingId === item.id;
      const clarity = clarityInfo(item);
      const card = doc.createElement("li");
      card.className = "memory-card";
      card.classList.toggle("is-pinned", item.pinned);
      card.classList.toggle("is-inferred", item.trust === "inferred");
      card.classList.toggle("is-editing", isEditing);
      card.classList.toggle("is-archived", isArchived);
      if (clarity) card.classList.add(`is-clarity-${clarity.tier}`);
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

      if (isArchived) {
        const archivedBadge = doc.createElement("span");
        archivedBadge.className = "memory-badge memory-archived-badge";
        archivedBadge.textContent = uiText("잠듦");
        badges.append(archivedBadge);
      } else if (clarity && item.score !== null) {
        const clarityEl = doc.createElement("span");
        clarityEl.className = `memory-clarity is-${clarity.tier}`;
        clarityEl.dataset.clarityTier = clarity.tier;
        clarityEl.dataset.clarityPercent = String(clarity.percent);
        clarityEl.title = item.usageCount !== null && item.usageCount > 0
          ? uiText`선명도 ${clarity.percent}% · ${item.usageCount}회 회상`
          : uiText`선명도 ${clarity.percent}%`;

        const track = doc.createElement("span");
        track.className = "memory-clarity-track";
        track.setAttribute("aria-hidden", "true");
        const fill = doc.createElement("span");
        fill.className = "memory-clarity-fill";
        if (fill.style) fill.style.width = `${clarity.percent}%`;
        track.append(fill);

        const label = doc.createElement("span");
        label.className = "memory-clarity-label";
        label.textContent = clarity.label;

        clarityEl.append(track, label);
        badges.append(clarityEl);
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
      if (clarity && item.score !== null) {
        sourceRows.push([uiText("선명도"), `${clarity.percent}% (${clarity.label})`]);
      }
      if (item.usageCount !== null && item.usageCount > 0) {
        sourceRows.push([uiText("회상 횟수"), uiText`${item.usageCount}회`]);
      }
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

      if (isArchived) {
        const restoreBtn = doc.createElement("button");
        restoreBtn.type = "button";
        restoreBtn.className = "memory-action-btn memory-restore-btn";
        restoreBtn.textContent = uiText("되살리기");
        restoreBtn.disabled = readOnly || isBusy(item.id) || typeof restoreApi() !== "function";
        restoreBtn.addEventListener("click", () => {
          void handleRestore(item);
        });
        actions.append(restoreBtn, sourceBtn, deleteBtn);
      } else {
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

        actions.append(pinBtn, editBtn, sourceBtn, deleteBtn);
      }

      card.append(actions);
      return card;
    }

    function render() {
      if (disposed) return;
      updateShareBar();
      updateSleepBar();
      const trimmedQuery = query.trim();
      const filtered = serverQuery === trimmedQuery ? items : filterMemories(items, query);
      const activeVisible = sortMemories(filtered.filter((item) => item.status !== "archived"));
      const archivedVisible = filtered.filter((item) => item.status === "archived");
      const totalVisible = activeVisible.length + archivedVisible.length;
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

      if (trimmedQuery) {
        countEl.textContent = uiText`검색 결과 ${totalVisible}개`;
      } else if (archivedVisible.length > 0) {
        countEl.textContent = uiText`기억 ${activeVisible.length}개 · 잠듦 ${archivedVisible.length}개`;
      } else {
        countEl.textContent = uiText`기억 ${activeVisible.length}개`;
      }

      const bodyNodes = [];
      const reportCard = buildSleepReportCard();
      if (reportCard) bodyNodes.push(reportCard);

      if (totalVisible === 0) {
        bodyNodes.push(
          notice(
            trimmedQuery
              ? uiText("일치하는 기억이 없어요.")
              : scope === "user"
                ? uiText("아직 저장된 개인 기억이 없어요. 평소처럼 대화하면 에이전트들이 취향과 규칙을 알아서 기억해요.")
                : uiText("아직 저장된 기억이 없어요. 대화하면 에이전트들이 중요한 내용을 알아서 기억해요.")
          )
        );
        body.replaceChildren(...bodyNodes);
        return;
      }

      if (activeVisible.length > 0) {
        const list = doc.createElement("ul");
        list.className = "memory-list";
        list.setAttribute("aria-label", scope === "user" ? uiText("개인 기억 목록") : uiText("프로젝트 기억 목록"));
        for (const item of activeVisible) {
          list.append(buildMemoryCard(item, trimmedQuery));
        }
        bodyNodes.push(list);
      } else if (archivedVisible.length > 0 && !trimmedQuery) {
        bodyNodes.push(notice(uiText("활성 기억이 없어요. 아래 잠든 기억에서 필요한 항목을 되살릴 수 있어요.")));
      }

      if (archivedVisible.length > 0) {
        const archivedDetails = doc.createElement("details");
        archivedDetails.className = "memory-archived-section";
        archivedDetails.open = Boolean(trimmedQuery) || archivedOpen;
        archivedDetails.addEventListener("toggle", () => {
          if (!trimmedQuery) archivedOpen = Boolean(archivedDetails.open);
        });

        const archivedSummary = doc.createElement("summary");
        archivedSummary.className = "memory-archived-summary";
        archivedSummary.textContent = uiText`잠든 기억 ${archivedVisible.length}개`;

        const archivedList = doc.createElement("ul");
        archivedList.className = "memory-list memory-archived-list";
        archivedList.setAttribute("aria-label", uiText("잠든 기억 목록"));
        for (const item of archivedVisible) {
          archivedList.append(buildMemoryCard(item, trimmedQuery));
        }

        archivedDetails.append(archivedSummary, archivedList);
        bodyNodes.push(archivedDetails);
      }

      body.replaceChildren(...bodyNodes);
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
      if (!(await confirmDelete(uiText("이 기억을 삭제할까요?"))) || disposed || isBusy(item.id)) return;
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

    async function handleRestore(item) {
      if (disposed || isBusy(item.id)) return;
      const fn = restoreApi();
      if (typeof fn !== "function") {
        setStatus(uiText("잠든 기억을 되살릴 수 없어요."), true);
        return;
      }
      restoringIds.add(item.id);
      setStatus("");
      render();
      try {
        const activeScope = scope;
        const result = await fn({
          sessionId,
          projectId: activeScope === "project" ? currentProjectId : null,
          scope: activeScope,
          id: item.id,
          ...(item.rev !== undefined ? { rev: item.rev } : {}),
        });
        if (disposed || activeScope !== scope) return;
        if (!result?.ok) {
          setStatus(result?.error || uiText("잠든 기억을 되살리지 못했어요."), true);
          return;
        }
        const updated = result.memory
          ? normalizeMemoryItem(result.memory)
          : { ...item, status: "active", archivedAt: null };
        items = items.map((entry) => (entry.id === item.id ? (updated || entry) : entry));
        setStatus(uiText("잠든 기억을 되살렸어요."));
      } catch (error) {
        if (disposed) return;
        setStatus(error?.message || uiText("잠든 기억을 되살리지 못했어요."), true);
      } finally {
        restoringIds.delete(item.id);
        if (!disposed) render();
      }
    }

    async function handleSleepConfigure(nextEnabled, nextTime) {
      if (disposed || sleepSaving) return;
      const fn = sleepConfigureApi();
      if (typeof fn !== "function") return;
      const prevEnabled = sleepEnabled;
      const prevTime = sleepTime;
      const normalizedTime = normalizeSleepTime(nextTime);
      sleepEnabled = Boolean(nextEnabled);
      sleepTime = normalizedTime;
      sleepSaving = true;
      setStatus("");
      render();
      try {
        const result = await fn({ enabled: sleepEnabled, time: sleepTime });
        if (disposed) return;
        if (!result?.ok) {
          sleepEnabled = prevEnabled;
          sleepTime = prevTime;
          setStatus(result?.error || uiText("정리 시각을 저장하지 못했어요."), true);
          return;
        }
        applySleepState(result.sleep || result);
        setStatus(uiText("정리 시각을 저장했어요."));
      } catch (error) {
        if (disposed) return;
        sleepEnabled = prevEnabled;
        sleepTime = prevTime;
        setStatus(error?.message || uiText("정리 시각을 저장하지 못했어요."), true);
      } finally {
        sleepSaving = false;
        if (!disposed) render();
      }
    }

    async function handleSleepRun() {
      if (disposed || sleepRunning) return;
      const fn = sleepRunApi();
      if (typeof fn !== "function") {
        setStatus(uiText("기억 정리를 실행할 수 없어요."), true);
        return;
      }
      sleepRunning = true;
      setStatus("");
      render();
      try {
        const activeScope = scope;
        const result = await fn({
          sessionId,
          projectId: activeScope === "project" ? currentProjectId : null,
          scope: activeScope,
        });
        if (disposed) return;
        if (!result?.ok) {
          setStatus(result?.error || uiText("기억 정리를 실행하지 못했어요."), true);
          return;
        }
        applySleepState(result.sleep || result);
        if (result.report || result.lastReport) {
          sleepReport = normalizeSleepReport(result.report || result.lastReport);
        }
        if (sleepReport) sleepReportOpen = true;
        sleepRunning = false;
        await load({ keepStatus: true });
        if (!disposed) {
          setStatus(sleepError || uiText("기억 정리를 완료했어요."), Boolean(sleepError));
          render();
        }
      } catch (error) {
        if (disposed) return;
        setStatus(error?.message || uiText("기억 정리를 실행하지 못했어요."), true);
      } finally {
        sleepRunning = false;
        if (!disposed) render();
      }
    }

    async function handleSleepUndo(entryId) {
      if (disposed || !sleepReport) return;
      const fn = sleepUndoApi();
      if (typeof fn !== "function") {
        setStatus(uiText("정리 내역을 되돌릴 수 없어요."), true);
        return;
      }
      const key = entryId || "__all__";
      if (undoingSleepIds.has(key) || undoingSleepIds.has("__all__")) return;
      undoingSleepIds.add(key);
      setStatus("");
      render();
      try {
        const result = await fn({
          date: sleepReport.date,
          runId: sleepReport.runId,
          ...(entryId ? { entryId } : {}),
        });
        if (disposed) return;
        if (!result?.ok) {
          setStatus(result?.error || uiText("정리 내역을 되돌리지 못했어요."), true);
          return;
        }
        if (result.sleep || Array.isArray(result.history)) {
          applySleepState(result.sleep || result);
        } else if (result.report || result.lastReport) {
          sleepReport = normalizeSleepReport(result.report || result.lastReport);
        } else if (entryId) {
          sleepReport = {
            ...sleepReport,
            entries: sleepReport.entries.map((entry) =>
              entry.id === entryId ? { ...entry, undone: true } : entry
            ),
          };
          if (sleepReport.entries.every((entry) => entry.undone)) {
            sleepReport = { ...sleepReport, undone: true };
          }
        } else {
          sleepReport = {
            ...sleepReport,
            undone: true,
            entries: sleepReport.entries.map((entry) => ({ ...entry, undone: true })),
          };
        }
        await load({ keepStatus: true });
        if (!disposed) {
          setStatus(uiText("정리 내역을 되돌렸어요."));
          render();
        }
      } catch (error) {
        if (disposed) return;
        setStatus(error?.message || uiText("정리 내역을 되돌리지 못했어요."), true);
      } finally {
        undoingSleepIds.delete(key);
        if (!disposed) render();
      }
    }

    async function loadSleepStatus() {
      const fn = sleepStatusApi();
      if (disposed || typeof fn !== "function") return;
      try {
        const result = await fn({
          sessionId,
          projectId: scope === "project" ? currentProjectId : null,
          scope,
        });
        if (disposed || !result?.ok) return;
        applySleepState(result.sleep || result);
        render();
      } catch {
        // Keep existing UI state if sleep status fails transiently.
      }
    }

    async function load({ keepStatus = false } = {}) {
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
          includeArchived: true,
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
        scopeKey = typeof result.scopeKey === "string" && result.scopeKey.trim() ? result.scopeKey.trim() : null;
        shareMode = typeof result.shareMode === "string" && result.shareMode.trim()
          ? result.shareMode.trim()
          : typeof result.scopeKind === "string" && result.scopeKind.trim()
            ? result.scopeKind.trim()
            : null;
        readOnly = Boolean(result.readOnly);
        if (result.sleep && typeof result.sleep === "object") {
          applySleepState(result.sleep);
        }
        if (result.sleepReport) {
          sleepReport = normalizeSleepReport(result.sleepReport);
        }
        serverQuery = requestedQuery;
        items = extractItems(result);
        if (editingId && !items.some((entry) => entry.id === editingId && entry.status !== "archived")) editingId = null;
        if (!keepStatus) setStatus("");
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
      void loadSleepStatus();
    });

    sleepToggle.addEventListener("change", () => {
      void handleSleepConfigure(sleepToggle.checked, sleepTimeInput.value || sleepTime);
    });

    sleepTimeInput.addEventListener("change", () => {
      if (!sleepTimeInput.value) return;
      void handleSleepConfigure(sleepToggle.checked, sleepTimeInput.value);
    });

    sleepRunBtn.addEventListener("click", () => {
      void handleSleepRun();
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

    const sleepSub = sleepSubscribeApi();
    const unsubscribeSleep = typeof sleepSub === "function"
      ? sleepSub((payload) => {
        if (disposed) return;
        if (payload && typeof payload === "object") {
          applySleepState(payload.sleep || payload);
        }
        void load({ keepStatus: true });
      })
      : () => {};

    const ready = Promise.all([load(), loadSleepStatus()]);

    return {
      ready,
      reload: () => {
        void loadSleepStatus();
        return load();
      },
      dispose: () => {
        if (disposed) return;
        disposed = true;
        clearTimer();
        if (typeof unsubscribe === "function") unsubscribe();
        if (typeof unsubscribeSleep === "function") unsubscribeSleep();
      },
    };
  }

  return {
    kindLabel,
    sleepActionLabel,
    clarityInfo,
    scopeShareInfo,
    normalizeSleepReport,
    normalizeMemoryItem,
    filterMemories,
    mountMemoryPanel,
  };
});
