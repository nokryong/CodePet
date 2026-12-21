const { spawn, spawnSync, execFile } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { normalizeClaudeAccountMetadata } = require("../claude-account-metadata");
const { commandNeedsShell, selectCommandPath } = require("../command-resolution");
const { claudeDesktopCandidates } = require("../claude-command");
const { cliCandidates } = require("../providers/provider-capabilities");
const { buildWindowsCodexLaunchScript } = require("../codex-desktop-launch");
const { linuxTerminalInvocation, writeUnixLoginScript } = require("../unix-login");

function createProviderLogin({
  app, shell, uiText, codexAccountSwitcher, showCodexAccountBubble,
}) {
  // Codex 계정 전환 뒤 Codex Desktop App을 다시 띄우는 설정입니다.
  // codex-auth/codex-profile류 스위처들은 auth를 바꾼 뒤 실행 중인 클라이언트를 재시작해야
  // 새 auth가 확실히 적용되는 구조를 씁니다. CodePet도 같은 흐름을 따릅니다.
  // enabledAfterAccountSwitch를 false로 바꾸면 active 프로필만 저장하고 재시작은 하지 않습니다.
  const CODEX_DESKTOP_RESTART_CONFIG = Object.freeze({
    enabledAfterAccountSwitch: true,
    windowsProcessPathMarker: "\\WindowsApps\\OpenAI.Codex_",
    launchDelayMs: 900,
    timeoutMs: 20000,
  });

  let codexLoginLaunchInProgress = false;

  // PowerShell 명령 문자열에 파일 경로를 안전하게 넣기 위한 작은 helper입니다.
  // 경로 안에 작은따옴표가 있어도 PowerShell single-quoted string 규칙에 맞게 이스케이프합니다.
  function quotePowerShellString(value) {
    return `'${String(value).replace(/'/g, "''")}'`;
  }

  // cmd.exe /c start 안에 들어갈 경로를 큰따옴표로 감쌉니다.
  // Windows 파일 경로에는 보통 큰따옴표가 없지만, 혹시 모를 값을 이스케이프해 둡니다.
  function quoteCmdArgument(value) {
    return `"${String(value).replace(/"/g, '\\"')}"`;
  }

  // userData에 남기는 간단한 디버그 로그입니다.
  // 로그인 터미널처럼 사용자가 "아무 일도 안 일어났다"고 느끼는 작업은 실제 launcher 오류를 남겨야 추적이 됩니다.
  function appendDebugLog(message) {
    try {
      const line = `[${new Date().toISOString()}] ${message}\n`;
      fs.appendFileSync(path.join(app.getPath("userData"), "codepet.log"), line, "utf8");
    } catch {
      // 로그 쓰기 실패 때문에 앱 기능 자체를 막지는 않습니다.
    }
  }

  // macOS에서 더블클릭(shell.openPath)하면 Terminal이 실행하는 .command 셸 스크립트를 만듭니다.
  function writeMacLoginScript(fileName, lines) {
    return writeUnixLoginScript(app.getPath("userData"), fileName, lines);
  }

  function quoteShellArgument(value) {
    return `'${String(value).replace(/'/g, "'\\''")}'`;
  }

  async function openLoginScript(scriptPath) {
    if (process.platform !== "linux") return shell.openPath(scriptPath);

    const terminal = [
      "x-terminal-emulator",
      "gnome-terminal",
      "konsole",
      "xfce4-terminal",
      "xterm",
    ].map((name) => resolveCommand(name)).find(Boolean);
    if (!terminal) return "Linux terminal emulator was not found.";

    const invocation = linuxTerminalInvocation(terminal, scriptPath);
    return new Promise((resolve) => {
      const child = spawn(invocation.command, invocation.args, {
        detached: true,
        stdio: "ignore",
      });
      child.once("spawn", () => {
        child.unref();
        resolve("");
      });
      child.once("error", (error) => resolve(error.message || String(error)));
    });
  }

  // Codex 공식 로그인 흐름을 실행할 스크립트를 만듭니다. (Windows: .cmd / macOS: .command)
  // CodePet은 토큰을 직접 받지 않고, pending profile CODEX_HOME 안에서 `codex login`만 실행하게 합니다.
  function writeCodexLoginScript(profile) {
    if (["darwin", "linux"].includes(process.platform)) {
      const codexCommand = resolveCommand("codex", codexCommandCandidates());
      const fileName = process.platform === "darwin"
        ? "codepet-codex-login.command"
        : "codepet-codex-login.sh";
      const scriptPath = writeMacLoginScript(fileName, [
        `echo "CodePet Codex Login - ${profile.id}"`,
        `export CODEX_HOME=${quoteShellArgument(profile.homePath)}`,
        `${codexCommand ? quoteShellArgument(codexCommand) : "codex"} login`,
      ]);
      appendDebugLog(
        `login script written: ${scriptPath}; profile=${profile.key}; home=${profile.homePath}; codex=${codexCommand || "PATH"}`
      );
      return scriptPath;
    }

    const scriptPath = path.join(app.getPath("userData"), "codepet-codex-login.cmd");
    const codexCommand = codexAccountSwitcher.resolveCodexCommandForBatch();
    const codexLoginLine = codexCommand
      ? `call ${quoteCmdArgument(codexCommand)} login`
      : "call codex login";

    fs.writeFileSync(
      scriptPath,
      [
        "@echo off",
        `title CodePet Codex Login - ${profile.id}`,
        "echo CodePet Codex Login",
        "echo.",
        `echo Profile: ${profile.id}`,
        `echo CODEX_HOME: ${profile.homePath}`,
        "set \"CODEX_HOME=" + profile.homePath + "\"",
        "echo.",
        codexCommand
          ? `echo Using Codex command: ${codexCommand}`
          : "echo Codex command was not resolved by CodePet. Trying PATH lookup...",
        "echo.",
        codexCommand ? "" : "where codex >nul 2>nul",
        codexCommand ? "" : "if errorlevel 1 (",
        codexCommand ? "" : "  echo codex command was not found in PATH.",
        codexCommand ? "" : "  echo Install Codex CLI or open a terminal where codex works.",
        codexCommand ? "" : "  echo.",
        codexCommand ? "" : "  pause",
        codexCommand ? "" : "  exit /b 1",
        codexCommand ? "" : ")",
        codexLoginLine,
        "set CODEPET_LOGIN_EXIT=%ERRORLEVEL%",
        "echo.",
        "if not \"%CODEPET_LOGIN_EXIT%\"==\"0\" (",
        "  echo Codex login exited with code %CODEPET_LOGIN_EXIT%.",
        ") else (",
        "  echo Codex login command finished.",
        ")",
        "echo Return to CodePet and open the account switch menu.",
        "echo.",
        "pause",
        "",
      ].filter((line) => line !== "").join("\r\n"),
      "utf8"
    );

    appendDebugLog(
      `login script written: ${scriptPath}; profile=${profile.key}; home=${profile.homePath}; codex=${codexCommand || "PATH"}`
    );
    return scriptPath;
  }

  // Codex 로그인은 브라우저/OAuth/터미널 상호작용이 필요하므로 CodePet 내부에서 직접 처리하지 않습니다.
  // 대신 pending profile CODEX_HOME을 만든 뒤 별도 터미널에서 `codex login`을 한 번만 실행합니다.
  async function openCodexLoginTerminal() {
    if (codexLoginLaunchInProgress) {
      showCodexAccountBubble(uiText("이미 Codex 로그인 터미널을 여는 중입니다."));
      return false;
    }

    codexLoginLaunchInProgress = true;

    try {
      codexAccountSwitcher.ensureCurrentAccountProfile();
      if (!["win32", "darwin", "linux"].includes(process.platform)) {
        throw new Error(uiText`CodePet 로그인 실행기는 ${process.platform}을 지원하지 않습니다.`);
      }

      const profile = codexAccountSwitcher.createLoginProfile();
      const scriptPath = writeCodexLoginScript(profile);

      showCodexAccountBubble(
        uiText("새 Codex 로그인 터미널을 여는 중입니다.")
      );

      // 여러 launcher를 순차 시도하면 실패 판정이 애매해서 터미널이 여러 개 뜹니다.
      // ShellExecute 한 경로만 사용하고, 실패하면 사용자가 직접 실행할 스크립트 경로를 보여줍니다.
      const error = await openLoginScript(scriptPath);
      appendDebugLog(`login terminal ShellExecute: ${error || "ok"}`);

      if (error) {
        showCodexAccountBubble(
          uiText`Codex 로그인 터미널을 열지 못했어요.\n직접 이 파일을 실행해 주세요:\n${scriptPath}\n\n${error}`
        );
        return false;
      }

      showCodexAccountBubble(
        uiText("Codex 로그인 터미널을 열었어요.\n로그인이 끝나면 '전환' 목록에 실제 계정명으로 나타납니다.")
      );
      return true;
    } catch (error) {
      showCodexAccountBubble(
        uiText`Codex 로그인 터미널을 열지 못했어요.\n${error.message || String(error)}`
      );
      return false;
    } finally {
      setTimeout(() => {
        codexLoginLaunchInProgress = false;
      }, 3000);
    }
  }

  // PowerShell helper를 숨김 창으로 실행합니다.
  // Codex Desktop 재시작처럼 Windows 프로세스 목록을 다뤄야 하는 작업만 이 helper를 사용합니다.
  function runHiddenPowerShell(command, timeoutMs = 15000) {
    return new Promise((resolve) => {
      const child = spawn(
        "powershell.exe",
        ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", command],
        {
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
        }
      );

      let stdout = "";
      let stderr = "";
      let settled = false;

      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };

      const timer = setTimeout(() => {
        child.kill();
        finish({
          ok: false,
          code: null,
          stdout,
          stderr: `${stderr}\nTimed out after ${timeoutMs}ms`.trim(),
        });
      }, timeoutMs);

      child.stdout.on("data", (chunk) => {
        stdout += chunk.toString();
      });

      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString();
      });

      child.once("error", (error) => {
        finish({
          ok: false,
          code: null,
          stdout,
          stderr: error.message || String(error),
        });
      });

      child.once("close", (code) => {
        finish({
          ok: code === 0,
          code,
          stdout: stdout.trim(),
          stderr: stderr.trim(),
        });
      });
    });
  }

  function resolveCommand(command, candidates = []) {
    for (const candidate of candidates) {
      if (candidate && fs.existsSync(candidate)) return candidate;
    }
    try {
      const lookup = process.platform === "win32" ? "where.exe" : "which";
      const result = spawnSync(lookup, [command], {
        encoding: "utf8",
        windowsHide: true,
        timeout: 5000,
      });
      if (result.status !== 0) return null;
      return selectCommandPath(result.stdout, process.platform);
    } catch {
      return null;
    }
  }

  // GUI로 실행된 macOS 앱은 셸 PATH를 물려받지 않으므로 자주 쓰이는 설치 경로를 후보로 함께 넘깁니다.
  function claudeCommandCandidates() {
    if (process.platform === "win32") {
      return [path.join(os.homedir(), ".local", "bin", "claude.exe")];
    }
    return [
      path.join(os.homedir(), ".local", "bin", "claude"),
      "/opt/homebrew/bin/claude",
      "/usr/local/bin/claude",
    ];
  }

  function resolveClaudeCommand() {
    return resolveCommand("claude", claudeCommandCandidates()) || claudeDesktopCandidates()[0] || null;
  }

  function codexCommandCandidates() {
    if (process.platform === "win32") return [];
    return [
      path.join(os.homedir(), ".local", "bin", "codex"),
      "/opt/homebrew/bin/codex",
      "/usr/local/bin/codex",
    ];
  }

  function resolveAgyCommand() {
    return resolveCommand("agy", cliCandidates("agy", process.platform, process.env, os.homedir()));
  }

  function resolveAntigravityExecutable() {
    if (process.platform === "darwin") {
      const appPath = "/Applications/Antigravity.app";
      return fs.existsSync(appPath) ? appPath : null;
    }
    if (process.platform === "linux") {
      return resolveCommand("antigravity", [
        path.join(os.homedir(), ".local", "bin", "antigravity"),
        "/usr/local/bin/antigravity",
        "/usr/bin/antigravity",
        "/opt/Antigravity/antigravity",
      ]);
    }
    return resolveCommand("Antigravity.exe", [
      path.join(process.env.LOCALAPPDATA || "", "Programs", "antigravity", "Antigravity.exe"),
      path.join(process.env.ProgramFiles || "", "Antigravity", "Antigravity.exe"),
    ]);
  }

  // osascript로 앱 종료를 요청합니다. 앱이 떠 있지 않아도 실패로 보지 않습니다.
  function quitMacApp(appName, timeoutMs = 15000) {
    return new Promise((resolve) => {
      execFile(
        "osascript",
        ["-e", `if application "${appName}" is running then quit app "${appName}"`],
        { timeout: timeoutMs },
        (error, stdout, stderr) => {
          resolve({ ok: !error, stdout: String(stdout || "").trim(), stderr: String(stderr || "").trim() });
        }
      );
    });
  }

  async function restartAntigravityApp() {
    if (process.platform === "darwin") {
      const executable = resolveAntigravityExecutable();
      if (!executable) throw new Error(uiText("AGY 실행 파일을 찾지 못했습니다."));
      await quitMacApp("Antigravity");
      await new Promise((resolve) => setTimeout(resolve, 700));
      const child = spawn("open", ["-a", executable], { detached: true, stdio: "ignore" });
      child.unref();
      return true;
    }

    if (process.platform === "linux") {
      const executable = resolveAntigravityExecutable();
      if (!executable) throw new Error(uiText("AGY 실행 파일을 찾지 못했습니다."));
      spawnSync("pkill", ["-x", path.basename(executable)], {
        stdio: "ignore",
        timeout: 5000,
      });
      await new Promise((resolve) => setTimeout(resolve, 700));
      const child = spawn(executable, [], { detached: true, stdio: "ignore" });
      child.unref();
      return true;
    }

    const executable = resolveAntigravityExecutable();
    if (!executable) throw new Error(uiText("AGY 실행 파일을 찾지 못했습니다."));
    const executablePath = quotePowerShellString(path.resolve(executable));
    const directoryPath = quotePowerShellString(`${path.dirname(path.resolve(executable))}${path.sep}`);
    const command = `
$ErrorActionPreference = 'Stop'
$executable = ${executablePath}
$directory = ${directoryPath}
$processes = @(Get-CimInstance Win32_Process | Where-Object {
  ($_.ExecutablePath -and ($_.ExecutablePath -eq $executable -or $_.ExecutablePath.StartsWith($directory)))
})
foreach ($process in $processes) {
  try { Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue } catch {}
}
Start-Sleep -Milliseconds 700
Write-Output "Stopped $($processes.Count) AGY process(es)."
`.trim();
    const result = await runHiddenPowerShell(command, 15000);
    if (!result.ok) {
      throw new Error(result.stderr || result.stdout || uiText("AGY를 종료하지 못했습니다."));
    }
    const child = spawn(executable, [], { detached: true, stdio: "ignore", windowsHide: true });
    child.unref();
    return true;
  }

  function writeClaudeLoginScript() {
    const claudeCommand = resolveClaudeCommand();
    if (!claudeCommand) throw new Error(uiText("Claude 명령을 찾지 못했습니다."));

    if (["darwin", "linux"].includes(process.platform)) {
      const fileName = process.platform === "darwin"
        ? "codepet-claude-login.command"
        : "codepet-claude-login.sh";
      return writeMacLoginScript(fileName, [
        'echo "CodePet Claude Login"',
        `${quoteShellArgument(claudeCommand)} auth login`,
      ]);
    }

    const scriptPath = path.join(app.getPath("userData"), "codepet-claude-login.cmd");
    fs.writeFileSync(
      scriptPath,
      [
        "@echo off",
        "title CodePet Claude Login",
        `call ${quoteCmdArgument(claudeCommand)} auth login`,
        "echo.",
        "pause",
        "",
      ].join("\r\n"),
      "utf8"
    );
    return scriptPath;
  }

  function getClaudeAuthStatus() {
    return new Promise((resolve, reject) => {
      const command = resolveClaudeCommand();
      if (!command) {
        reject(new Error(uiText("Claude 명령을 찾지 못했습니다.")));
        return;
      }
      execFile(
        command,
        ["auth", "status", "--json"],
        {
          encoding: "utf8",
          windowsHide: true,
          timeout: 8000,
          maxBuffer: 1024 * 1024,
          shell: commandNeedsShell(command, process.platform),
        },
        (error, stdout) => {
          if (error) {
            reject(new Error(uiText("Claude 로그인 상태를 확인하지 못했습니다.")));
            return;
          }
          try {
            resolve(normalizeClaudeAccountMetadata(JSON.parse(stdout)));
          } catch {
            reject(new Error(uiText("Claude 로그인 상태 형식이 올바르지 않습니다.")));
          }
        }
      );
    });
  }

  // Windows의 Codex Desktop App만 선별적으로 종료합니다.
  // 일반 터미널 Codex CLI 세션까지 죽이지 않기 위해 WindowsApps 패키지 경로를 가진 프로세스만 대상으로 삼습니다.
  async function stopCodexDesktopApp() {
    if (!CODEX_DESKTOP_RESTART_CONFIG.enabledAfterAccountSwitch) {
      return { ok: true, skipped: true, stdout: "Restart disabled by config." };
    }

    if (process.platform === "darwin") {
      const result = await quitMacApp("Codex", CODEX_DESKTOP_RESTART_CONFIG.timeoutMs);
      // osascript 실패(자동화 권한 거부/타임아웃)를 성공으로 보고하면, 실제로는 멈추지 않은 앱을
      // 멈춘 것으로 오인해 사용자에게 "전환됨"이라고 잘못 알립니다. 실제 결과를 그대로 전달합니다.
      if (!result.ok) {
        throw new Error(result.stderr || uiText("Codex Desktop 종료에 실패했습니다. (자동화 권한을 확인하세요)"));
      }
      return { ok: true, skipped: false, stdout: result.stderr || "Codex Desktop quit requested." };
    }

    if (process.platform !== "win32") {
      return { ok: true, skipped: true, stdout: "Codex Desktop restart is not available on Linux." };
    }

    const marker = quotePowerShellString(CODEX_DESKTOP_RESTART_CONFIG.windowsProcessPathMarker);
    const launchDelayMs = CODEX_DESKTOP_RESTART_CONFIG.launchDelayMs;
    const command = `
$ErrorActionPreference = 'Stop'
$marker = ${marker}
$processes = @(Get-CimInstance Win32_Process | Where-Object {
  ($_.ExecutablePath -and $_.ExecutablePath.Contains($marker)) -or
  ($_.CommandLine -and $_.CommandLine.Contains($marker))
})
$ids = @($processes | Select-Object -ExpandProperty ProcessId -Unique)
foreach ($id in $ids) {
  try {
    Stop-Process -Id $id -Force -ErrorAction SilentlyContinue
  } catch {}
}
Start-Sleep -Milliseconds ${launchDelayMs}
Write-Output "Stopped $($ids.Count) Codex Desktop process(es)."
`.trim();

    const result = await runHiddenPowerShell(command, CODEX_DESKTOP_RESTART_CONFIG.timeoutMs);
    if (!result.ok) {
      throw new Error(result.stderr || result.stdout || "Codex Desktop stop failed.");
    }

    return result;
  }

  // 현재 ~/.codex/auth.json 기준으로 Codex Desktop App을 실행합니다.
  function launchCodexDesktopApp() {
    if (process.platform === "darwin") {
      const codexCommand = resolveCommand("codex", codexCommandCandidates());
      const child = codexCommand
        ? spawn(codexCommand, ["app"], { detached: true, stdio: "ignore" })
        : spawn("open", ["-a", "Codex"], { detached: true, stdio: "ignore" });
      child.unref();
      return Promise.resolve({ ok: true, skipped: false, stdout: "Launched Codex Desktop." });
    }

    if (process.platform !== "win32") {
      return Promise.resolve({
        ok: true,
        skipped: true,
        stdout: "Codex Desktop restart is not available on Linux.",
      });
    }

    return runHiddenPowerShell(
      buildWindowsCodexLaunchScript(),
      CODEX_DESKTOP_RESTART_CONFIG.timeoutMs
    ).then((result) => {
      if (!result.ok) {
        throw new Error(result.stderr || result.stdout || "Codex Desktop launch failed.");
      }
      return result;
    });
  }

  async function restartCodexDesktopApp() {
    const stopResult = await stopCodexDesktopApp();
    const launchResult = await launchCodexDesktopApp();
    return {
      ok: true,
      skipped: stopResult.skipped && launchResult.skipped,
      stdout: `${stopResult.stdout}\n${launchResult.stdout}`.trim(),
    };
  }

  async function restartCurrentCodexDesktopApp() {
    try {
      showCodexAccountBubble(uiText("Codex Desktop App을 다시 실행하는 중입니다."));
      await restartCodexDesktopApp();
      showCodexAccountBubble(uiText("Codex Desktop App 재실행을 요청했습니다."));
    } catch (error) {
      showCodexAccountBubble(
        uiText`Codex Desktop App 재실행에 실패했습니다.\n${error.message || String(error)}`
      );
    }
  }

  return {
    appendDebugLog, openLoginScript, openCodexLoginTerminal, resolveAgyCommand, restartAntigravityApp,
    writeClaudeLoginScript, getClaudeAuthStatus, stopCodexDesktopApp, launchCodexDesktopApp,
  };
}

module.exports = { createProviderLogin };
