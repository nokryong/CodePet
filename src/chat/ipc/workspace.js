const { t: uiText } = require("../../ui-i18n");
const { randomUUID } = require("node:crypto");
const os = require("node:os");
const { listChanges, fileDiff, applyFileHunk } = require("../chat-workspace-git");
const { highlightCode } = require("../../chat-syntax");
const parseDiffLines = require("../../chat-diff-lines");

function registerWorkspaceIpc({
  services, ipcMain, localLinks, workspaceJobs, broadcast, getActiveSessionId, activeWorkspace,
  listedWorkspace, requireWritableStore, requireStableWorkspace, wrap, requireLocalLinkWindow,
  activateWorkspaceTool, requireWorkspaceTool, requireDesktopFiles, terminalWorkspace, getWindow, register,
}) {
  register("chat:workspace:changes", wrap(async ({ sessionId }, _event, context) => {
    const workspace = activeWorkspace(sessionId, context);
    if (context) {
      const pending = {};
      context.changeListing = pending;
      const changes = await listChanges(workspace);
      if (context.changeListing === pending && sessionId === getActiveSessionId(context)
        && workspace === services.store.readMeta(sessionId)?.workspace) {
        context.changeListing = { sessionId, workspace, files: new Set(changes.files.map(file => file.path)) };
      }
      return changes;
    }
    const request = ++services.changeListingRequest;
    services.changeListing = null;
    const { isRepo, branch, files, truncated } = await listChanges(workspace);
    if (request === services.changeListingRequest && sessionId === getActiveSessionId() && workspace === services.store.readMeta(sessionId)?.workspace) {
      services.changeListing = { sessionId, workspace, files: new Set(files.map((file) => file.path)) };
    }
    return { isRepo, branch, files, truncated };
  }));

  register("chat:workspace:diff", wrap(async ({ sessionId, path: file }, _event, context) => {
    const workspace = listedWorkspace(sessionId, file, context);
    const diff = await fileDiff(workspace, file);
    const comments = (services.store.readMeta(sessionId)?.diffComments || []).filter((comment) =>
      comment.workspace === workspace && comment.path === diff.path).map(({ workspace: _workspace, ...comment }) => comment);
    return { ...diff, comments };
  }));

  register("chat:workspace:comment", wrap(async (input, event, context) => {
    // The desktop preload flattens the comment; the remote contract sends it as `comment`.
    const { sessionId, path: file } = input;
    const { scope, token, row, text, removeId } = input.comment && typeof input.comment === "object" ? input.comment : input;
    if (!context) requireLocalLinkWindow(event);
    requireWritableStore();
    const workspace = listedWorkspace(sessionId, file, context);
    const writableMeta = () => {
      if (listedWorkspace(sessionId, file, context) !== workspace) throw new Error(uiText("작업 폴더가 변경되었습니다."));
      const meta = services.store.readMeta(sessionId);
      if (!meta || meta.readOnly) throw new Error(uiText("읽기 전용 스레드입니다."));
      return meta;
    };
    if (typeof removeId === "string" && removeId.length === 36) {
      const comments = writableMeta().diffComments || [];
      services.store.updateMeta(sessionId, { diffComments: comments.filter((comment) =>
        !(comment.id === removeId && comment.path === file && comment.workspace === workspace)) });
      return { removed: true };
    }
    const content = typeof text === "string" ? text.trim() : "";
    if (!content || content.length > 2000 || !["working", "staged"].includes(scope) ||
        !Number.isSafeInteger(row) || row < 0 || row >= 2500) throw new Error(uiText("코멘트 또는 줄 번호가 올바르지 않습니다."));
    const diff = await fileDiff(workspace, file);
    if (!token || diff.commentTokens[scope] !== token) return { stale: true };
    const lines = (diff.kind === scope ? diff.diff : diff.stagedDiff || "").split("\n", row + 1);
    const anchor = parseDiffLines(lines)[row];
    if (!anchor) throw new Error(uiText("코멘트를 달 수 있는 줄을 선택해 주세요."));
    const comments = writableMeta().diffComments || [];
    if (comments.length >= 200) throw new Error(uiText("스레드당 코멘트는 200개까지 저장할 수 있습니다."));
    const comment = { id: randomUUID(), path: diff.path, scope, token, row, ...anchor, line: lines[row].slice(0, 300), text: content };
    services.store.updateMeta(sessionId, { diffComments: [...comments, { ...comment, workspace }] });
    return { comment };
  }));

  register("chat:workspace:hunk", wrap(async ({ sessionId, path: file, token, hunk, action }, event, context) => {
    if (!context) requireLocalLinkWindow(event);
    requireWritableStore();
    const workspace = listedWorkspace(sessionId, file, context);
    requireStableWorkspace(sessionId);
    if (services.store.readMeta(sessionId)?.readOnly) throw new Error(uiText("읽기 전용 스레드입니다."));
    workspaceJobs.add(sessionId);
    try {
      return await applyFileHunk(workspace, file, { token, hunk, action }, () => {
        if (listedWorkspace(sessionId, file, context) !== workspace) throw new Error(uiText("작업 폴더가 변경되었습니다."));
      });
    } finally {
      workspaceJobs.delete(sessionId);
    }
  }));

  register("chat:tools:activate", wrap(({ sessionId, tab }, event, context) => {
    if (!context) return activateWorkspaceTool({ sessionId, tab }, event);
    if (![null, "changes", "files", "memory", "room"].includes(tab)) throw new Error(uiText("원격에서는 아직 지원하지 않아요."));
    if (tab === null) {
      if (context.workspaceFiles?.sessionId === sessionId) context.workspaceFiles = null;
      return {};
    }
    const workspace = activeWorkspace(sessionId, context);
    if (tab !== "files") {
      context.workspaceFiles = null;
      return {};
    }
    context.workspaceFiles = workspace
      ? { sessionId, workspace, files: require("../chat-workspace-tools").createWorkspaceFiles(workspace) }
      : null;
    return {};
  }));
  register("chat:tools:files", wrap(({ sessionId, id }, event, context) =>
    (context ? requireDesktopFiles(sessionId, context) : requireWorkspaceTool(sessionId, "files", event)).files.list(id)));
  register("chat:tools:files-search", wrap(({ sessionId, query }, event, context) => {
    if (context) {
      const tools = requireDesktopFiles(sessionId, context);
      return tools.files.search(query, () => context.workspaceFiles === tools);
    }
    const tools = requireWorkspaceTool(sessionId, "files", event);
    return tools.files.search(query, () => services.workspaceTools === tools && tools.tab === "files");
  }));
  register("chat:tools:files-grep", wrap(({ sessionId, query }, event, context) => {
    if (context) {
      const tools = requireDesktopFiles(sessionId, context);
      return tools.files.searchText(query, () => context.workspaceFiles === tools);
    }
    const tools = requireWorkspaceTool(sessionId, "files", event);
    return tools.files.searchText(query, () => services.workspaceTools === tools && tools.tab === "files");
  }));
  register("chat:tools:preview", wrap(({ sessionId, id }, event, context) =>
    (context ? requireDesktopFiles(sessionId, context) : requireWorkspaceTool(sessionId, "files", event)).files.preview(id)));
  ipcMain.handle("chat:syntax:highlight", wrap(async (input = {}) => highlightCode(input)));
  ipcMain.handle("chat:tools:open-file", wrap(async ({ sessionId, id }, event) => {
    const tools = requireWorkspaceTool(sessionId, "files", event);
    const { file } = await tools.files.resolve(id);
    if (requireWorkspaceTool(sessionId, "files", event) !== tools) return {};
    return localLinks.open(file, getWindow());
  }));
  ipcMain.handle("chat:tools:terminal", wrap(({ sessionId, command }, event) => {
    requireStableWorkspace(sessionId);
    const tools = requireWorkspaceTool(sessionId, "terminal", event);
    if (tools.terminal) throw new Error(uiText("실행 중인 명령을 먼저 중지해 주세요."));
    const real = terminalWorkspace(tools.workspace);
    tools.terminal = require("../chat-workspace-tools").startWorkspaceCommand(real, command, (payload) => {
      if (payload.done) tools.terminal = null;
      if (services.workspaceTools === tools) broadcast("chat:tools:terminal-event", { sessionId, ...payload });
    });
  }));
  ipcMain.handle("chat:tools:terminal-stop", wrap(({ sessionId }, event) => {
    const { terminal } = requireWorkspaceTool(sessionId, "terminal", event);
    if (!terminal?.id) terminal?.stop();
  }));
  ipcMain.handle("chat:tools:pty", wrap(({ sessionId, id, action, cols, rows, text, sequence }, event) => {
    const tools = requireWorkspaceTool(sessionId, "terminal", event, { allowHidden: action === "ack" });
    const current = tools.terminal;
    if (action === "open") {
      requireStableWorkspace(sessionId);
      if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) throw new Error(uiText("터미널 ID가 올바르지 않습니다."));
      if (current) throw new Error(uiText("이미 터미널이 실행 중입니다."));
      const workspace = terminalWorkspace(tools.workspace);
      const terminal = require("../chat-workspace-terminal").startWorkspaceTerminal(workspace, { cols, rows }, (payload) => {
        if (services.workspaceTools !== tools || tools.terminal?.id !== id) return;
        if (payload.done) tools.terminal = null;
        broadcast("chat:tools:terminal-event", { sessionId, id, ...payload });
      });
      if (terminal.fallback) return { fallback: true };
      tools.terminal = { id, ...terminal };
      return process.platform === "win32" ? {
        windowsPty: { backend: "conpty", buildNumber: Number(os.release().split(".")[2]) },
      } : {};
    }
    if (!current?.id || current.id !== id) return {};
    if (action === "write") current.write(text);
    else if (action === "resize") current.resize(cols, rows);
    else if (action === "ack") current.acknowledge(sequence);
    else throw new Error(uiText("알 수 없는 터미널 동작입니다."));
  }));
  ipcMain.handle("chat:tools:browser", wrap(async ({ sessionId, action, url, bounds }, event) => {
    const { browser } = requireWorkspaceTool(sessionId, "browser", event);
    if (action === "navigate") await browser.navigate(url);
    else if (action === "bounds") browser.bounds(bounds);
    else if (action === "pick") return browser.pick();
    else if (action === "pick-cancel") await browser.cancelPick();
    else browser.action(action);
  }));
}

module.exports = { registerWorkspaceIpc };
