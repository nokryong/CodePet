(function expose(root, factory) {
  const contract = factory();
  if (typeof module === "object" && module.exports) module.exports = contract;
  else root.codepetDesktopChat = contract;
})(globalThis, () => {
  // Each entry defines the renderer method, host handler, and positional arguments.
  const methods = {
    hostTools: ["chat:host-tools", "*"],
    memoriesRestore: ["chat:memory:restore", "*"],
    projectsCreate: ["chat:projects:create", "folder"],
    projectsChooseFolder: ["chat:projects:choose-folder", "projectId", "folder"],
    workspaceChoose: ["chat:workspace:choose", "sessionId", "folder"],
    workspaceClear: ["chat:workspace:clear", "sessionId"],
    worktreeAvailability: ["chat:worktree:availability", "sessionId"],
    setThreadWorkspace: ["chat:worktree:set", "sessionId", "mode"],
    competition: ["chat:competition", "sessionId", "action", "input"],
    sessionExport: ["chat:session:export", "sessionId"],
    state: ["chat:state", "*"],
    invocations: ["chat:invocations", "*"],
    messagesHistory: ["chat:messages:history", "sessionId", "before"],
    memoriesList: ["chat:memory:list", "*"],
    memoriesCorrect: ["chat:memory:correct", "*"],
    memoriesPin: ["chat:memory:pin", "*"],
    memoriesDelete: ["chat:memory:forget", "*"],
    sessionsCreate: ["chat:sessions:create", "projectId", "inheritProject", "folderId"],
    sessionsFork: ["chat:sessions:fork", "sessionId", "untilMessageId"],
    sessionSetProject: ["chat:sessions:set-project", "sessionId", "projectId"],
    setFastMode: ["chat:sessions:fast-mode", "sessionId", "enabled"],
    sessionsSelect: ["chat:sessions:select", "sessionId"],
    sessionsSearch: ["chat:sessions:search", "query"],
    sessionsRename: ["chat:sessions:rename", "sessionId", "title"],
    sessionsDelete: ["chat:sessions:delete", "sessionId"],
    projectsRename: ["chat:projects:rename", "projectId", "name"],
    projectsSetCollapsed: ["chat:projects:set-collapsed", "projectId", "collapsed"],
    projectsDelete: ["chat:projects:delete", "projectId"],
    foldersCreate: ["chat:folders:create", "projectId", "name"],
    foldersRename: ["chat:folders:rename", "projectId", "folderId", "name"],
    foldersSetCollapsed: ["chat:folders:set-collapsed", "projectId", "folderId", "collapsed"],
    foldersDelete: ["chat:folders:delete", "projectId", "folderId"],
    sessionsSetFolder: ["chat:sessions:set-folder", "sessionId", "folderId"],
    sessionsSetArchived: ["chat:sessions:set-archived", "sessionId", "archived"],
    updateSidebar: ["chat:sidebar:update", "*"],
    send: ["chat:send", "sessionId", "text", "attachmentIds", "replyTo", "skillIds"],
    listSkills: ["chat:skills:list", "sessionId"],
    stop: ["chat:stop", "sessionId"],
    turnInterject: ["chat:turn:interject", "sessionId"],
    turnCancel: ["chat:turn:cancel", "sessionId", "turnId"],
    turnSendNow: ["chat:turn:send-now", "sessionId", "messageId"],
    discussionStart: ["chat:discussion:start", "sessionId", "agentIds"],
    approvalRespond: ["chat:approval:respond", "sessionId", "approvalId", "decision"],
    permissionSet: ["chat:permission:set", "sessionId", "mode"],
    agentConfigure: ["chat:agent:configure", "sessionId", "agentId", "patch"],
    accountsList: ["chat:accounts:list"],
    agentAdd: ["chat:agent:add", "sessionId", "profileKey", "name", "providerId", "character"],
    agentRemove: ["chat:agent:remove", "sessionId", "agentId"],
    providersRefresh: ["chat:providers:refresh"],
    continueWork: ["chat:work-continue", "sessionId", "id", "targetId", "stopFirst"],
    applyWorkspaceHunk: ["chat:workspace:hunk", "sessionId", "path", "token", "hunk", "action"],
    commentWorkspaceDiff: ["chat:workspace:comment", "sessionId", "path", "comment"],
    workTrace: ["chat:work-trace", "sessionId", "id", "offset"],
    workspaceChanges: ["chat:workspace:changes", "sessionId"],
    workspaceDiff: ["chat:workspace:diff", "sessionId", "path"],
    activateWorkspaceTool: ["chat:tools:activate", "sessionId", "tab"],
    workspaceFiles: ["chat:tools:files", "sessionId", "id"],
    searchWorkspaceFiles: ["chat:tools:files-search", "sessionId", "query"],
    searchWorkspaceText: ["chat:tools:files-grep", "sessionId", "query"],
    workspaceFilePreview: ["chat:tools:preview", "sessionId", "id"],
    attachmentsAddPasted: ["chat:attachments:add-pasted", "sessionId", "images"],
    attachmentsRemove: ["chat:attachments:remove", "sessionId", "attachmentId"],
    attachmentsPreview: ["chat:attachments:preview", "sessionId", "attachmentId"],
  };

  const events = {
    onMessage: "chat:message",
    onTyping: "chat:typing",
    onTurnState: "chat:turn-state",
    onReset: "chat:reset",
    onRunEvent: "chat:run-event",
    onSessionsChanged: "chat:sessions-changed",
    onAgents: "chat:agents",
    onProvidersChanged: "chat:providers-changed",
    onUsageMini: "chat:usage-mini",
    onApprovalRequest: "chat:approval-request",
    onApprovalResolved: "chat:approval-resolved",
    onMemoriesUpdated: "chat:memory:changed",
    onMemoryWarning: "chat:memory:warning",
  };

  const unsupported = [
    // The global room belongs to the outer switcher. It is never proxied to a
    // host's local IPC (in particular its native folder and enrollment dialogs).
    "deviceRoom", "onDeviceRoomChanged",
    "diagnosticProbe", "openExternal", "openWebLink", "openLocalLink", "showLocalLinkMenu",
    "memorySleep", "highlightCode",
    "openWorkspaceFile", "runWorkspaceCommand", "stopWorkspaceCommand", "workspacePty", "workspaceBrowser",
    "pathForFile", "attachmentImageMenu",
    "openSettings", "openAccountSettings", "openUsage", "settingsMarkup", "openPetSettings", "minimize", "maximize", "close",
  ];

  const hostActions = ["hostTools", "memoriesRestore", "projectsCreate", "projectsChooseFolder", "workspaceChoose",
    "workspaceClear", "worktreeAvailability", "setThreadWorkspace", "competition", "sessionExport"];
  return { methods, events, unsupported, hostActions };
});
