const { FULL_ACCESS_OPTIONS } = require("./tool-approval");
const { t: uiText } = require("../ui-i18n");
// 프로바이더별 실행 인자를 만드는 순수 모듈입니다.
// - 사용자 프롬프트는 stdin 또는 임시 파일로 전달합니다. argv 전달은 stdin을
//   지원하지 않는 AGY의 호환 경로에서만 길이를 제한해 사용합니다.
// - 도구 자동 승인을 켜도 CLI의 권한 검사와 작업 폴더 제한은 유지합니다.
// - 모델/노력 문자열은 허용 문자만 통과시켜 .cmd 셸 경유 시 주입을 차단합니다.

const PERMISSION_MODES = Object.freeze(["chat", "workspace-read", "workspace-write"]);
const { selectionError, fastModeOption } = require("../providers/provider-model-catalog");
const { createClaudeInputSession } = require("./claude-input-session");
const { createAgyInputSession } = require("./agy-input-session");
const INLINE_TEXT_LIMIT = 16 * 1024;

const SAFE_OPTION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,63}$/;

function normalizeChoice(value) {
  const text = String(value || "").trim();
  if (!text || text === "default") return null;
  if (!SAFE_OPTION_PATTERN.test(text)) return undefined; // 검증 실패
  return text;
}

function assertSafeArgv(argv, { fullAccess, providerId, permissionMode } = {}) {
  const full = fullAccess === true && permissionMode === "workspace-write";
  for (const [i, arg] of argv.entries()) {
    if (full && (
      (providerId === "codex" && argv[i - 1] === "--sandbox" && arg === FULL_ACCESS_OPTIONS.codex) ||
      (providerId === "claude" && argv[i - 1] === "--permission-mode" && arg === FULL_ACCESS_OPTIONS.claude) ||
      (providerId === "agy" && i === (argv[0] === "acp" ? 2 : 0) && arg === FULL_ACCESS_OPTIONS.agy)
    )) continue;
    const text = String(arg);
    if (/dangerously|bypass|^danger-full-access$/i.test(text)) {
      throw new Error(uiText`금지된 실행 플래그가 생성되었습니다: ${arg}`);
    }
  }
  return argv;
}

function attachmentKind(attachment) {
  if (attachment.kind) return attachment.kind;
  const mime = String(attachment.mime || "");
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("text/") || mime === "application/json") return "text";
  return "binary";
}

function canInline(attachment) {
  return attachmentKind(attachment) === "text" && Number(attachment.size) <= INLINE_TEXT_LIMIT;
}

// Claude added priority user input in 2.1.286. AGY added concurrent ACP
// session/prompt steering in 1.5.0. Older CLIs retain their one-shot transport.
function supportsLiveInput(provider) {
  const minimum = { claude: [2, 1, 286], agy: [1, 5, 0] }[provider.id];
  const version = String(provider.version || "").match(/\bv?(\d+)\.(\d+)\.(\d+)\b/i);
  if (!minimum || !version) return false;
  const parts = version.slice(1).map(Number);
  for (let i = 0; i < minimum.length; i++) {
    if (parts[i] !== minimum[i]) return parts[i] > minimum[i];
  }
  return true;
}

function claudeArgv({ permissionMode, workspace, model, effort, fastMode, attachmentsDir, hasPathDeliveries, autoApprove, fullAccess, liveInput }) {
  const argv = [
    "-p",
    "--output-format",
    "stream-json",
    "--include-partial-messages",
    "--verbose",
  ];
  if (model) argv.push("--model", model);
  if (effort) argv.push("--effort", effort);
  if (fastMode !== undefined) argv.push("--settings", JSON.stringify({ fastMode }));

  if (permissionMode === "chat") {
    // 도구 전면 차단: 파일/셸 접근이 불가능한 순수 대화 모드.
    argv.push("--tools", "", "--strict-mcp-config");
    return argv;
  }
  if (permissionMode === "workspace-read") {
    argv.push("--tools", "Read,Grep,Glob", "--strict-mcp-config");
    argv.push("--add-dir", workspace);
    if (hasPathDeliveries && attachmentsDir) argv.push("--add-dir", attachmentsDir);
    return argv;
  }
  // Let Claude classify compound commands and tool calls. Explicit ask/deny
  // rules still apply. Legacy one-shot clients keep their existing edit mode.
  argv.push("--permission-mode", fullAccess ? FULL_ACCESS_OPTIONS.claude : !liveInput ? "acceptEdits" : autoApprove ? "auto" : "default");
  argv.push("--add-dir", workspace);
  if (hasPathDeliveries && attachmentsDir) argv.push("--add-dir", attachmentsDir);
  return argv;
}

function codexArgv({ permissionMode, workspace, model, effort, tier, outputFile, imagePaths, cliSessionId, fullAccess }) {
  // exec-only options must precede the resume subcommand (notably sandbox/cd/color).
  const argv = ["exec", ...(cliSessionId ? [] : ["-"]), "--skip-git-repo-check", "--color", "never", "--json"];
  if (outputFile) argv.push("-o", outputFile);
  if (model) argv.push("--model", model);
  if (effort) argv.push("-c", `model_reasoning_effort=${effort}`);
  if (tier) argv.push("-c", `service_tier=${JSON.stringify(tier)}`);
  for (const imagePath of imagePaths) argv.push("--image", imagePath);

  if (permissionMode === "chat") {
    argv.push("--sandbox", "read-only");
  } else if (permissionMode === "workspace-read") {
    argv.push("--sandbox", "read-only", "--cd", workspace);
  } else {
    argv.push("--sandbox", fullAccess ? FULL_ACCESS_OPTIONS.codex : "workspace-write", "--cd", workspace);
  }
  if (cliSessionId) argv.push("resume", cliSessionId, "-");
  return argv;
}

// AGY의 실시간 권한 모드는 ACP 세션을 시작하거나 재개한 후 지정합니다.
// - chat: plan 모드(수정 불가) + 샌드박스 + 슬래시 명령 차단
// - workspace-read: plan 모드 + 샌드박스 + add-dir
// - workspace-write: 샌드박스 + add-dir. 실시간 자동 심사 모드는 ACP가 알려 준 지원 목록에서 선택합니다.
function agyArgv({ permissionMode, workspace, model, effort, attachmentsDir, hasPathDeliveries, acp, fullAccess }) {
  const policy = fullAccess ? FULL_ACCESS_OPTIONS.agy : "--sandbox";
  const argv = acp ? ["acp", "--stdio", policy] : [policy, "--disable-slash-commands", "--output-format", "stream-json"];
  if (!acp) {
    if (model) argv.push("--model", model);
    if (effort) argv.push("--effort", effort);
    if (!fullAccess) argv.push("--mode", permissionMode === "workspace-write" ? "accept-edits" : "plan");
  }
  if (permissionMode !== "chat") {
    argv.push("--add-dir", workspace);
    if (hasPathDeliveries && attachmentsDir) argv.push("--add-dir", attachmentsDir);
  }
  return argv;
}

function buildDeliveries({ providerId, permissionMode, attachments }) {
  return attachments.map((attachment) => {
    const kind = attachmentKind(attachment);
    if (providerId === "codex") {
      if (kind === "image") return { id: attachment.id, method: "native-image" };
      if (canInline(attachment)) return { id: attachment.id, method: "inline" };
      // codex 샌드박스는 읽기 전용이라 어떤 모드든 첨부 사본 경로를 읽을 수 있습니다.
      return { id: attachment.id, method: "path" };
    }
    if (providerId === "claude") {
      if (permissionMode === "chat") {
        // 도구가 없어 파일을 열 수 없습니다. 작은 텍스트만 프롬프트에 인라인합니다.
        if (canInline(attachment)) return { id: attachment.id, method: "inline" };
        return { id: attachment.id, method: "unsupported" };
      }
      return { id: attachment.id, method: "path" };
    }
    if (providerId === "agy") {
      // 채팅 전용 모드에서는 작은 텍스트만 인라인하고, workspace에서는 첨부 경로를 전달합니다.
      if (permissionMode === "chat") {
        if (canInline(attachment)) return { id: attachment.id, method: "inline" };
        return { id: attachment.id, method: "unsupported" };
      }
      return { id: attachment.id, method: "path" };
    }
    // 그 외 확인되지 않은 CLI: 작은 텍스트 인라인 외에는 전달 불가로 배지 처리합니다.
    if (canInline(attachment)) return { id: attachment.id, method: "inline" };
    return { id: attachment.id, method: "unsupported" };
  });
}

function buildAgentInvocation(input = {}) {
  const {
    provider, // capability record: {id, status, ...}
    permissionMode = "chat",
    workspace = null,
    model,
    effort,
    fastMode,
    attachments = [],
    chatCwd,
    attachmentsDir = null,
    outputFile = null,
    autoApprove = false,
    fullAccess = false,
    cliSessionId = null,
  } = input;

  if (!provider || provider.status !== "cli") {
    return { ok: false, error: provider?.reason || uiText("CLI를 사용할 수 없습니다.") };
  }
  if (!PERMISSION_MODES.includes(permissionMode)) {
    return { ok: false, error: uiText`알 수 없는 권한 모드: ${permissionMode}` };
  }
  if (permissionMode !== "chat" && !workspace) {
    return { ok: false, error: uiText("워크스페이스가 선택되지 않았습니다.") };
  }
  if (typeof fullAccess !== "boolean" || (fullAccess && (permissionMode !== "workspace-write" || autoApprove))) {
    return { ok: false, error: uiText("도구 승인 방식을 선택해 주세요.") };
  }
  if (autoApprove && permissionMode !== "workspace-write") {
    return { ok: false, error: uiText("자동 승인은 workspace-write 모드에서만 사용할 수 있습니다.") };
  }
  if (!chatCwd) {
    return { ok: false, error: uiText("채팅 전용 작업 디렉터리가 없습니다.") };
  }
  if (cliSessionId !== null && (typeof cliSessionId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cliSessionId))) {
    return { ok: false, error: uiText("CLI 세션 ID가 올바르지 않습니다.") };
  }

  const permissionInfo = provider.permissions?.[permissionMode];
  if (!permissionInfo || !permissionInfo.supported) {
    return {
      ok: false,
      error: uiText`${provider.name}는 "${permissionMode}" 권한 모드를 지원하지 않습니다.`,
    };
  }

  const normalizedModel = normalizeChoice(model);
  if (normalizedModel === undefined) return { ok: false, error: uiText("모델 이름 형식이 올바르지 않습니다.") };
  const normalizedEffort = normalizeChoice(effort);
  if (normalizedEffort === undefined) return { ok: false, error: uiText("추론 값 형식이 올바르지 않습니다.") };
  const invalidSelection = selectionError(provider, normalizedModel, normalizedEffort);
  if (invalidSelection) return { ok: false, error: invalidSelection };
  const fastOption = fastModeOption(provider, normalizedModel);

  const deliveries = buildDeliveries({
    providerId: provider.id,
    permissionMode,
    attachments,
  });
  const imagePaths = attachments
    .filter((attachment, index) => deliveries[index].method === "native-image")
    .map((attachment) => attachment.path);
  const hasPathDeliveries = deliveries.some((delivery) => delivery.method === "path");

  let argv, createInputSession;
  const liveInput = supportsLiveInput(provider);
  const cwd = permissionMode === "chat" ? chatCwd : workspace;
  if (provider.id === "claude") {
    argv = claudeArgv({
      permissionMode,
      workspace,
      model: normalizedModel,
      effort: normalizedEffort,
      fastMode: fastOption && typeof fastMode === "boolean" ? fastMode : undefined,
      attachmentsDir,
      hasPathDeliveries,
      autoApprove,
      fullAccess,
      liveInput,
    });
    if (liveInput) {
      argv.push("--input-format", "stream-json", "--replay-user-messages");
      if (permissionMode === "workspace-write" && !fullAccess) argv.push("--permission-prompt-tool", "stdio");
      createInputSession = io => createClaudeInputSession(io, { permissionMode });
    }
  } else if (provider.id === "codex") {
    argv = codexArgv({
      permissionMode,
      workspace,
      model: normalizedModel,
      effort: normalizedEffort,
      // The catalog reports the API tier priority, while CLI config names it fast.
      tier: fastOption && typeof fastMode === "boolean" ? (fastMode ? "fast" : "default") : null,
      outputFile,
      imagePaths,
      fullAccess,
      cliSessionId,
    });
  } else if (provider.id === "agy") {
    argv = agyArgv({
      permissionMode,
      workspace,
      model: normalizedModel,
      effort: normalizedEffort,
      attachmentsDir,
      hasPathDeliveries,
      acp: liveInput,
      fullAccess,
    });
    if (liveInput) {
      createInputSession = io => createAgyInputSession(io, {
        cwd, permissionMode, autoApprove, fullAccess, model: normalizedModel, effort: normalizedEffort, cliSessionId,
      });
    }
  } else {
    return { ok: false, error: uiText`지원하지 않는 채팅 provider: ${provider.id}` };
  }

  if (!argv) return { ok: false, error: uiText`${provider.name}는 "${permissionMode}" 권한 모드를 지원하지 않습니다.` };
  if (cliSessionId && provider.id !== "codex" && !(provider.id === "agy" && liveInput)) {
    argv.push(provider.id === "agy" ? "--conversation" : "--resume", cliSessionId);
  }

  return {
    ok: true,
    argv: assertSafeArgv(argv, { fullAccess, providerId: provider.id, permissionMode }),
    cwd,
    stdinPrompt: provider.id !== "agy" || liveInput,
    promptTransport: liveInput ? "protocol" : provider.id === "agy" ? "argv" : "stdin",
    ...(createInputSession && { createInputSession }),
    deliveries,
    ...(fastOption && fastMode === true ? { fastMode: true } : {}),
    enforcement: fullAccess ? "full" : permissionInfo.enforcement,
  };
}

module.exports = {
  PERMISSION_MODES,
  INLINE_TEXT_LIMIT,
  buildAgentInvocation,
  supportsLiveInput,
  assertSafeArgv,
  normalizeChoice,
  attachmentKind,
  buildDeliveries,
};
