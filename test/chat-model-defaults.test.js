const test = require("node:test");
const assert = require("node:assert/strict");
const { roomAgentsFromCapabilities } = require("../src/chat/chat-agents");
const { inheritedModelSelection, resolveModelSelection, updateModelDefaults } = require("../src/chat/chat-model-defaults");

const codex = {
  id: "codex",
  name: "Codex",
  status: "cli",
  catalogStatus: "ready",
  modelOptions: [
    { id: "model-a", efforts: ["low", "high"] },
    { id: "model-b", efforts: ["low"] },
  ],
};
const agy = {
  id: "agy",
  name: "Antigravity",
  status: "cli",
  catalogStatus: "ready",
  modelOptions: [{ id: "agy-model", efforts: [] }],
};
const defaults = { codex: { model: "model-a", effort: "high" }, agy: { model: "agy-model", effort: "default" } };

test("base and saved-account participants inherit compatible defaults using their CLI ID", () => {
  const records = [
    codex, agy,
    { ...codex, id: "codex-2", providerId: "codex" },
    { ...codex, id: "codex-3", providerId: "codex", modelOptions: [codex.modelOptions[1]] },
  ];
  const agents = roomAgentsFromCapabilities(records, {}, "chat", {}, defaults);
  assert.deepEqual(agents.map(({ id, model, effort }) => [id, model, effort]), [
    ["codex", "model-a", "high"],
    ["agy", "agy-model", "default"],
    ["codex-2", "model-a", "high"],
    ["codex-3", "default", "default"],
  ]);
  assert.ok(agents.every((agent) => agent.available));
});

test("room model and effort overrides take precedence and CLI default is an explicit override", () => {
  const inherited = inheritedModelSelection(codex, defaults.codex);
  assert.deepEqual(resolveModelSelection(codex, { model: "model-b", effort: "low" }, inherited), { model: "model-b", effort: "low" });
  assert.deepEqual(resolveModelSelection(codex, { model: "model-b" }, inherited), { model: "model-b", effort: "default" });
  assert.deepEqual(resolveModelSelection(codex, { effort: "low" }, inherited), { model: "model-a", effort: "low" });
  assert.deepEqual(resolveModelSelection(codex, { effort: "default" }, inherited), { model: "model-a", effort: "default" });
  assert.deepEqual(resolveModelSelection(codex, { model: "default" }, inherited), { model: "default", effort: "default" });
});

test("missing catalog values and incompatible effort-only overrides fall back safely", () => {
  assert.deepEqual(inheritedModelSelection(codex, { model: "missing", effort: "high" }), { model: "default", effort: "default" });
  assert.deepEqual(inheritedModelSelection(codex, { model: "model-b", effort: "high" }), { model: "model-b", effort: "default" });
  const config = { effort: "high" };
  const inherited = inheritedModelSelection(codex, { model: "model-b", effort: "low" });
  assert.deepEqual(resolveModelSelection(codex, config, inherited), { model: "model-b", effort: "default" });
  assert.deepEqual(config, { effort: "high" });
  const [invalidOverride] = roomAgentsFromCapabilities([codex], { codex: { model: "missing" } }, "chat", {}, defaults);
  assert.equal(invalidOverride.available, false);
});

test("saving validates selections against the CLI catalog and permits a reset without discovery", () => {
  const defs = [codex, agy];
  const service = { defs, getRecord: (id) => defs.find((def) => def.id === id) };
  assert.deepEqual(updateModelDefaults(defaults, {
    codex: { model: "model-b", effort: "low" },
  }, service), { ...defaults, codex: { model: "model-b", effort: "low" } });
  assert.throws(() => updateModelDefaults(defaults, { agy: { model: "agy-model", effort: "high" } }, service), /Antigravity.*추론/);
  assert.throws(() => updateModelDefaults(defaults, { codex: { model: "missing", effort: "default" } }, service), /Codex.*모델/);
  assert.deepEqual(updateModelDefaults(defaults, { codex: { model: "default", effort: "default" } },
    { defs, getRecord: () => null }), { agy: defaults.agy });
  assert.deepEqual(defaults.codex, { model: "model-a", effort: "high" });
});

test("fast mode defaults apply only to eligible models and the thread can override them", () => {
  const provider = { ...codex, modelOptions: [
    { ...codex.modelOptions[0], isDefault: true, serviceTiers: ["priority"] },
    codex.modelOptions[1],
  ] };
  const service = { defs: [provider], getRecord: () => provider };
  const selected = { model: "model-a", effort: "high", fastMode: true };
  const saved = updateModelDefaults({}, { codex: selected }, service);
  assert.deepEqual(saved, { codex: selected });
  assert.equal(roomAgentsFromCapabilities([provider], {}, "chat", {}, saved)[0].fastMode, true);
  assert.equal(roomAgentsFromCapabilities([provider], {}, "chat", {}, saved, false)[0].fastMode, false);
  const changed = roomAgentsFromCapabilities([provider], { codex: { model: "model-b" } }, "chat", {}, saved, true);
  assert.equal(changed[0].fastModeSupported, undefined);
  assert.throws(() => updateModelDefaults(saved, { codex: { ...selected, model: "model-b", effort: "default" } }, service), /고속 모드/);
  const cliDefault = { model: "default", effort: "default", fastMode: true };
  const savedDefault = updateModelDefaults(saved, { codex: cliDefault }, service);
  assert.deepEqual(savedDefault.codex, cliDefault);
  const [agent] = roomAgentsFromCapabilities([provider], {}, "chat", {}, savedDefault);
  assert.equal(agent.model, "default");
  assert.equal(agent.fastMode, true);
});
