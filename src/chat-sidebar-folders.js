// 채팅 창: 사이드바 폴더·보관함·프로젝트 그룹과 메뉴
let folderCollapseQueue = Promise.resolve();
const pendingFolderCollapses = new Map();
let folderCollapseRevision = 0;
const recentFolderCollapses = new Map();

function mergeFolderChangesSince(entries, revision) {
  return entries.map(project => ({ ...project, folders: (project.folders || []).map(folder => {
    const change = recentFolderCollapses.get(`${project.id}:${folder.id}`);
    return change && change.revision > revision ? { ...folder, collapsed: change.collapsed } : folder;
  }) }));
}

function mergePendingFolderCollapses(entries) {
  return entries.map(project => ({ ...project, folders: (project.folders || []).map(folder => {
    const pending = pendingFolderCollapses.get(`${project.id}:${folder.id}`);
    return pending ? { ...folder, collapsed: pending.collapsed } : folder;
  }) }));
}

function persistFolderCollapsed(projectId, folderId, collapsed) {
  if (!canOrganizeFolders()) return Promise.resolve(null);
  const key = `${projectId}:${folderId}`;
  const existing = pendingFolderCollapses.get(key);
  const saved = projects.find(project => project.id === projectId)?.folders?.find(folder => folder.id === folderId);
  const intent = { collapsed, baseline: existing ? existing.baseline : saved?.collapsed === true };
  pendingFolderCollapses.set(key, intent);
  recentFolderCollapses.set(key, { collapsed, revision: ++folderCollapseRevision });
  projects = mergePendingFolderCollapses(projects);
  renderSessions();
  const write = async () => {
    const result = await call(window.chatApi.foldersSetCollapsed(projectId, folderId, collapsed), { preserveFolderState: false });
    const pending = pendingFolderCollapses.get(key);
    const confirmed = result?.projects?.find(project => project.id === projectId)?.folders?.find(folder => folder.id === folderId);
    if (pending && confirmed) pending.baseline = confirmed.collapsed === true;
    if (pending === intent) pendingFolderCollapses.delete(key);
    if (result) applyProjectState(result);
    else {
      if (pending === intent) recentFolderCollapses.set(key, { collapsed: intent.baseline, revision: ++folderCollapseRevision });
      if (pending === intent) projects = projects.map(project => project.id !== projectId ? project : {
        ...project, folders: (project.folders || []).map(folder => folder.id !== folderId ? folder : { ...folder, collapsed: intent.baseline }),
      });
      renderSessions();
    }
  };
  folderCollapseQueue = folderCollapseQueue.then(write, write);
  return folderCollapseQueue;
}

const ARCHIVE_OPEN_KEY = "codepet.chat.archiveOpen";

function archiveOpenGroups() {
  try {
    const saved = JSON.parse(localStorage.getItem(ARCHIVE_OPEN_KEY) || "[]");
    return new Set(Array.isArray(saved) ? saved : []);
  } catch {
    return new Set();
  }
}

function setArchiveOpen(group, open) {
  try {
    const groups = archiveOpenGroups();
    if (open) groups.add(group);
    else groups.delete(group);
    localStorage.setItem(ARCHIVE_OPEN_KEY, JSON.stringify([...groups]));
  } catch {}
}

// 보관한 스레드는 기본으로 접혀 있는 '보관됨' 영역에서만 보입니다.
function makeArchiveSection(group, threads) {
  if (!threads.length) return null;
  const item = document.createElement("li");
  item.className = "archive-group";
  const hasActive = threads.some((entry) => entry.id === activeSessionId);
  let open = hasActive || archiveOpenGroups().has(group);
  const head = document.createElement("button");
  head.type = "button";
  head.className = "archive-head";
  const label = document.createElement("span");
  label.className = "archive-label";
  label.textContent = uiText`보관됨 ${threads.length}`;
  const list = document.createElement("ul");
  list.className = "archive-threads";
  const sync = () => {
    head.setAttribute("aria-expanded", String(open));
    head.replaceChildren(Object.assign(document.createElement("span"), { className: "archive-caret", textContent: open ? "▾" : "▸" }), label);
    list.hidden = !open;
    list.replaceChildren();
    if (open) for (const entry of threads) list.append(makeSessionItem(entry, `archived:${group}`, null, true));
  };
  head.addEventListener("click", () => {
    open = !open;
    setArchiveOpen(group, open);
    sync();
  });
  sync();
  item.append(head, list);
  return item;
}

function makeFolderGroup(project, { folder, group, threads, archived = [] }) {
  const item = document.createElement("li");
  item.className = "project-folder";
  item.classList.toggle("is-active", [...threads, ...archived].some((entry) => entry.id === activeSessionId));
  const head = document.createElement("div");
  head.className = "folder-head";
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "project-toggle folder-toggle";
  toggle.disabled = !canOrganizeFolders();
  toggle.setAttribute("aria-label", folder.name);
  const name = document.createElement("span");
  name.className = "project-name folder-name";
  name.textContent = `📁 ${folder.name}`;
  name.title = folder.name;
  name.addEventListener("click", () => toggle.click());
  const count = document.createElement("span");
  count.className = "folder-count";
  count.textContent = String(threads.length);
  const list = document.createElement("ul");
  list.className = "project-threads folder-threads";
  const setCollapsed = (collapsed) => {
    item.classList.toggle("is-collapsed", collapsed);
    toggle.setAttribute("aria-expanded", String(!collapsed));
    toggle.textContent = collapsed ? "▸" : "▾";
    list.hidden = collapsed;
    list.replaceChildren();
    if (!collapsed) {
      for (const entry of threads) list.append(makeSessionItem(entry, group));
      const archive = makeArchiveSection(group, archived);
      if (archive) list.append(archive);
    }
  };
  // A disabled disclosure must not hide threads that only the host can expand.
  setCollapsed(canOrganizeFolders() && folder.collapsed === true);
  toggle.addEventListener("click", () => {
    const current = projects.find(entry => entry.id === project.id)?.folders?.find(entry => entry.id === folder.id);
    if (canOrganizeFolders() && current) void persistFolderCollapsed(project.id, folder.id, current.collapsed !== true);
  });
  const newThread = document.createElement("button");
  newThread.type = "button";
  newThread.className = "project-new-thread";
  newThread.textContent = "+";
  newThread.title = uiText`${folder.name} 폴더에 새 스레드`;
  newThread.setAttribute("aria-label", newThread.title);
  newThread.disabled = !canOrganizeFolders();
  newThread.addEventListener("click", () => createThread(project.id, newThread, false, folder.id));
  const menu = document.createElement("button");
  menu.type = "button";
  menu.className = "project-action";
  menu.textContent = "⋯";
  menu.title = uiText`${folder.name} 폴더 관리`;
  menu.setAttribute("aria-label", menu.title);
  menu.disabled = !canOrganizeFolders();
  menu.addEventListener("click", () => openFolderMenu(menu, project, folder));
  const actions = document.createElement("span");
  actions.className = "project-actions";
  actions.append(newThread, menu);
  head.append(toggle, name, count, actions);
  item.append(head, list);
  return item;
}

function openFolderMenu(anchor, project, folder) {
  if (!canOrganizeFolders()) return;
  let input;
  openPopover(anchor, (root) => {
    root.classList.add("project-popover");
    const head = document.createElement("div");
    head.className = "popover-head";
    const heading = document.createElement("strong");
    heading.textContent = uiText("폴더 관리");
    head.append(heading);
    const form = document.createElement("form");
    form.className = "project-menu-form";
    input = document.createElement("input");
    input.type = "text";
    input.maxLength = 80;
    input.required = true;
    input.value = folder.name;
    const nameField = makeField(uiText("폴더 이름"), input);
    nameField.classList.add("is-stacked");
    const save = document.createElement("button");
    save.type = "submit";
    save.className = "button button-primary popover-submit";
    save.textContent = uiText("이름 저장");
    form.append(nameField, save);
    form.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && event.isComposing) event.preventDefault();
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      save.disabled = true;
      const result = await call(window.chatApi.foldersRename(project.id, folder.id, input.value));
      save.disabled = false;
      if (!result) return;
      if (popover.contains(form)) closePopover();
      applyProjectState(result);
    });
    const divider = document.createElement("hr");
    divider.className = "popover-divider";
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "button button-danger popover-submit";
    remove.textContent = uiText("폴더 삭제");
    remove.addEventListener("click", async () => {
      if (!(await globalThis.codepetDialog.confirm(uiText`‘${folder.name}’ 폴더를 삭제할까요? 안에 있던 스레드는 프로젝트 루트로 이동합니다.`,
        { confirmLabel: uiText("삭제"), danger: true }))) return;
      remove.disabled = true;
      const result = await call(window.chatApi.foldersDelete(project.id, folder.id));
      remove.disabled = false;
      if (!result) return;
      if (popover.contains(form)) closePopover();
      applyProjectState(result);
      if (result.indexWarning) flashNotice(result.indexWarning);
    });
    root.append(head, form, divider, remove);
  });
  input.focus();
  input.select();
}

function openNewFolderMenu(anchor, project) {
  if (!canOrganizeFolders()) return;
  let input;
  openPopover(anchor, (root) => {
    root.classList.add("project-popover");
    const head = document.createElement("div");
    head.className = "popover-head";
    const heading = document.createElement("strong");
    heading.textContent = uiText("폴더 추가");
    head.append(heading);
    const form = document.createElement("form");
    form.className = "project-menu-form";
    input = document.createElement("input");
    input.type = "text";
    input.maxLength = 80;
    input.required = true;
    const nameField = makeField(uiText("새 폴더 이름"), input);
    nameField.classList.add("is-stacked");
    const create = document.createElement("button");
    create.type = "submit";
    create.className = "button button-primary popover-submit";
    create.textContent = uiText("폴더 추가");
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "button popover-submit";
    cancel.textContent = uiText("취소");
    cancel.addEventListener("click", closePopover);
    form.append(nameField, create, cancel);
    form.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && event.isComposing) event.preventDefault();
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!canOrganizeFolders() || create.disabled) return;
      const name = input.value.trim();
      if (!name) {
        flashNotice(uiText("폴더 이름을 입력해 주세요."));
        input.focus();
        return;
      }
      create.disabled = true;
      try {
        const result = await call(window.chatApi.foldersCreate(project.id, name));
        if (!result) return;
        if (popover.contains(form)) closePopover();
        applyProjectState(result);
      } finally {
        create.disabled = false;
      }
    });
    root.append(head, form);
  });
  input.focus();
}

function openSessionMenu(anchor, entry) {
  if (!canOrganizeFolders()) return;
  openPopover(anchor, (root) => {
    root.classList.add("project-popover", "session-menu-popover");
    const head = document.createElement("div");
    head.className = "popover-head";
    const heading = document.createElement("strong");
    heading.textContent = entry.title;
    head.append(heading);
    root.append(head);
    const addItem = (text, handler, current = false) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "button popover-submit session-menu-item";
      button.textContent = current ? `✓ ${text}` : text;
      button.disabled = current;
      button.addEventListener("click", async () => {
        button.disabled = true;
        const result = await call(handler());
        if (popover.contains(button)) closePopover();
        if (result) applyProjectState(result);
      });
      root.append(button);
    };
    const project = projects.find(({ id }) => id === entry.projectId);
    if (project) {
      const label = document.createElement("span");
      label.className = "project-section-label";
      label.textContent = uiText("폴더로 이동");
      root.append(label);
      addItem(uiText("프로젝트 루트"), async () => {
        const result = await window.chatApi.sessionsSetFolder(entry.id, null);
        if (result?.ok !== false && entry.archived) setArchiveOpen(project.id, true);
        return result;
      }, !entry.folderId);
      for (const folder of project.folders || []) {
        addItem(folder.name, async () => {
          const result = await window.chatApi.sessionsSetFolder(entry.id, folder.id);
          if (result?.ok !== false && entry.archived) setArchiveOpen(`${project.id}:${folder.id}`, true);
          return result;
        }, entry.folderId === folder.id);
      }
      const divider = document.createElement("hr");
      divider.className = "popover-divider";
      root.append(divider);
    }
    addItem(entry.archived ? uiText("보관 해제") : uiText("보관"), async () => {
      const nextArchived = !entry.archived;
      const result = await window.chatApi.sessionsSetArchived(entry.id, nextArchived);
      if (result?.ok !== false && nextArchived) {
        const hasFolder = Boolean(project && entry.folderId && (project.folders || []).some((folder) => folder.id === entry.folderId));
        const archiveGroup = hasFolder ? `${project.id}:${entry.folderId}` : project ? project.id : sidebarOrdering.STANDALONE;
        setArchiveOpen(archiveGroup, true);
      }
      return result;
    });
  });
}

function makeProjectGroup(project, { root: rootThreads, folders, archived, running }) {
  const threads = [
    ...rootThreads,
    ...folders.flatMap(({ threads: inFolder, archived: archivedInFolder = [] }) => [...inFolder, ...archivedInFolder]),
    ...archived,
  ];
  const item = document.createElement("li");
  item.className = "project-group";
  item.classList.toggle("is-active", threads.some((entry) => entry.id === activeSessionId));

  const head = document.createElement("div");
  head.className = "project-head";
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "project-toggle";
  toggle.title = project.path;
  toggle.setAttribute("aria-label", project.name);
  toggle.disabled = storeReadOnly;
  const name = document.createElement("span");
  name.className = "project-name";
  name.textContent = project.name;
  name.title = project.path;
  name.addEventListener("click", () => toggle.click());
  const list = document.createElement("ul");
  list.className = "project-threads";
  const setCollapsed = (collapsed) => {
    item.classList.toggle("is-collapsed", collapsed);
    toggle.setAttribute("aria-expanded", String(!collapsed));
    toggle.textContent = collapsed ? "▸" : "▾";
    list.hidden = collapsed;
    if (collapsed) {
      list.replaceChildren();
    } else {
      for (const folder of folders) list.append(makeFolderGroup(project, folder));
      for (const entry of rootThreads) list.append(makeSessionItem(entry, project.id));
      const archive = makeArchiveSection(project.id, archived);
      if (archive) list.append(archive);
    }
  };
  setCollapsed(!storeReadOnly && project.collapsed);

  let updating = false;
  toggle.addEventListener("click", async () => {
    if (updating) return;
    updating = true;
    try {
      const result = await call(window.chatApi.projectsSetCollapsed(project.id, !list.hidden));
      if (!result?.project) return;
      projects = projects.map((entry) => entry.id === project.id
        ? { ...entry, collapsed: result.project.collapsed }
        : entry);
      if (item.isConnected) setCollapsed(result.project.collapsed);
      else renderSessions();
    } finally {
      updating = false;
    }
  });

  const newThread = document.createElement("button");
  newThread.type = "button";
  newThread.className = "project-new-thread";
  newThread.textContent = "+";
  newThread.title = uiText`${project.name}에 새 스레드`;
  newThread.setAttribute("aria-label", newThread.title);
  newThread.disabled = storeReadOnly;
  newThread.addEventListener("click", () => createThread(project.id, newThread));

  const menu = document.createElement("button");
  menu.type = "button";
  menu.className = "project-action";
  menu.textContent = "⋯";
  menu.title = uiText`${project.name} 프로젝트 관리`;
  menu.setAttribute("aria-label", menu.title);
  menu.disabled = storeReadOnly;
  menu.addEventListener("click", () => openProjectMenu(menu, project));

  const actions = document.createElement("span");
  actions.className = "project-actions";
  actions.append(newThread, menu);
  if (!storeReadOnly) bindSidebarReorder(item, head, "projects", "projects", project.id);
  head.append(toggle, name, actions);
  if (running) {
    const dot = document.createElement("span");
    dot.className = "project-running-dot session-status is-running";
    dot.setAttribute("role", "img");
    dot.setAttribute("aria-label", uiText("작업 중"));
    head.append(dot);
  }
  item.append(head, list);
  return item;
}

function applyProjectState(result) {
  projects = mergePendingFolderCollapses(result.projects || projects);
  sessions = result.sessions || sessions;
  if (result.sidebarLayout) sidebarLayout = result.sidebarLayout;
  const prevWorkspace = sessionMeta?.workspace || null;
  const prevProjectId = sessionMeta?.projectId || null;
  if (result.meta && sessionMeta && result.meta.id === sessionMeta.id) {
    sessionMeta = result.meta;
    if (prevWorkspace !== (sessionMeta.workspace || null) || prevProjectId !== (sessionMeta.projectId || null)) setSidePanelOpen(false);
    renderHeader();
  } else {
    const entry = activeSessionEntry();
    if (entry && sessionMeta && (entry.projectId !== sessionMeta.projectId || entry.workspace !== sessionMeta.workspace)) {
      sessionMeta = { ...sessionMeta, projectId: entry.projectId, workspace: entry.workspace };
      if (prevWorkspace !== (sessionMeta.workspace || null) || prevProjectId !== (sessionMeta.projectId || null)) setSidePanelOpen(false);
      renderHeader();
    }
  }
  renderSessions();
  renderEmptyThread();
}

function openProjectMenu(anchor, project) {
  let input;
  openPopover(anchor, (root) => {
    root.classList.add("project-popover");

    const head = document.createElement("div");
    head.className = "popover-head";
    const heading = document.createElement("strong");
    heading.textContent = uiText("프로젝트 관리");
    head.append(heading);

    const form = document.createElement("form");
    form.className = "project-menu-form";
    input = document.createElement("input");
    input.type = "text";
    input.maxLength = 80;
    input.required = true;
    input.value = project.name;
    const nameField = makeField(uiText("프로젝트 이름"), input);
    nameField.classList.add("is-stacked");
    const save = document.createElement("button");
    save.type = "submit";
    save.className = "button button-primary popover-submit";
    save.textContent = uiText("이름 저장");
    form.append(nameField, save);
    form.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && event.isComposing) event.preventDefault();
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      save.disabled = true;
      const result = await call(window.chatApi.projectsRename(project.id, input.value));
      save.disabled = false;
      if (!result) return;
      if (popover.contains(form)) closePopover();
      applyProjectState(result);
    });

    const addFolder = document.createElement("button");
    addFolder.type = "button";
    addFolder.className = "button popover-submit";
    addFolder.textContent = uiText("폴더 추가");
    addFolder.disabled = !canOrganizeFolders();
    addFolder.addEventListener("click", () => openNewFolderMenu(anchor, project));

    const folderDivider = document.createElement("hr");
    folderDivider.className = "popover-divider";

    const folderSection = document.createElement("div");
    folderSection.className = "project-folder-section";
    const folderLabel = document.createElement("span");
    folderLabel.className = "project-section-label";
    folderLabel.textContent = uiText("프로젝트 폴더");
    const folderPath = document.createElement("div");
    folderPath.className = "project-folder-path";
    folderPath.textContent = project.path || "";
    folderPath.title = project.path || "";
    const changeFolder = document.createElement("button");
    changeFolder.type = "button";
    changeFolder.className = "button popover-submit";
    changeFolder.textContent = uiText("폴더 변경");
    changeFolder.addEventListener("click", async () => {
      changeFolder.disabled = true;
      const result = await call(window.chatApi.projectsChooseFolder(project.id));
      changeFolder.disabled = false;
      if (!result || result.canceled) return;
      if (popover.contains(folderSection)) closePopover();
      applyProjectState(result);
      flashNotice(uiText("프로젝트 폴더를 변경했습니다."));
    });
    const folderHint = document.createElement("p");
    folderHint.className = "popover-hint";
    folderHint.textContent = uiText("이 프로젝트의 일반 스레드 작업 폴더도 함께 바뀝니다.");
    folderSection.append(folderLabel, folderPath, changeFolder, folderHint);

    const removeDivider = document.createElement("hr");
    removeDivider.className = "popover-divider";

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "button button-danger popover-submit";
    remove.textContent = uiText("프로젝트 제거");
    remove.addEventListener("click", async () => {
      if (!(await globalThis.codepetDialog.confirm(uiText`‘${project.name}’ 프로젝트를 제거할까요? 스레드는 채팅으로 이동하고 작업 폴더는 유지됩니다.`,
        { confirmLabel: uiText("프로젝트 제거"), danger: true }))) return;
      remove.disabled = true;
      const result = await call(window.chatApi.projectsDelete(project.id));
      remove.disabled = false;
      if (!result) return;
      if (popover.contains(form)) closePopover();
      applyProjectState(result);
    });
    root.append(head, form, addFolder, folderDivider, folderSection, removeDivider, remove);
  });
  input.focus();
  input.select();
}
