const { t: uiText } = require("../ui-i18n");
const fs = require("node:fs");
const path = require("node:path");
const { toDiagnostic } = require("../providers/provider-diagnostics");
const { redactSensitiveText } = require("./chat-run-diagnostics");
const { runAgentProcess } = require("./chat-agent-runner");

function accountDiagnostic(record, agent, permissionMode, platform) {
  const diagnostic = toDiagnostic(record);
  const provider = record.providerId || record.id;
  // A saved login has its own model probe. The base CLI's successful login
  // does not establish that this separate account is still authenticated.
  if (record.id !== provider && record.catalogStatus !== "ready") {
    diagnostic.loggedIn = record.authStatus === "unauthenticated" ? false : null;
    diagnostic.message = record.reason || record.catalogReason || uiText("이 계정의 로그인 상태를 다시 확인해 주세요.");
  }
  const autoApprove = permissionMode === "workspace-write" && Boolean(agent?.autoApprove);
  const supported = provider === "codex" && platform === "win32" && record.status === "cli";
  return {
    ...diagnostic,
    provider,
    agentId: record.id,
    name: agent?.name || record.name,
    accountLabel: record.accountLabel || uiText("기본 계정"),
    permissionMode,
    ...(supported && autoApprove ? { generalProbe: { supported: true,
      message: uiText("현재 자동 승인 작업의 계정 환경과 작업 폴더에서 일반 Windows 셸 시작을 확인해요.") } } : {}),
    ...(provider === "local" && record.status === "cli" ? { loggedIn: null, errorCode: null, message: uiText("등록된 로컬 모델이에요. 서버 연결은 로컬 모델 설정에서 확인해 주세요.") } : {}),
    shellProbe: {
      supported,
      separate: autoApprove,
      message: supported && autoApprove ? uiText("현재 자동 승인 작업은 샌드박스를 사용하지 않아요. 이 검사는 별도로 작업 폴더 샌드박스만 확인해요.")
        : supported ? uiText("현재 방의 권한으로 셸 실행을 확인할 수 있어요.")
        : provider === "local" ? uiText("대화 전용 모델에는 셸 실행 도구가 없어요.")
        : provider !== "codex" ? uiText("이 CLI는 모델 호출 없이 셸 권한을 검사하는 기능을 제공하지 않아요.")
        : platform !== "win32" ? uiText("Windows Codex 샌드박스의 셸 실행 확인을 지원해요.")
        : uiText("Codex CLI를 사용할 수 있어야 셸 실행을 확인할 수 있어요."),
    },
  };
}

async function probeAccountShell({ runtime, sourceHome, identity, record, cwd, permissionMode, env, separate = false }) {
  const home = runtime.homeFor(sourceHome, identity);
  if (!fs.existsSync(home)) {
    return { status: "uninitialized", message: uiText("이 계정의 전용 실행 환경이 아직 준비되지 않았어요. 첫 작업을 실행한 뒤 다시 확인해 주세요.") };
  }
  try {
    await runtime.sandbox.verify(home, record, cwd, permissionMode === "workspace-write" ? ":workspace" : ":read-only", env,
      { force: true, timeoutMs: 15000 });
    return { status: "ready", message: separate
      ? uiText("별도의 작업 폴더 샌드박스에서 명령을 실행했어요. 현재 자동 승인 작업의 일반 셸과는 별도 검사예요.")
      : uiText("이 계정과 현재 방의 권한으로 셸 명령을 실행했어요.") };
  } catch (error) {
    // Runtime errors can include private home/config paths. Keep these out of the renderer.
    let message = String(error?.message || uiText("셸 실행을 확인하지 못했습니다."));
    for (const privatePath of [home, sourceHome]) {
      if (privatePath) message = message.split(privatePath).join("[계정 경로]");
    }
    return { status: "failed", message: (separate ? uiText("별도 샌드박스 검사 실패 · 현재 자동 승인 작업의 실패를 뜻하지 않아요. ") : "")
      + redactSensitiveText(message).slice(0, 1200) };
  }
}

async function probeAccountGeneralShell({ runtime, sourceHome, identity, cwd, env }, run = runAgentProcess) {
  const home = runtime.homeFor(sourceHome, identity);
  if (!fs.existsSync(home)) return { status: "uninitialized", message: uiText("이 계정의 전용 실행 환경이 아직 준비되지 않았어요.") };
  const systemRoot = process.env.SystemRoot || "C:\\Windows";
  const result = await run({ commandPath: path.join(systemRoot, "System32", "cmd.exe"), needsShell: false,
    argv: ["/d", "/c", "echo", "CODEPET_SHELL_READY"], cwd, env: { ...env, CODEX_HOME: home },
    prompt: "", provider: "codex", timeoutMs: 15000 }).promise;
  return result.ok && result.text?.trim() === "CODEPET_SHELL_READY"
    ? { status: "ready", message: uiText("이 계정 환경과 작업 폴더에서 일반 Windows 셸을 시작했어요. 모델 호출이나 Codex 도구 실행을 검사하지는 않았어요.") }
    : { status: "failed", message: uiText("일반 Windows 셸을 시작하지 못했어요. 샌드박스 검사 결과는 별도로 표시돼요.") };
}

module.exports = { accountDiagnostic, probeAccountShell, probeAccountGeneralShell };
