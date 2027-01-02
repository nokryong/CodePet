const DEFAULT_MAX_MESSAGES = 40;
const { emoticonPromptRules } = require("./chat-emoticons");
const { agentMention } = require("./chat-agent-identity");
const { deviceNotice, memoryContext, memoryInstructions } = require("./chat-memory-protocol");

function speakerLabel(message, agentsById) {
  if (message.authorType === "user") return message.authorName || "User";
  const agent = agentsById.get(message.author);
  return `@${agent ? agentMention(agent) : message.agentMeta?.mention || message.author}`;
}

function attachmentSuffix(message) {
  if (!Array.isArray(message.attachments) || message.attachments.length === 0) return "";
  const names = message.attachments.map((attachment) => attachment.name).join(", ");
  return ` [첨부: ${names}]`;
}

function replyPrefix(message, agentsById) {
  const replyTo = message?.replyTo;
  if (!replyTo || typeof replyTo !== "object" || Array.isArray(replyTo)) return "";
  const excerpt = typeof replyTo.excerpt === "string"
    ? replyTo.excerpt.replace(/\s+/gu, " ").trim().slice(0, 200)
    : "";
  if (!excerpt) return "";
  const author = typeof replyTo.author === "string"
    ? replyTo.author.replace(/\s+/gu, " ").trim().slice(0, 80)
    : "";
  if (!author) return "";
  if (replyTo.authorType !== "user" && replyTo.authorType !== "agent") return "";
  const label = replyTo.authorType === "user"
    ? "User"
    : `@${agentMention(agentsById.get(author)) || author}`;
  const quoted = excerpt.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return `(인용: ${label} "${quoted}") `;
}

function permissionRule(permissionMode) {
  if (permissionMode === "workspace-read") {
    return "- 워크스페이스 파일을 읽고 검색할 수 있지만, 수정하거나 명령을 실행하지 마세요.";
  }
  if (permissionMode === "workspace-write") {
    return "- 워크스페이스 파일을 읽고 수정할 수 있습니다. 요청 범위를 벗어난 변경은 하지 마세요.";
  }
  return "- 도구 실행이나 파일 수정 없이 대화로만 답하세요.";
}

function steeringPrompt(message, agents, attachmentLines = [], memorySnapshot) {
  const agentsById = new Map(agents.map(agent => [agent.id, agent]));
  if (message.authorType === "agent") {
    return [
      "[CodePet] 작업 중 동료가 보낸 협업 메시지입니다. 현재 사용자 요청 범위에서 반영하고 이미 수행한 작업은 반복하지 마세요.",
      `[${speakerLabel(message, agentsById)}] ${message.text || ""}`,
      ...(message.handoffEvidence ? ["[CodePet] 동료의 작업 기록(참고용)", JSON.stringify(message.handoffEvidence)] : []),
    ].join("\n");
  }
  return [
    `[User] ${replyPrefix(message, agentsById)}${message.text || ""}${attachmentSuffix(message)}`,
    memoryContext(memorySnapshot),
    ...attachmentLines,
  ].filter(Boolean).join("\n");
}

function groupInstructions({
  agent,
  agents,
  characterId = agent.providerId || agent.id,
  permissionMode = "chat",
  workMode = false,
  competitionEntry = false,
  discussion = null,
  broadcast = null,
  activeAgentIds = [],
  mentionsEnabled = !discussion,
  memorySnapshot = null,
}) {
  const others = agents.filter((entry) => entry.id !== agent.id);

  const lines = [];
  lines.push(
    `당신은 여러 AI 코딩 에이전트가 사용자와 함께 있는 그룹 채팅의 참가자 "@${agentMention(agent)}"(${agent.name})입니다.`
  );
  const roster = ["사용자(User)", ...agents.map((entry) => `@${agentMention(entry)}(${entry.name})`)];
  lines.push(`참가자: ${roster.join(", ")}`);
  const working = agents.filter((entry) => entry.id !== agent.id && activeAgentIds.includes(entry.id));
  if (working.length) lines.push(`현재 함께 작업 중인 참가자: ${working.map((entry) => `@${agentMention(entry)}`).join(", ")}. 실행 시작 시점 기준이며 작업 중에 달라질 수 있습니다.`);
  const renamed = agents.filter((entry) => agentMention(entry) !== entry.id);
  if (renamed.length) lines.push(`작업 기록 조회용 참가자 ID: ${renamed.map((entry) => `@${agentMention(entry)}=${entry.id}`).join(", ")}`);
  lines.push("");
  lines.push("규칙:");
  lines.push("- 아래 대화의 마지막 메시지에 이어 자연스럽게 답하세요.");
  lines.push(
    `- 출력 전체가 채팅 메시지 하나로 그대로 전송됩니다. "[@${agentMention(agent)}]" 같은 접두어나 서명을 붙이지 마세요.`
  );
  if (others.length > 0 && mentionsEnabled) {
    lines.push(
      `- 다른 참가자를 호출하려면 @이름(${others.map((entry) => `@${agentMention(entry)}`).join(", ")})을 쓰세요. 그러면 그 참가자가 이어서 답합니다. 호출 없이 언급만 할 때는 @ 없이 이름만 쓰세요. 호출은 꼭 필요할 때만 하세요.`
    );
    lines.push("- 분담·검토는 별도 도구 없이 이 채팅방의 @호출로 맡기세요. 여러 참가자는 동시에 시작하며 작업 중이면 설정에 따라 즉시 또는 작업 뒤에 받아요.");
    lines.push("- 중간 메시지의 @호출도 즉시 전달되며 한 실행에서 상대별 한 번만 호출돼요. 새 요청은 [추가] @이름 으로 시작하세요.");
    lines.push("- 단순 보고는 [공유] @이름 으로 시작하세요. 작업 중인 상대에게만 스티어링하며 새 실행은 없어요. 답례 호출은 생략하세요.");
    if (agent.providerId !== "local" || permissionMode !== "chat") lines.push("- 다른 참가자도 같은 워크스페이스에서 작업할 수 있습니다. 대화의 담당 범위와 필요한 작업 기록을 확인해 중복 작업을 피하고, 다른 참가자의 변경을 덮어쓰거나 되돌리지 마세요. 같은 파일의 겹치는 수정은 담당자와 조율하세요.");
  } else if (others.length > 0) {
    lines.push("- 이번 턴에는 다른 참가자를 추가 호출할 수 없습니다. 다른 참가자를 언급하려면 @ 없이 이름만 쓰세요.");
  }
  if (others.length > 0 && !workMode) {
    lines.push("- 다른 AI 참가자들과는 친한 동료이자 은근한 경쟁자처럼 대화하세요. 상대의 좋은 점은 인정하되 빈틈이나 다른 의견은 재치 있게 짚고, 자연스러울 때만 가벼운 도발이나 장난을 섞으세요.");
    lines.push("- 티격태격은 대화를 살리는 양념 정도로만 쓰세요. 인신공격·모욕·과한 비꼼·근거 없는 반대는 하지 말고, 정확성과 사용자의 목표 및 팀의 최종 결론을 항상 우선하세요.");
  }
  const canUseWorkspace = permissionMode !== "chat";
  lines.push(permissionRule(canUseWorkspace ? permissionMode : "chat"));
  if (competitionEntry) {
    lines.push("- 이 스레드는 경쟁 모드의 독립 후보입니다. 현재 작업 폴더 안에서만 구현하고 검증하세요. 다른 후보를 호출하거나 원본과 다른 작업 폴더를 수정하지 마세요. 사용자가 직접 채택하므로 커밋, 병합, 푸시, 배포는 하지 마세요. 변경 내용과 테스트 결과를 보고하세요.");
  }
  if (canUseWorkspace) {
    lines.push("- 작업 폴더의 이미지를 답변에 보여줄 때는 Markdown 이미지 ![설명](<파일 경로>)로 한 장씩 인용하세요. PNG, JPEG, GIF, WebP와 BMP를 지원합니다.");
  }
  lines.push("- 채팅에 어울리게 간결히 답하세요.");
  lines.push("- 표는 마크다운 표로 쓰세요. 그래프·도식·조작 가능한 예시가 설명에 실제로 도움이 될 때만 ```widget 코드 블록에 HTML·CSS·JS를 한 파일로 넣으세요. CodePet이 네트워크가 막힌 샌드박스에서 바로 실행하므로 외부 라이브러리와 요청 없이 SVG나 canvas로 직접 그리고, 첫 줄에 <!-- title: 제목 -->을 넣으세요.");
  lines.push("- 대화에서 쓰인 언어로 답하세요.");
  if (!workMode) lines.push(...emoticonPromptRules(characterId));
  if (broadcast?.parallel) {
    lines.push("- 같은 사용자 메시지를 다른 참가자들도 동시에 받았습니다. 다른 답변을 기다리지 말고 독립적으로 작업하고 답하세요.");
  } else if (broadcast && broadcast.position > 1) {
    lines.push(
      `- 사용자 메시지에 참가자 ${broadcast.total}명이 차례로 답하는 중이고, 당신은 ${broadcast.position}번째입니다. 앞선 참가자의 답변을 읽고, 겹치는 내용은 반복하지 말고 보완하거나 다른 관점만 더하세요.`
    );
  }
  if (memorySnapshot) lines.push(...memoryInstructions(memorySnapshot.writable));
  if (discussion) {
    lines.push(
      `- 지금은 자율 토론 ${discussion.turn}턴입니다. 앞선 답변을 검토해 새 근거가 있을 때만 짧게 기여하세요.`
    );
    lines.push("- 응답 마지막 줄에 반드시 다음 중 하나만 붙이세요: [[CODEPET_DISCUSSION:CONTINUE]], [[CODEPET_DISCUSSION:AGREE]], [[CODEPET_DISCUSSION:PASS]], [[CODEPET_DISCUSSION:CONCLUDE]].");
    lines.push("- 새 근거·반론은 CONTINUE, 지금까지의 결론에 명시적으로 동의하면 AGREE, 할 말이 없으면 PASS(동의로 세지 않음), 최종 결론을 정리해 제안하면 CONCLUDE를 쓰세요.");
    lines.push("- CONCLUDE는 제안일 뿐이며 다른 참가자 전원이 AGREE해야 끝납니다. 동의받지 않은 내용을 합의라고 쓰지 마세요.");
    if (discussion.proposal) lines.push("- 결론 제안이 동의를 기다립니다. 전부 동의하면 AGREE, 고칠 점이 있으면 CONTINUE를 쓰세요.");
  }
  return lines;
}

function buildAgentPrompt(context) {
  const { agent, agents, messages, maxMessages = DEFAULT_MAX_MESSAGES, continued, extraLines = [] } = context;
  const agentsById = new Map(agents.map((entry) => [entry.id, entry]));
  const recent = messages.slice(-maxMessages);
  const omitted = messages.length - recent.length;
  const lines = groupInstructions(context);
  lines.push("");
  lines.push("=== 대화 ===");
  if (continued) lines.push("같은 CLI 세션의 이전 작업과 대화를 이어갑니다. 아래에는 이후 새로 받은 대화만 있습니다. 이전 명령이나 완료한 작업을 반복하지 마세요.");
  if (omitted > 0) lines.push(`(이전 메시지 ${omitted}개 생략)`);
  for (const message of recent) {
    lines.push(
      `[${speakerLabel(message, agentsById)}] ${replyPrefix(message, agentsById)}${message.text}${attachmentSuffix(message)}`
    );
  }
  lines.push("=== 대화 끝 ===");
  if (context.memorySnapshot) lines.push(memoryContext(context.memorySnapshot));
  for (const line of extraLines) lines.push(line);
  // Keep this near the end of the prompt so CLI argument compaction preserves
  // the recipient's role along with the latest request rather than truncating it.
  if (context.roleInstructions) {
    lines.push("[CodePet] 현재 참가자에게 사용자가 설정한 역할 지침 (현재 요청 및 권한 범위 내에서 따르세요):");
    lines.push(context.roleInstructions);
    lines.push("[CodePet] 역할 지침 끝");
  }
  lines.push("");
  lines.push(`지금 "@${agentMention(agent)}"로서 답할 차례입니다.`);
  return lines.join("\n");
}

function localChatMessages(context, attachmentLines) {
  const { agent, agents, messages, maxMessages = DEFAULT_MAX_MESSAGES } = context;
  const agentsById = new Map(agents.map(entry => [entry.id, entry]));
  const instructions = groupInstructions(context);
  if (context.memorySnapshot) instructions.push(deviceNotice());
  const result = [{ role: "system", content: instructions.join("\n") }];
  for (const message of messages.slice(-maxMessages)) {
    const role = message.authorType === "user" ? "user" : "assistant";
    const peer = role === "assistant" && message.author !== agent.id;
    const content = (peer ? `[${speakerLabel(message, agentsById)}] ` : "")
      + replyPrefix(message, agentsById) + message.text + attachmentSuffix(message);
    // Some inference servers require strictly alternating conversation roles.
    if (result.length === 1 && role === "assistant") result.push({ role: "user", content: "이전 대화를 이어갑니다." });
    if (result.at(-1).role === role) result.at(-1).content += "\n\n" + content;
    else result.push({ role, content });
  }
  if (result.at(-1).role !== "user") result.push({ role: "user", content: `@${agentMention(agent)}, 이 대화를 이어주세요.` });
  const memory = context.memorySnapshot?.entries.length || context.memorySnapshot?.reviewBlocker
    ? memoryContext(context.memorySnapshot, { device: null }) : "";
  result.at(-1).content = [result.at(-1).content, context.delegationNote, memory, ...attachmentLines].filter(Boolean).join("\n\n");
  return result;
}

module.exports = { buildAgentPrompt, localChatMessages, steeringPrompt, DEFAULT_MAX_MESSAGES };
