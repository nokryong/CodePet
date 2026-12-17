const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const runner = require("../src/chat/chat-agent-runner");
const capabilities = require("../src/providers/provider-capabilities");
const { discoverSkills, parseSkill, publicSkill, resolveMessageSkills, skillPromptLines } = require("../src/chat/chat-skills");

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

// One skill in every place the three CLIs read from, laid out the way each CLI installs them.
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-skills-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const workspace = path.join(root, "work");
  const claudeHome = path.join(root, "claude-config");
  const codexHome = path.join(root, "codex-home");
  write(path.join(claudeHome, "skills", "review-pr", "SKILL.md"),
    "---\r\nname: review-pr\r\ndescription: >\r\n  Review a pull request\r\n  for bugs first.\r\n---\r\n# Review\r\nRead references/checklist.md first.\r\n");
  write(path.join(claudeHome, "skills", "synced", "bucket-1", "deep-research", "SKILL.md"),
    "---\nname: deep-research\ndescription: \"Research with sources\"\n---\nBody");
  write(path.join(claudeHome, "skills", "synced", ".bucket-1", "hidden", "SKILL.md"), "---\nname: hidden\n---\n");
  write(path.join(claudeHome, "plugins", "cache", "market", "discord", "1.0.0", "skills", "access", "SKILL.md"),
    "---\nname: access\ndescription: Manage access\n---\nBody");
  write(path.join(codexHome, "skills", ".system", "imagegen", "SKILL.md"), "---\nname: imagegen\ndescription: Make images\n---\nUse the image tool.");
  write(path.join(codexHome, "plugins", "cache", "market", "docs", "1.0.0", "skills", "style", "SKILL.md"),
    "---\nname: style\ndescription: Document formatting\n---\nCodex plugin body");
  write(path.join(home, ".agents", "skills", "skill-creator", "SKILL.md"), "---\nname: skill-creator\ndescription: Codex creator\n---\nCodex body");
  write(path.join(claudeHome, "skills", "skill-creator", "SKILL.md"), "---\nname: skill-creator\ndescription: Claude creator\n---\nClaude body");
  write(path.join(home, ".gemini", "antigravity", "builtin", "skills", "automation", "SKILL.md"), "No front matter, just text.");
  write(path.join(workspace, ".claude", "skills", "house-style", "SKILL.md"), "---\nname: house-style\ndescription: 'Team''s style'\n---\nUse tabs.");
  write(path.join(workspace, ".agent", "skills", "deploy", "SKILL.md"), "---\nname: deploy\n---\nDeploy steps.");
  return { root, home, workspace, env: { CLAUDE_CONFIG_DIR: claudeHome, CODEX_HOME: codexHome } };
}

test("skills are found in Claude Code, Codex and Antigravity folders and the thread's workspace", (t) => {
  const f = fixture(t);
  const skills = discoverSkills({ env: f.env, home: f.home, workspace: f.workspace });
  const summary = skills.map((skill) => `${skill.provider}/${skill.scope}/${skill.name}`).sort();
  assert.deepEqual(summary, [
    "agy/builtin/automation",
    "agy/project/deploy",
    "claude/plugin/discord:access",
    "claude/project/house-style",
    "claude/user/deep-research",
    "claude/user/review-pr",
    "claude/user/skill-creator",
    "codex/plugin/docs:style",
    "codex/user/imagegen",
    "codex/user/skill-creator",
  ]);
  const review = skills.find((skill) => skill.name === "review-pr");
  assert.equal(review.description, "Review a pull request for bugs first.");
  assert.equal(skills.find((skill) => skill.name === "house-style").description, "Team's style");
  assert.deepEqual(Object.keys(publicSkill(review)).sort(), ["description", "id", "name", "provider", "scope"]);
  assert.match(publicSkill(review).id, /^[a-f0-9]{64}$/);
  assert.deepEqual(discoverSkills({ env: f.env, home: f.home }).filter((skill) => skill.scope === "project"), []);
});

test("front matter parsing tolerates CRLF, quotes, block scalars and missing headers", () => {
  assert.deepEqual(parseSkill("---\r\nname: a\r\ndescription: |\r\n  line one\r\n  line two\r\n---\r\nbody\r\n"),
    { name: "a", description: "line one line two", body: "body\n" });
  assert.deepEqual(parseSkill("plain"), { name: "", description: "", body: "plain" });
  assert.equal(parseSkill("﻿---\nname: \"q\\\"x\"\n---\n").name, "q\"x");
});

test("$names resolve to skills, explicit picks settle a name two CLIs share, and money is not a skill", (t) => {
  const f = fixture(t);
  const skills = discoverSkills({ env: f.env, home: f.home, workspace: f.workspace });
  const codexCreator = skills.find((skill) => skill.name === "skill-creator" && skill.provider === "codex");
  const names = (list) => list.map((skill) => `${skill.provider}:${skill.name}`);
  assert.deepEqual(names(resolveMessageSkills("@짚 $review-pr 해줘. 예산은 $100", skills)), ["claude:review-pr"]);
  assert.deepEqual(names(resolveMessageSkills("$skill-creator 로 만들어", skills, [codexCreator.id])), ["codex:skill-creator"]);
  assert.deepEqual(names(resolveMessageSkills("$Discord:Access. 그리고 ($deploy)", skills)), ["claude:discord:access", "agy:deploy"]);
  assert.deepEqual(names(resolveMessageSkills("$review-pr $review-pr", skills)), ["claude:review-pr"]);
  assert.equal(resolveMessageSkills("$deploy $imagegen $house-style $review-pr $automation", skills).length, 4);
  assert.deepEqual(resolveMessageSkills("price$deploy", skills), []);
  assert.deepEqual(resolveMessageSkills("`$deploy`\n```bash\n$review-pr\n```", skills), []);
  assert.deepEqual(resolveMessageSkills("$100.00", [{ id: "decimal", name: "100.00" }]), []);
});

test("the prompt block carries the skill body and folder, and refuses files discovery never found", (t) => {
  const f = fixture(t);
  const skills = discoverSkills({ env: f.env, home: f.home, workspace: f.workspace });
  const review = skills.find((skill) => skill.name === "review-pr");
  const text = skillPromptLines([review], { known: skills }).join("\n");
  assert.match(text, /사용자가 지정한 스킬: \$review-pr \(Claude Code 스킬\)/);
  assert.match(text, /Read references\/checklist\.md first\./);
  assert.ok(text.includes(path.dirname(review.file)));
  assert.doesNotMatch(text, /^name: review-pr/m, "front matter is not repeated");
  const outside = path.join(f.root, "elsewhere", "SKILL.md");
  write(outside, "secret");
  assert.deepEqual(skillPromptLines([{ ...review, file: outside }], { known: skills }), []);
  assert.deepEqual(skillPromptLines([{ ...review, file: path.join(f.root, "notes.txt") }]), []);
  const alias = path.join(f.root, "codex-alias");
  fs.symlinkSync(f.env.CODEX_HOME, alias, process.platform === "win32" ? "junction" : "dir");
  const big = path.join(alias, "skills", "big", "SKILL.md");
  write(big, `---\nname: big\n---\n${"x".repeat(60 * 1024)}`);
  const throughAlias = discoverSkills({ ...f, env: { ...f.env, CODEX_HOME: alias } });
  const longSkill = throughAlias.find(skill => skill.name === "big");
  assert.equal(longSkill.file, fs.realpathSync(big));
  assert.match(skillPromptLines([publicSkill(longSkill)], { known: throughAlias }).join("\n"), /앞부분만 넣었습니다/);
});

test("a $skill sent in the chat reaches the addressed agent's prompt and is shown on the message", async (t) => {
  const f = fixture(t);
  const storeRoot = path.join(f.root, "store");
  const records = [{
    id: "codex", name: "codex", status: "cli", commandPath: "codex-fixture", models: ["fixture"], catalogStatus: "ready",
    modelOptions: [{ id: "fixture", isDefault: true }], efforts: ["medium"],
    permissions: { chat: { supported: true, enforcement: "tool-policy" } },
  }];
  t.mock.method(capabilities, "createCapabilityService", () => ({
    defs: records, getRecord: (id) => records.find((record) => record.id === id), discover: async () => records,
  }));
  const prompts = [];
  const corrections = [];
  let finish;
  t.mock.method(runner, "runAgentProcess", (input) => {
    prompts.push(input.prompt);
    if (input.prompt.includes("hold-for-steering")) {
      return {
        promise: new Promise(resolve => { finish = resolve; }),
        cancel: () => finish({ ok: false, cancelled: true }),
        canSteer: true,
        steer: async (prompt) => { corrections.push(prompt); return true; },
      };
    }
    return { promise: Promise.resolve({ ok: true, text: "스킬대로 했어요." }), cancel() {} };
  });
  const modulePath = require.resolve("../src/chat/chat-ipc");
  delete require.cache[modulePath];
  const { createChatFeature } = require(modulePath);
  t.after(() => { delete require.cache[modulePath]; });
  const handlers = new Map();
  const chat = createChatFeature({ storeRoot, platform: "linux", home: f.home,
    getGeneralSettings: () => ({ busyMessageMode: { codex: "queue" } }),
    env: { ...f.env, CODEX_HOME: f.env.CODEX_HOME },
    electron: { ipcMain: { handle: (name, handler) => handlers.set(name, handler), on() {} }, dialog: {}, BrowserWindow: class {}, shell: {} } });
  t.after(() => chat.shutdown());
  chat.registerIpcHandlers();
  const invoke = (name, data) => handlers.get(name)({}, data);
  const sessionId = (await invoke("chat:state")).activeSessionId;

  const listed = await invoke("chat:skills:list", { sessionId });
  assert.ok(listed.skills.some((skill) => skill.name === "imagegen" && skill.provider === "codex"));
  assert.ok(listed.skills.every((skill) => skill.file === undefined), "file paths stay in the main process");

  const claudeCreator = listed.skills.find((skill) => skill.name === "skill-creator" && skill.provider === "claude");
  assert.equal((await invoke("chat:send", { sessionId, text: "@codex $review-pr 와 $skill-creator 로 봐줘", skillIds: [claudeCreator.id] })).ok, true);
  let state;
  for (let i = 0; i < 300; i += 1) {
    state = await invoke("chat:state");
    if (state.session.messages.some((message) => message.authorType === "agent")) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const sent = state.session.messages.find((message) => message.authorType === "user");
  assert.deepEqual(sent.skills.map((skill) => `${skill.provider}:${skill.name}`), ["claude:review-pr", "claude:skill-creator"]);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /사용자가 지정한 스킬: \$review-pr/);
  assert.match(prompts[0], /Read references\/checklist\.md first\./);
  assert.match(prompts[0], /Claude body/);
  assert.doesNotMatch(prompts[0], /Codex body/);
  assert.ok(sent.skills.every(skill => skill.file === undefined && /^[a-f0-9]{64}$/.test(skill.id)));

  assert.equal((await invoke("chat:send", { sessionId, text: "@codex hold-for-steering" })).ok, true);
  for (let i = 0; !finish && i < 200; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(finish);
  try {
    assert.equal((await invoke("chat:send", { sessionId, text: "@codex $automation" })).ok, true);
    const updated = await invoke("chat:state");
    const followUp = updated.session.messages.find(message => message.text === "@codex $automation");
    assert.equal((await invoke("chat:turn:send-now", { sessionId, messageId: followUp.id })).ok, true);
    assert.equal(corrections.length, 1);
    assert.match(corrections[0], /No front matter, just text\./);
  } finally { finish({ ok: true, text: "끝" }); }
});
