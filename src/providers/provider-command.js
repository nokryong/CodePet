const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { selectCommandPath } = require("../command-resolution");
const { claudeDesktopCandidates } = require("../claude-command");

function cliCandidates(providerId, platform, env, home) {
  const pathApi = platform === "win32" ? path.win32 : path;
  if (providerId === "claude") {
    if (platform === "win32") return [pathApi.join(home, ".local", "bin", "claude.exe")];
    return [
      pathApi.join(home, ".local", "bin", "claude"),
      "/opt/homebrew/bin/claude",
      "/usr/local/bin/claude",
    ];
  }
  if (providerId === "codex") {
    if (platform === "win32") return [];
    return [
      pathApi.join(home, ".local", "bin", "codex"),
      "/opt/homebrew/bin/codex",
      "/usr/local/bin/codex",
    ];
  }
  if (providerId === "agy") {
    if (platform === "win32") {
      return [
        pathApi.join(env.LOCALAPPDATA || "", "agy", "bin", "agy.exe"),
        pathApi.join(env.LOCALAPPDATA || "", "Antigravity", "agy.exe"),
      ].filter((candidate) => candidate && !candidate.startsWith(pathApi.sep));
    }
    return [
      pathApi.join(home, ".local", "bin", "agy"),
      "/opt/homebrew/bin/agy",
      "/usr/local/bin/agy",
    ];
  }
  return [];
}

// One priority order for login and chat. PATH lookup stays lazy and may be async in chat.
function resolveProviderCommand(id, lookup, { platform = process.platform, env = process.env,
  home = os.homedir(), fsApi = fs } = {}) {
  for (const file of cliCandidates(id, platform, env, home)) {
    try { if (fsApi.existsSync(file)) return file; } catch { /* skip inaccessible paths */ }
  }
  const choose = output => selectCommandPath(output, platform) || (id === "claude"
    ? claudeDesktopCandidates({ platform, env, home, fsApi })[0] || null : null);
  const result = lookup(id);
  return result?.then ? result.then(choose) : choose(result);
}

function lookupCommandSync(command) {
  const result = spawnSync(process.platform === "win32" ? "where.exe" : "which", [command], {
    encoding: "utf8", windowsHide: true, timeout: 5000,
  });
  return result.status === 0 ? result.stdout : "";
}

module.exports = { cliCandidates, resolveProviderCommand, lookupCommandSync };
