const test = require("node:test");
const assert = require("node:assert/strict");
const { ChatRoom } = require("../src/chat/chat-room");

const agents = () => [
  { id: "claude", providerId: "claude", name: "Claude", aliases: ["claude"], available: true, enabled: true },
  { id: "codex", providerId: "codex", name: "Codex", aliases: ["codex"], available: true, enabled: true },
  { id: "agy", providerId: "agy", name: "Antigravity", aliases: ["agy"], available: true, enabled: true },
];

function room({ quota, enabled = true, threshold = 10, replies = {} }) {
  const calls = [];
  const instance = new ChatRoom({
    agents: agents(),
    delegation: () => ({ enabled, threshold }),
    quotaRemaining: (agent) => quota[agent.id] ?? null,
    runAgent: ({ agent, prompt }) => {
      calls.push({ agentId: agent.id, prompt });
      const queue = replies[agent.id] || [];
      return { promise: Promise.resolve(queue.length ? queue.shift() : { ok: true, text: "done" }), cancel() {} };
    },
  });
  return { instance, calls };
}

async function settle(target) {
  await target.waitForIdle();
  await new Promise((resolve) => setImmediate(resolve));
}

test("a mentioned agent below the threshold hands off to the agent with the most quota", async () => {
  const { instance, calls } = room({ quota: { claude: 6, codex: 40, agy: 85 } });
  instance.sendUserMessage("@claude 리팩터링 해줘");
  await settle(instance);
  assert.deepEqual(calls.map((call) => call.agentId), ["agy"]);
  assert.match(calls[0].prompt, /@claude의 사용 한도가 거의 다 차서/);
  const notice = instance.messages.find((message) => message.authorType === "system");
  assert.match(notice.text, /@claude 한도가 6% 남아 @agy에게 이어서 맡겼어요/);
});

test("a quota failure is retried once by another agent, never in a loop", async () => {
  const { instance, calls } = room({
    quota: { claude: 50, codex: 30, agy: null },
    replies: { claude: [{ ok: false, error: "You've hit your 5-hour limit · resets 2:40pm (Asia/Seoul)" }], codex: [{ ok: false, error: "rate limit exceeded" }] },
  });
  instance.sendUserMessage("@claude 테스트 돌려줘");
  await settle(instance);
  assert.deepEqual(calls.map((call) => call.agentId), ["claude", "codex"]);
  assert.match(calls[1].prompt, /초과되어/);
});

test("HTTP status 429 triggers hand-off even without an error message", async () => {
  const { instance, calls } = room({ quota: { claude: 20, codex: 95 }, replies: { claude: [{ ok: false, statusCode: 429 }] } });
  instance.sendUserMessage("@claude 검토해 줘");
  await settle(instance);
  assert.deepEqual(calls.map((call) => call.agentId), ["claude", "codex"]);
});

test("a CLI returning only HTTP 429 as text hands off once", async () => {
  const { instance, calls } = room({ quota: { claude: 50, codex: 90 }, replies: { claude: [{ ok: false, error: "HTTP 429" }] } });
  instance.sendUserMessage("@claude 검토해 줘");
  await settle(instance);
  assert.deepEqual(calls.map(call => call.agentId), ["claude", "codex"]);
});

test("a saved account with its own higher quota can take over", async () => {
  const { instance, calls } = room({ quota: { claude: 5, codex: 40, "codex-2": 90 } });
  instance.agents.push({ id: "codex-2", providerId: "codex", aliases: ["codex-2"], available: true, enabled: true });
  instance.sendUserMessage("@claude 검토해 줘");
  await settle(instance);
  assert.deepEqual(calls.map((call) => call.agentId), ["codex-2"]);
});

for (const exhausted of [false, true]) {
  test(`Codex does not automatically hand off to another Codex account (exhausted: ${exhausted})`, async () => {
    const { instance, calls } = room({
      quota: { codex: exhausted ? 50 : 5, "codex-2": 90 },
      replies: exhausted ? { codex: [{ ok: false, statusCode: 429 }] } : {},
    });
    instance.agents.push({ id: "codex-2", providerId: "codex", aliases: ["codex-2"], available: true, enabled: true });
    instance.sendUserMessage("@codex 검토해 줘");
    await settle(instance);
    assert.deepEqual(calls.map(call => call.agentId), ["codex"]);

    instance.sendUserMessage("@codex-2 다른 작업을 검토해 줘");
    await settle(instance);
    assert.deepEqual(calls.map(call => call.agentId), ["codex", "codex-2"]);
  });
}

test("a quota-limited Codex turn skips a second Codex account but can hand off to Claude", async () => {
  const { instance, calls } = room({ quota: { codex: 5, "codex-2": 90, claude: 70 } });
  instance.agents.push({ id: "codex-2", providerId: "codex", aliases: ["codex-2"], available: true, enabled: true });
  instance.sendUserMessage("@codex 검토해 줘");
  await settle(instance);
  assert.deepEqual(calls.map(call => call.agentId), ["claude"]);
});

test("a running Codex turn is not canceled when another Codex account is the only handoff candidate", async () => {
  let remaining = 30;
  let finish;
  let cancellations = 0;
  const calls = [];
  const instance = new ChatRoom({
    agents: [...agents(), { id: "codex-2", providerId: "codex", aliases: ["codex-2"], available: true, enabled: true }],
    delegation: () => ({ enabled: true, threshold: 10 }),
    quotaRemaining: (agent) => agent.id === "codex" ? remaining : agent.id === "codex-2" ? 90 : null,
    runAgent: ({ agent }) => {
      calls.push(agent.id);
      return {
        promise: new Promise(resolve => { finish = resolve; }),
        cancel() { cancellations++; },
      };
    },
  });
  instance.sendUserMessage("@codex 검토해 줘");
  await new Promise(resolve => setImmediate(resolve));
  remaining = 5;
  instance.quotaChanged();
  finish({ ok: true, text: "done" });
  await settle(instance);
  assert.equal(cancellations, 0);
  assert.deepEqual(calls, ["codex"]);
});

test("discussion hand-off stays within the selected roster and never counts one speaker as two", async () => {
  const { instance, calls } = room({ quota: { claude: 5, codex: 70, agy: 98 },
    replies: { codex: [{ ok: true, text: "[[CODEPET_DISCUSSION:AGREE]]" }] } });
  const result = await instance.startDiscussion({ agentIds: ["claude", "codex"] });
  assert.deepEqual(calls.map(call => call.agentId), ["codex"]);
  assert.equal(result.concluded, false);
  assert.match(instance.messages.at(-1).text, /한 명만 남아/);
});

test("discussion continues in speaker order after a participant hits a quota error", async () => {
  const { instance, calls } = room({ quota: { claude: 40, codex: 90, agy: 60 },
    replies: { claude: [{ ok: false, error: "HTTP 429" }], codex: [{ ok: true, text: "[[CODEPET_DISCUSSION:AGREE]]" }],
      agy: [{ ok: true, text: "[[CODEPET_DISCUSSION:AGREE]]" }] } });
  const result = await instance.startDiscussion();
  assert.deepEqual(calls.map(call => call.agentId), ["claude", "codex", "agy"]);
  assert.equal(result.concluded, true);
});

for (const terminationFailed of [false, true]) {
  test(`running agent hand-off waits for exit confirmation (${!terminationFailed})`, async () => {
    const roster = [...agents(), { id: "claude-2", providerId: "claude", aliases: ["claude-2"], available: true, enabled: true }];
    let remaining = 30;
    let cancelCount = 0;
    let stopped;
    const calls = [];
    const room = new ChatRoom({
      agents: roster,
      delegation: () => ({ enabled: true, threshold: 10 }),
      quotaIdentity: (agent) => agent.id === "claude-2" ? "same-claude-account" : agent.id === "claude" ? "same-claude-account" : agent.id,
      quotaRemaining: (agent) => ({ claude: remaining, codex: 75, agy: 65, "claude-2": 99 })[agent.id],
      runAgent: ({ agent, emitEvent, prompt }) => {
        calls.push([agent.id, prompt]);
        if (agent.id === "claude") {
          emitEvent({ kind: "status", label: "작업 폴더 확인" });
          emitEvent({ kind: "delta", text: "첫 파일에서 원인을 찾았어요." });
          return { promise: new Promise((resolve) => { stopped = resolve; }), cancel() { cancelCount++; } };
        }
        return { promise: Promise.resolve({ ok: true, text: "검토 완료" }), cancel() {} };
      },
    });
    room.sendUserMessage("@claude 검토해 줘");
    await new Promise((resolve) => setImmediate(resolve));
    remaining = 5;
    room.quotaChanged();
    room.quotaChanged();
    assert.equal(cancelCount, 1);
    assert.deepEqual(calls.map(([id]) => id), ["claude"]);
    stopped({ ok: false, cancelled: true, terminationFailed });
    await settle(room);
    assert.deepEqual(calls.map(([id]) => id), terminationFailed ? ["claude"] : ["claude", "codex"]);
    assert.match(room.messages.find(({ status }) => status === "partial").text, /첫 파일/);
    assert.match(terminationFailed ? room.messages.at(-1).text : calls[1][1], terminationFailed ? /종료를 확인하지 못해/ : /작업 폴더 확인/);
  });
}

test("no hand-off when disabled, when quota is unknown, or when no one has room", async () => {
  for (const options of [
    { quota: { claude: 3, codex: 90 }, enabled: false },
    { quota: { claude: null, codex: 90 } },
    { quota: { claude: 3, codex: 5, agy: 8 } },
  ]) {
    const { instance, calls } = room(options);
    instance.sendUserMessage("@claude 안녕");
    await settle(instance);
    assert.deepEqual(calls.map((call) => call.agentId), ["claude"]);
  }
});

test("a broadcast does not hand off to an agent that is already answering the same message", async () => {
  const { instance, calls } = room({ quota: { claude: 4, codex: 70, agy: 60 } });
  instance.agents = instance.agents.filter((agent) => agent.id !== "agy");
  instance.sendUserMessage("@모두 다들 의견 줘");
  await settle(instance);
  assert.deepEqual(calls.map((call) => call.agentId).sort(), ["claude", "codex"]);
});
