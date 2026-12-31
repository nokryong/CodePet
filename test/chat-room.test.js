const test = require("node:test");
const assert = require("node:assert/strict");
const { ChatRoom } = require("../src/chat/chat-room");
const { MAX_STEPS_PER_RUN, makeStep } = require("../src/chat/chat-run-steps");

function makeAgents() {
  return [
    { id: "claude", name: "Claude", aliases: ["claude"], available: true, enabled: true },
    { id: "codex", name: "Codex", aliases: ["codex"], available: true, enabled: true },
    {
      id: "agy",
      name: "Antigravity",
      aliases: ["agy", "antigravity"],
      available: false,
      enabled: true,
      reason: "agy CLI가 설치되어 있지 않습니다.",
    },
  ];
}

// 즉시 응답하는 페이크 러너: replies[에이전트 id] 배열을 순서대로 소비합니다.
function fakeRunner(replies, calls = []) {
  return ({ agent, prompt, attachments }) => {
    calls.push({ agentId: agent.id, prompt, attachments });
    const queue = replies[agent.id] || [];
    const next = queue.length > 0 ? queue.shift() : { ok: true, text: "…" };
    return { promise: Promise.resolve(next), cancel: () => {} };
  };
}

async function settle(room) {
  await room.waitForIdle();
  await new Promise((resolve) => setImmediate(resolve));
}

test("custom mentions route handoffs by stable ID even if a participant is renamed during a run", async () => {
  const agents = makeAgents().map((agent, index) => ({ ...agent, name: index === 0 ? "검토 담당" : "작업 담당",
    mention: index === 0 ? "검토" : "작업", aliases: [index === 0 ? "검토" : "작업", ...agent.aliases] }));
  let finish;
  const calls = [];
  const room = new ChatRoom({ agents, runAgent: ({ agent, prompt }) => {
    calls.push({ id: agent.id, prompt });
    return { promise: agent.id === "codex" ? new Promise((resolve) => { finish = resolve; })
      : Promise.resolve({ ok: true, text: "검토 완료" }), cancel() {} };
  } });
  const starts = [];
  room.on("run-event", event => { if (event.kind === "run-start") starts.push(event); });
  room.sendUserMessage("@작업 확인해");
  assert.deepEqual(calls.map((call) => call.id), ["codex"]);
  assert.match(calls[0].prompt, /참가자 "@작업"\(작업 담당\)/);
  assert.match(calls[0].prompt, /@검토\(검토 담당\)/);
  assert.match(calls[0].prompt, /@검토=claude/);
  room.setAgents(agents.map((agent) => agent.id === "claude"
    ? { ...agent, name: "새 검토 담당", mention: "리뷰", aliases: ["리뷰", "claude"] } : agent));
  finish({ ok: true, text: "@검토 검토해줘" });
  await settle(room);
  assert.deepEqual(calls.map((call) => call.id), ["codex", "claude"]);
  assert.deepEqual(starts.map(event => event.calledBy), [undefined, "codex"]);
  assert.match(calls[1].prompt, /참가자 "@리뷰"\(새 검토 담당\)/);
  assert.match(calls[1].prompt, /\[@작업\] @검토 검토해줘/);
  assert.equal(room.messages.at(-1).author, "claude");
  assert.equal(room.messages.at(-1).agentMeta.mention, "리뷰");
  assert.equal(room.publicAgents()[0].mention, "리뷰");
});

test("동시 수신한 답변은 완료 순서대로 표시하고 토론은 모두 완료된 뒤 시작한다", async () => {
  const releases = new Map();
  const calls = [];
  const room = new ChatRoom({ agents: makeAgents(), runAgent: ({ agent, prompt }) => {
    calls.push(agent.id);
    if (prompt.includes("자율 토론")) {
      const text = agent.id === "claude" ? "결론 [[CODEPET_DISCUSSION:CONCLUDE]]" : "동의 [[CODEPET_DISCUSSION:AGREE]]";
      return { promise: Promise.resolve({ ok: true, text }), cancel() {} };
    }
    return { promise: new Promise((resolve) => releases.set(agent.id, resolve)), cancel() {} };
  } });
  room.sendUserMessage("@모두 작업해");
  assert.equal(releases.size, 2);
  const discussion = room.startDiscussion();
  releases.get("codex")({ ok: true, text: "빠른 완료" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(room.messages.at(-1).author, "codex");
  assert.equal(calls.length, 2);
  releases.get("claude")({ ok: true, text: "늦은 완료" });
  await discussion;
  await settle(room);
  assert.deepEqual(room.messages.filter((entry) => entry.authorType === "agent").slice(0, 2).map((entry) => entry.text), ["빠른 완료", "늦은 완료"]);
});

test("회사 모드는 캐릭터 말투와 이모티콘을 요청하거나 저장하지 않는다", async () => {
  const calls = [];
  const room = new ChatRoom({ agents: makeAgents(), meta: { workMode: true },
    runAgent: fakeRunner({ codex: [{ ok: true, text: "검토 완료 [[CODEPET_EMOTE:검토완료]]" }] }, calls) });
  room.sendUserMessage("@codex 확인해");
  await settle(room);
  assert.doesNotMatch(calls[0].prompt, /CODEPET_EMOTE|티격태격|가벼운 도발/);
  assert.equal(room.messages.at(-1).emoticons, undefined);
  assert.equal(room.messages.at(-1).contentParts, undefined);
  assert.equal(room.messages.at(-1).text, "검토 완료");
});

test("로컬 모델은 대화 신원을 유지하고 설정한 캐릭터의 이모티콘을 사용한다", async () => {
  const agent = { id: "local-2", providerId: "local", name: "작은 모델", aliases: ["local-2"], available: true, enabled: true };
  const calls = [];
  let selected;
  const response = { ok: true, text: "확인했어요. [[CODEPET_EMOTE:검토완료]]" };
  const room = new ChatRoom({ agents: [agent], getLocalCharacter: () => selected,
    runAgent: fakeRunner({ "local-2": [response, response, response] }, calls) });
  for (const [character, folder] of [[undefined, "gpt"], ["claude", "claude"], ["agy", "gemini"]]) {
    selected = character;
    room.sendUserMessage("@local-2 확인해");
    await settle(room);
    assert.match(calls.at(-1).prompt, /CODEPET_EMOTE/);
    const answer = room.messages.at(-1);
    assert.equal(answer.author, "local-2");
    assert.equal(answer.agentMeta.providerId, "local");
    assert.equal(answer.contentParts.at(-1).folder, folder);
  }
});

test("멘션된 에이전트만 응답한다", async () => {
  const calls = [];
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: fakeRunner({ codex: [{ ok: true, text: "네!" }] }, calls),
  });
  room.sendUserMessage("@codex 응답해라");
  await settle(room);

  assert.deepEqual(calls.map((call) => call.agentId), ["codex"]);
  const agentMessages = room.messages.filter((message) => message.authorType === "agent");
  assert.equal(agentMessages.length, 1);
  assert.equal(agentMessages[0].author, "codex");
  assert.equal(agentMessages[0].text, "네!");
});

test("에이전트 이모티콘 표기는 첫 번째 한 개만 본문과 분리해 저장한다", async () => {
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: fakeRunner({
      codex: [{
        ok: true,
        text: "검토 끝났습니다.\n[[CODEPET_EMOTE:검토완료]]\n[[CODEPET_EMOTE:좋은데]]",
      }],
    }),
  });
  room.sendUserMessage("@codex 검토해줘");
  await settle(room);

  const response = room.messages.find((message) => message.author === "codex");
  assert.equal(response.text, "검토 끝났습니다.");
  assert.deepEqual(response.emoticons, [
    { key: "검토완료", file: "검토완료.webp", folder: "gpt" },
  ]);
  assert.deepEqual(response.contentParts.map((part) => part.type), [
    "text",
    "emoticon",
  ]);
});

test("에이전트 실행 전 준비 단계를 기다리고 실제 오류를 대화에 남긴다", async () => {
  const calls = [];
  const room = new ChatRoom({
    agents: makeAgents(),
    prepareAgent: async ({ agent }) => {
      calls.push(`prepare:${agent.id}`);
      throw new Error("Codex 로컬 프록시 복구 실패: 포트 연결 거부");
    },
    runAgent: () => {
      calls.push("run");
      return { promise: Promise.resolve({ ok: true, text: "실행되면 안 됨" }), cancel: () => {} };
    },
  });
  room.sendUserMessage("@codex 검토해");
  await settle(room);

  assert.deepEqual(calls, ["prepare:codex"]);
  const error = room.messages.find((message) => message.author === "codex" && message.error);
  assert.match(error.text, /프록시 복구 실패: 포트 연결 거부/);
});

test("멘션이 없는 메시지와 첨부는 메인만 받고 직접 호출은 지정한 참가자만 받는다", async () => {
  const calls = [];
  const agents = makeAgents();
  agents[1].isMain = true;
  const room = new ChatRoom({ agents, runAgent: fakeRunner({}, calls) });
  room.sendUserMessage("안녕");
  await settle(room);
  room.sendUserMessage({ attachments: [{ id: "image" }] });
  await settle(room);
  room.sendUserMessage("@claude 안녕");
  await settle(room);
  assert.deepEqual(calls.map(call => call.agentId), ["codex", "codex", "claude"]);
  assert.equal(room.publicAgents().find(agent => agent.isMain).id, "codex");
});

test("여러 수신자는 같은 메시지를 동시에 받고 서로의 미완료 답변을 문맥에 넣지 않는다", async () => {
  const calls = [];
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: fakeRunner(
      {
        claude: [{ ok: true, text: "첫 번째 의견이야" }],
        codex: [{ ok: true, text: "이어서 보완할게요" }],
      },
      calls
    ),
  });
  room.sendUserMessage("@모두 둘 다 의견 줘");
  await settle(room);

  assert.deepEqual(calls.map((call) => call.agentId), ["claude", "codex"]);
  for (const call of calls) {
    assert.match(call.prompt, /동시에 받았습니다/);
    assert.doesNotMatch(call.prompt, /첫 번째 의견이야|2번째입니다/);
  }
});

test("메인을 끄면 다른 참가자에게 자동 전송하지 않고 전체 호출은 활성 참가자에게만 보낸다", async () => {
  const calls = [];
  const agents = makeAgents();
  agents[1].isMain = true;
  agents[1].enabled = false;
  const room = new ChatRoom({ agents, runAgent: fakeRunner({}, calls) });
  room.sendUserMessage("안녕");
  await settle(room);
  assert.equal(calls.length, 0);
  assert.equal(room.messages.at(-1).authorType, "system");
  room.sendUserMessage("@모두 안녕");
  await settle(room);
  assert.deepEqual(calls.map(call => call.agentId), ["claude"]);
});

test("같은 메시지의 수신자는 앞 응답을 기다리지 않고 실행한다", async () => {
  let active = 0;
  let maxActive = 0;
  const calls = [];
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: ({ agent }) => {
      calls.push(agent.id);
      active += 1;
      maxActive = Math.max(maxActive, active);
      return {
        promise: new Promise((resolve) => setImmediate(() => {
          active -= 1;
          resolve({ ok: true, text: `${agent.id} 답변` });
        })),
        cancel: () => {},
      };
    },
  });
  room.sendUserMessage("@모두 모두 한 턴씩 말해");
  await settle(room);

  assert.deepEqual(calls, ["claude", "codex"]);
  assert.equal(maxActive, 2);
});

test("동시 수신 이후의 멘션은 새 요청을 읽는 후속 응답으로 이어진다", async () => {
  const calls = [];
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: fakeRunner({
      claude: [{ ok: true, text: "@codex 이어서 말해줘" }],
      codex: [{ ok: true, text: "한 번만 답할게요" }],
    }, calls),
  });
  room.sendUserMessage("@모두 둘 다 의견 줘");
  await settle(room);

  assert.deepEqual(calls.map((call) => call.agentId), ["claude", "codex", "codex"]);
  assert.match(calls[2].prompt, /@codex 이어서 말해줘/);
});

test("동시 실행 중인 수신자의 후속 호출은 기존 응답 뒤에 실행한다", async () => {
  const agents = makeAgents();
  agents[2].available = true;
  const calls = [];
  const room = new ChatRoom({
    agents,
    runAgent: fakeRunner({
      claude: [{ ok: true, text: "@agy 다음으로 답해줘" }],
      codex: [{ ok: true, text: "Codex 답" }],
      agy: [{ ok: true, text: "AGY 답" }],
    }, calls),
  });
  room.sendUserMessage("@모두 셋 다 의견 줘");
  await settle(room);

  assert.deepEqual(calls.map((call) => call.agentId), ["claude", "codex", "agy", "agy"]);
  assert.ok(calls.slice(0, 3).every((call) => /동시에 받았습니다/.test(call.prompt)));
  assert.doesNotMatch(calls[3].prompt, /동시에 받았습니다/);
  assert.match(calls[3].prompt, /@agy 다음으로 답해줘/);
});

test("단독 응답의 여러 멘션은 문장 순서대로 함께 시작한다", async () => {
  const agents = makeAgents();
  agents[2].available = true;
  const calls = [];
  const room = new ChatRoom({
    agents,
    runAgent: fakeRunner({
      claude: [{ ok: true, text: "@agy 먼저, @codex 다음으로 답해줘" }],
      codex: [{ ok: true, text: "Codex 답" }],
      agy: [{ ok: true, text: "AGY 답" }],
    }, calls),
  });
  room.sendUserMessage("@claude 의견 줘");
  await settle(room);

  assert.deepEqual(calls.map((call) => call.agentId), ["claude", "agy", "codex"]);
});

test("전달받은 작업을 다른 참가자에게 다시 전달할 수 있다", async () => {
  const agents = makeAgents();
  agents[2].available = true;
  const calls = [];
  const room = new ChatRoom({
    agents,
    runAgent: fakeRunner({
      claude: [{ ok: true, text: "@agy 다음으로 답해줘" }],
      codex: [{ ok: true, text: "Codex 답" }],
      agy: [{ ok: true, text: "@codex 다시 답해줘" }],
    }, calls),
  });
  room.sendUserMessage("@claude 의견 줘");
  await settle(room);

  assert.deepEqual(calls.map((call) => call.agentId), ["claude", "agy", "codex"]);
  assert.ok(calls.every((call) => !/추가 호출할 수 없습니다/.test(call.prompt)));
});

test("턴 상태 이벤트는 동시에 작업 중인 모든 참가자를 공개한다", async () => {
  const agents = makeAgents();
  agents[2].available = true;
  const states = [];
  const room = new ChatRoom({
    agents,
    runAgent: fakeRunner({
      claude: [{ ok: true, text: "@agy 먼저, @codex 다음으로 답해줘" }],
      codex: [{ ok: true, text: "Codex 답" }],
      agy: [{ ok: true, text: "AGY 답" }],
    }),
  });
  room.on("turn-state", (state) => states.push(state));
  room.sendUserMessage("@모두 셋 다 의견 줘");
  await settle(room);

  assert.ok(states.some((state) =>
    state.current === "claude"
    && state.currentAgents.join(",") === "claude,codex,agy"
    && state.queue.length === 0
  ));
});

test("새 사용자 멘션은 진행 중인 동시 작업 뒤에 실행한다", async () => {
  const agents = makeAgents();
  agents[2].available = true;
  const calls = [];
  const states = [];
  let releaseFirst;
  const room = new ChatRoom({
    agents,
    runAgent: ({ agent }) => {
      calls.push(agent.id);
      if (calls.length === 1) {
        return {
          promise: new Promise((resolve) => { releaseFirst = resolve; }),
          cancel: () => {},
        };
      }
      return { promise: Promise.resolve({ ok: true, text: `${agent.id} 답` }), cancel: () => {} };
    },
  });
  room.on("turn-state", (state) => states.push(state));

  room.sendUserMessage("@agy @claude @codex 셋 다 의견 줘");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ["agy", "claude", "codex"]);

  room.sendUserMessage("@agy 네 말투를 소개해줘");
  assert.ok(states.some((state) =>
    state.current === "agy"
    && state.queue.map((turn) => turn.agentId).join(",") === "agy"
  ));

  releaseFirst({ ok: true, text: "AGY 첫 답" });
  await settle(room);

  assert.deepEqual(calls, ["agy", "claude", "codex", "agy"]);
});

test("사용자 다중 멘션은 문장에 나온 순서를 보존한다", async () => {
  const agents = makeAgents();
  agents[2].available = true;
  const calls = [];
  let releaseFirst;
  const room = new ChatRoom({
    agents,
    runAgent: ({ agent }) => {
      calls.push(agent.id);
      if (calls.length === 1) {
        return {
          promise: new Promise((resolve) => { releaseFirst = resolve; }),
          cancel: () => {},
        };
      }
      return { promise: Promise.resolve({ ok: true, text: `${agent.id} 답` }), cancel: () => {} };
    },
  });

  room.sendUserMessage("@claude 먼저 기다려줘");
  await new Promise((resolve) => setImmediate(resolve));
  room.sendUserMessage("@agy 먼저, @codex 다음으로 답해줘");
  releaseFirst({ ok: true, text: "Claude 답" });
  await settle(room);

  assert.deepEqual(calls, ["claude", "agy", "codex"]);
});

test("서로 다른 사용자 메시지의 같은 에이전트 턴은 합치지 않는다", async () => {
  const calls = [];
  let releaseFirst;
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: ({ agent }) => {
      calls.push(agent.id);
      if (calls.length === 1) {
        return {
          promise: new Promise((resolve) => { releaseFirst = resolve; }),
          cancel: () => {},
        };
      }
      return { promise: Promise.resolve({ ok: true, text: "두 번째 답" }), cancel: () => {} };
    },
  });
  room.sendUserMessage("@codex 첫 질문");
  room.sendUserMessage("@codex 둘째 질문");
  releaseFirst({ ok: true, text: "첫 번째 답" });
  await settle(room);

  assert.deepEqual(calls, ["codex", "codex"]);
});

test("한 답변에서 여러 명을 호출하면 앞 참가자의 완료를 기다리지 않는다", async () => {
  const agents = makeAgents();
  agents[2].available = true;
  const calls = [];
  let active = 0;
  let maxActive = 0;
  const replies = {
    claude: [{ ok: true, text: "@codex 먼저, @agy도 다음에 답해줘" }],
    codex: [{ ok: true, text: "Codex 답" }],
    agy: [{ ok: true, text: "AGY 답" }],
  };
  const room = new ChatRoom({
    agents,
    runAgent: ({ agent }) => {
      calls.push(agent.id);
      active += 1;
      maxActive = Math.max(maxActive, active);
      const result = replies[agent.id].shift();
      return {
        promise: new Promise((resolve) => setImmediate(() => {
          active -= 1;
          resolve(result);
        })),
        cancel: () => {},
      };
    },
  });
  room.sendUserMessage("@claude 의견을 이어가줘");
  await settle(room);

  assert.deepEqual(calls, ["claude", "codex", "agy"]);
  assert.equal(maxActive, 2);
});

test("설치되지 않은 에이전트를 부르면 이유가 담긴 시스템 안내를 남긴다", async () => {
  const calls = [];
  const room = new ChatRoom({ agents: makeAgents(), runAgent: fakeRunner({}, calls) });
  room.sendUserMessage("@agy 있니?");
  await settle(room);

  assert.equal(calls.length, 0);
  const systemMessages = room.messages.filter((message) => message.authorType === "system");
  assert.equal(systemMessages.length, 1);
  assert.match(systemMessages[0].text, /설치되어 있지 않습니다/);
});

test("모두 멘션은 참여 중인 에이전트만 호출하고 직접 멘션한 미설치 CLI는 안내한다", async () => {
  const agents = makeAgents();
  agents[1].enabled = false;
  const calls = [];
  const room = new ChatRoom({ agents, runAgent: fakeRunner({}, calls) });

  room.sendUserMessage("@모두 응답해");
  await settle(room);
  assert.deepEqual(calls.map(({ agentId }) => agentId), ["claude"]);
  assert.equal(room.messages.filter(({ authorType }) => authorType === "system").length, 0);

  room.sendUserMessage("@agy @모두 응답해");
  await settle(room);
  assert.deepEqual(calls.map(({ agentId }) => agentId), ["claude", "claude"]);
  const notices = room.messages.filter(({ authorType }) => authorType === "system");
  assert.equal(notices.length, 1);
  assert.match(notices[0].text, /설치되어 있지 않습니다/);
});

test("세션에서 비활성화된 에이전트는 멘션해도 실행되지 않는다", async () => {
  const agents = makeAgents();
  agents[1].enabled = false;
  const calls = [];
  const room = new ChatRoom({ agents, runAgent: fakeRunner({}, calls) });
  room.sendUserMessage("@codex 응답해라");
  await settle(room);

  assert.equal(calls.length, 0);
  const systemMessages = room.messages.filter((message) => message.authorType === "system");
  assert.match(systemMessages[0].text, /비활성화/);
});

test("에이전트가 @이름으로 부르면 그 에이전트가 이어서 응답한다", async () => {
  const calls = [];
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: fakeRunner(
      {
        claude: [{ ok: true, text: "@codex 네 생각은? Antigravity 얘기도 참고해." }],
        codex: [{ ok: true, text: "불려서 답합니다." }],
      },
      calls
    ),
  });
  room.sendUserMessage("@claude 의견 줘");
  await settle(room);

  // @codex는 실제 호출, @ 없는 "Antigravity"는 언급이라 실행되지 않는다.
  assert.deepEqual(calls.map((call) => call.agentId), ["claude", "codex"]);
  const agentMessages = room.messages.filter((message) => message.authorType === "agent");
  assert.equal(agentMessages.length, 2);
  assert.equal(agentMessages[1].author, "codex");
});

test("작업 전달과 결과 보고는 왕복 횟수에 관계없이 이어지고 자기 호출은 무시된다", async () => {
  const calls = [];
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: fakeRunner(
      {
        claude: [
          { ok: true, text: "@claude 나 말고 @codex 어때?" },
          { ok: true, text: "@codex 다시 부른다!" },
        ],
        codex: [{ ok: true, text: "@claude 되물을게요." }],
      },
      calls
    ),
  });
  room.sendUserMessage("@claude 시작해");
  await settle(room);

  assert.deepEqual(calls.map((call) => call.agentId), ["claude", "codex", "claude", "codex"]);
  assert.match(calls[1].prompt, /그러면 그 참가자가 이어서 답합니다/);
  assert.match(calls[2].prompt, /그러면 그 참가자가 이어서 답합니다/);
});

test("코드·이메일·그룹 별칭은 에이전트 답변에서 추가 호출을 만들지 않는다", async () => {
  const calls = [];
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: fakeRunner({
      claude: [{ ok: true, text: "`@codex` contact@codex.dev @모두" }],
    }, calls),
  });
  room.sendUserMessage("@claude 시작해");
  await settle(room);
  assert.deepEqual(calls.map((call) => call.agentId), ["claude"]);
});

test("답변의 코드 안에 백틱 문자열이 있어도 예시 멘션으로 다른 에이전트를 호출하지 않는다", async () => {
  const calls = [];
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: fakeRunner({
      claude: [{ ok: true, text: '```js\nconst delimiter = "```";\n@codex\n```' }],
    }, calls),
  });
  room.sendUserMessage("@claude 예시를 보여줘");
  await settle(room);
  assert.deepEqual(calls.map((call) => call.agentId), ["claude"]);
});

test("줄 중간 백틱과 공백이 붙은 닫는 펜스 뒤의 실제 멘션은 전달한다", async () => {
  for (const text of ["예시 ```x``` 뒤 @codex", "```js\nx\n```\u00a0\n@codex"]) {
    const calls = [];
    const room = new ChatRoom({
      agents: makeAgents(),
      runAgent: fakeRunner({ claude: [{ ok: true, text }] }, calls),
    });
    room.sendUserMessage("@claude 검토해줘");
    await settle(room);
    assert.deepEqual(calls.map((call) => call.agentId), ["claude", "codex"], text);
  }
});

test("한 작업의 20회 왕복에서도 호출과 첨부가 유지된다", async () => {
  const calls = [];
  const attachment = { id: "review", name: "task.txt", kind: "text" };
  const room = new ChatRoom({ agents: makeAgents(), runAgent: ({ agent, prompt, attachments }) => {
    calls.push({ agentId: agent.id, prompt, attachments });
    const next = agent.id === "claude" ? "codex" : "claude";
    return { promise: Promise.resolve({ ok: true, text: calls.length < 20
      ? `@${next} 검토와 결과 보고를 이어가줘` : "작업 완료" }), cancel() {} };
  } });
  room.sendUserMessage({ text: "@claude 작업해줘", attachments: [attachment] });
  await settle(room);
  assert.equal(calls.length, 20);
  assert.ok(calls.every((call, index) => call.agentId === (index % 2 ? "codex" : "claude")));
  assert.ok(calls.every((call) => !/추가 호출할 수 없습니다/.test(call.prompt)));
  assert.ok(calls.every((call) => call.attachments[0] === attachment));
  assert.equal(room.messages.at(-1).text, "작업 완료");
});

test("길게 이어지는 멘션도 사용자 개입 시 즉시 취소하고 다음 호출을 막는다", async () => {
  const calls = [];
  let cancelled = false;
  const room = new ChatRoom({ agents: makeAgents(), runAgent: ({ agent }) => {
    calls.push(agent.id);
    const next = agent.id === "claude" ? "codex" : "claude";
    if (calls.length === 12) {
      let finish;
      return { promise: new Promise((resolve) => {
        finish = resolve;
        setImmediate(() => room.interject());
      }), cancel: () => { cancelled = true; finish({ ok: true, text: `@${next} 늦은 호출` }); } };
    }
    return { promise: Promise.resolve({ ok: true, text: `@${next} 이어가줘` }), cancel() {} };
  } });
  room.sendUserMessage("@claude 시작해");
  await settle(room);
  assert.equal(calls.length, 12);
  assert.equal(cancelled, true);
  assert.equal(room.turnQueue.length, 0);
  assert.ok(room.messages.every((message) => !message.text.includes("늦은 호출")));
});

test("작업 중인 같은 수신자의 후속 호출은 그 수신자의 완료를 기다린다", async () => {
  const calls = [];
  let finishCodex;
  const room = new ChatRoom({ agents: makeAgents(), runAgent: ({ agent, prompt }) => {
    calls.push({ agentId: agent.id, prompt });
    if (calls.length === 1) return { promise: Promise.resolve({ ok: true, text: "@codex 결과를 검토해줘" }), cancel() {} };
    if (calls.length === 2) return { promise: new Promise((resolve) => { finishCodex = resolve; }), cancel() {} };
    return { promise: Promise.resolve({ ok: true, text: "검토 완료" }), cancel() {} };
  } });
  room.sendUserMessage("@모두 작업해");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 2);
  assert.equal(room.turnQueue.length, 1);
  finishCodex({ ok: true, text: "초기 작업 완료" });
  await settle(room);
  assert.deepEqual(calls.map((call) => call.agentId), ["claude", "codex", "codex"]);
  assert.match(calls[2].prompt, /@codex 결과를 검토해줘/);
  assert.match(calls[2].prompt, /초기 작업 완료/);
});

test("토론 답변의 @멘션은 자체 턴 외 추가 호출을 만들지 않는다", async () => {
  const calls = [];
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: fakeRunner({
      claude: [{ ok: true, text: "@codex 확인해줘\n[[CODEPET_DISCUSSION:CONCLUDE]]" }],
      codex: [{ ok: true, text: "동의해요.\n[[CODEPET_DISCUSSION:AGREE]]" }],
    }, calls),
  });
  await room.startDiscussion();
  await settle(room);
  // codex는 자기 토론 차례에 한 번만 말하고, 멘션 때문에 따로 불리지 않는다.
  assert.deepEqual(calls.map((call) => call.agentId), ["claude", "codex"]);
  assert.ok(calls.every((call) => /자율 토론/.test(call.prompt)));
  assert.match(calls[0].prompt, /추가 호출할 수 없습니다/);
});

test("멘션 연쇄 응답에도 원래 첨부를 전달한다", async () => {
  const calls = [];
  const attachment = { id: "a", name: "review.txt", kind: "text" };
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: fakeRunner({
      claude: [{ ok: true, text: "@codex도 파일을 확인해줘" }],
      codex: [{ ok: true, text: "확인했어요" }],
    }, calls),
  });
  room.sendUserMessage({ text: "@claude 검토해", attachments: [attachment] });
  await settle(room);
  assert.deepEqual(calls.map((call) => call.attachments), [[attachment], [attachment]]);
});

test("멘션 호출도 비활성·미설치 에이전트는 건너뛴다", async () => {
  const calls = [];
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: fakeRunner(
      { claude: [{ ok: true, text: "@agy 있어?" }] },
      calls
    ),
  });
  room.sendUserMessage("@claude 시작해");
  await settle(room);

  // agy는 available:false라 멘션 호출로도 실행되지 않는다.
  assert.deepEqual(calls.map((call) => call.agentId), ["claude"]);
});

test("자율 토론의 결론 제안은 나머지 전원이 동의해야 끝난다", async () => {
  const calls = [];
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: fakeRunner({
      claude: [
        { ok: true, text: "첫 의견\n[[CODEPET_DISCUSSION:CONTINUE]]" },
        { ok: true, text: "제안에 동의해요.\n[[CODEPET_DISCUSSION:AGREE]]" },
      ],
      codex: [{ ok: true, text: "최종 결론\n[[CODEPET_DISCUSSION:CONCLUDE]]" }],
    }, calls),
  });
  const result = await room.startDiscussion();
  await settle(room);

  assert.equal(result.ok, true);
  assert.deepEqual(calls.map((call) => call.agentId), ["claude", "codex", "claude"]);
  assert.match(calls[0].prompt, /자율 토론 1턴/);
  assert.doesNotMatch(calls[1].prompt, /결론 제안이 동의를 기다립니다/);
  assert.match(calls[2].prompt, /결론 제안이 동의를 기다립니다/);
  assert.equal(result.concluded, true);
  assert.equal(result.noConsensus, false);
  const notices = room.messages.filter((message) => message.authorType === "system");
  assert.match(notices[0].text, /토론 시작/);
  assert.match(notices.at(-1).text, /합의하거나 결론/);
});

test("첫 턴의 결론 제안만으로는 다른 참가자가 말하기 전에 토론이 끝나지 않는다", async () => {
  const calls = [];
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: fakeRunner({
      claude: [
        { ok: true, text: "혼자 정리한 결론\n[[CODEPET_DISCUSSION:CONCLUDE]]" },
        { ok: true, text: "반론을 반영했어요.\n[[CODEPET_DISCUSSION:CONCLUDE]]" },
      ],
      codex: [
        { ok: true, text: "2번은 동의할 수 없어요.\n[[CODEPET_DISCUSSION:CONTINUE]]" },
        { ok: true, text: "이제 동의해요.\n[[CODEPET_DISCUSSION:AGREE]]" },
      ],
    }, calls),
  });
  const result = await room.startDiscussion();
  await settle(room);

  assert.deepEqual(calls.map((call) => call.agentId), ["claude", "codex", "claude", "codex"]);
  assert.equal(result.concluded, true);
});

test("전원이 명시적으로 동의하면 결론 제안 없이도 토론을 끝낸다", async () => {
  const calls = [];
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: fakeRunner({
      claude: [{ ok: true, text: "동의합니다.\n[[CODEPET_DISCUSSION:AGREE]]" }],
      codex: [{ ok: true, text: "저도 동의해요.\n[[CODEPET_DISCUSSION:AGREE]]" }],
    }, calls),
  });
  const result = await room.startDiscussion();
  assert.equal(result.concluded, true);
  assert.equal(calls.length, 2);
});

test("PASS는 동의로 세지 않아 결론 제안에 기권만 있으면 결론 없이 끝난다", async () => {
  const calls = [];
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: fakeRunner({
      claude: [
        { ok: true, text: "결론 제안\n[[CODEPET_DISCUSSION:CONCLUDE]]" },
        { ok: true, text: "[[CODEPET_DISCUSSION:AGREE]]" },
      ],
      codex: [{ ok: true, text: "[[CODEPET_DISCUSSION:PASS]]" }],
    }, calls),
  });
  const result = await room.startDiscussion();
  await settle(room);

  assert.deepEqual(calls.map((call) => call.agentId), ["claude", "codex", "claude"]);
  assert.equal(result.concluded, false);
  assert.equal(result.noConsensus, true);
  assert.match(room.messages.at(-1).text, /결론 없이 토론을 마쳤습니다/);
});

test("한 바퀴 내내 전원이 기권하면 결론 없이 끝난다", async () => {
  const calls = [];
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: fakeRunner({
      claude: [{ ok: true, text: "[[CODEPET_DISCUSSION:PASS]]" }],
      codex: [{ ok: true, text: "[[CODEPET_DISCUSSION:PASS]]" }],
    }, calls),
  });
  const result = await room.startDiscussion();
  assert.equal(calls.length, 2);
  assert.equal(result.concluded, false);
  assert.equal(result.noConsensus, true);
});

test("새 기여가 나오면 앞선 동의는 무효가 되어 다시 동의를 받아야 한다", async () => {
  const calls = [];
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: fakeRunner({
      claude: [
        { ok: true, text: "동의\n[[CODEPET_DISCUSSION:AGREE]]" },
        { ok: true, text: "[[CODEPET_DISCUSSION:PASS]]" },
      ],
      codex: [
        { ok: true, text: "새 근거 추가\n[[CODEPET_DISCUSSION:CONTINUE]]" },
        { ok: true, text: "동의\n[[CODEPET_DISCUSSION:AGREE]]" },
      ],
    }, calls),
  });
  const result = await room.startDiscussion();
  // claude의 첫 동의는 codex의 새 근거 앞의 일이라 무효다. 새 근거 뒤에는 claude가 기권만 했으므로 합의가 아니다.
  assert.deepEqual(calls.map((call) => call.agentId), ["claude", "codex", "claude", "codex"]);
  assert.equal(result.concluded, false);
  assert.equal(result.noConsensus, true);
});

test("토론은 9턴을 넘어도 결론이 나올 때까지 이어진다", async () => {
  const calls = [];
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: ({ agent }) => {
      calls.push(agent.id);
      const text = calls.length === 15 ? "결론 [[CODEPET_DISCUSSION:CONCLUDE]]"
        : calls.length > 15 ? "동의 [[CODEPET_DISCUSSION:AGREE]]"
          : "검토 중 [[CODEPET_DISCUSSION:CONTINUE]]";
      return { promise: Promise.resolve({ ok: true, text }), cancel() {} };
    },
  });
  const result = await room.startDiscussion({ rounds: 2 });
  await settle(room);

  assert.equal(result.truncated, false);
  assert.equal(result.concluded, true);
  assert.equal(calls.length, 16);
  const budgetNotice = room.messages.find(
    (message) => message.authorType === "system" && /예산/.test(message.text)
  );
  assert.equal(budgetNotice, undefined);
});

test("토론 중 실제 실행 실패는 반복 재시도하지 않는다", async () => {
  const calls = [];
  const room = new ChatRoom({ agents: makeAgents(),
    runAgent: fakeRunner({ claude: [{ ok: false, error: "CLI 실행 실패" }] }, calls) });
  const result = await room.startDiscussion();
  assert.equal(result.ok, false);
  assert.equal(result.concluded, false);
  assert.equal(calls.length, 1);
  assert.match(room.messages.at(-1).text, /실행이 완료되지 않아/);
});

test("토론에는 사용 가능한 에이전트가 두 명 이상 필요하다", async () => {
  const agents = makeAgents();
  agents[1].enabled = false; // codex 비활성화 → claude만 남음
  const room = new ChatRoom({ agents, runAgent: fakeRunner({}) });
  const result = await room.startDiscussion({ rounds: 1 });
  assert.equal(result.ok, false);
  assert.match(result.error, /두 명 이상/);
});

test("중지하면 토론 나머지 실행이 취소된다", async () => {
  const calls = [];
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: ({ agent }) => {
      calls.push(agent.id);
      return {
        promise: new Promise((resolve) => {
          setImmediate(() => {
            if (calls.length === 1) room.stopAll();
            resolve({ ok: true, text: "답" });
          });
        }),
        cancel: () => {},
      };
    },
  });
  await room.startDiscussion({ rounds: 3 });
  await settle(room);

  // 첫 실행 도중 stopAll → 이후 슬롯은 세대 검사로 모두 건너뛴다.
  assert.equal(calls.length, 1);
});

test("토론 종료 표기는 이모티콘 위치 데이터나 화면 본문에 남지 않는다", async () => {
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: fakeRunner({
      claude: [{
        ok: true,
        text: "결론입니다.\n[[CODEPET_EMOTE:검토완료]]\n[[CODEPET_DISCUSSION:CONCLUDE]]",
      }],
      codex: [{ ok: true, text: "동의해요.\n[[CODEPET_DISCUSSION:AGREE]]" }],
    }),
  });
  await room.startDiscussion();
  await settle(room);

  const response = room.messages.find((message) => message.author === "claude");
  assert.equal(response.text, "결론입니다.");
  assert.deepEqual(response.contentParts, [
    { type: "text", text: "결론입니다." },
    { type: "emoticon", key: "검토완료", file: "검토완료.webp", folder: "claude" },
  ]);
});

test("토론 중 예약된 일반 응답은 토론이 끝날 때까지 발언하지 않는다", async () => {
  const calls = [];
  let releaseFirst;
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: ({ agent, prompt }) => {
      calls.push({ agentId: agent.id, discussion: /자율 토론/.test(prompt) });
      if (calls.length === 1) {
        return {
          promise: new Promise((resolve) => { releaseFirst = resolve; }),
          cancel: () => {},
        };
      }
      const discussionText = agent.id === "codex" ? "토론 결론\n[[CODEPET_DISCUSSION:CONCLUDE]]" : "동의\n[[CODEPET_DISCUSSION:AGREE]]";
      const text = /자율 토론/.test(prompt) ? discussionText : "별도 질문 답변";
      return { promise: Promise.resolve({ ok: true, text }), cancel: () => {} };
    },
  });

  const discussion = room.startDiscussion();
  await new Promise((resolve) => setImmediate(resolve));
  room.sendUserMessage("@codex 별도 질문");
  releaseFirst({ ok: true, text: "첫 의견\n[[CODEPET_DISCUSSION:CONTINUE]]" });
  await discussion;
  await settle(room);

  assert.deepEqual(calls, [
    { agentId: "claude", discussion: true },
    { agentId: "codex", discussion: true },
    { agentId: "claude", discussion: true },
    { agentId: "codex", discussion: false },
  ]);
});

test("중지하면 진행 중인 턴과 같은 참가자의 대기 턴도 폐기한다", async () => {
  const calls = [];
  let resolveActive;
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: ({ agent }) => {
      calls.push(agent.id);
      return {
        promise: new Promise((resolve) => { resolveActive = resolve; }),
        cancel: () => resolveActive({ ok: false, cancelled: true }),
      };
    },
  });
  room.sendUserMessage("@claude 먼저 답해");
  room.sendUserMessage("@claude 다음 작업");
  await new Promise((resolve) => setImmediate(resolve));
  room.stopAll();
  await settle(room);

  assert.deepEqual(calls, ["claude"]);
  assert.equal(room.turnQueue.length, 0);
});

test("턴 상태는 현재 발언자와 취소 가능한 대기 턴을 공개한다", async () => {
  let releaseActive;
  const states = [];
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: ({ agent }) => ({
      promise: agent.id === "claude"
        ? new Promise((resolve) => { releaseActive = resolve; })
        : Promise.resolve({ ok: true, text: "두 번째 답" }),
      cancel: () => {},
    }),
  });
  room.on("turn-state", (state) => states.push(state));

  room.sendUserMessage("@claude 먼저 답해");
  room.sendUserMessage("@claude 다음 작업");
  await new Promise((resolve) => setImmediate(resolve));

  const snapshot = room.turnState();
  assert.equal(snapshot.current, "claude");
  assert.equal(snapshot.queue.length, 1);
  assert.equal(snapshot.queue[0].agentId, "claude");
  assert.equal(room.cancelTurn(snapshot.queue[0].turnId), true);
  assert.equal(room.turnState().queue.length, 0);

  releaseActive({ ok: true, text: "첫 번째 답" });
  await settle(room);
  assert.ok(states.some((state) => state.current === "claude"));
  assert.equal(states.at(-1).current, null);
});

test("사용자 개입은 동시 실행을 모두 중지하고 늦은 결과를 버린다", async () => {
  const calls = [];
  let cancelled = false;
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: ({ agent }) => {
      calls.push(agent.id);
      let resolveActive;
      return {
        promise: new Promise((resolve) => { resolveActive = resolve; }),
        cancel: () => {
          cancelled = true;
          resolveActive({ ok: true, text: "취소 뒤 늦은 답변 @codex" });
        },
      };
    },
  });
  room.sendUserMessage("@모두 둘 다 답해");
  await new Promise((resolve) => setImmediate(resolve));

  const result = room.interject();
  await settle(room);

  assert.deepEqual(result, { dropped: 0, interrupted: true });
  assert.equal(cancelled, true);
  assert.deepEqual(calls, ["claude", "codex"]);
  assert.equal(room.messages.filter((message) => message.authorType === "agent").length, 0);
  assert.equal(room.turnState().queue.length, 0);
  assert.match(room.messages.at(-1).text, /다음 차례는 사용자/);
});

test("재시도를 허용해도 준비와 실행 모두 기존 권한을 유지한다", async () => {
  const calls = [];
  const prepared = [];
  const room = new ChatRoom({
    agents: makeAgents(),
    prepareAgent: ({ autoApprove }) => { prepared.push(autoApprove); },
    runAgent: ({ agent, autoApprove }) => {
      calls.push({ agentId: agent.id, autoApprove });
      return {
        promise: Promise.resolve(calls.length === 2
          ? { ok: true, text: "승인 후 완료" }
          : { ok: false, approvalRequired: true, approval: { summary: "명령 권한" } }),
        cancel: () => {},
      };
    },
  });
  room.once("approval-request", ({ approvalId, retryScope }) => {
    assert.equal(retryScope, "retry");
    room.resolveApproval(approvalId, "approve");
  });
  room.sendUserMessage("@codex 실행해줘");
  await settle(room);
  assert.deepEqual(calls, [
    { agentId: "codex", autoApprove: false },
    { agentId: "codex", autoApprove: false },
  ]);
  assert.deepEqual(prepared, [false, false]);
  assert.equal(room.messages.at(-1).text, "승인 후 완료");
});

test("승인 후 재시도도 권한을 요구하면 상세 원인을 남긴다", async () => {
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: () => ({
      promise: Promise.resolve({
        ok: false,
        approvalRequired: true,
        approval: {
          summary: "도구 실행 권한이 필요합니다.",
          detail: "종료 코드 1 · 워크스페이스 밖 경로 접근이 거부되었습니다",
        },
        diagnostics: { provider: "codex", exitCode: 1 },
      }),
      cancel: () => {},
    }),
  });
  room.once("approval-request", ({ approvalId }) => room.resolveApproval(approvalId, "approve"));
  room.sendUserMessage("@codex 실행해줘");
  await settle(room);

  const failure = room.messages.at(-1);
  assert.equal(failure.error, true);
  assert.doesNotMatch(failure.text, /알 수 없는 오류/);
  assert.match(failure.text, /승인 후 재시도에도 권한을 획득하지 못했습니다/);
  assert.match(failure.text, /워크스페이스 밖 경로 접근이 거부되었습니다/);
  assert.equal(failure.diagnostics.approvedRetry, true);
});

test("자동 승인 상태에서 권한 요청이 반환되면 상세 원인을 남긴다", async () => {
  const agents = makeAgents().map((agent) =>
    agent.id === "codex" ? { ...agent, autoApprove: true } : agent
  );
  const calls = [];
  let approvalAsked = false;
  const room = new ChatRoom({
    agents,
    runAgent: ({ autoApprove }) => {
      calls.push(autoApprove);
      return {
        promise: Promise.resolve({
          ok: false,
          approvalRequired: true,
          approval: { summary: "도구 실행 권한이 필요합니다.", detail: "샌드박스 실행 차단" },
        }),
        cancel: () => {},
      };
    },
  });
  room.on("approval-request", () => { approvalAsked = true; });
  room.sendUserMessage("@codex 실행해줘");
  await settle(room);

  assert.deepEqual(calls, [true]);
  assert.equal(approvalAsked, false);
  const failure = room.messages.at(-1);
  assert.equal(failure.error, true);
  assert.doesNotMatch(failure.text, /알 수 없는 오류/);
  assert.match(failure.text, /자동 승인으로 실행했지만 권한 요청이 다시 발생했습니다/);
  assert.match(failure.text, /샌드박스 실행 차단/);
});

test("권한 요청을 거부하면 기존 문구를 유지한다", async () => {
  const calls = [];
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: ({ autoApprove }) => {
      calls.push(autoApprove);
      return {
        promise: Promise.resolve({
          ok: false,
          approvalRequired: true,
          approval: { summary: "명령 권한" },
        }),
        cancel: () => {},
      };
    },
  });
  room.once("approval-request", ({ approvalId }) => room.resolveApproval(approvalId, "deny"));
  room.sendUserMessage("@codex 실행해줘");
  await settle(room);

  assert.deepEqual(calls, [false]);
  const failure = room.messages.at(-1);
  assert.equal(failure.error, true);
  assert.equal(failure.text, "권한 요청을 거부했습니다.");
});

test("원인 없는 실패도 내부 식별자로 설명된다", async () => {
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: fakeRunner({ codex: [{ ok: false }] }),
  });
  room.sendUserMessage("@codex 실행해줘");
  await settle(room);

  const failure = room.messages.at(-1);
  assert.equal(failure.error, true);
  assert.doesNotMatch(failure.text, /알 수 없는 오류/);
  assert.match(failure.text, /원인이 기록되지 않았습니다/);
});

test("실패한 응답은 오류 메시지로 남는다", async () => {
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: fakeRunner({ codex: [{ ok: false, error: "시간 초과 (300초)" }] }),
  });
  room.sendUserMessage("@codex 응답해라");
  await settle(room);

  const agentMessages = room.messages.filter((message) => message.authorType === "agent");
  assert.equal(agentMessages.length, 1);
  assert.equal(agentMessages[0].error, true);
});

test("오류 메시지는 다음 프롬프트의 대화 기록에서 제외된다", async () => {
  const prompts = [];
  const calls = [];
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: ({ agent, prompt }) => {
      calls.push(agent.id);
      prompts.push(prompt);
      const result =
        calls.length === 1 ? { ok: false, error: "빈 응답" } : { ok: true, text: "복구!" };
      return { promise: Promise.resolve(result), cancel: () => {} };
    },
  });
  room.sendUserMessage("@codex 하나");
  await settle(room);
  room.sendUserMessage("@codex 둘");
  await settle(room);

  assert.equal(prompts.length, 2);
  assert.doesNotMatch(prompts[1], /빈 응답/);
});

test("중지하면 진행 중인 실행을 취소하고 늦은 결과를 버린다", async () => {
  let cancelled = false;
  let resolveRun;
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: () => ({
      promise: new Promise((resolve) => {
        resolveRun = resolve;
      }),
      cancel: () => {
        cancelled = true;
        resolveRun({ ok: false, error: "중지됨", cancelled: true });
      },
    }),
  });
  room.sendUserMessage("@claude 오래 걸리는 일");
  await new Promise((resolve) => setImmediate(resolve));
  room.stopAll();
  await settle(room);

  assert.equal(cancelled, true);
  assert.equal(room.messages.filter((message) => message.authorType === "agent").length, 0);
  assert.equal(room.state().typing.length, 0);
});

test("세대가 바뀐 뒤 도착한 성공 결과도 버려진다 (stale-run 가드)", async () => {
  let resolveRun;
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: () => ({
      promise: new Promise((resolve) => {
        resolveRun = resolve;
      }),
      cancel: () => {},
    }),
  });
  room.sendUserMessage("@claude 질문");
  await new Promise((resolve) => setImmediate(resolve));
  room.stopAllSilently();
  resolveRun({ ok: true, text: "늦은 응답" });
  await settle(room);

  assert.equal(room.messages.filter((message) => message.authorType === "agent").length, 0);
});

test("run-event가 시작/진행/종료 순으로 전달된다", async () => {
  const events = [];
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: ({ emitEvent }) => ({
      promise: new Promise((resolve) => {
        setImmediate(() => {
          emitEvent({ kind: "status", label: "생각 중" });
          emitEvent({ kind: "delta", text: "부분" });
          resolve({ ok: true, text: "최종" });
        });
      }),
      cancel: () => {},
    }),
  });
  room.on("run-event", (event) => events.push(event));
  room.sendUserMessage("@claude 진행 보여줘");
  await settle(room);

  const kinds = events.map((event) => event.kind);
  assert.deepEqual(kinds, ["run-start", "status", "delta", "run-end"]);
  assert.equal(events[0].agentId, "claude");
  assert.ok(events[0].runId);
});

test("a reply retains the latest status per step ID and limits retained steps to the run budget", async () => {
  const events = [];
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: ({ emitEvent }) => {
      for (let i = 0; i <= MAX_STEPS_PER_RUN; i++) {
        emitEvent({ kind: "step", step: makeStep({ id: `tool-${i}`, tool: "Read", target: `${i}.txt` }) });
      }
      emitEvent({ kind: "step", step: makeStep({ id: "tool-1", tool: "Read", target: "1.txt", status: "done" }) });
      return { promise: Promise.resolve({ ok: true, text: "done" }), cancel: () => {} };
    },
  });
  room.on("run-event", event => events.push(event));
  room.sendUserMessage("@claude show steps");
  await settle(room);
  const reply = room.messages.find(message => message.authorType === "agent");
  assert.equal(reply.steps.length, MAX_STEPS_PER_RUN);
  assert.equal(reply.steps[0].id, "tool-1");
  assert.equal(reply.steps[0].status, "done");
  assert.equal(reply.steps.at(-1).id, `tool-${MAX_STEPS_PER_RUN}`);
  const live = events.filter(event => event.kind === "step");
  assert.equal(live.length, MAX_STEPS_PER_RUN + 2);
  assert.equal(live.at(-1).runId, reply.runId);
  assert.deepEqual(live.at(-1).step, reply.steps[0]);
});

test("progress is stored immediately and dispatches explicit mentions without waiting for the final reply", async () => {
  let finishCodex;
  let finishClaude;
  const emitted = [];
  const calls = [];
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: ({ agent, emitEvent }) => {
      calls.push(agent.id);
      return { promise: new Promise(resolve => {
        if (agent.id === "codex") {
          finishCodex = resolve;
          emitEvent({ kind: "commentary", text: "Reading the file, @claude." });
          emitEvent({ kind: "step", step: makeStep({ id: "reader", tool: "Read", target: "sample.txt" }) });
        } else {
          finishClaude = resolve;
        }
      }), cancel: () => {} };
    },
  });
  room.on("message", message => emitted.push(message));
  room.sendUserMessage("@codex show progress");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ["codex", "claude"]);
  const progress = emitted.find(message => message.phase === "commentary");
  assert.equal(progress.phase, "commentary");
  assert.equal(progress.text, "Reading the file, @claude.");
  finishClaude({ ok: true, text: "on it" });
  finishCodex({ ok: true, text: "orchid" });
  await settle(room);
  assert.deepEqual(calls, ["codex", "claude"]);
  assert.deepEqual(emitted.filter(message => message.author === "codex").map(message => message.text), ["Reading the file, @claude.", "orchid"]);
  const finalCodex = emitted.find(message => message.author === "codex" && message.phase !== "commentary");
  const claudeReply = emitted.find(message => message.author === "claude");
  assert.equal(finalCodex.steps[0].id, "reader");
  assert.equal(finalCodex.runId, progress.runId);
  assert.equal(claudeReply.invocation.kind, "peer");
  assert.equal(claudeReply.invocation.author, "codex");
  assert.equal(claudeReply.invocation.messageId, progress.id);
});

test("commentary and final replies store the same parsed character emote instead of a raw tag", async () => {
  let finish;
  const room = new ChatRoom({ agents: makeAgents(), runAgent: ({ emitEvent }) => {
    emitEvent({ kind: "commentary", text: "확인할게요.\n[[CODEPET_EMOTE:요이]]\n진행 중입니다." });
    return { promise: new Promise(resolve => { finish = resolve; }), cancel() {} };
  } });
  room.sendUserMessage("@codex 진행해줘");
  await new Promise(resolve => setImmediate(resolve));
  const progress = room.messages.find(message => message.phase === "commentary");
  const expected = [
    { type: "text", text: "확인할게요." },
    { type: "emoticon", key: "요이", file: "요이.webp", folder: "gpt" },
    { type: "text", text: "진행 중입니다." },
  ];
  assert.equal(progress.text, "확인할게요.\n진행 중입니다.");
  assert.deepEqual(progress.contentParts, expected);
  assert.deepEqual(progress.emoticons, [{ key: "요이", file: "요이.webp", folder: "gpt" }]);
  finish({ ok: true, text: "확인할게요.\n[[CODEPET_EMOTE:요이]]\n진행 중입니다." });
  await settle(room);
  const final = room.messages.at(-1);
  assert.deepEqual(final.contentParts, progress.contentParts);
  assert.deepEqual(final.emoticons, progress.emoticons);
  assert.equal(final.runId, progress.runId);
  const saved = JSON.parse(JSON.stringify(room.state().messages)).find(message => message.id === progress.id);
  assert.deepEqual(saved.contentParts, expected);

  // Exercise the actual desktop renderer on both the persisted progress message and final reply.
  const fs = require("node:fs");
  const vm = require("node:vm");
  const path = require("node:path");
  const artwork = require("../src/chat-artwork");
  const element = (tag) => ({
    tag, children: [], dataset: {}, attributes: {},
    append(...items) { this.children.push(...items); },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    getAttribute(name) { return this[name] ?? this.attributes[name] ?? null; },
  });
  const sandbox = {
    document: { createElement: element }, window: {},
    codepetChatArtwork: artwork, chatModelLabels: { effortLabel: value => value },
    uiText: value => value, agents: makeAgents(),
    renderRichText: (target, value) => { target.text = value; },
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../src/chat-appearance.js"), "utf8"), sandbox);
  for (const message of [saved, final]) {
    const bubble = element("div");
    sandbox.renderAgentMessageContent(bubble, message);
    assert.deepEqual(bubble.children.map(item => item.className), ["message-text-segment", "message-emoticons", "message-text-segment"]);
    const image = bubble.children[1].children[0];
    assert.equal(image.tag, "img");
    assert.equal(image.src, artwork.emoticonUrl("gpt", "요이.webp"));
    assert.ok(fs.existsSync(path.join(__dirname, "../src", decodeURIComponent(image.src))));
  }
});

test("commentary strips unsupported and excess emotes while preserving literal examples and tag-only valid emotes", async () => {
  const room = new ChatRoom({ agents: makeAgents(), runAgent: ({ emitEvent }) => {
    emitEvent({ kind: "commentary", text: "[[CODEPET_EMOTE:요이]]\n[[CODEPET_EMOTE:하트]]" });
    emitEvent({ kind: "commentary", text: "[[CODEPET_EMOTE:없는키]]" });
    emitEvent({ kind: "commentary", text: "예시: \`[[CODEPET_EMOTE:요이]]\`\n[[CODEPET_EMOTE:없는키]]" });
    return { promise: Promise.resolve({ ok: true, text: "완료" }), cancel() {} };
  } });
  room.sendUserMessage("@codex 진행해줘");
  await settle(room);
  const progress = room.messages.filter(message => message.phase === "commentary");
  assert.equal(progress.length, 2);
  assert.equal(progress[0].text, "");
  assert.deepEqual(progress[0].emoticons.map(item => item.key), ["요이"]);
  assert.deepEqual(progress[0].contentParts, [
    { type: "emoticon", key: "요이", file: "요이.webp", folder: "gpt" },
  ]);
  assert.equal(progress[1].text, "예시: \`[[CODEPET_EMOTE:요이]]\`");
  assert.equal(progress[1].contentParts, undefined);
});

test("work-mode commentary drops emotes and does not store an empty emote-only progress message", async () => {
  const room = new ChatRoom({ agents: makeAgents(), meta: { workMode: true }, runAgent: ({ emitEvent }) => {
    emitEvent({ kind: "commentary", text: "확인 중\n[[CODEPET_EMOTE:요이]]" });
    emitEvent({ kind: "commentary", text: "[[CODEPET_EMOTE:검토완료]]" });
    return { promise: Promise.resolve({ ok: true, text: "완료" }), cancel() {} };
  } });
  room.sendUserMessage("@codex 확인해");
  await settle(room);
  const progress = room.messages.filter(message => message.phase === "commentary");
  assert.equal(progress.length, 1);
  assert.equal(progress[0].text, "확인 중");
  assert.equal(progress[0].emoticons, undefined);
  assert.equal(progress[0].contentParts, undefined);
});

test("commentary emotes retain the selected character for a custom local agent", async () => {
  const room = new ChatRoom({
    agents: [{ id: "local-2", providerId: "local", name: "작은 모델", aliases: ["local-2"], available: true, enabled: true }],
    getLocalCharacter: () => "claude",
    runAgent: ({ emitEvent }) => {
      emitEvent({ kind: "commentary", text: "확인 중\n[[CODEPET_EMOTE:요이]]" });
      return { promise: Promise.resolve({ ok: true, text: "완료" }), cancel() {} };
    },
  });
  room.sendUserMessage("@local-2 확인해");
  await settle(room);
  const progress = room.messages.find(message => message.phase === "commentary");
  assert.equal(progress.author, "local-2");
  assert.equal(progress.agentMeta.providerId, "local");
  assert.equal(progress.agentMeta.character, "claude");
  assert.equal(progress.contentParts.at(-1).folder, "claude");
});

test("commentary dispatches multiple participants concurrently before the caller finishes", async () => {
  const agents = makeAgents().map(agent => ({ ...agent, available: true }));
  const resolvers = new Map();
  const starts = [];
  const calls = [];
  const room = new ChatRoom({
    agents,
    runAgent: ({ agent, emitEvent }) => {
      calls.push(agent.id);
      return { promise: new Promise(resolve => {
        resolvers.set(agent.id, resolve);
        if (agent.id === "codex") {
          emitEvent({ kind: "commentary", text: "@claude 로직 맡아줘 @agy 화면 맡아줘" });
        }
      }), cancel: () => {} };
    },
  });
  room.on("run-event", event => { if (event.kind === "run-start") starts.push(event); });
  room.sendUserMessage("@codex 분담해줘");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ["codex", "claude", "agy"]);
  assert.deepEqual(room.turnState().currentAgents, ["codex", "claude", "agy"]);
  assert.deepEqual(starts.slice(1).map(event => ({ agentId: event.agentId, calledBy: event.calledBy })), [
    { agentId: "claude", calledBy: "codex" },
    { agentId: "agy", calledBy: "codex" },
  ]);
  const progress = room.messages.find(message => message.phase === "commentary");
  assert.deepEqual(starts.slice(1).map(event => event.peerMessageId), [progress.id, progress.id]);
  assert.deepEqual(room.turnState().runs.slice(1).map(run => run.peerMessageId), [progress.id, progress.id]);
  resolvers.get("claude")({ ok: true, text: "로직 완료" });
  resolvers.get("agy")({ ok: true, text: "화면 완료" });
  resolvers.get("codex")({ ok: true, text: "분담 마쳤어요" });
  await settle(room);
  for (const id of ["claude", "agy"]) {
    const reply = room.messages.find(message => message.author === id);
    assert.equal(reply.invocation.kind, "peer");
    assert.equal(reply.invocation.messageId, progress.id);
  }
});

test("commentary mentions are deduplicated across later commentary and the final reply of the same run", async () => {
  const agents = makeAgents().map(agent => ({ ...agent, available: true }));
  const calls = [];
  let finishCodex;
  const room = new ChatRoom({
    agents,
    runAgent: ({ agent, emitEvent }) => {
      calls.push(agent.id);
      if (agent.id === "codex") {
        return { promise: new Promise(resolve => {
          finishCodex = resolve;
          emitEvent({ kind: "commentary", text: "@claude 먼저 시작해줘" });
          emitEvent({ kind: "commentary", text: "@claude 진행 상황 알려줘" });
        }), cancel: () => {} };
      }
      return { promise: Promise.resolve({ ok: true, text: `${agent.id} ok` }), cancel: () => {} };
    },
  });
  room.sendUserMessage("@codex 진행해");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ["codex", "claude"]);
  finishCodex({ ok: true, text: "@claude 다시 정리했고 @agy 검토 부탁해요" });
  await settle(room);
  assert.deepEqual(calls, ["codex", "claude", "agy"]);
});

test("commentary ignores mentions inside fenced code blocks and inline code", async () => {
  const agents = makeAgents().map(agent => ({ ...agent, available: true }));
  const calls = [];
  let finishCodex;
  const room = new ChatRoom({
    agents,
    runAgent: ({ agent, emitEvent }) => {
      calls.push(agent.id);
      if (agent.id === "codex") {
        return { promise: new Promise(resolve => {
          finishCodex = resolve;
          emitEvent({
            kind: "commentary",
            text: "예시예요:\n```\n@claude 코드 블록 안\n```\n인라인 `@agy`도 제외하고 @codex 본인도 제외해요.",
          });
        }), cancel: () => {} };
      }
      return { promise: Promise.resolve({ ok: true, text: "called" }), cancel: () => {} };
    },
  });
  room.sendUserMessage("@codex 예시만 보여줘");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ["codex"]);
  finishCodex({ ok: true, text: "완료했어요." });
  await settle(room);
  assert.deepEqual(calls, ["codex"]);
});

test("commentary queues a busy target behind its current run and skips dispatch during discussion mode", async () => {
  const agents = makeAgents();
  const resolvers = [];
  const calls = [];
  const room = new ChatRoom({
    agents,
    runAgent: ({ agent, emitEvent }) => {
      calls.push(agent.id);
      return { promise: new Promise(resolve => {
        resolvers.push({ id: agent.id, resolve });
        if (agent.id === "codex" && calls.filter(id => id === "codex").length === 1) {
          emitEvent({ kind: "commentary", text: "@claude 끝나면 이어서 봐줘" });
        }
      }), cancel: () => {} };
    },
  });
  room.sendUserMessage("@claude @codex 같이 시작해");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ["claude", "codex"]);
  assert.deepEqual(room.turnState().queue.map(turn => turn.agentId), ["claude"]);
  assert.equal(room.turnState().queue[0].peerMessageId, room.messages.find(m => m.phase === "commentary").id);
  resolvers.find(entry => entry.id === "claude").resolve({ ok: true, text: "1차 완료" });
  resolvers.find(entry => entry.id === "codex").resolve({ ok: true, text: "전달 완료" });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ["claude", "codex", "claude"]);
  resolvers.at(-1).resolve({ ok: true, text: "2차 완료" });
  await settle(room);

  // 토론 모드에서는 중간 메시지 멘션이 추가 호출을 만들지 않는다.
  const discussionCalls = [];
  const discussionRoom = new ChatRoom({
    agents,
    runAgent: ({ agent, emitEvent }) => {
      discussionCalls.push(agent.id);
      if (agent.id === "claude") emitEvent({ kind: "commentary", text: "@codex 확인해봐" });
      const firstClaude = discussionCalls.filter((id) => id === "claude").length === 1;
      return {
        promise: Promise.resolve({
          ok: true,
          text: agent.id !== "claude" ? "결론입니다.\n[[CODEPET_DISCUSSION:CONCLUDE]]"
            : firstClaude ? "의견 공유해요.\n[[CODEPET_DISCUSSION:CONTINUE]]"
              : "동의해요.\n[[CODEPET_DISCUSSION:AGREE]]",
        }),
        cancel: () => {},
      };
    },
  });
  await discussionRoom.startDiscussion({ agentIds: ["claude", "codex"] });
  await settle(discussionRoom);
  assert.deepEqual(discussionCalls, ["claude", "codex", "claude"]);
});

test("첨부가 있는 사용자 메시지는 첨부 메타와 함께 저장되고 러너로 전달된다", async () => {
  const received = [];
  const room = new ChatRoom({
    agents: makeAgents(),
    runAgent: ({ attachments, prompt }) => {
      received.push({ attachments, prompt });
      return { promise: Promise.resolve({ ok: true, text: "봤어요" }), cancel: () => {} };
    },
  });
  const attachment = { id: "abc", name: "shot.png", mime: "image/png", size: 10, kind: "image" };
  room.sendUserMessage({ text: "@claude 이것 봐", attachments: [attachment] });
  await settle(room);

  const userMessage = room.messages.find((message) => message.authorType === "user");
  assert.deepEqual(userMessage.attachments, [attachment]);
  assert.deepEqual(received[0].attachments, [attachment]);
  assert.match(received[0].prompt, /\[첨부: shot\.png\]/);
});

test("텍스트 없이 첨부만으로도 메시지를 보낼 수 있다", () => {
  const room = new ChatRoom({ agents: makeAgents(), runAgent: fakeRunner({}) });
  const entry = room.sendUserMessage({
    text: "",
    attachments: [{ id: "a", name: "f.txt", mime: "text/plain", size: 1, kind: "text" }],
  });
  assert.ok(entry);
  assert.equal(room.messages.length, 1);
});

test("대화 지우기는 메시지를 비우고 reset 이벤트를 낸다", async () => {
  const room = new ChatRoom({ agents: makeAgents(), runAgent: fakeRunner({}) });
  let resetCount = 0;
  room.on("reset", () => {
    resetCount += 1;
  });
  room.sendUserMessage("안녕");
  room.clear();

  assert.equal(room.messages.length, 0);
  assert.equal(resetCount, 1);
});

test("publicAgents에는 실행 경로 정보가 없다", () => {
  const agents = makeAgents();
  agents[0].commandPath = "C:\\secret\\claude.exe";
  agents[0].needsShell = true;
  const room = new ChatRoom({ agents, runAgent: fakeRunner({}) });
  const json = JSON.stringify(room.state());
  assert.ok(!json.includes("commandPath"));
  assert.ok(!json.includes("needsShell"));
  assert.ok(!json.includes("secret"));
});

test("사용자 인용 정보는 허용 필드만 정제해 메시지에 저장한다", () => {
  const room = new ChatRoom({ agents: [], runAgent: fakeRunner({}) });
  const entry = room.sendUserMessage({
    text: "이 부분을 검토해줘",
    replyTo: {
      messageId: "  m-original  ",
      author: "  codex  ",
      authorType: "agent",
      excerpt: ` 첫 줄\n${"가".repeat(240)} `,
      untrusted: "저장되면 안 됨",
    },
  });

  assert.deepEqual(Object.keys(entry.replyTo), ["messageId", "author", "authorType", "excerpt"]);
  assert.equal(entry.replyTo.messageId, "m-original");
  assert.equal(entry.replyTo.author, "codex");
  assert.equal(entry.replyTo.authorType, "agent");
  assert.equal(entry.replyTo.excerpt.length, 200);
  assert.ok(!entry.replyTo.excerpt.includes("\n"));
  assert.equal(Object.hasOwn(entry.replyTo, "untrusted"), false);
});

test("비객체이거나 필수 필드가 잘못된 인용 정보는 저장하지 않는다", () => {
  const values = [
    "m-original",
    ["m-original"],
    { messageId: "m1", author: "codex", authorType: "system", excerpt: "내용" },
    { messageId: "m1", author: "codex", authorType: "agent", excerpt: "   " },
  ];

  for (const replyTo of values) {
    const room = new ChatRoom({ agents: [], runAgent: fakeRunner({}) });
    const entry = room.sendUserMessage({ text: "답장", replyTo });
    assert.equal(Object.hasOwn(entry, "replyTo"), false);
  }
});

test("group opt-out blocks hidden calls but explicit mentions and implicit main routing remain available", async () => {
  const agents = makeAgents().filter(a => a.available).map(a => ({ ...a, includeInGroup: a.id !== "claude" }));
  const calls = [];
  const prepared = [];
  const room = new ChatRoom({ agents, delegation: () => ({ enabled: true, threshold: 10 }),
    quotaRemaining: agent => agent.id === "codex" ? 1 : 100,
    prepareQuota: async list => prepared.push(list.map(a => a.id)),
    runAgent: fakeRunner({ codex: [{ ok: true, text: "@claude please review" }] }, calls) });
  room.sendUserMessage("@all check");
  await settle(room);
  assert.deepEqual(calls.map(c => c.agentId), ["codex"]);
  assert.deepEqual(prepared[0], ["codex"]);
  room.sendUserMessage("@claude review");
  await settle(room);
  assert.equal(calls.at(-1).agentId, "claude");
  room.sendUserMessage("@all @claude both");
  await settle(room);
  assert.deepEqual(calls.slice(-2).map(c => c.agentId).sort(), ["claude", "codex"]);
  room.setAgents(agents.map(a => ({ ...a, includeInGroup: false })));
  const count = calls.length;
  room.sendUserMessage("@all no participants");
  await settle(room);
  assert.equal(calls.length, count);
  room.sendUserMessage("@claude direct");
  await settle(room);
  assert.equal(calls.length, count + 1);
  room.sendUserMessage("implicit");
  await settle(room);
  assert.equal(calls.length, count + 2);
});

test("opting out while group request preparation is pending cancels the announced run without invoking a model", async () => {
  const agents = makeAgents().filter(a => a.id === "codex");
  for (const patch of [{ includeInGroup: false }, { enabled: false }, { available: false }]) {
    let finish;
    const called = [];
    const events = [];
    const room = new ChatRoom({ agents, prepareAgent: () => new Promise(resolve => { finish = resolve; }),
      runAgent: fakeRunner({}, called) });
    room.on("run-event", event => events.push(event.kind));
    room.sendUserMessage("@all check");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(typeof finish, "function");
    room.setAgents(agents.map(a => ({ ...a, ...patch })));
    finish();
    await settle(room);
    assert.deepEqual(called, []);
    assert.deepEqual(events.filter(kind => kind === "run-start" || kind === "run-end"), ["run-start", "run-end"]);
    assert.equal(room.activeRuns, 0);
    assert.deepEqual(room.turnState().runs, []);
    assert.deepEqual(room.turnState().queue, []);
    assert.equal(room.quotaWatchers.size, 0);
  }
});
