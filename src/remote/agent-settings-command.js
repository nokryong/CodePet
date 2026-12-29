const { randomBytes } = require("node:crypto");
const { t } = require("../ui-i18n");

// Installed clients can use their normal composer even before a WebView update.
// Commands and replies stay on the requesting device, outside the conversation.
const isSettingsCommand = text => /^\/(?:원격설정|remote-settings)(?:\s|$)/u.test(text);
const enabled = value => ["on", "켜기"].includes(value) ? true : ["off", "끄기"].includes(value) ? false : null;
const label = on => on ? t("켜짐") : t("꺼짐");

function describe(room, agent) {
  const model = agent.model || "default";
  const options = room.providers?.find(p => p.id === agent.id)?.modelOptions || [];
  const efforts = options.find(opt => opt.id === model)?.efforts || [];
  return [
    `${agent.name} (${agent.id}) · ${model} · ${agent.effort || "default"} · ${agent.toolApproval === "full" ? t("전체 권한") : t("도구 자동 승인") + " " + label(agent.autoApprove)}`,
    `${t("모델")} — ${["app", "default", ...options.map(opt => opt.id)].join(", ")}`,
    `${t("추론 강도")} — ${["app", "default", ...efforts].join(", ")}`,
  ].join("\n");
}

function settingsCommand({ text, room, pcName, device, context, now, apply }) {
  const [prefix, who, option, ...tail] = text.split(/\s+/u);
  const ko = prefix === "/원격설정";
  const agents = room.agents.filter(a => a.providerId !== "local");
  const header = `${pcName} · ${room.title}`;
  const fastStatus = view => `${t("고속 모드")} ${label(view.agents.some(a => a.enabled && a.fastMode))}`;
  const pending = context.pendingAutoApprove;
  delete context.pendingAutoApprove;
  if (!who) {
    const example = agents[0]?.id || "codex";
    const usage = ko
      ? [`${prefix} ${example} 모델 <ID>`, `${prefix} ${example} 추론 <단계>`, `${prefix} ${example} 자동승인 켜기/끄기`, `${prefix} 고속 켜기/끄기`]
      : [`${prefix} ${example} model <ID>`, `${prefix} ${example} effort <level>`, `${prefix} ${example} auto on/off`, `${prefix} fast on/off`];
    return [header, fastStatus(room), ...agents.map(a => describe(room, a)), usage.join("\n"),
      t("고속 모드 · 사용량·요금이 더 높을 수 있습니다.")].join("\n\n");
  }

  const invalid = () => { throw new Error(t`설정과 사용법을 보려면 ${prefix}을 입력해 주세요.`); };
  if (["고속", "fast"].includes(who)) {
    if (tail.length || enabled(option) === null) return invalid();
    return header + "\n" + fastStatus(apply({ fastMode: enabled(option) }));
  }

  let agent, patch;
  if (["확인", "confirm"].includes(who)) {
    if (!pending || tail.length || pending.code !== option || pending.expires <= now
      || pending.sessionId !== room.id || pending.updatedAt !== room.updatedAt) {
      throw new Error(t("확인이 만료됐어요. 설정을 다시 요청해 주세요."));
    }
    agent = agents.find(a => a.id === pending.agentId);
    patch = { autoApprove: true, confirmAutoApprove: true };
  } else {
    const name = who.replace(/^@/, "");
    const matches = agents.filter(a => [a.id, a.name, a.mention].includes(name));
    if (matches.length === 1) agent = matches[0];
  }
  if (!agent) throw new Error(t("알 수 없는 에이전트입니다."));
  if (!option) return describe(room, agent);
  if (!patch) {
    const value = tail.join(" ");
    if (!value) return invalid();
    if (["모델", "model"].includes(option)) patch = { model: value === "app" ? "" : value, effort: "" };
    else if (["추론", "effort"].includes(option)) patch = { effort: value === "app" ? "" : value };
    else if (["자동승인", "auto"].includes(option) && enabled(value) !== null) {
      if (!enabled(value)) patch = { autoApprove: false };
      else {
        if (!device.canEnableAutoApprove) throw new Error(t("대상 PC의 원격 접속 설정에서 이 기기의 자동 승인 켜기를 허용해 주세요."));
        if (room.permissionMode !== "workspace-write") throw new Error(t("자동 승인은 워크스페이스 쓰기 권한에서만 켤 수 있습니다."));
        if (!agent.available) throw new Error(t("사용 불가"));
        const code = randomBytes(4).toString("hex");
        context.pendingAutoApprove = { agentId: agent.id, sessionId: room.id, updatedAt: room.updatedAt, code, expires: now + 60_000 };
        return [header, t`${agent.name}의 도구 자동 승인을 켤까요?`,
          t("AI가 도구 실행 위험을 판단합니다. CLI가 직접 확인을 요구하는 작업은 승인창이 뜰 수 있습니다."),
          t("60초 안에 다음 명령을 입력해 주세요."), `${prefix} ${ko ? "확인" : "confirm"} ${code}`].join("\n\n");
      }
    } else return invalid();
  }
  const updated = apply({ agentId: agent.id, ...patch });
  return header + "\n" + describe(room, updated.agents.find(a => a.id === agent.id));
}

module.exports = { isSettingsCommand, settingsCommand };
