const { contextBridge, ipcRenderer, webUtils } = require("electron");
function resolveRendererLocale() {
  try {
    if (typeof ipcRenderer?.sendSync === "function") {
      const live = ipcRenderer.sendSync("ui:get-locale");
      if (typeof live === "string" && live) return live;
    }
  } catch {}
  const systemLocale = process.argv.find((arg) => arg.startsWith("--codepet-ui-locale="));
  return systemLocale?.split("=")[1] || "ko";
}
contextBridge.exposeInMainWorld("codepetSystemLocale", resolveRendererLocale());

// invoke 채널은 모두 { ok, ... } 형태로 응답합니다.
const INVOKE = Object.freeze({
  STATE: "chat:state",
  MESSAGES_HISTORY: "chat:messages:history",
  PROVIDERS_REFRESH: "chat:providers:refresh",
  OPEN_EXTERNAL: "chat:open-external",
  WEB_LINK_OPEN: "chat:web-link:open",
  LOCAL_LINK_OPEN: "chat:local-link:open",
  LOCAL_LINK_MENU: "chat:local-link:menu",
  SESSIONS_CREATE: "chat:sessions:create",
  SESSIONS_FORK: "chat:sessions:fork",
  SESSIONS_SET_PROJECT: "chat:sessions:set-project",
  SESSIONS_FAST_MODE: "chat:sessions:fast-mode",
  SESSIONS_SELECT: "chat:sessions:select",
  SESSIONS_SEARCH: "chat:sessions:search",
  SESSIONS_RENAME: "chat:sessions:rename",
  SESSIONS_DELETE: "chat:sessions:delete",
  PROJECTS_CREATE: "chat:projects:create",
  PROJECTS_RENAME: "chat:projects:rename",
  PROJECTS_CHOOSE_FOLDER: "chat:projects:choose-folder",
  PROJECTS_SET_COLLAPSED: "chat:projects:set-collapsed",
  PROJECTS_DELETE: "chat:projects:delete",
  FOLDERS_CREATE: "chat:folders:create",
  FOLDERS_RENAME: "chat:folders:rename",
  FOLDERS_SET_COLLAPSED: "chat:folders:set-collapsed",
  FOLDERS_DELETE: "chat:folders:delete",
  SESSIONS_SET_FOLDER: "chat:sessions:set-folder",
  SESSIONS_SET_ARCHIVED: "chat:sessions:set-archived",
  SIDEBAR_UPDATE: "chat:sidebar:update",
  SESSION_EXPORT: "chat:session:export",
  SEND: "chat:send",
  SKILLS_LIST: "chat:skills:list",
  STOP: "chat:stop",
  TURN_INTERJECT: "chat:turn:interject",
  TURN_CANCEL: "chat:turn:cancel",
  TURN_SEND_NOW: "chat:turn:send-now",
  DISCUSSION_START: "chat:discussion:start",
  APPROVAL_RESPOND: "chat:approval:respond",
  WORKSPACE_CHOOSE: "chat:workspace:choose",
  WORKSPACE_CLEAR: "chat:workspace:clear",
  WORKSPACE_CHANGES: "chat:workspace:changes",
  WORKSPACE_DIFF: "chat:workspace:diff",
  PERMISSION_SET: "chat:permission:set",
  AGENT_CONFIGURE: "chat:agent:configure",
  ACCOUNTS_LIST: "chat:accounts:list",
  AGENT_ADD: "chat:agent:add",
  AGENT_REMOVE: "chat:agent:remove",
  ATTACH_ADD: "chat:attachments:add",
  ATTACH_ADD_DROPPED: "chat:attachments:add-dropped",
  ATTACH_ADD_PASTED: "chat:attachments:add-pasted",
  ATTACH_REMOVE: "chat:attachments:remove",
  ATTACH_PREVIEW: "chat:attachments:preview",
  ATTACH_IMAGE_MENU: "chat:attachments:image-menu",
});

function subscribe(channel, handler) {
  if (typeof handler !== "function") return () => {};
  const listener = (_event, value) => handler(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

function setRemotePcBounds(rect) {
  // The native view sits above the page. Keep the PC switcher clickable even
  // when the narrow layout floats its sidebar instead of reserving space.
  const switcherBottom = document.getElementById("sidebar-pc-switcher")?.getBoundingClientRect().bottom;
  if (!rect || !Number.isFinite(rect.y) || !Number.isFinite(rect.height) || !Number.isFinite(switcherBottom)) {
    return ipcRenderer.invoke("chat:remote:pcs:setBounds", rect);
  }
  const y = Math.max(rect.y, switcherBottom);
  return ipcRenderer.invoke("chat:remote:pcs:setBounds", { ...rect, y, height: rect.y + rect.height - y });
}

contextBridge.exposeInMainWorld("chatApi", {
  pcTarget: { remote: false },
  remotePcs: {
    list: () => ipcRenderer.invoke("chat:remote:pcs:list"),
    show: ({ host }) => ipcRenderer.invoke("chat:remote:pcs:show", { host }),
    showLocal: () => ipcRenderer.invoke("chat:remote:pcs:showLocal"),
    setBounds: setRemotePcBounds,
    onChange: (handler) => subscribe("chat:remote:pcs:changed", handler),
  },
  state: (input) => ipcRenderer.invoke(INVOKE.STATE, input),
  deviceRoom: (input) => ipcRenderer.invoke("chat:device-room", input),
  onDeviceRoomChanged: (handler) => subscribe("chat:device-room:changed", handler),
  invocations: (input) => ipcRenderer.invoke("chat:invocations", input),
  messagesHistory: (sessionId, before) => ipcRenderer.invoke(INVOKE.MESSAGES_HISTORY, { sessionId, before }),
  memoriesList: ({ sessionId, projectId, query, scope }) => ipcRenderer.invoke("chat:memory:list", { sessionId, projectId, query, scope }),
  memoriesCorrect: ({ sessionId, projectId, id, rev, scope, text, type }) => ipcRenderer.invoke("chat:memory:correct", { sessionId, projectId, id, rev, scope, text, type }),
  memoriesPin: ({ sessionId, projectId, id, rev, scope, pinned }) => ipcRenderer.invoke("chat:memory:pin", { sessionId, projectId, id, rev, scope, pinned }),
  memoriesDelete: ({ sessionId, projectId, id, rev, scope }) => ipcRenderer.invoke("chat:memory:forget", { sessionId, projectId, id, rev, scope }),
  memoriesRestore: (input) => ipcRenderer.invoke("chat:memory:restore", input),
  onMemoriesUpdated: (handler) => subscribe("chat:memory:changed", handler),
  onMemoryWarning: (handler) => subscribe("chat:memory:warning", handler),
  memorySleep: {
    getStatus: () => ipcRenderer.invoke("chat:memory-sleep:getStatus"),
    configure: (input) => ipcRenderer.invoke("chat:memory-sleep:configure", input),
    runNow: () => ipcRenderer.invoke("chat:memory-sleep:runNow"),
    undo: (input) => ipcRenderer.invoke("chat:memory-sleep:undo", input),
    onChange: (handler) => subscribe("chat:memory-sleep:status", handler),
  },
  providersRefresh: () => ipcRenderer.invoke(INVOKE.PROVIDERS_REFRESH),
  diagnosticProbe: (sessionId, agentId, check = "sandbox") => ipcRenderer.invoke("chat:diagnostics:probe", { sessionId, agentId, check }),
  openExternal: (url) => ipcRenderer.invoke(INVOKE.OPEN_EXTERNAL, { url }),
  openWebLink: (url) => ipcRenderer.invoke(INVOKE.WEB_LINK_OPEN, { url }),
  openLocalLink: (path) => ipcRenderer.invoke(INVOKE.LOCAL_LINK_OPEN, { path }),
  showLocalLinkMenu: (path) => ipcRenderer.invoke(INVOKE.LOCAL_LINK_MENU, { path }),
  onLocalLinkError: (handler) => subscribe("chat:local-link:error", handler),

  sessionsCreate: (projectId = null, inheritProject = false, folderId = null) =>
    ipcRenderer.invoke(INVOKE.SESSIONS_CREATE, { projectId, inheritProject, folderId }),
  sessionsFork: (sessionId, untilMessageId = null) =>
    ipcRenderer.invoke(INVOKE.SESSIONS_FORK, { sessionId, untilMessageId }),
  sessionSetProject: (sessionId, projectId) => ipcRenderer.invoke(INVOKE.SESSIONS_SET_PROJECT, { sessionId, projectId }),
  worktreeAvailability: (sessionId) => ipcRenderer.invoke("chat:worktree:availability", { sessionId }),
  competition: (sessionId, action, input) => ipcRenderer.invoke("chat:competition", { sessionId, action, input }),
  setThreadWorkspace: (sessionId, mode) => ipcRenderer.invoke("chat:worktree:set", { sessionId, mode }),
  setFastMode: (sessionId, enabled) => ipcRenderer.invoke(INVOKE.SESSIONS_FAST_MODE, { sessionId, enabled }),
  sessionsSelect: (sessionId) => ipcRenderer.invoke(INVOKE.SESSIONS_SELECT, { sessionId }),
  sessionsSearch: (query) => ipcRenderer.invoke(INVOKE.SESSIONS_SEARCH, { query }),
  sessionsRename: (sessionId, title) =>
    ipcRenderer.invoke(INVOKE.SESSIONS_RENAME, { sessionId, title }),
  sessionsDelete: (sessionId) => ipcRenderer.invoke(INVOKE.SESSIONS_DELETE, { sessionId }),
  projectsCreate: () => ipcRenderer.invoke(INVOKE.PROJECTS_CREATE),
  projectsRename: (projectId, name) => ipcRenderer.invoke(INVOKE.PROJECTS_RENAME, { projectId, name }),
  projectsChooseFolder: (projectId) => ipcRenderer.invoke(INVOKE.PROJECTS_CHOOSE_FOLDER, { projectId }),
  projectsSetCollapsed: (projectId, collapsed) => ipcRenderer.invoke(INVOKE.PROJECTS_SET_COLLAPSED, { projectId, collapsed }),
  projectsDelete: (projectId) => ipcRenderer.invoke(INVOKE.PROJECTS_DELETE, { projectId }),
  foldersCreate: (projectId, name) => ipcRenderer.invoke(INVOKE.FOLDERS_CREATE, { projectId, name }),
  foldersRename: (projectId, folderId, name) => ipcRenderer.invoke(INVOKE.FOLDERS_RENAME, { projectId, folderId, name }),
  foldersSetCollapsed: (projectId, folderId, collapsed) => ipcRenderer.invoke(INVOKE.FOLDERS_SET_COLLAPSED, { projectId, folderId, collapsed }),
  foldersDelete: (projectId, folderId) => ipcRenderer.invoke(INVOKE.FOLDERS_DELETE, { projectId, folderId }),
  sessionsSetFolder: (sessionId, folderId) => ipcRenderer.invoke(INVOKE.SESSIONS_SET_FOLDER, { sessionId, folderId }),
  sessionsSetArchived: (sessionId, archived) => ipcRenderer.invoke(INVOKE.SESSIONS_SET_ARCHIVED, { sessionId, archived }),
  updateSidebar: (action) => ipcRenderer.invoke(INVOKE.SIDEBAR_UPDATE, action),
  sessionExport: (sessionId) => ipcRenderer.invoke(INVOKE.SESSION_EXPORT, { sessionId }),

  send: (sessionId, text, attachmentIds, replyTo, skillIds) =>
    ipcRenderer.invoke(INVOKE.SEND, { sessionId, text, attachmentIds, replyTo, skillIds }),
  listSkills: (sessionId) => ipcRenderer.invoke(INVOKE.SKILLS_LIST, { sessionId }),
  stop: (sessionId) => ipcRenderer.invoke(INVOKE.STOP, { sessionId }),
  turnInterject: (sessionId) => ipcRenderer.invoke(INVOKE.TURN_INTERJECT, { sessionId }),
  turnCancel: (sessionId, turnId) =>
    ipcRenderer.invoke(INVOKE.TURN_CANCEL, { sessionId, turnId }),
  turnSendNow: (sessionId, messageId) =>
    ipcRenderer.invoke(INVOKE.TURN_SEND_NOW, { sessionId, messageId }),
  discussionStart: (sessionId, agentIds) =>
    ipcRenderer.invoke(INVOKE.DISCUSSION_START, { sessionId, agentIds }),
  approvalRespond: (sessionId, approvalId, decision) =>
    ipcRenderer.invoke(INVOKE.APPROVAL_RESPOND, { sessionId, approvalId, decision }),

  workspaceChoose: (sessionId) => ipcRenderer.invoke(INVOKE.WORKSPACE_CHOOSE, { sessionId }),
  workspaceClear: (sessionId) => ipcRenderer.invoke(INVOKE.WORKSPACE_CLEAR, { sessionId }),
  workspaceChanges: (sessionId) => ipcRenderer.invoke(INVOKE.WORKSPACE_CHANGES, { sessionId }),
  workTrace: (sessionId, id, offset) => ipcRenderer.invoke("chat:work-trace", { sessionId, id, offset }),
  continueWork: (sessionId, id, targetId, stopFirst = false) => ipcRenderer.invoke("chat:work-continue", { sessionId, id, targetId, stopFirst }),
  workspaceDiff: (sessionId, path) => ipcRenderer.invoke(INVOKE.WORKSPACE_DIFF, { sessionId, path }),
  applyWorkspaceHunk: (sessionId, path, token, hunk, action) => ipcRenderer.invoke("chat:workspace:hunk", { sessionId, path, token, hunk, action }),
  commentWorkspaceDiff: (sessionId, path, comment) => ipcRenderer.invoke("chat:workspace:comment", { sessionId, path, ...comment }),
  activateWorkspaceTool: (sessionId, tab) => ipcRenderer.invoke("chat:tools:activate", { sessionId, tab }),
  workspaceFiles: (sessionId, id) => ipcRenderer.invoke("chat:tools:files", { sessionId, id }),
  searchWorkspaceFiles: (sessionId, query) => ipcRenderer.invoke("chat:tools:files-search", { sessionId, query }),
  searchWorkspaceText: (sessionId, query) => ipcRenderer.invoke("chat:tools:files-grep", { sessionId, query }),
  workspaceFilePreview: (sessionId, id) => ipcRenderer.invoke("chat:tools:preview", { sessionId, id }),
  highlightCode: (input) => ipcRenderer.invoke("chat:syntax:highlight", input),
  openWorkspaceFile: (sessionId, id) => ipcRenderer.invoke("chat:tools:open-file", { sessionId, id }),
  runWorkspaceCommand: (sessionId, command) => ipcRenderer.invoke("chat:tools:terminal", { sessionId, command }),
  stopWorkspaceCommand: (sessionId) => ipcRenderer.invoke("chat:tools:terminal-stop", { sessionId }),
  workspacePty: (sessionId, id, action, { cols, rows, text, sequence } = {}) =>
    ipcRenderer.invoke("chat:tools:pty", { sessionId, id, action, cols, rows, text, sequence }),
  workspaceBrowser: (sessionId, action, value) => ipcRenderer.invoke("chat:tools:browser", {
    sessionId, action, ...(action === "navigate" ? { url: value } : { bounds: value }),
  }),
  onWorkspaceTerminal: (handler) => subscribe("chat:tools:terminal-event", handler),
  onWorkspaceBrowser: (handler) => subscribe("chat:tools:browser-event", handler),
  permissionSet: (sessionId, mode) =>
    ipcRenderer.invoke(INVOKE.PERMISSION_SET, { sessionId, mode }),
  agentConfigure: (sessionId, agentId, patch) =>
    ipcRenderer.invoke(INVOKE.AGENT_CONFIGURE, { sessionId, agentId, patch }),
  accountsList: () => ipcRenderer.invoke(INVOKE.ACCOUNTS_LIST),
  agentAdd: (sessionId, profileKey, name, providerId, character) => ipcRenderer.invoke(INVOKE.AGENT_ADD, { sessionId, profileKey, name, providerId, character }),
  agentRemove: (sessionId, agentId) => ipcRenderer.invoke(INVOKE.AGENT_REMOVE, { sessionId, agentId }),

  attachmentsAdd: (sessionId) => ipcRenderer.invoke(INVOKE.ATTACH_ADD, { sessionId }),
  attachmentsAddDropped: (sessionId, paths) =>
    ipcRenderer.invoke(INVOKE.ATTACH_ADD_DROPPED, { sessionId, paths }),
  attachmentsAddPasted: (sessionId, images) =>
    ipcRenderer.invoke(INVOKE.ATTACH_ADD_PASTED, { sessionId, images }),
  attachmentsRemove: (sessionId, attachmentId) =>
    ipcRenderer.invoke(INVOKE.ATTACH_REMOVE, { sessionId, attachmentId }),
  attachmentsPreview: (sessionId, attachmentId) =>
    ipcRenderer.invoke(INVOKE.ATTACH_PREVIEW, { sessionId, attachmentId }),
  attachmentImage: (sessionId, attachmentId) =>
    ipcRenderer.invoke(INVOKE.ATTACH_PREVIEW, { sessionId, attachmentId, raw: true }),
  attachmentImageMenu: (sessionId, attachmentId, x, y) =>
    ipcRenderer.invoke(INVOKE.ATTACH_IMAGE_MENU, { sessionId, attachmentId, x, y }),

  // 드래그된 File 객체 → 절대 경로 (main에서 다시 검증됩니다)
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return null;
    }
  },

  onMessage: (handler) => subscribe("chat:message", handler),
  onTyping: (handler) => subscribe("chat:typing", handler),
  onTurnState: (handler) => subscribe("chat:turn-state", handler),
  onReset: (handler) => subscribe("chat:reset", handler),
  onRunEvent: (handler) => subscribe("chat:run-event", handler),
  onSessionsChanged: (handler) => subscribe("chat:sessions-changed", handler),
  onOpenSession: (handler) => subscribe("chat:open-session", handler),
  onAgents: (handler) => subscribe("chat:agents", handler),
  onProvidersChanged: (handler) => subscribe("chat:providers-changed", handler),
  onUsageMini: (handler) => subscribe("chat:usage-mini", handler),
  onOpenPage: (handler) => subscribe("chat:open-page", handler),
  onApprovalRequest: (handler) => subscribe("chat:approval-request", handler),
  onApprovalResolved: (handler) => subscribe("chat:approval-resolved", handler),
  onAppearance: (handler) => subscribe("appearance:update", handler),
  onMaximizedState: (handler) => subscribe("chat:maximized-state", handler),

  openSettings: () => ipcRenderer.send("chat:open-settings"),
  openAccountSettings: () => ipcRenderer.send("chat:open-settings", "accounts"),
  openUsage: () => ipcRenderer.send("chat:open-settings", "usage"),
  settingsMarkup: () => {
    require("./settings-preload");
    return require("node:fs/promises").readFile(require("node:path").join(__dirname, "settings.html"), "utf8");
  },
  openPetSettings: () => ipcRenderer.send("chat:open-pet-settings"),
  minimize: () => ipcRenderer.send("chat:minimize"),
  maximize: () => ipcRenderer.send("chat:maximize"),
  close: () => ipcRenderer.send("chat:close"),
});
