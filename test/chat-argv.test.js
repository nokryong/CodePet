const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const { buildAgentInvocation, assertSafeArgv, INLINE_TEXT_LIMIT } = require("../src/chat/chat-argv");
const { attachmentContextLines } = require("../src/chat/chat-ipc");

const CHAT_CWD = "C:\\Users\\u\\.code-pet\\runtime\\chat";
const WORKSPACE = "D:\\work\\my project";
const ATTACH_DIR = "C:\\Users\\u\\.code-pet\\sessions\\s1\\attachments";

function provider(id, overrides = {}) {
  const permissions = {
    claude: {
      chat: { supported: true, enforcement: "tool-policy" },
      "workspace-read": { supported: true, enforcement: "tool-policy" },
      "workspace-write": { supported: true, enforcement: "tool-policy" },
    },
    codex: {
      chat: { supported: true, enforcement: "sandbox" },
      "workspace-read": { supported: true, enforcement: "sandbox" },
      "workspace-write": { supported: true, enforcement: "sandbox" },
    },
    agy: {
      chat: { supported: true, enforcement: "sandbox" },
      "workspace-read": { supported: true, enforcement: "sandbox" },
      "workspace-write": { supported: true, enforcement: "sandbox" },
    },
  }[id];
  return { id, name: id, status: "cli", permissions, catalogStatus: "ready",
    modelOptions: ["fixture", "fable", "gpt-5.3-codex", "x"]
      .map((id) => ({ id, efforts: ["high"] }))
      .concat([{ id: "gemini-3.1-pro-high", efforts: [] }]), ...overrides };
}

function build(id, input = {}) {
  return buildAgentInvocation({
    provider: provider(id),
    chatCwd: CHAT_CWD,
    ...input,
  });
}

test("Claude mid-turn input keeps the selected tools, model and exact session", () => {
  const id = "40f342d9-091f-448e-9f33-a4b294da3e52";
  const config = { permissionMode: "workspace-read", workspace: WORKSPACE, model: "fixture", effort: "high", cliSessionId: id };
  const old = build("claude", { ...config, provider: provider("claude", { version: "2.1.285 (Claude Code)" }) });
  const live = build("claude", { ...config, provider: provider("claude", { version: "2.1.286 (Claude Code)" }) });
  assert.equal(old.promptTransport, "stdin");
  assert.equal(live.promptTransport, "protocol");
  assert.equal(typeof live.createInputSession, "function");
  assert.deepEqual(live.argv, [...old.argv.slice(0, -2), "--input-format", "stream-json", "--replay-user-messages", "--resume", id]);
});

test("AGY mid-turn input uses sandboxed ACP and only the requested workspace and attachment grants", () => {
  const modern = provider("agy", { version: "agy v1.5.0" });
  const config = { provider: modern, attachmentsDir: ATTACH_DIR, workspace: WORKSPACE };
  const chat = build("agy", config);
  assert.equal(chat.promptTransport, "protocol");
  assert.deepEqual(chat.argv, ["acp", "--stdio", "--sandbox"]);
  const write = build("agy", { ...config, permissionMode: "workspace-write", autoApprove: true,
    attachments: [{ id: "a1", kind: "image", size: 200 }] });
  assert.deepEqual(write.argv, ["acp", "--stdio", "--sandbox", "--add-dir", WORKSPACE, "--add-dir", ATTACH_DIR]);
  const read = build("agy", { ...config, permissionMode: "workspace-read" });
  assert.deepEqual(read.argv, ["acp", "--stdio", "--sandbox", "--add-dir", WORKSPACE]);
  assert.equal(build("agy", { provider: provider("agy", { version: "agy 1.4.99" }) }).promptTransport, "argv");
});

test("fast mode maps catalog priority to the Codex config and sets standard explicitly", () => {
  const codex = provider("codex", { modelOptions: [{ id: "slow-model" }, { id: "fast-model", isDefault: true, serviceTiers: ["priority"] }] });
  const fast = build("codex", { provider: codex, model: "fast-model", fastMode: true });
  assert.equal(fast.fastMode, true);
  assert.ok(fast.argv.includes('service_tier="fast"'));
  const standard = build("codex", { provider: codex, model: "fast-model", fastMode: false });
  assert.ok(standard.argv.includes('service_tier="default"'));
  const cliDefault = build("codex", { provider: codex, model: "default", fastMode: true });
  assert.equal(cliDefault.fastMode, true);
  assert.ok(cliDefault.argv.includes('service_tier="fast"'));
  assert.ok(!cliDefault.argv.includes("--model"));
  assert.ok(!build("codex", { provider: { ...codex, modelOptions: [{ id: "unmarked", serviceTiers: ["fast"] }] }, fastMode: true }).fastMode);
  const unsupported = build("codex", { provider: codex, model: "slow-model", fastMode: true });
  assert.equal(unsupported.fastMode, undefined);
  assert.ok(!unsupported.argv.some((arg) => arg.startsWith("service_tier=")));
});

test("Claude trusts catalog fast support first and falls back to known models by version", () => {
  const announced = { id: "future-model", supportsFastMode: true };
  const opus = { id: "opus", label: "Opus 5.5" };
  const current = provider("claude", { version: "unknown", modelOptions: [announced, opus], defaultSupportsFastMode: true });
  const fast = build("claude", { provider: current, model: announced.id, fastMode: true });
  assert.equal(fast.fastMode, true);
  assert.equal(fast.argv[fast.argv.indexOf("--settings") + 1], '{"fastMode":true}');
  const cliDefault = build("claude", { provider: current, model: "default", fastMode: true });
  assert.equal(cliDefault.fastMode, true);
  assert.ok(cliDefault.argv.includes('{"fastMode":true}'));
  assert.ok(!cliDefault.argv.includes("--model"));
  assert.ok(!build("claude", { provider: { ...current, defaultSupportsFastMode: false }, fastMode: true }).argv.includes("--settings"));
  assert.ok(!build("claude", { provider: { ...current, version: "2.1.279" }, model: opus.id, fastMode: true }).argv.includes("--settings"));
  const fallback = { ...current, version: "2.1.280" };
  assert.ok(build("claude", { provider: fallback, model: opus.id, fastMode: true }).fastMode);
  const explicitUnsupported = { ...fallback, modelOptions: [{ ...opus, supportsFastMode: false }] };
  assert.ok(!build("claude", { provider: explicitUnsupported, model: opus.id, fastMode: true }).argv.includes("--settings"));
});

for (const id of ["codex", "claude", "agy"]) test(`${id} resumes only an exact native session and retains permission flags`, () => {
  const cliSessionId = "11111111-2222-4333-8444-555555555555";
  for (const permissionMode of ["chat", "workspace-read", "workspace-write"]) {
    const base = build(id, { permissionMode, workspace: WORKSPACE });
    if (!base.ok) continue;
    const resumed = build(id, { permissionMode, workspace: WORKSPACE, cliSessionId });
    assert.equal(resumed.ok, true);
    assert.equal(resumed.cwd, base.cwd);
    assert.ok(!resumed.argv.includes("--last"));
    assert.ok(!resumed.argv.includes("--continue"));
    assert.ok(!resumed.argv.some(arg => /bypass|dangerously/.test(arg)));
    if (id === "codex") {
      assert.deepEqual(resumed.argv.slice(-3), ["resume", cliSessionId, "-"]);
      assert.deepEqual(resumed.argv.slice(0, -3), base.argv.filter(arg => arg !== "-"));
      assert.ok(resumed.argv.indexOf("--sandbox") < resumed.argv.indexOf("resume"));
    } else {
      assert.deepEqual(resumed.argv, [...base.argv, id === "agy" ? "--conversation" : "--resume", cliSessionId]);
    }
  }
  for (const cliSessionId of ["--last", "../other", "id & echo unsafe", {}]) {
    assert.equal(build(id, { cliSessionId }).ok, false);
  }
});

test("claude chat 모드: 도구 전면 차단 + strict mcp + stream-json", () => {
  const result = build("claude");
  assert.equal(result.ok, true);
  assert.equal(result.cwd, CHAT_CWD);
  const argv = result.argv;
  const toolsIndex = argv.indexOf("--tools");
  assert.ok(toolsIndex >= 0);
  assert.equal(argv[toolsIndex + 1], "");
  assert.ok(argv.includes("--strict-mcp-config"));
  assert.ok(!argv.includes("--no-session-persistence"));
  assert.deepEqual(argv.slice(argv.indexOf("--output-format"), argv.indexOf("--output-format") + 2), [
    "--output-format",
    "stream-json",
  ]);
  assert.equal(result.enforcement, "tool-policy");
});

test("claude workspace-read: 읽기 도구만 + add-dir", () => {
  const result = build("claude", { permissionMode: "workspace-read", workspace: WORKSPACE });
  assert.equal(result.ok, true);
  assert.equal(result.cwd, WORKSPACE);
  const argv = result.argv;
  const toolsIndex = argv.indexOf("--tools");
  assert.equal(argv[toolsIndex + 1], "Read,Grep,Glob");
  assert.ok(argv.includes("--strict-mcp-config"));
  assert.ok(!argv.includes("--permission-mode"));
  const addDirIndex = argv.indexOf("--add-dir");
  assert.equal(argv[addDirIndex + 1], WORKSPACE);
});

test("claude workspace-write: acceptEdits까지만", () => {
  const result = build("claude", { permissionMode: "workspace-write", workspace: WORKSPACE });
  assert.equal(result.ok, true);
  const argv = result.argv;
  const modeIndex = argv.indexOf("--permission-mode");
  assert.equal(argv[modeIndex + 1], "acceptEdits");
  assert.ok(!argv.includes("--strict-mcp-config"));
});

test("claude 모델/노력 플래그", () => {
  const result = build("claude", { model: "fable", effort: "high" });
  const argv = result.argv;
  assert.equal(argv[argv.indexOf("--model") + 1], "fable");
  assert.equal(argv[argv.indexOf("--effort") + 1], "high");
});

test("default 모델/노력은 플래그를 생략한다", () => {
  const result = build("claude", { model: "default", effort: "default" });
  assert.ok(!result.argv.includes("--model"));
  assert.ok(!result.argv.includes("--effort"));
});

test("codex chat 모드: read-only 샌드박스 + 빈 채팅 cwd + json + 세션 저장", () => {
  const result = build("codex", { outputFile: "C:\\tmp\\out.txt" });
  assert.equal(result.ok, true);
  assert.equal(result.cwd, CHAT_CWD);
  const argv = result.argv;
  assert.equal(argv[argv.indexOf("--sandbox") + 1], "read-only");
  assert.ok(argv.includes("--json"));
  assert.ok(!argv.includes("--ephemeral"));
  assert.equal(argv[argv.indexOf("-o") + 1], "C:\\tmp\\out.txt");
  assert.ok(!argv.includes("--cd"));
  assert.equal(result.enforcement, "sandbox");
});

test("codex workspace-read/write 매핑", () => {
  const read = build("codex", { permissionMode: "workspace-read", workspace: WORKSPACE });
  assert.equal(read.argv[read.argv.indexOf("--sandbox") + 1], "read-only");
  assert.equal(read.argv[read.argv.indexOf("--cd") + 1], WORKSPACE);

  const write = build("codex", { permissionMode: "workspace-write", workspace: WORKSPACE });
  assert.equal(write.argv[write.argv.indexOf("--sandbox") + 1], "workspace-write");
  assert.equal(write.argv[write.argv.indexOf("--cd") + 1], WORKSPACE);
});

test("codex 모델/노력: --model과 config override", () => {
  const result = build("codex", { model: "gpt-5.3-codex", effort: "high" });
  const argv = result.argv;
  assert.equal(argv[argv.indexOf("--model") + 1], "gpt-5.3-codex");
  assert.equal(argv[argv.indexOf("-c") + 1], "model_reasoning_effort=high");
});

test("어떤 조합에서도 위험 플래그는 생성되지 않는다", () => {
  const providers = ["claude", "codex", "agy"];
  const modes = ["chat", "workspace-read", "workspace-write"];
  for (const id of providers) {
    for (const permissionMode of modes) {
      const result = build(id, {
        permissionMode,
        workspace: WORKSPACE,
        model: "x",
        effort: "high",
      });
      assert.equal(result.ok, true);
      for (const arg of result.argv) {
        assert.ok(!/dangerously|bypass|full-access|full-auto/i.test(arg), `${id}/${permissionMode}: ${arg}`);
      }
    }
  }
  assert.throws(() => assertSafeArgv(["--dangerously-bypass-approvals-and-sandbox"]));
});

test("자동 승인과 재개 모두 작업 폴더 제한을 유지하고 전역 우회 플래그를 거부한다", () => {
  for (const id of ["codex", "claude", "agy"]) {
    for (const version of ["unknown", "2.1.354"]) {
      const result = build(id, { provider: provider(id, { version }), permissionMode: "workspace-write",
        workspace: WORKSPACE, autoApprove: true, cliSessionId: "11111111-2222-4333-8444-555555555555" });
      assert.equal(result.ok, true);
      assert.ok(!result.argv.some(arg => /dangerously|bypass|full-access/i.test(arg)));
      assert.ok(result.argv.includes(WORKSPACE));
      if (id === "codex") assert.equal(result.argv[result.argv.indexOf("--sandbox") + 1], "workspace-write");
      if (id === "claude") assert.equal(result.argv[result.argv.indexOf("--permission-mode") + 1],
        version === "unknown" ? "acceptEdits" : "auto");
      if (id === "agy") assert.ok(result.argv.includes("--sandbox"));
    }
  }
  assert.throws(() => assertSafeArgv(["--dangerously-skip-permissions"], { autoApprove: true }));
  assert.equal(build("claude", { autoApprove: true }).ok, false);
});

test("full access is explicit and only available for writable CLI sessions", () => {
  for (const id of ["codex", "claude", "agy"]) {
    for (const version of ["unknown", "2.1.354"]) {
      const config = { provider: provider(id, { version }), workspace: WORKSPACE, fullAccess: true,
        permissionMode: "workspace-write" };
      for (const permissionMode of ["workspace-read", "chat"]) assert.equal(build(id, { ...config, permissionMode }).ok, false);
      assert.equal(build(id, { ...config, autoApprove: true }).ok, false);
      assert.equal(build(id, { ...config, fullAccess: "true" }).ok, false);
      for (const cliSessionId of [null, "11111111-2222-4333-8444-555555555555"]) {
        const result = build(id, { ...config, cliSessionId });
        assert.equal(result.ok, true);
        assert.equal(result.enforcement, "full");
        const { argv } = result;
        if (id === "codex") assert.equal(argv[argv.indexOf("--sandbox") + 1], "danger-full-access");
        if (id === "claude") {
          assert.equal(argv[argv.indexOf("--permission-mode") + 1], "bypassPermissions");
          assert.ok(!argv.includes("--permission-prompt-tool"));
        }
        if (id === "agy") {
          assert.ok(argv.includes("--dangerously-skip-permissions"));
          assert.ok(!argv.includes("--sandbox"));
        }
      }
    }
  }
  assert.throws(() => assertSafeArgv(["--dangerously-skip-permissions"], { providerId: "codex", fullAccess: true, permissionMode: "workspace-write" }));
});

test("Claude uses native auto review for live writes, keeps explicit prompts and never grants blanket Bash access", () => {
  const config = { provider: provider("claude", { version: "2.1.354" }), workspace: WORKSPACE };
  for (const autoApprove of [false, true]) {
    const { argv } = build("claude", { ...config, permissionMode: "workspace-write", autoApprove });
    assert.equal(argv[argv.indexOf("--permission-mode") + 1], autoApprove ? "auto" : "default");
    assert.equal(argv[argv.indexOf("--permission-prompt-tool") + 1], "stdio");
    assert.equal(argv.some(arg => /^--allowed-?tools/i.test(arg)), false);
  }
  for (const permissionMode of ["chat", "workspace-read"]) {
    assert.ok(!build("claude", { ...config, permissionMode }).argv.includes("--permission-prompt-tool"));
    assert.equal(build("claude", { ...config, permissionMode, autoApprove: true }).ok, false);
  }
});

test("모델 문자열 검증: 셸 특수문자는 거부", () => {
  const bad = build("codex", { model: 'x" & del *' });
  assert.equal(bad.ok, false);
  const badEffort = build("claude", { effort: "high; rm -rf" });
  assert.equal(badEffort.ok, false);
});

test("워크스페이스 없이 workspace 모드를 요구하면 실패", () => {
  const result = build("claude", { permissionMode: "workspace-read" });
  assert.equal(result.ok, false);
  assert.ok(result.error.includes("워크스페이스"));
});

test("agy: cli 상태가 아니면 실행 불가", () => {
  const absent = buildAgentInvocation({
    provider: { id: "agy", name: "Antigravity", status: "gui-only", reason: "설치 안내" },
    chatCwd: CHAT_CWD,
  });
  assert.equal(absent.ok, false);
});

test("agy chat 모드: plan + sandbox + 슬래시 명령 차단", () => {
  const result = build("agy", { model: "gemini-3.1-pro-high" });
  assert.equal(result.ok, true);
  assert.equal(result.cwd, CHAT_CWD);
  const argv = result.argv;
  assert.ok(!argv.includes("-p"));
  assert.equal(result.promptTransport, "argv");
  assert.ok(argv.includes("--sandbox"));
  assert.ok(argv.includes("--disable-slash-commands"));
  assert.equal(argv[argv.indexOf("--mode") + 1], "plan");
  assert.equal(argv[argv.indexOf("--model") + 1], "gemini-3.1-pro-high");
  assert.ok(!argv.includes("--effort"));
  assert.equal(result.enforcement, "sandbox");
});

test("agy workspace 모드 매핑: read는 plan, write는 accept-edits까지만", () => {
  const read = build("agy", { permissionMode: "workspace-read", workspace: WORKSPACE });
  assert.equal(read.ok, true);
  assert.equal(read.cwd, WORKSPACE);
  assert.equal(read.argv[read.argv.indexOf("--mode") + 1], "plan");
  assert.equal(read.argv[read.argv.indexOf("--add-dir") + 1], WORKSPACE);

  const write = build("agy", { permissionMode: "workspace-write", workspace: WORKSPACE });
  assert.equal(write.argv[write.argv.indexOf("--mode") + 1], "accept-edits");
  assert.ok(write.argv.includes("--sandbox"));
  assert.ok(!write.argv.some((arg) => /dangerously/.test(arg)));
});

test("agy 이미지 첨부: chat에서는 차단하고 workspace 읽기·쓰기에서 경로 전달", () => {
  const image = { id: "a1", name: "shot.png", fileName: "stored-shot.png", mime: "image/png", size: 100, kind: "image" };
  const html = { id: "a2", name: "page.html", mime: "text/html", size: 100, kind: "text" };

  const chat = build("agy", { attachmentsDir: ATTACH_DIR, attachments: [image, html] });
  assert.deepEqual(chat.deliveries, [
    { id: image.id, method: "unsupported" },
    { id: html.id, method: "inline" },
  ]);
  assert.ok(!chat.argv.includes("--add-dir"));
  assert.ok(chat.argv.includes("--sandbox"));

  for (const permissionMode of ["workspace-read", "workspace-write"]) {
    const attachments = [image];
    const result = build("agy", {
      permissionMode,
      workspace: WORKSPACE,
      attachmentsDir: ATTACH_DIR,
      attachments,
    });
    assert.deepEqual(result.deliveries, [{ id: image.id, method: "path" }], permissionMode);
    const addDirs = result.argv
      .map((arg, index) => (arg === "--add-dir" ? result.argv[index + 1] : null))
      .filter(Boolean);
    assert.deepEqual(addDirs, [WORKSPACE, ATTACH_DIR]);
    assert.ok(result.argv.includes("--sandbox"));
    const lines = attachmentContextLines({ attachments, deliveries: result.deliveries, attachmentsDir: ATTACH_DIR });
    const savedPath = path.join(ATTACH_DIR, image.fileName);
    assert.equal(lines.length, 1);
    assert.ok(lines[0].includes(savedPath));
  }
});

test("첨부 전달 방식: codex 이미지 native, claude chat 모드 이미지는 unsupported", () => {
  const image = { id: "a1", name: "shot.png", mime: "image/png", size: 1000, path: "C:\\p\\a1.png", kind: "image" };
  const bigBinary = { id: "a2", name: "data.bin", mime: "application/octet-stream", size: 500000, path: "C:\\p\\a2.bin", kind: "binary" };
  const smallText = { id: "a3", name: "note.txt", mime: "text/plain", size: 100, path: "C:\\p\\a3.txt", kind: "text" };

  const codexResult = build("codex", { attachments: [image, bigBinary, smallText] });
  assert.deepEqual(
    codexResult.deliveries.map((d) => d.method),
    ["native-image", "path", "inline"]
  );
  assert.equal(codexResult.argv[codexResult.argv.indexOf("--image") + 1], "C:\\p\\a1.png");

  const claudeChat = build("claude", { attachments: [image, bigBinary, smallText] });
  assert.deepEqual(
    claudeChat.deliveries.map((d) => d.method),
    ["unsupported", "unsupported", "inline"]
  );

  const claudeRead = build("claude", {
    permissionMode: "workspace-read",
    workspace: WORKSPACE,
    attachmentsDir: ATTACH_DIR,
    attachments: [image, bigBinary],
  });
  assert.deepEqual(
    claudeRead.deliveries.map((d) => d.method),
    ["path", "path"]
  );
  // 경로 전달이 있을 때만 첨부 디렉터리가 add-dir에 포함된다.
  const addDirs = claudeRead.argv
    .map((arg, index) => (arg === "--add-dir" ? claudeRead.argv[index + 1] : null))
    .filter(Boolean);
  assert.ok(addDirs.includes(ATTACH_DIR));
});

test("인라인 한도보다 큰 텍스트는 인라인되지 않는다", () => {
  const bigText = {
    id: "t1",
    name: "big.txt",
    mime: "text/plain",
    size: INLINE_TEXT_LIMIT + 1,
    path: "C:\\p\\t1.txt",
    kind: "text",
  };
  const result = build("claude", { attachments: [bigText] });
  assert.equal(result.deliveries[0].method, "unsupported");
});
