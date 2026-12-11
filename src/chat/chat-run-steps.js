const path = require("node:path");
const { redactSensitiveText } = require("./chat-run-diagnostics");

// 에이전트가 작업 중에 하는 일을 화면에 한 줄씩 쌓아 보여 주기 위한 공통 단계 형식입니다.
// 세 CLI의 서로 다른 출력(도구 호출, 명령 실행, 파일 변경)을 이 형식 하나로 바꿉니다.
//
// 실행 이벤트: { kind: "step", step }
// step = {
//   id:     같은 단계의 시작·끝을 잇는 키 (도구 호출 id 등). 같은 id가 다시 오면 덮어씁니다.
//   type:   STEP_TYPES 중 하나
//   tool:   CLI가 쓴 원래 도구 이름 (표시용 보조 정보)
//   target: 무엇에 대한 단계인지. 파일은 작업 폴더 기준 상대 경로, 명령은 명령 한 줄, 검색은 검색어
//   detail: 짧은 결과 요약 (예: "+12 −3", "종료 코드 1"). 없으면 null
//   status: "running" | "done" | "failed"
//   at:     시작 시각(ms)
// }
// 모든 문자열은 비밀값을 가린 뒤 길이를 자릅니다. 원문 전체는 작업 기록에만 남습니다.

const STEP_TYPES = Object.freeze(["read", "edit", "write", "delete", "command", "search", "web", "plan", "agent", "think", "tool"]);
const STEP_STATUS = Object.freeze(["running", "done", "failed"]);
const MAX_TARGET = 160;
const MAX_DETAIL = 80;
const MAX_ID = 120;
// 한 실행에서 화면으로 보내는 단계 수의 상한입니다. 넘으면 오래된 단계부터 접어서 셉니다.
const MAX_STEPS_PER_RUN = 400;

// CLI 도구 이름을 단계 종류로 바꿉니다. 모르는 도구는 tool입니다.
const TOOL_TYPES = new Map([
  // Claude Code
  ["read", "read"], ["notebookread", "read"], ["ls", "read"],
  ["edit", "edit"], ["multiedit", "edit"], ["notebookedit", "edit"],
  ["write", "write"],
  ["bash", "command"], ["powershell", "command"], ["bashoutput", "command"], ["killshell", "command"],
  ["grep", "search"], ["glob", "search"], ["toolsearch", "search"],
  ["webfetch", "web"], ["websearch", "web"],
  ["todowrite", "plan"], ["exitplanmode", "plan"],
  ["task", "agent"], ["agent", "agent"],
  // Codex 항목 종류
  ["command_execution", "command"], ["local_shell_call", "command"], ["exec_command", "command"],
  ["file_change", "edit"], ["apply_patch", "edit"],
  ["web_search", "web"], ["reasoning", "think"], ["todo_list", "plan"],
  // ACP(젬) tool_call kind
  ["execute", "command"], ["fetch", "web"], ["move", "edit"], ["delete", "delete"], ["think", "think"],
  ["search", "search"],
]);

function stepType(tool) {
  const name = String(tool || "").trim().toLowerCase().replace(/^mcp__.*$/u, "");
  return TOOL_TYPES.get(name) || "tool";
}

function clip(value, limit) {
  const compact = redactSensitiveText(String(value ?? "")).replace(/\s+/gu, " ").trim();
  return compact.length > limit ? `${compact.slice(0, limit - 1)}…` : compact;
}

// 작업 폴더 안의 절대 경로는 상대 경로로 바꿔서 화면이 짧고, 사용자 폴더 이름이 덜 드러나게 합니다.
function displayPath(value, workspace) {
  const text = String(value || "");
  if (!workspace || !path.isAbsolute(text)) return text;
  const relative = path.relative(workspace, text);
  return relative && !relative.startsWith("..") && !path.isAbsolute(relative) ? relative.split(path.sep).join("/") : text;
}

// 도구 입력에서 화면에 보여 줄 대상 하나를 고릅니다.
function targetFrom(type, input) {
  if (!input || typeof input !== "object") return typeof input === "string" ? input : "";
  const pick = (...keys) => keys.map(key => input[key]).find(value => typeof value === "string" && value.trim()) || "";
  if (type === "command") return Array.isArray(input.command) ? input.command.join(" ") : pick("command", "cmd");
  if (type === "search") return pick("pattern", "query", "glob");
  if (type === "web") return pick("url", "query");
  if (type === "agent") return pick("description", "subagent_type", "prompt");
  if (["read", "edit", "write", "delete"].includes(type)) return pick("file_path", "path", "notebook_path", "filePath");
  return pick("title", "description", "file_path", "path", "command", "query");
}

// 단계 하나를 정규화합니다. 형식에 맞지 않으면 null을 돌려주고, 호출한 쪽은 그 단계를 건너뜁니다.
function makeStep({ id, tool, type, input, target, detail = null, status = "running", at = Date.now() } = {}, { workspace = null } = {}) {
  const key = clip(id, MAX_ID);
  if (!key) return null;
  const kind = STEP_TYPES.includes(type) ? type : stepType(tool);
  const rawTarget = typeof target === "string" ? target : targetFrom(kind, input);
  return {
    id: key,
    type: kind,
    tool: clip(tool, 60) || null,
    target: clip(["read", "edit", "write", "delete"].includes(kind) ? displayPath(rawTarget, workspace) : rawTarget, MAX_TARGET),
    detail: detail == null ? null : clip(detail, MAX_DETAIL) || null,
    status: STEP_STATUS.includes(status) ? status : "running",
    at: Number.isFinite(at) ? at : Date.now(),
  };
}

// 같은 id의 단계가 끝났을 때 상태만 바꿉니다. 시작 때의 대상과 시각은 그대로 둡니다.
function finishStep(step, { ok = true, detail = null } = {}) {
  if (!step) return null;
  return { ...step, status: ok ? "done" : "failed", detail: detail == null ? step.detail : clip(detail, MAX_DETAIL) || null };
}

// 실행이 끝났는데 완료 신호를 못 받은 단계(취소, 시간 초과, CLI가 끝 신호를 생략한 경우)를 정리합니다.
// 저장된 답변에 도는 표시가 영영 남지 않도록, 성공한 실행이면 done, 아니면 failed로 닫습니다.
function settleSteps(steps, ok) {
  return [...steps].map(step => step?.status === "running" ? { ...step, status: ok ? "done" : "failed" } : step);
}

module.exports = { MAX_STEPS_PER_RUN, STEP_STATUS, STEP_TYPES, finishStep, makeStep, settleSteps, stepType };
