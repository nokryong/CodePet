const fs = require("node:fs");
const { toDiagnostic } = require("../providers/provider-diagnostics");
const { redactSensitiveText } = require("./chat-run-diagnostics");

function accountDiagnostic(record, agent, permissionMode, platform) {
  const diagnostic = toDiagnostic(record);
  const provider = record.providerId || record.id;
  // A saved login has its own model probe. The base CLI's successful login
  // does not establish that this separate account is still authenticated.
  if (record.id !== provider && record.catalogStatus !== "ready") {
    diagnostic.loggedIn = record.authStatus === "unauthenticated" ? false : null;
    diagnostic.message = record.reason || record.catalogReason || "이 계정의 로그인 상태를 다시 확인해 주세요.";
  }
  const autoApprove = permissionMode === "workspace-write" && Boolean(agent?.autoApprove);
  const supported = provider === "codex" && platform === "win32" && !autoApprove && record.status === "cli";
  return {
    ...diagnostic,
    provider,
    agentId: record.id,
    name: agent?.name || record.name,
    accountLabel: record.accountLabel || "기본 계정",
    permissionMode,
    ...(provider === "local" && record.status === "cli" ? { loggedIn: null, errorCode: null, message: "등록된 로컬 모델이에요. 서버 연결은 로컬 모델 설정에서 확인해 주세요." } : {}),
    shellProbe: {
      supported,
      message: supported ? "현재 방의 권한으로 셸 실행을 확인할 수 있어요."
        : provider === "local" ? "대화 전용 모델에는 셸 실행 도구가 없어요."
        : provider !== "codex" ? "이 CLI는 모델 호출 없이 셸 권한을 검사하는 기능을 제공하지 않아요."
        : platform !== "win32" ? "Windows Codex 샌드박스의 셸 실행 확인을 지원해요."
        : autoApprove ? "자동 승인 실행은 샌드박스를 사용하지 않아 이 검사 대상에서 제외돼요."
        : "Codex CLI를 사용할 수 있어야 셸 실행을 확인할 수 있어요.",
    },
  };
}

async function probeAccountShell({ runtime, sourceHome, identity, record, cwd, permissionMode, env }) {
  const home = runtime.homeFor(sourceHome, identity);
  if (!fs.existsSync(home)) {
    return { status: "uninitialized", message: "이 계정의 전용 실행 환경이 아직 준비되지 않았어요. 첫 작업을 실행한 뒤 다시 확인해 주세요." };
  }
  try {
    await runtime.sandbox.verify(home, record, cwd, permissionMode === "workspace-write" ? ":workspace" : ":read-only", env,
      { force: true, timeoutMs: 15000 });
    return { status: "ready", message: "이 계정과 현재 방의 권한으로 셸 명령을 실행했어요." };
  } catch (error) {
    // Runtime errors can include private home/config paths. Keep these out of the renderer.
    let message = String(error?.message || "셸 실행을 확인하지 못했습니다.");
    for (const privatePath of [home, sourceHome]) {
      if (privatePath) message = message.split(privatePath).join("[계정 경로]");
    }
    return { status: "failed", message: redactSensitiveText(message).slice(0, 1200) };
  }
}

module.exports = { accountDiagnostic, probeAccountShell };
