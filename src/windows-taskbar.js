const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");
const { t: uiText } = require("./ui-i18n");
const { remainingQuotaPercent } = require("./usage-monitor");

function taskbarTooltip(rows) {
  const lines = rows.map((row) => {
    const remaining = row.remainingPercent === null ? uiText("조회 불가") : uiText`${row.remainingPercent}% 남음`;
    return `${row.label}: ${remaining}${row.stale ? uiText(" (이전 조회값)") : ""}`;
  });
  return [uiText("CodePet · 남은 한도 · 클릭하여 전체 보기"), ...lines].join("\n");
}

function taskbarRows(snapshot, { taskbarHideUnavailable = false } = {}) {
  const rows = [];
  for (const row of snapshot?.providers || []) {
    if (!row.connected) continue;
    const remainingPercent = remainingQuotaPercent(row.gauges || []);
    if (taskbarHideUnavailable && remainingPercent === null) continue;
    rows.push({ label: String(row.label).slice(0, 12), remainingPercent, stale: Boolean(row.stale) });
    if (rows.length === 4) break;
  }
  return rows;
}

function createTaskbar({ onClick, onStatus = () => {}, onDiagnostic = () => {}, icon, platform = process.platform,
  visible = true, preferences = {}, spawnProcess = spawn }) {
  let child, retryTimer, stopped = false, closing = false, failures = 0, bounds = null;
  let state = { visible, offset: 0, hideIcon: preferences.taskbarHideIcon === true, rows: [], tooltip: taskbarTooltip([]), icon: icon?.toString("base64") };
  const send = () => { if (child?.stdin.writable) child.stdin.write(`${JSON.stringify(state)}\n`); };
  function stopHost() {
    clearTimeout(retryTimer);
    bounds = null;
    if (!child || closing) return;
    closing = true;
    const host = child;
    host.stdin.end();
    const timer = setTimeout(() => host.kill(), 2000);
    timer.unref?.();
    host.once("close", () => clearTimeout(timer));
  }
  function launch() {
    if (stopped || child || !state.visible || platform !== "win32") return;
    const script = "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; Add-Type -ReferencedAssemblies System.Windows.Forms,System.Drawing,System.Web.Extensions -TypeDefinition ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine()))); [CodePetTaskbar]::Run()";
    const executable = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    child = spawnProcess(executable, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Sta", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    child.stdin.on("error", () => {});
    child.on("error", () => onStatus({ type: "unavailable" }));
    // Never log the full command or user/account data; protocol contains summary percentages only.
    child.stderr.on("data", (data) => { onStatus({ type: "host-error" }); onDiagnostic(data.toString().slice(0, 3000)); });
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      try {
        const event = JSON.parse(line);
        if (!event.attached || closing || !state.visible) return;
        if (![event.x, event.y, event.width, event.height].every(Number.isFinite)) return;
        bounds = { x: event.x, y: event.y, width: event.width, height: event.height };
        if (event.type === "click") onClick(bounds);
        if (event.type === "attached") { failures = 0; onStatus(event); }
      } catch { }
    });
    child.once("close", () => {
      const intentional = closing;
      closing = false;
      lines.close(); child = null; bounds = null;
      if (stopped || !state.visible) return;
      if (intentional) launch();
      else if (++failures <= 3) retryTimer = setTimeout(launch, failures * 2000);
    });
    child.stdin.write(`${fs.readFileSync(path.join(__dirname, "windows-taskbar-host.cs")).toString("base64")}\n`);
    send();
  }
  launch();
  return {
    update(snapshot, options = preferences) {
      const rows = taskbarRows(snapshot, options);
      state = { ...state, rows, hideIcon: options.taskbarHideIcon === true, tooltip: taskbarTooltip(rows) };
      send();
    },
    setVisible(visible) {
      state = { ...state, visible };
      if (!visible) stopHost();
      else { launch(); send(); }
    },
    resetPosition() { state = { ...state, offset: 0 }; send(); },
    getBounds() { return bounds; },
    dispose() { stopped = true; stopHost(); },
  };
}
module.exports = { createTaskbar, taskbarRows };
