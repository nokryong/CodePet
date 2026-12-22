const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { resolveProviderCommand } = require("../src/providers/provider-command");
const { inspectInstallations } = require("../src/providers/cli-installations");
const { instructionConflicts, inspectInstructions, memoryGuides } = require("../src/chat/instruction-conflicts");
const { registerDiagnosticsIpc } = require("../src/chat/ipc/diagnostics");

const home = "C:\\Users\\pet";
const native = home + "\\.local\\bin\\claude.exe";
const npm = "C:\\node\\claude.cmd";
const where = ["C:\\node\\claude", npm, native].join("\r\n");

test("login and chat retain the same priority with native 2.1.323 and npm 2.1.354", async () => {
  const options = { home, platform: "win32", fsApi: { existsSync: file => file === native } };
  assert.equal(resolveProviderCommand("claude", () => assert.fail(), options), native);
  assert.equal(await resolveProviderCommand("claude", async () => assert.fail(), options), native);
  options.fsApi.existsSync = () => false;
  assert.equal(resolveProviderCommand("claude", () => where, options), npm);
  assert.equal(await resolveProviderCommand("claude", async () => where, options), npm);
  assert.equal(await resolveProviderCommand("codex", async () => "", options), null);
});

test("doctor catches the PATH mismatch without executing secondary shims or changing the selected CLI", async () => {
  const record = Object.freeze({ id: "claude-2", providerId: "claude", commandPath: native, version: "2.1.323" });
  const api = {
    realpath: async file => file,
    stat: async file => ({ isFile: () => file === npm }),
    lstat: async () => ({ isFile: () => true, size: 130 }),
    readFile: async file => {
      assert.equal(file, "C:\\node\\node_modules\\@anthropic-ai\\claude-code\\package.json");
      return JSON.stringify({ name: "@anthropic-ai/claude-code", version: "2.1.354", secret: "never expose" });
    },
  };
  const options = { home, platform: "win32", lookup: async () => where, api };
  assert.deepEqual(await inspectInstallations(record, options), {
    file: native, version: "2.1.323", other: [{ file: npm, version: "2.1.354" }], pathStatus: "different",
  });
  const same = await inspectInstallations(record, { ...options, lookup: async () => native.toUpperCase() });
  assert.equal(same.pathStatus, "same");
  assert.deepEqual(same.other, []);
  assert.equal((await inspectInstallations(record, { ...options, lookup: async () => null })).pathStatus, "unknown");
  assert.equal((await inspectInstallations(record, { ...options, lookup: async () => "" })).pathStatus, "missing");
});

test("symlinks to the active CLI do not produce duplicate alerts", async () => {
  const result = await inspectInstallations({ id: "codex", commandPath: "/usr/local/bin/codex" }, {
    platform: "linux", home: "/home/pet", lookup: async () => "/usr/bin/codex\n/usr/local/bin/codex",
    api: { realpath: async () => "/opt/codex" },
  });
  assert.deepEqual(result.other, []);
  assert.equal(result.pathStatus, "same");
});

test("opposite rules are linked by location without leaking texts or treating examples as policy", () => {
  const inputs = [
    { scope: "global", ref: "AGENTS.md", text: "Always run tests.\nAlways push changes.\n한국어로 답변하세요.\n항상 커밋하세요." },
    { scope: "workspace", ref: "AGENTS.md", text: "Never run tests.\n푸시하지 마세요.\nReply in English.\n커밋 금지. SECRET" },
  ];
  const conflicts = instructionConflicts(inputs);
  assert.deepEqual(conflicts.map(c => c.topic), ["test", "push", "language", "commit"]);
  assert.deepEqual(conflicts[1].right, { scope: "workspace", ref: "AGENTS.md", line: 2, value: "deny" });
  assert.doesNotMatch(JSON.stringify(conflicts), /SECRET|AGENTS\.md.*Always/);
  const examples = ["~~~", "Never push", "~~~", "If asked, never push.", "> Never push.", "푸시 완료."];
  assert.deepEqual(instructionConflicts([inputs[0], { text: examples.join("\n") }]), []);
});

test("approval conflicts are distinct from unrelated commands on the same line", () => {
  const conflicts = instructionConflicts([
    { scope: "global", text: "항상 승인을 받은 후 실행하세요. Always push, but never deploy." },
    { scope: "project", text: "승인 없이 진행하세요. Always push. Always deploy." },
  ]);
  assert.deepEqual(conflicts.map(rule => rule.topic), ["approval", "deploy"]);
});

test("Codex overrides, workspace rules and current user/project guides are compared read-only", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-doctor-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const workspace = path.join(dir, "work");
  fs.mkdirSync(workspace);
  fs.writeFileSync(path.join(dir, "AGENTS.md"), "Always push.");
  fs.writeFileSync(path.join(dir, "AGENTS.override.md"), "Never push.");
  fs.writeFileSync(path.join(workspace, "AGENTS.md"), "푸시하세요.");
  const guides = memoryGuides({ list(scope, options) {
    assert.equal(options.includeArchived, false);
    return [{ id: scope + "0123456789", type: "procedure", text: scope === "user" ? "배포 금지" : "항상 배포하세요." },
      { id: "old-fact", type: "fact", text: "Always commit" }];
  } }, "demo");
  assert.equal(guides.length, 2);
  const result = await inspectInstructions("codex", { workspace, env: { CODEX_HOME: dir }, guides });
  assert.equal(result.incomplete, false);
  assert.equal(result.conflicts[0].left.ref, "AGENTS.override.md");
  assert.equal(result.conflicts[0].right.scope, "workspace");
  assert.equal(result.conflicts[1].left.scope, "user");
  assert.equal(result.conflicts[1].right.scope, "project");
  assert.equal(fs.readFileSync(path.join(workspace, "AGENTS.md"), "utf8"), "푸시하세요.");
});

test("local diagnostics restrict the sender and session and never prepare a saved login", async () => {
  const handlers = new Map();
  const meta = { agents: { "codex-2": { profileKey: "saved" } }, permissionMode: "workspace-read" };
  const agent = { id: "codex-2", providerId: "codex", model: "chosen", effort: "high", autoApprove: true };
  registerDiagnosticsIpc({
    ipcMain: { handle: (key, fn) => handlers.set(key, fn) }, register() {}, wrap: fn => fn,
    requireLocalLinkWindow: event => assert.equal(event, "local"), requireSession() {}, getActiveSessionId: () => "room",
    services: { store: { readMeta: () => meta }, memoryStore: { list: () => [] } },
    participantRecord: () => ({ ...agent, commandPath: null }), buildRoomAgents: () => [agent],
    options: {}, accountService: () => ({ environment: key => {
      assert.equal(key, "saved"); return { env: { CODEX_HOME: path.join(os.tmpdir(), "unused-doctor-profile") } };
    } }),
  });
  const handler = handlers.get("chat:diagnostics:environment");
  await assert.rejects(handler({ sessionId: "room" }, "remote"));
  await assert.rejects(handler({ sessionId: "other" }, "local"));
  const { environments } = await handler({ sessionId: "room" }, "local");
  assert.deepEqual(environments, [{ id: agent.id, model: "chosen", effort: "high", autoApprove: false,
    installation: null, rules: { conflicts: [], incomplete: false } }]);
});
