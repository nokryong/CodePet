const test = require("node:test");
const assert = require("node:assert/strict");
const { identityPatch, updateDefaultIdentities, GROUP_ALIASES } = require("../src/chat/chat-agent-identity");
const { roomAgentFromCapability, roomAgentsFromCapabilities } = require("../src/chat/chat-agents");
const { parseMentions } = require("../src/chat/chat-mention");
const { tokenizeBlocks } = require("../src/chat-markdown");

const agents = [
  { id: "codex", aliases: ["민", "codex"] },
  { id: "claude", aliases: ["민수", "claude"], enabled: false },
  { id: "agy", aliases: ["agy", "antigravity"], available: false },
];

test("nickname validation normalizes input and rejects reserved or occupied handles atomically", () => {
  assert.deepEqual(identityPatch({ name: " 검토 담당 ", mention: " @지피티 " }, "codex", agents), { name: "검토 담당", mention: "지피티" });
  assert.deepEqual(identityPatch({ name: "", mention: "" }, "codex", agents), { name: "", mention: "" });
  assert.equal(identityPatch({ mention: "CODEX" }, "codex", agents).mention, "CODEX");
  for (const mention of [...GROUP_ALIASES, "민수", "CLAUDE", "Antigravity", "두 이름", "@@별명", "별명!", "가".repeat(41), 42]) {
    assert.throws(() => identityPatch({ name: "바뀌면 안 됨", mention }, "codex", agents));
  }
  for (const name of ["한\n줄", "숨김\u202e", "가".repeat(41), null]) {
    assert.throws(() => identityPatch({ name }, "codex", agents));
  }
});

test("custom identities retain provider aliases and independent execution settings", () => {
  const record = { id: "agy", name: "Antigravity", status: "cli", aliases: ["agy", "antigravity"] };
  const agent = roomAgentFromCapability(record, { name: "검토 담당", mention: "민수", enabled: false });
  assert.equal(agent.id, "agy");
  assert.equal(agent.providerId, "agy");
  assert.equal(agent.name, "검토 담당");
  assert.equal(agent.mention, "민수");
  assert.equal(agent.enabled, false);
  assert.deepEqual(parseMentions("@민수 @agy @antigravity", [agent]), ["agy"]);
  const reset = roomAgentFromCapability(record, { name: "", mention: "" });
  assert.equal(reset.name, "Antigravity");
  assert.equal(reset.mention, "agy");
});

test("default identities permit swapping aliases and reject reserved and duplicate handles", () => {
  const providers = [
    { id: "codex", name: "Codex", aliases: ["codex"] },
    { id: "agy", name: "Antigravity", aliases: ["agy", "antigravity"] },
  ];
  const saved = { codex: { name: "작성 담당", mention: "작성" }, agy: { mention: "검토" } };
  assert.deepEqual(updateDefaultIdentities(saved, { codex: { mention: " @검토 " }, agy: { mention: "@작성" } }, providers),
    { codex: { name: "작성 담당", mention: "검토" }, agy: { mention: "작성" } });
  assert.throws(() => updateDefaultIdentities(saved, { codex: { mention: "검토" } }, providers), /이미 사용 중/);
  assert.throws(() => updateDefaultIdentities(saved, { codex: { mention: "ANTIGRAVITY" } }, providers), /이미 사용 중/);
  assert.throws(() => updateDefaultIdentities(saved, { codex: { mention: "모두" } }, providers), /이미 사용 중/);
  assert.deepEqual(updateDefaultIdentities(saved, { codex: { name: "", mention: "" } }, providers), { agy: { mention: "검토" } });
  assert.equal(saved.codex.mention, "작성");
});

test("character defaults are independent, with room overrides and an explicit reset", () => {
  const records = [{ id: "codex" }, { id: "agy" }, { id: "codex-2", providerId: "codex" }];
  const defaults = updateDefaultIdentities({}, { codex: { character: "pepper" }, agy: { character: "songyi" } }, records);
  const characters = (agents) => roomAgentsFromCapabilities(records, agents, "chat", defaults).map(agent => agent.character);
  assert.deepEqual(characters({}), ["pepper", "songyi", undefined]);
  assert.deepEqual(characters({ codex: { character: "exaone" } }), ["exaone", "songyi", undefined]);
  assert.deepEqual(updateDefaultIdentities(defaults, { codex: { character: "" } }, records), { agy: { character: "songyi" } });
  assert.throws(() => updateDefaultIdentities(defaults, { agy: { character: "../bad" } }, records));
});

test("room overrides and existing aliases take precedence over inherited CLI defaults", () => {
  const records = [
    { id: "codex", name: "Codex", aliases: ["codex"] },
    { id: "agy", name: "Antigravity", aliases: ["agy", "antigravity"] },
    { id: "codex-2", providerId: "codex", name: "Codex 2", aliases: ["codex-2"] },
  ];
  const defaults = { codex: { name: "작성 담당", mention: "작성" }, agy: { name: "검토 담당", mention: "검토" } };
  const inherited = roomAgentsFromCapabilities(records, {}, "chat", defaults);
  assert.equal(inherited[0].name, "작성 담당");
  assert.equal(inherited[2].name, "Codex 2");
  assert.deepEqual(parseMentions("@작성 @codex @검토 @antigravity @codex-2", inherited), ["codex", "agy", "codex-2"]);

  const overrides = { codex: { name: "", mention: "검토", model: "fixture" }, agy: { name: "이 방의 이름" } };
  const configured = roomAgentsFromCapabilities(records, overrides, "chat", defaults);
  assert.equal(configured[0].name, "작성 담당");
  assert.equal(configured[0].model, "fixture");
  assert.equal(configured[1].name, "이 방의 이름");
  assert.equal(configured[1].mention, "agy");
  assert.deepEqual(parseMentions("@검토 @agy", configured), ["codex", "agy"]);
  assert.deepEqual(parseMentions("@검토", configured), ["codex"]);
  assert.equal(overrides.agy.mention, undefined);
});

test("Korean custom handles use the longest match and preserve particles, groups, and code exclusions", () => {
  assert.deepEqual(parseMentions("@민수 @민수야 @민이 @민수한테", agents), ["claude", "codex"]);
  const roster = [...agents, { id: "grok", aliases: ["모두미", "grok"] }];
  assert.deepEqual(parseMentions("@모두미야", roster, GROUP_ALIASES), ["grok"]);
  assert.deepEqual(parseMentions("@모두", roster, GROUP_ALIASES), ["codex", "grok"]);
  assert.deepEqual(parseMentions("`@민수`\n```\n@민\n```\nmail@민수.test", agents), []);
  assert.deepEqual(parseMentions("@민수".normalize("NFD"), agents), ["claude"]);
});

test("custom-handle code exclusions agree with the renderer's fence boundaries", () => {
  for (const newline of ["\n", "\r\n"]) {
    const original = ["`@민수` ```", "@민", "``` mail@민수.test"].join(newline);
    const renderedOriginal = tokenizeBlocks(original);
    assert.deepEqual(renderedOriginal.map((block) => block.type), ["paragraph"]);
    assert.deepEqual(renderedOriginal[0].lines[1], [{ type: "mention", text: "@민" }]);
    assert.deepEqual(parseMentions(original, agents), ["codex"]);

    const fenced = ["`@민수`", "```", "@민", "```", "mail@민수.test"].join(newline);
    const renderedFenced = tokenizeBlocks(fenced);
    assert.deepEqual(renderedFenced.map((block) => block.type), ["paragraph", "fence", "paragraph"]);
    assert.equal(renderedFenced[1].code, "@민");
    assert.deepEqual(parseMentions(fenced, agents), []);
  }
});
