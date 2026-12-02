// Codex Desktop marks its own packaged processes with these variables. They leak
// into CodePet when it is launched from a Codex Desktop shell, and every Codex CLI
// we start then assumes a package identity it does not have: the Windows sandbox
// refuses to start ("app runtime provisioning service is unavailable").
const CODEX_DESKTOP_ONLY = ["CODEX_WINDOWS_REGISTERED_CORE", "CODEX_WINDOWS_SANDBOX_PACKAGE_FAMILY"];

function dropCodexDesktopEnvironment(env = process.env) {
  for (const name of CODEX_DESKTOP_ONLY) delete env[name];
}

module.exports = { dropCodexDesktopEnvironment };
