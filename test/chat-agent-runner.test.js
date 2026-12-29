const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
  runAgentProcess,
  quoteArgForShell,
  compactArgvPrompt,
  DEFAULT_TIMEOUT_MS,
  MAX_ARGV_PROMPT_CHARS,
  createPromptFile,
} = require("../src/chat/chat-agent-runner");

const NODE = process.execPath;

test("exit 7 preserves partial output and failure diagnostics", async () => {
  const result = await runNode("console.log('partial answer');console.error('failure detail');process.exitCode=7").promise;
  assert.equal(result.ok, false);
  assert.equal(result.status, "partial");
  assert.equal(result.exitCode, 7);
  assert.equal(result.text, "partial answer");
  assert.match(result.error, /failure detail/);
  assert.ok(result.diagnostics);
});

test("a descendant holding stdio cannot delay the final unterminated line past the drain window", { timeout: 10000 }, async () => {
  // On Windows, Node's own inherited handles can close with the parent. Use
  // .NET to reproduce the redirected handles left by a PowerShell command.
  const windows = process.platform === "win32";
  const script = windows ? `
    $info = New-Object System.Diagnostics.ProcessStartInfo
    $info.FileName = $env:CODEPET_TEST_NODE
    $info.Arguments = '-e "setTimeout(()=>{},4500)"'
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $bg = [Diagnostics.Process]::Start($info)
    [Console]::Write('{"kind":"final","text":"' + $bg.Id + '"}')
  ` : `
    const bg = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(()=>{},4500)"],
      { stdio: ["ignore", "inherit", "inherit"] });
    bg.unref();
    process.stdout.write(JSON.stringify({ kind: "final", text: String(bg.pid) }));
  `;
  const events = [];
  const run = runNode(script, {
    ...(windows ? { commandPath: "powershell.exe",
      argv: ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
      env: { ...process.env, CODEPET_TEST_NODE: process.execPath } } : {}),
    parseLine: JSON.parse, onEvent: event => events.push(event),
  });
  const result = await run.promise;
  assert.equal(result.ok, true, result.error);
  assert.match(result.text, /^\d+$/);
  assert.deepEqual(events, [{ kind: "final", text: result.text }]);
  // Only this short-lived fixture process has the PID returned by the CLI.
  assert.doesNotThrow(() => process.kill(Number(result.text), 0));
});

test("duplicate immediate cancellation awaits asynchronous cleanup once", async () => {
  let cleanups = 0;
  const run = runNode("setInterval(()=>{},1000)", { onCancel: async () => {
    await new Promise(resolve => setTimeout(resolve, 40)); cleanups++;
  } });
  run.cancel(); run.cancel();
  const result = await run.promise;
  assert.equal(result.cancelled, true);
  assert.equal(result.ok, false);
  assert.equal(cleanups, 1);
  run.cancel();
  assert.equal(cleanups, 1);
});

function runNode(script, options = {}) {
  return runAgentProcess({
    commandPath: NODE,
    argv: ["-e", script],
    prompt: options.prompt || "",
    cwd: os.tmpdir(),
    timeoutMs: options.timeoutMs || 10000,
    ...options,
  });
}

test("stdin 프롬프트를 받아 stdout을 최종 답변으로 사용한다", async () => {
  const run = runNode(
    "let input='';process.stdin.on('data',d=>input+=d);process.stdin.on('end',()=>{process.stdout.write('echo:'+input.trim())})",
    { prompt: "hello" }
  );
  const result = await run.promise;
  assert.equal(result.ok, true);
  assert.equal(result.text, "echo:hello");
});

test("UTF-8 한글 바이트가 청크 경계에서 갈려도 깨지지 않는다", async () => {
  const script = "const b=Buffer.from('한글 응답');process.stdout.write(b.subarray(0,1));setTimeout(()=>process.stdout.write(b.subarray(1)),20)";
  const result = await runNode(script).promise;
  assert.equal(result.ok, true);
  assert.equal(result.text, "한글 응답");
});

test("outputFile이 있으면 stdout보다 우선한다", async () => {
  const outputFile = path.join(os.tmpdir(), `codepet-runner-test-${Date.now()}.txt`);
  const script = `require('fs').writeFileSync(${JSON.stringify(outputFile)}, '파일 답변');process.stdout.write('무시될 stdout')`;
  const run = runNode(script, { outputFile });
  const result = await run.promise;
  assert.equal(result.ok, true);
  assert.equal(result.text, "파일 답변");
  // 임시 파일은 정리된다.
  assert.equal(fs.existsSync(outputFile), false);
});

test("parseLine이 delta/status/final 이벤트를 발생시키고 final을 답변으로 쓴다", async () => {
  const events = [];
  const script = [
    "console.log(JSON.stringify({kind:'status',label:'생각 중'}))",
    "console.log(JSON.stringify({kind:'delta',text:'부분'}))",
    "console.log(JSON.stringify({kind:'final',text:'파서 최종'}))",
  ].join(";");
  const run = runNode(script, {
    parseLine: (line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    },
    onEvent: (event) => events.push(event),
  });
  const result = await run.promise;
  assert.equal(result.ok, true);
  assert.equal(result.text, "파서 최종");
  assert.deepEqual(events.map((event) => event.kind), ["status", "delta", "final"]);
});

test("변경 manifest 이벤트는 renderer로 보내지 않고 성공 결과의 내부 필드로만 보존한다", async () => {
  const events = [];
  const manifest = { version: 1, changes: [], diff: "" };
  const script = [
    "console.log(JSON.stringify({kind:'final',text:'완료'}))",
    `console.log(${JSON.stringify(JSON.stringify({ kind: "workspace-change-manifest", manifest }))})`,
  ].join(";");
  const result = await runNode(script, {
    parseLine: (line) => JSON.parse(line),
    onEvent: (event) => events.push(event),
  }).promise;
  assert.equal(result.ok, true);
  assert.equal(result.text, "완료");
  assert.deepEqual(result.workspaceChangeManifest, manifest);
  assert.deepEqual(events.map((event) => event.kind), ["final"]);
});

test("여러 구조화 오류가 오면 마지막 종료 원인을 반환한다", async () => {
  const script = [
    "console.log(JSON.stringify({kind:'error',message:'재연결 중'}))",
    "console.log(JSON.stringify({kind:'error',message:'프록시 연결 거부'}))",
  ].join(";");
  const result = await runNode(script, {
    parseLine: (line) => JSON.parse(line),
  }).promise;
  assert.equal(result.ok, false);
  assert.equal(result.error, "프록시 연결 거부");
});

test("출력 상한을 넘으면 프로세스를 종료하고 오류를 반환한다", async () => {
  const run = runNode("setInterval(()=>process.stdout.write('x'.repeat(65536)),1)", {
    maxOutputBytes: 300000,
    timeoutMs: 15000,
  });
  const result = await run.promise;
  assert.equal(result.ok, false);
  assert.ok(result.error.includes("출력이 너무 길어"));
});

test("누적 JSON 로그가 2MiB를 넘어도 최종 답변을 보존하고 실행을 완료한다", async () => {
  const result = await runNode([
    "for(let i=0;i<80;i++) console.log(JSON.stringify({kind:'ignored',text:'x'.repeat(65536)}))",
    "process.stdout.write(JSON.stringify({kind:'final',text:'최종 답변 보존'}))",
  ].join(";"), {
    parseLine: (line) => { const event = JSON.parse(line); return event.kind === 'final' ? event : null; },
  }).promise;
  assert.equal(result.ok, true);
  assert.equal(result.text, "최종 답변 보존");
});

test("일반 출력은 오래된 미리보기만 생략하며 종료하지 않는다", async () => {
  const result = await runNode("process.stdout.write('x'.repeat(3*1024*1024)+'최종 끝')").promise;
  assert.equal(result.ok, true);
  assert.ok(result.text.startsWith("[앞부분 출력 생략]"));
  assert.ok(result.text.endsWith("최종 끝"));
  assert.ok(result.text.length <= 2 * 1024 * 1024);
});

test("개행 없는 비정상 단일 이벤트는 메모리를 무한히 늘리지 않는다", async () => {
  const result = await runNode("process.stdout.write('x'.repeat(100000))", {
    parseLine: JSON.parse,
    maxLineBytes: 4096,
  }).promise;
  assert.equal(result.ok, false);
  assert.match(result.error, /단일 실행 이벤트/);
});

test("큰 stderr에서도 마지막 실제 실패 원인을 보존한다", async () => {
  const result = await runNode("process.stderr.write('x'.repeat(300000)+'\\n마지막 실패 원인');process.exitCode=1").promise;
  assert.equal(result.ok, false);
  assert.ok(result.error.endsWith("마지막 실패 원인"));
});

test("cancel은 cancelled 플래그로 끝난다", async () => {
  const run = runNode("setTimeout(()=>{}, 60000)");
  setTimeout(() => run.cancel(), 150);
  const result = await run.promise;
  assert.equal(result.ok, false);
  assert.equal(result.cancelled, true);
});

test("실제 에이전트 실행은 기본 시간제한이 없다", async () => {
  assert.equal(DEFAULT_TIMEOUT_MS, null);
  const run = runAgentProcess({
    commandPath: NODE,
    argv: ["-e", "setTimeout(()=>process.stdout.write('완료'),50)"],
    prompt: "",
    cwd: os.tmpdir(),
  });
  const result = await run.promise;
  assert.equal(result.ok, true);
  assert.equal(result.text, "완료");
});

test("명시적으로 제한을 요청한 테스트 실행에서만 타임아웃이 동작한다", async () => {
  const run = runNode("setTimeout(()=>{}, 60000)", { timeoutMs: 300 });
  const result = await run.promise;
  assert.equal(result.ok, false);
  assert.ok(result.error.includes("시간 초과"));
});

test("실패 종료 시 stderr 마지막 줄이 오류가 된다", async () => {
  const run = runNode("console.error('원인: 인증 필요');process.exit(3)");
  const result = await run.promise;
  assert.equal(result.ok, false);
  assert.ok(result.error.includes("인증 필요"));
});

test("셸 인용: 공백/빈 문자열 인자", () => {
  assert.equal(quoteArgForShell(""), '""');
  assert.equal(quoteArgForShell("with space"), '"with space"');
  assert.equal(quoteArgForShell("plain"), "plain");
  assert.equal(quoteArgForShell('has"quote'), '"hasquote"');
});

test("argv 프롬프트는 옵션 뒤 --print 인자로 전달되고 stdin에는 쓰이지 않는다", async () => {
  const script = "process.stdout.write(JSON.stringify({argv:process.argv.slice(1)}));";
  const run = runNode(script, {
    argv: ["-e", script, "--"],
    prompt: "AGY prompt",
    promptTransport: "argv",
  });
  const result = await run.promise;
  assert.equal(result.ok, true);
  assert.deepEqual(JSON.parse(result.text).argv, ["--print", "AGY prompt"]);
});

test("긴 argv 프롬프트는 지침 앞부분과 최신 대화를 남기며 Windows 한도 아래로 줄인다", () => {
  const prompt = `RULES:${"a".repeat(10000)}LATEST:${"z".repeat(30000)}`;
  const compacted = compactArgvPrompt(prompt);
  assert.equal(compacted.length, MAX_ARGV_PROMPT_CHARS);
  assert.ok(compacted.startsWith("RULES:"));
  assert.ok(compacted.endsWith("z".repeat(100)));
  assert.ok(compacted.includes("이전 대화 일부 생략"));
});

test("성공한 실행은 stderr에 권한 문구가 있어도 성공으로 남는다", async () => {
  const script =
    "process.stderr.write('ERROR tools: Exit code 1 Output: 권한 요청을 거부했습니다. 승인이 필요합니다.');process.stdout.write('정상 답변')";
  const result = await runNode(script).promise;
  assert.equal(result.ok, true);
  assert.equal(result.text, "정상 답변");
  assert.equal(result.approvalRequired, undefined);
});

test("cancel과 timeout은 외부 컨테이너 정리 훅을 한 번만 호출한다", async () => {
  let cancelCalls = 0;
  const cancelled = runNode("setTimeout(()=>{}, 60000)", {
    onCancel: () => {
      cancelCalls += 1;
    },
  });
  cancelled.cancel();
  await cancelled.promise;
  cancelled.cancel();
  assert.equal(cancelCalls, 1);

  let timeoutCalls = 0;
  const timedOut = runNode("setTimeout(()=>{}, 60000)", {
    timeoutMs: 40,
    onCancel: () => {
      timeoutCalls += 1;
    },
  });
  await timedOut.promise;
  assert.equal(timeoutCalls, 1);
});

test("일반 permission denied 실패는 승인 요청이 아닌 실행 오류로 남는다", async () => {
  const script =
    "process.stderr.write('EACCES: permission denied, open /ws/file.txt');process.exit(1)";
  const result = await runNode(script).promise;
  assert.equal(result.ok, false);
  assert.equal(result.approvalRequired, undefined);
  assert.match(result.error, /permission denied/);
  assert.equal(result.diagnostics.exitCode, 1);
});

test("실패한 실행의 명시적 승인 요청 문구는 원문과 함께 승인 요청으로 승격된다", async () => {
  const script = "process.stderr.write('approval required: run_command');process.exit(1)";
  const result = await runNode(script, { provider: "codex", runId: "r-1" }).promise;
  assert.equal(result.ok, false);
  assert.equal(result.approvalRequired, true);
  assert.match(result.approval.detail, /종료 코드 1/);
  assert.match(result.approval.detail, /approval required/);
  assert.equal(result.diagnostics.provider, "codex");
  assert.equal(result.diagnostics.runId, "r-1");
});

test("샌드박스 차단 실패는 샌드박스 안내와 함께 승인 요청이 된다", async () => {
  const script =
    "process.stderr.write('exec error: windows sandbox: CreateProcessWithLogonW failed: 2');process.exit(1)";
  const result = await runNode(script).promise;
  assert.equal(result.ok, false);
  assert.equal(result.approvalRequired, true);
  assert.match(result.approval.summary, /샌드박스/);
});

test("실패 진단은 민감정보를 제거하고 provider와 종료 코드를 보존한다", async () => {
  const script =
    "process.stderr.write('OPENAI_API_KEY=sk-live-1234 인증 실패');process.exit(3)";
  const result = await runNode(script, { provider: "claude", runId: "r-9" }).promise;
  assert.equal(result.ok, false);
  assert.equal(result.diagnostics.provider, "claude");
  assert.equal(result.diagnostics.runId, "r-9");
  assert.equal(result.diagnostics.exitCode, 3);
  assert.match(result.diagnostics.stderrTail, /\[REDACTED\]/);
  assert.doesNotMatch(result.diagnostics.stderrTail, /sk-live-1234/);
  assert.doesNotMatch(result.error, /sk-live-1234/);
});

test("AGY headless auto-denial requests approval even when the CLI exits zero", async () => {
  const error = 'jetski: no output produced — a tool required the "command" permission that headless mode cannot prompt for, so it was auto-denied.';
  const result = await runNode(`process.stderr.write(${JSON.stringify(error)})`, { provider: "agy", parseLine: () => null }).promise;
  assert.equal(result.ok, false);
  assert.equal(result.approvalRequired, true);
  assert.match(result.approval.summary, /명령 실행 승인/);
  assert.equal(result.diagnostics.exitCode, 0);
});

test("Claude's live tool decisions do not turn a completed answer into a retry", async () => {
  const { createClaudeInputSession } = require("../src/chat/claude-input-session");
  const { createLineParser } = require("../src/chat/chat-events");
  const script = `
    const send = row => console.log(JSON.stringify(row));
    const ask = id => send({ type: "control_request", request_id: id,
      request: { subtype: "can_use_tool", tool_name: "Write", input: { file_path: id + ".txt" } } });
    require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
      const row = JSON.parse(line);
      if (row.type === "user") return ask("first");
      const { request_id, response } = row.response;
      if (request_id === "first" && response.behavior === "allow") return ask("second");
      if (request_id !== "second" || response.behavior !== "deny") process.exit(2);
      send({ type: "result", subtype: "success", result: "finished" });
    });
  `;
  const approvals = [];
  const result = await runNode(script, {
    provider: "claude", promptTransport: "protocol", parseLine: createLineParser("claude"),
    createInputSession: io => createClaudeInputSession(io, { permissionMode: "workspace-write" }),
    onCommandApproval(approval) { approvals.push(approval); return approval.detail.includes("first.txt"); },
  }).promise;
  assert.deepEqual(approvals.map(approval => approval.retryScope), ["tool", "tool"]);
  assert.equal(result.approvalRequired, undefined);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.text, "finished");
});

test("an AGY live denial sends reject_once and never offers a retry for the entire turn", async () => {
  const { createAgyInputSession } = require("../src/chat/agy-input-session");
  const script = `
    const send = row => console.log(JSON.stringify({ jsonrpc: "2.0", ...row }));
    let promptId;
    require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
      const row = JSON.parse(line);
      if (row.id === "ask") {
        if (row.result?.outcome?.optionId !== "reject-once") process.exit(2);
        console.error("tool requires approval");
        process.exitCode = 1;
        send({ id: promptId, result: { stopReason: "end_turn" } });
      } else if (row.method === "session/prompt") {
        promptId = row.id;
        send({ id: "ask", method: "session/request_permission", params: {
          sessionId: "room", toolCall: { toolCallId: "shell", title: "echo demo" }, options: [
            { optionId: "once", kind: "allow_once", name: "Allow once" },
            { optionId: "reject-once", kind: "reject_once", name: "Reject" },
          ],
        } });
      } else {
        send({ id: row.id, result: row.method === "session/new" ? { sessionId: "room" } : {} });
      }
    });`;
  const approvals = [];
  const result = await runNode(script, {
    provider: "agy",
    promptTransport: "protocol",
    createInputSession: io => createAgyInputSession(io, { cwd: os.tmpdir(), permissionMode: "workspace-write" }),
    onCommandApproval(approval) { approvals.push(approval); return false; },
  }).promise;
  assert.equal(approvals.length, 1);
  assert.match(approvals[0].detail, /echo demo/);
  assert.equal(result.exitCode, 1);
  assert.equal(result.approvalRequired, undefined);
});

test("Codex sandbox setup errors do not offer an unsandboxed retry", async () => {
  for (const error of [
    "windows sandbox failed: helper_sandbox_lock_failed: SetNamedSecurityInfoW sandbox dir failed: 5",
    "windows sandbox failed: helper_unknown_error: setup refresh had errors",
  ]) {
    const result = await runNode(`process.stderr.write(${JSON.stringify(error)});process.exit(1)`, { provider: "codex" }).promise;
    assert.equal(result.ok, false);
    assert.equal(result.approvalRequired, undefined);
    assert.equal(result.error, error);
  }
});

test("file prompt transport does not expose prompt in argv and cleans prompt file", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-prompt-"));
  const script = "const fs=require('fs');const i=process.argv.indexOf('--prompt-file');const p=process.argv[i+1];let stdin='';process.stdin.on('data',d=>stdin+=d);process.stdin.on('end',()=>process.stdout.write(JSON.stringify({text:fs.readFileSync(p,'utf8'),stdin,argv:process.argv.slice(1)})));";
  const run = runNode(script, {
    argv: ["-e", script, "--"],
    prompt: "hidden prompt",
    promptTransport: "file",
    promptFileDirectory: dir,
  });
  const result = await run.promise;
  assert.equal(result.ok, true);
  const observed = JSON.parse(result.text);
  assert.equal(observed.text, "hidden prompt");
  assert.equal(observed.stdin, "");
  assert.ok(!observed.argv.includes("hidden prompt"));
  assert.deepEqual(fs.readdirSync(dir), []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("file prompt transport cleans its temp file after process failure", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-prompt-fail-"));
  const marker = path.join(dir, "seen-path.txt");
  const script = `const fs=require('fs');const i=process.argv.indexOf('--prompt-file');fs.writeFileSync(${JSON.stringify(marker)},process.argv[i+1]);process.stderr.write('failed');process.exit(3)`;
  const result = await runNode(script, {
    argv: ["-e", script, "--"],
    prompt: "private",
    promptTransport: "file",
    promptFileDirectory: dir,
  }).promise;
  assert.equal(result.ok, false);
  const promptPath = fs.readFileSync(marker, "utf8");
  assert.equal(fs.existsSync(promptPath), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("file prompt transport cleans its temp file after cancellation", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-prompt-cancel-"));
  const marker = path.join(dir, "seen-path.txt");
  const script = `const fs=require('fs');const i=process.argv.indexOf('--prompt-file');fs.writeFileSync(${JSON.stringify(marker)},process.argv[i+1]);setInterval(()=>{},1000)`;
  const run = runNode(script, {
    argv: ["-e", script, "--"],
    prompt: "private",
    promptTransport: "file",
    promptFileDirectory: dir,
  });
  for (let attempt = 0; attempt < 100 && !fs.existsSync(marker); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(fs.existsSync(marker), true);
  run.cancel();
  const result = await run.promise;
  assert.equal(result.cancelled, true);
  const promptPath = fs.readFileSync(marker, "utf8");
  assert.equal(fs.existsSync(promptPath), false);
  fs.rmSync(dir, { recursive: true, force: true });
});
