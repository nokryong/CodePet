const test = require("node:test");
const assert = require("node:assert/strict");
const { ChatRoom } = require("../src/chat/chat-room");
const { roomAgentsFromCapabilities } = require("../src/chat/chat-agents");
const { updateDefaultIdentities } = require("../src/chat/chat-agent-identity");
const { createCapabilityService } = require("../src/providers/provider-capabilities");

function cli(id, authStatus = "authenticated") {
  return { id, name: id, status: "cli", aliases: [id], authStatus, models: ["m"],
    catalogStatus: "ready", modelOptions: [{ id: "m", efforts: [] }] };
}

test("only signed-in and unconfirmed CLI participants appear, independently of thread opt-outs", async () => {
  const records = [cli("codex"), cli("agy", "unknown"), cli("claude", "unauthenticated"),
    { ...cli("missing"), status: "absent" }, { ...cli("desktop"), status: "gui-only" }];
  const overrides = { claude: { enabled: true }, agy: { enabled: false } };
  const calls = [];
  const room = new ChatRoom({ agents: roomAgentsFromCapabilities(records, overrides),
    runAgent: ({ agent, prompt }) => {
      calls.push(agent.id);
      assert.doesNotMatch(prompt, /@claude|@agy/);
      return { promise: Promise.resolve({ ok: true, text: "OK" }), cancel() {} };
    } });
  assert.deepEqual(room.publicAgents().map(a => a.id), ["codex", "agy"]);
  room.sendUserMessage("hello");
  await room.waitForIdle();
  assert.deepEqual(calls, ["codex"]);
  room.sendUserMessage("@claude hello");
  await room.waitForIdle();
  assert.deepEqual(calls, ["codex"], "hidden mentions must never broadcast");
  records[2].authStatus = "authenticated";
  room.setAgents(roomAgentsFromCapabilities(records, overrides));
  assert.deepEqual(room.enabledAgents().map(a => a.id), ["codex", "claude"]);
});

test("hiding a default preserves its aliases, separate accounts, API models and room settings", () => {
  const records = [cli("codex"), { ...cli("codex-2"), providerId: "codex" },
    { ...cli("local-1"), providerId: "local" }];
  const defaults = updateDefaultIdentities({ codex: { mention: "review" } }, { codex: { hidden: true } }, records);
  const config = { codex: { enabled: true } };
  const room = new ChatRoom({ agents: roomAgentsFromCapabilities(records, config, "chat", defaults) });
  assert.deepEqual(room.publicAgents().map(a => a.id), ["codex-2", "local-1"]);
  assert.equal(room.findAgent("codex").available, false);
  assert.equal(room.findAgent("codex").mention, "review");
  assert.equal(config.codex.enabled, true);
  const restored = updateDefaultIdentities(defaults, { codex: { hidden: false } }, records);
  assert.deepEqual(restored, { codex: { mention: "review" } });
  room.setAgents(roomAgentsFromCapabilities(records, config, "chat", restored));
  assert.equal(room.publicAgents().length, 3);
});

test("an interrupted CLI login probe is not a confirmed sign-out", async () => {
  const file = "C:\\Users\\u\\.local\\bin\\claude.exe";
  const service = createCapabilityService({ platform: "win32", env: {}, home: "C:\\Users\\u",
    fs: { existsSync: path => path === file, statSync: () => ({ mtimeMs: 1, size: 1 }) },
    runCommand: async (_, args) => args[0] === "--version" ? { ok: true, stdout: "1" }
      : { ok: false, probeFailed: true, stdout: "" }, claudeModelProbe: async () => [] });
  assert.equal((await service.discover()).find(p => p.id === "claude").authStatus, "unknown");
});
