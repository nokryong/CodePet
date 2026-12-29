const { t: uiText } = require("../ui-i18n");
const { redactSensitiveText } = require("./chat-run-diagnostics");

const COMMAND = "item/commandExecution/requestApproval";
const FILE = "item/fileChange/requestApproval";
const PERMISSIONS = "item/permissions/requestApproval";
const isText = value => typeof value === "string" && value.trim().length > 0;
const isObject = value => value && typeof value === "object" && !Array.isArray(value);

function permissionProfile(value) {
  if (!isObject(value) || Object.keys(value).some(key => !["network", "fileSystem"].includes(key))) return null;
  const { network, fileSystem } = value;
  const granted = {};
  if (network != null) {
    if (!isObject(network) || network.enabled !== true || Object.keys(network).length !== 1) return null;
    granted.network = { enabled: true };
  }
  if (fileSystem != null) {
    if (!isObject(fileSystem) || Object.keys(fileSystem).some(key => !["read", "write", "entries", "globScanMaxDepth"].includes(key))) return null;
    const { read, write, entries, globScanMaxDepth } = fileSystem;
    for (const paths of [read, write]) {
      if (paths != null && (!Array.isArray(paths) || !paths.every(isText))) return null;
    }
    if (entries != null && (!Array.isArray(entries) || !entries.every(entry =>
      ["read", "write", "deny"].includes(entry?.access) && Object.keys(entry).length === 2
      && entry.path?.type === "path" && isText(entry.path.path) && Object.keys(entry.path).length === 2))) return null;
    if (globScanMaxDepth != null && (!Number.isSafeInteger(globScanMaxDepth) || globScanMaxDepth < 0)) return null;
    if (!read?.length && !write?.length && !entries?.length) return null;
    granted.fileSystem = fileSystem;
  }
  return Object.keys(granted).length ? granted : null;
}

// File approvals carry an item ID. The corresponding notification contains
// the paths, including the destination of a rename. Never retain patch bodies.
function fileTargets(changes) {
  if (!Array.isArray(changes) || !changes.length) return null;
  const files = [];
  for (const change of changes) {
    const kind = change?.kind?.type || change?.kind;
    const move = change?.kind?.move_path ?? change?.kind?.movePath;
    if (!isText(change?.path) || !["add", "update", "delete"].includes(kind) || (move != null && !isText(move))) return null;
    files.push({ kind, path: change.path, ...(move ? { move } : {}) });
  }
  return files;
}

function promptFor(method, params, targets) {
  const { command, cwd, reason, availableDecisions, networkApprovalContext, additionalPermissions } = params;
  if (params.grantRoot != null || (availableDecisions != null &&
      (!Array.isArray(availableDecisions) || !availableDecisions.includes("accept")))) return null;
  const context = [isText(cwd) && uiText`작업 폴더: ${cwd}`, isText(reason) && reason].filter(Boolean);
  const preview = (...items) => redactSensitiveText([...items, ...context].join("\n\n"));
  if (method === COMMAND) {
    if (!isText(command) || command.length > 12000 || networkApprovalContext || additionalPermissions) return null;
    return { summary: uiText("명령 실행 승인이 필요합니다."), detail: preview(command), retryScope: "command" };
  }
  if (method === FILE) {
    if (!targets) return null;
    return { summary: uiText("파일 변경 승인이 필요합니다."), detail: preview(JSON.stringify(targets, null, 2)), retryScope: "tool" };
  }
  const permissions = permissionProfile(params.permissions);
  if (!permissions) return null;
  return { summary: uiText("이번 턴이 끝날 때까지 다음 권한을 허용할까요?"),
    detail: preview(JSON.stringify(permissions, null, 2)), retryScope: "permissions", permissions };
}

function createCodexApprovals({ current, ready, onCommandApproval, respond }) {
  const pending = new Map();
  const files = new Map();

  function dismiss(id) {
    pending.get(id)?.controller.abort();
    pending.delete(id);
  }

  function observe(method, params) {
    if (method === "serverRequest/resolved") return dismiss(params.requestId);
    const { threadId, turnId } = current();
    if (!threadId || params.threadId !== threadId || !params.turnId || (turnId && params.turnId !== turnId)) return;
    const itemId = params.item?.id ?? params.itemId;
    if (!isText(itemId)) return;
    if (method === "item/completed" || method === "item/fileChange/patchUpdated") {
      files.delete(itemId);
      for (const [id, request] of pending) {
        if (request.itemId !== itemId) continue;
        if (method === "item/completed") dismiss(id);
        else if (request.method === FILE) {
          // The server is still waiting. A decision on the old paths must
          // neither authorize the new patch nor leave the request hanging.
          dismiss(id);
          respond(id, { decision: "decline" });
        }
      }
    }
    if ((method === "item/started" && params.item?.type === "fileChange") || method === "item/fileChange/patchUpdated") {
      const targets = fileTargets(params.item?.changes ?? params.changes);
      if (targets) files.set(itemId, { turnId: params.turnId, targets });
    }
  }

  async function handle({ id, method, params = {} }) {
    if (pending.has(id)) return;
    const reply = (approved, permissions) => respond(id, method === PERMISSIONS
      ? { permissions: approved ? permissions : {}, scope: "turn" }
      : { decision: approved ? "accept" : "decline" });
    const state = current();
    if (!state.writable || typeof onCommandApproval !== "function" || !state.threadId
        || params?.threadId !== state.threadId || !isText(params.turnId) || !isText(params.itemId)) return reply(false);
    const controller = new AbortController();
    pending.set(id, { controller, itemId: params.itemId, method });
    // The request can follow the turn/start result in the very same chunk.
    if (!state.turnId) await ready;
    if (controller.signal.aborted) return;
    let approved = false;
    let permissions;
    try {
      const file = files.get(params.itemId);
      const prompt = current().turnId === params.turnId && promptFor(method, params,
        file?.turnId === params.turnId ? file.targets : null);
      if (prompt) {
        const { summary, detail, retryScope } = prompt;
        permissions = prompt.permissions;
        approved = await onCommandApproval({ summary, detail, retryScope }, controller.signal) === true;
      }
    } catch {}
    if (controller.signal.aborted) return;
    pending.delete(id);
    reply(approved && current().turnId === params.turnId, permissions);
  }

  return {
    supports: method => [COMMAND, FILE, PERMISSIONS].includes(method),
    observe, handle,
    close() {
      for (const id of pending.keys()) dismiss(id);
      files.clear();
    },
  };
}

module.exports = { createCodexApprovals };
