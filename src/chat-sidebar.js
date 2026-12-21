// 채팅 창: 세션 사이드바 렌더링·검색 결과·드래그 정렬
// --- 세션 사이드바 ---
function normalizeSessionSearchQuery(value) {
  return String(value || "").replace(/\s+/gu, " ").trim();
}

function formatRelativeTime(ts) {
  if (!ts) return "";
  const diff = Date.now() - ts;
  if (diff < 60_000) return uiText("방금");
  if (diff < 3_600_000) return uiText`${Math.floor(diff / 60_000)}분 전`;
  if (diff < 86_400_000) return uiText`${Math.floor(diff / 3_600_000)}시간 전`;
  return new Date(ts).toLocaleDateString(globalThis.codepetI18n.locale);
}

function baseName(dirPath) {
  const parts = String(dirPath || "").split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || dirPath || "";
}

function appendHighlightedText(container, value, query) {
  const text = String(value || "");
  const needle = normalizeSessionSearchQuery(query);
  if (!needle) {
    container.textContent = text;
    return;
  }

  const foldedText = text.toLowerCase();
  const foldedNeedle = needle.toLowerCase();
  let cursor = 0;
  let matchIndex = foldedText.indexOf(foldedNeedle);
  while (matchIndex >= 0) {
    if (matchIndex > cursor) {
      container.append(document.createTextNode(text.slice(cursor, matchIndex)));
    }
    const mark = document.createElement("mark");
    mark.textContent = text.slice(matchIndex, matchIndex + needle.length);
    container.append(mark);
    cursor = matchIndex + needle.length;
    matchIndex = foldedText.indexOf(foldedNeedle, cursor);
  }
  if (cursor < text.length) container.append(document.createTextNode(text.slice(cursor)));
}

function renderSessionSearchState(text) {
  const item = document.createElement("li");
  item.className = "session-search-state";
  item.textContent = text;
  sessionListEl.append(item);
}

function renderSessionSearchResults() {
  sessionListEl.setAttribute("aria-label", uiText("스레드 검색 결과"));
  sessionListEl.setAttribute("aria-busy", String(sessionSearchLoading));
  if (sessionSearchLoading) {
    renderSessionSearchState(uiText("검색 중…"));
    return;
  }
  if (sessionSearchFailed) {
    renderSessionSearchState(uiText("검색하지 못했습니다."));
    return;
  }
  if (sessionSearchResults.length === 0) {
    renderSessionSearchState(uiText("일치하는 메시지가 없습니다."));
    return;
  }

  for (const result of sessionSearchResults) {
    const item = document.createElement("li");
    item.className = "session-search-result";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "session-search-result-button";
    button.addEventListener("click", () => selectSession(result.sessionId));

    const titleLine = document.createElement("span");
    titleLine.className = "session-search-result-title";
    const title = document.createElement("strong");
    title.textContent = result.title || uiText("스레드");
    const time = document.createElement("span");
    time.textContent = formatRelativeTime(result.ts);
    titleLine.append(title, time);

    const snippet = document.createElement("span");
    snippet.className = "session-search-result-snippet";
    appendHighlightedText(snippet, result.snippet, sessionSearchQuery);
    button.append(titleLine, snippet);
    item.append(button);
    sessionListEl.append(item);
  }
}

function renderSidebarAttention() {
  const collapsed = appEl.classList.contains("is-sidebar-collapsed");
  const count = sessions.filter(entry => sessionRowState(entry)?.key && entry.status !== "interrupted").length;
  if (count) sidebarToggle.dataset.attentionCount = String(Math.min(count, 99));
  else delete sidebarToggle.dataset.attentionCount;
  const label = collapsed ? uiText("스레드 사이드바 펼치기") : uiText("스레드 사이드바 접기");
  const summary = count ? uiText`작업 상태가 있는 스레드 ${count}개` : "";
  sidebarToggle.title = [label, summary].filter(Boolean).join(" · ");
  sidebarToggle.setAttribute("aria-label", sidebarToggle.title);
}

function renderSessions() {
  renderSidebarAttention();
  // Session activity may arrive during an active drag. Keep the rows alive until it ends.
  if (sidebarDrag?.active) {
    sidebarRenderPending = true;
    return;
  }
  sidebarRenderPending = false;
  sessionListEl.textContent = "";
  if (sessionSearchQuery) {
    renderSessionSearchResults();
    return;
  }
  sessionListEl.setAttribute("aria-label", uiText("스레드 목록"));
  sessionListEl.removeAttribute("aria-busy");
  const { STANDALONE, orderEntries, threadGroup } = sidebarOrdering;
  const projectById = new Map(projects.map((project) => [project.id, project]));
  const threadsByGroup = new Map([[STANDALONE, []], ...projects.map(({ id }) => [id, []])]);
  const archivedByProject = new Map([[STANDALONE, []], ...projects.map(({ id }) => [id, []])]);
  const archivedByFolder = new Map();
  const pinnedIds = new Set(sidebarLayout.pinned);
  const pinnedThreads = [];
  const runningProjects = new Set();
  for (const entry of sessions) {
    if (entry.status === "running" && entry.projectId) runningProjects.add(entry.projectId);
    if (entry.archived) {
      const project = projectById.get(entry.projectId);
      const hasFolder = Boolean(project && entry.folderId && (project.folders || []).some((folder) => folder.id === entry.folderId));
      if (hasFolder) {
        const folderKey = `${project.id}:${entry.folderId}`;
        if (!archivedByFolder.has(folderKey)) archivedByFolder.set(folderKey, []);
        archivedByFolder.get(folderKey).push(entry);
      } else {
        archivedByProject.get(project ? project.id : STANDALONE).push(entry);
      }
    } else if (pinnedIds.has(entry.id)) {
      pinnedThreads.push(entry);
    } else {
      const project = projectById.get(entry.projectId);
      // Old hosts and stale snapshots can omit the folder catalog.
      const group = project && entry.folderId && !project.folders?.some(folder => folder.id === entry.folderId)
        ? project.id : threadGroup(entry, projectById);
      if (!threadsByGroup.has(group)) threadsByGroup.set(group, []);
      threadsByGroup.get(group).push(entry);
    }
  }
  const fragment = document.createDocumentFragment();
  if (pinnedThreads.length) {
    fragment.append(makeSidebarSection(uiText("고정한 대화")));
    for (const entry of orderEntries(pinnedThreads, sidebarLayout.pinned)) {
      fragment.append(makeSessionItem(entry, "pinned", projectById.get(entry.projectId)));
    }
  }
  fragment.append(makeSidebarSection(uiText("프로젝트")));
  for (const project of orderEntries(projects, sidebarLayout.projects)) {
    const ordered = (group) => orderEntries(threadsByGroup.get(group) || [], sidebarLayout.threads[group]);
    const folders = (project.folders || []).map((folder) => ({ folder, group: `${project.id}:${folder.id}` }));
    fragment.append(makeProjectGroup(project, {
      running: runningProjects.has(project.id),
      root: ordered(project.id),
      folders: folders.map(({ folder, group }) => ({
        folder,
        group,
        threads: ordered(group),
        archived: archivedByFolder.get(group) || [],
      })),
      archived: archivedByProject.get(project.id),
    }));
  }
  fragment.append(makeSidebarSection(uiText("채팅")));
  for (const entry of orderEntries(threadsByGroup.get(STANDALONE), sidebarLayout.threads[STANDALONE])) {
    fragment.append(makeSessionItem(entry, STANDALONE));
  }
  const standaloneArchive = makeArchiveSection(STANDALONE, archivedByProject.get(STANDALONE));
  if (standaloneArchive) fragment.append(standaloneArchive);
  sessionListEl.append(fragment);
}

async function updateSidebar(action) {
  const result = await call(window.chatApi.updateSidebar(action));
  if (!result?.sidebarLayout) return;
  sidebarLayout = result.sidebarLayout;
  renderSessions();
}

function animateSidebarRows(selector, previousRects) {
  const moves = Array.from(sessionListEl.querySelectorAll(selector), (row) => {
    const before = previousRects.get(row.dataset.sidebarOrderId);
    const after = row.getBoundingClientRect();
    return { row, x: before?.left - after.left, y: before?.top - after.top };
  });
  for (const { row, x, y } of moves) {
    if (!(Math.hypot(x, y) >= 1)) continue;
    row.animate([{ transform: `translate(${x}px, ${y}px)` }, { transform: "none" }],
      { id: "sidebar-reorder", duration: 180, easing: "cubic-bezier(0.2, 0.7, 0.3, 1)" });
  }
}

function startSidebarPreview(drag) {
  for (const animation of sessionListEl.getAnimations({ subtree: true })) {
    if (animation.id === "sidebar-reorder") animation.cancel();
  }
  const bounds = sessionListEl.getBoundingClientRect();
  const top = bounds.top - sessionListEl.scrollTop;
  drag.slots = Array.from(sessionListEl.querySelectorAll(drag.selector), (row) => {
    const rect = row.getBoundingClientRect();
    const anchor = row.querySelector(".project-head") || row;
    const anchorRect = anchor === row ? rect : anchor.getBoundingClientRect();
    return {
      row,
      id: row.dataset.sidebarOrderId,
      top: rect.top - top,
      height: rect.height,
      midpoint: anchorRect.top - top + anchorRect.height / 2,
    };
  });
  drag.sourceIndex = drag.slots.findIndex(({ row }) => row === drag.row);
  if (drag.sourceIndex < 0) return false;
  drag.siblings = drag.slots.filter(({ row }) => row !== drag.row);
  const source = drag.slots[drag.sourceIndex];
  const neighbor = drag.slots[drag.sourceIndex + 1];
  const previous = drag.slots[drag.sourceIndex - 1];
  drag.extent = neighbor ? neighbor.top - source.top
    : source.height + (previous ? source.top - previous.top - previous.height : 0);

  const rect = drag.handleRow.getBoundingClientRect();
  drag.grabX = drag.startX - rect.left;
  drag.grabY = drag.startY - rect.top;
  const preview = document.createElement("div");
  preview.className = "sidebar-drag-preview";
  preview.inert = true;
  preview.setAttribute("aria-hidden", "true");
  preview.style.width = `${rect.width}px`;
  const content = drag.handleRow.cloneNode(true);
  content.removeAttribute("data-sidebar-order-group");
  content.removeAttribute("data-sidebar-order-id");
  preview.append(content);
  document.body.append(preview);
  drag.preview = preview;
  drag.row.classList.add("is-sidebar-dragging");
  for (const { row } of drag.slots) {
    row.classList.add("sidebar-preview-row");
    if (drag.animate) row.classList.add("sidebar-preview-moving");
  }
  document.body.classList.add("is-sidebar-reordering");
  return true;
}

function finishSidebarDrag() {
  const drag = sidebarDrag;
  if (!drag) return;
  drag.events.abort();
  if (drag.frame) cancelAnimationFrame(drag.frame);
  sidebarDrag = null;
  // A click still needs its original target after pointerup.
  if (!drag.preview) return;
  const previousRects = drag.animate && new Map(drag.slots.map(({ row, id }) => [id,
    (row === drag.row ? drag.preview : row).getBoundingClientRect()]));
  drag.preview.remove();
  for (const { row } of drag.slots) {
    row.classList.remove("sidebar-preview-row", "sidebar-preview-moving", "is-sidebar-dragging");
    row.style.removeProperty("--sidebar-preview-offset");
  }
  document.body.classList.remove("is-sidebar-reordering");
  if (sidebarRenderPending) renderSessions();
  if (previousRects) animateSidebarRows(drag.selector, previousRects);
}

function renderSidebarPreview(drag, bounds) {
  const { slots, sourceIndex, siblings, extent } = drag;
  const y = drag.y - bounds.top + sessionListEl.scrollTop;
  const last = slots.at(-1);
  const inside = !storeReadOnly && drag.x >= bounds.left && drag.x <= bounds.right
    && drag.y >= bounds.top && drag.y <= bounds.bottom && y >= slots[0].top && y <= last.top + last.height;
  let index = sourceIndex;
  if (inside && siblings.length) {
    index = siblings.findIndex(({ midpoint }) => y < midpoint);
    if (index < 0) index = siblings.length;
  }
  const offset = index < sourceIndex ? slots[index].top - slots[sourceIndex].top
    : index > sourceIndex ? slots[index].top + slots[index].height - slots[sourceIndex].top - slots[sourceIndex].height : 0;
  if (drag.index !== index) {
    slots.forEach(({ row }, position) => {
      const shift = position === sourceIndex ? offset
        : index < sourceIndex && position >= index && position < sourceIndex ? extent
        : index > sourceIndex && position > sourceIndex && position <= index ? -extent : 0;
      row.style.setProperty("--sidebar-preview-offset", `${shift}px`);
    });
    drag.index = index;
  }
  drag.placement = index === sourceIndex ? null
    : { targetId: (siblings[index] || siblings.at(-1)).id, before: index < siblings.length };
  drag.preview.classList.toggle("is-outside-group", !inside);
  drag.preview.style.transform = `translate3d(${drag.x - drag.grabX}px, ${drag.y - drag.grabY}px, 0)`;
}

function updateSidebarDrop(scroll = true) {
  const drag = sidebarDrag;
  if (drag.frame) cancelAnimationFrame(drag.frame);
  drag.frame = 0;
  const bounds = sessionListEl.getBoundingClientRect();
  const inside = drag.x >= bounds.left && drag.x <= bounds.right && drag.y >= bounds.top && drag.y <= bounds.bottom;
  if (scroll && inside) {
    const direction = drag.y < bounds.top + 24 ? -1 : drag.y > bounds.bottom - 24 ? 1 : 0;
    const previous = sessionListEl.scrollTop;
    sessionListEl.scrollTop += direction * 8;
    if (sessionListEl.scrollTop !== previous) drag.frame = requestAnimationFrame(() => updateSidebarDrop());
  }
  renderSidebarPreview(drag, bounds);
}

function suppressSidebarDragClick() {
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  window.addEventListener("click", (click) => {
    if (click.detail === 0) return;
    click.preventDefault();
    click.stopImmediatePropagation();
    controller.abort();
  }, options);
  window.addEventListener("pointerdown", () => controller.abort(), options);
}

function bindSidebarReorder(row, target, type, group, id) {
  row.dataset.sidebarOrderGroup = group;
  row.dataset.sidebarOrderId = id;
  target.setAttribute("data-sidebar-drag-zone", "");
  target.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || event.pointerType === "touch" || sidebarDrag || storeReadOnly) return;
    if (event.target?.closest?.("button, input, textarea, select, a, .project-actions, .session-actions, [contenteditable]")) return;
    const events = new AbortController();
    const options = { signal: events.signal };
    const motion = document.documentElement.dataset.reducedMotion;
    const animate = motion !== "on" && (motion === "off" || !window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    sidebarDrag = { row, handleRow: target, selector: `[data-sidebar-order-group="${CSS.escape(group)}"]`,
      pointerId: event.pointerId, events, animate, startX: event.clientX, startY: event.clientY };
    window.addEventListener("pointermove", (move) => {
      if (sidebarDrag.pointerId !== move.pointerId) return;
      if (!(move.buttons & 1)) return finishSidebarDrag();
      const drag = sidebarDrag;
      if (!drag.active) {
        const vertical = Math.abs(move.clientY - drag.startY);
        const horizontal = Math.abs(move.clientX - drag.startX);
        if (vertical < 12 || vertical < horizontal) return;
        if (!startSidebarPreview(drag)) return finishSidebarDrag();
        drag.active = true;
        suppressSidebarDragClick();
      }
      move.preventDefault();
      drag.x = move.clientX;
      drag.y = move.clientY;
      updateSidebarDrop();
    }, options);
    window.addEventListener("pointerup", (up) => {
      if (sidebarDrag.pointerId !== up.pointerId || up.button !== 0) return;
      const drag = sidebarDrag;
      if (drag.active) {
        drag.x = up.clientX;
        drag.y = up.clientY;
        updateSidebarDrop(false);
      }
      drag.events.abort();
      if (drag.placement) void updateSidebar({ type, id, ...drag.placement }).finally(finishSidebarDrag);
      else finishSidebarDrag();
    }, options);
    window.addEventListener("pointercancel", (cancel) => {
      if (sidebarDrag.pointerId === cancel.pointerId) finishSidebarDrag();
    }, options);
    window.addEventListener("blur", finishSidebarDrag, options);
    window.addEventListener("keydown", (key) => {
      if (key.key !== "Escape" || !sidebarDrag?.active) return;
      key.preventDefault();
      key.stopImmediatePropagation();
      finishSidebarDrag();
    }, { ...options, capture: true });
    sessionListEl.addEventListener("scroll", () => {
      if (sidebarDrag?.preview) renderSidebarPreview(sidebarDrag, sessionListEl.getBoundingClientRect());
    }, options);
  });
}

function makeSidebarSection(title) {
  const item = document.createElement("li");
  item.className = "sidebar-section";
  const label = document.createElement("span");
  label.className = "sidebar-section-title";
  label.textContent = title;
  item.append(label);
  return item;
}

// 폴더 접기 저장을 순서대로 처리하고 응답이 올 때까지 화면의 최신 선택을 유지합니다.
function canOrganizeFolders() {
  return !storeReadOnly && !window.chatApi?.pcTarget?.unsupported?.includes("foldersCreate");
}
