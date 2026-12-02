const { t: uiText } = require("../ui-i18n");
const path = require("node:path");

const OUTPUT_INTERVAL = 16;
const OUTPUT_HIGH_WATER = 64 * 1024;

function validateTerminalSize(cols, rows) {
  if (!Number.isInteger(cols) || cols < 2 || cols > 1000
    || !Number.isInteger(rows) || rows < 1 || rows > 1000) {
    throw new Error(uiText("터미널 크기가 올바르지 않습니다."));
  }
}

function startWorkspaceTerminal(workspace, { cols, rows }, onEvent, loadPty = () => require("node-pty")) {
  validateTerminalSize(cols, rows);
  const windows = process.platform === "win32";
  const shell = windows && process.env.SystemRoot
    ? path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
    : windows ? "powershell.exe" : process.env.SHELL || "/bin/sh";
  let pty;
  try {
    pty = loadPty().spawn(shell, windows ? ["-NoLogo"] : [], {
      cwd: workspace,
      name: "xterm-256color",
      cols,
      rows,
      ...(windows && { useConpty: true, useConptyDll: true }),
    });
  } catch (error) {
    return { fallback: true, error };
  }

  let output = "";
  let timer;
  let nextSequence = 0;
  let inFlight = 0;
  let paused = false;
  let exit;
  let stopped = false;
  let windowsTransportDisposed = false;

  function disposeWindowsTransport() {
    if (!windows || windowsTransportDisposed) return;
    windowsTransportDisposed = true;
    // node-pty 1.1.0's bundled ConPTY waits for another output chunk to
    // dispose its worker when killed. An idle shell may never send one.
    pty._agent?.inSocket?.destroy();
    pty._agent?._conoutSocketWorker?.dispose();
  }

  function flush() {
    timer = null;
    if (stopped || inFlight) return;
    if (output) {
      const text = output;
      output = "";
      inFlight = ++nextSequence;
      onEvent({ text, sequence: inFlight });
      return;
    }
    if (exit) onEvent({ done: true, code: exit.exitCode });
  }

  const dataListener = pty.onData((text) => {
    output += text;
    if (!paused && output.length >= OUTPUT_HIGH_WATER) {
      paused = true;
      pty.pause();
    }
    if (!inFlight) timer ||= setTimeout(flush, OUTPUT_INTERVAL);
  });
  const exitListener = pty.onExit((event) => {
    exit = event;
    disposeWindowsTransport();
    clearTimeout(timer);
    flush();
  });

  return {
    write(text) {
      if (typeof text !== "string" || text.length > 32 * 1024) throw new Error(uiText("터미널 입력이 너무 깁니다."));
      if (!stopped && !exit && text) pty.write(text);
    },
    resize(cols, rows) {
      validateTerminalSize(cols, rows);
      if (!stopped && !exit && (cols !== pty.cols || rows !== pty.rows)) pty.resize(cols, rows);
    },
    acknowledge(sequence) {
      if (stopped || !inFlight || inFlight !== sequence) return;
      inFlight = 0;
      if (paused && !exit && output.length < OUTPUT_HIGH_WATER) {
        paused = false;
        pty.resume();
      }
      if (exit || paused) flush();
      else if (output) timer ||= setTimeout(flush, OUTPUT_INTERVAL);
    },
    stop() {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      output = "";
      dataListener.dispose();
      exitListener.dispose();
      try {
        if (!exit) {
          // On early close, destroy() would defer the kill until the first output.
          if (windows && pty._isReady === false && typeof pty._agent?.kill === "function") pty._agent.kill();
          else pty.destroy();
          if (!windows) {
            // Closing the PTY hangs up its foreground job. Terminate the shell group as well.
            try { process.kill(-pty.pid, "SIGHUP"); }
            catch (error) { if (error.code !== "ESRCH") throw error; }
          }
        }
      } finally { disposeWindowsTransport(); }
    },
  };
}

module.exports = { startWorkspaceTerminal };
