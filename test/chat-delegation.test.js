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
    replies: { claude: [{ ok: false, error: "You've hit your usage limit." }], codex: [{ ok: false, error: "rate limit exceeded" }] },
  });
  instance.sendUserMessage("@claude 테스트 돌려줘");
  await settle(instance);
  assert.deepEqual(calls.map((call) => call.agentId), ["claude", "codex"]);
  assert.match(calls[1].prompt, /초과되어/);
});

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
  instance.sendUserMessage("다들 의견 줘");
  await settle(instance);
  assert.deepEqual(calls.map((call) => call.agentId).sort(), ["claude", "codex"]);
});
