// Keep the stored choice separate from the mode resolved for a single run.
// A pre-selector thread has no inheritance marker. Retain its old on/off choice.
const MODES = Object.freeze(["manual", "auto", "full"]);
const FULL_ACCESS_OPTIONS = Object.freeze({
  claude: "bypassPermissions",
  codex: "danger-full-access",
  agy: "--dangerously-skip-permissions",
});

function approvalChoice(config) {
  if (config?.toolApproval === "default" || MODES.includes(config?.toolApproval)) return config.toolApproval;
  return config?.autoApprove === true ? "auto" : "manual";
}

function resolveApproval(config, defaultMode) {
  const choice = approvalChoice(config);
  return choice === "default" ? (MODES.includes(defaultMode) ? defaultMode : "manual") : choice;
}

function roomApproval(meta, defaultMode) {
  const modes = Object.values(meta?.agents || {}).filter(config => config?.providerId !== "local")
    .map(config => resolveApproval(config, defaultMode));
  return modes.includes("full") ? "full" : modes.includes("auto") ? "auto" : "manual";
}

function runApproval(meta, agent, defaultMode) {
  const config = meta?.agents?.[agent.id];
  if (!config || meta.permissionMode !== "workspace-write" || (agent.providerId || agent.id) === "local") return "manual";
  // A queued turn or retry must not gain a wider policy. Recheck revocation
  // against current settings as well as the participant captured at dispatch.
  const configured = resolveApproval(config, defaultMode);
  return configured === agent.toolApproval ? configured : "manual";
}

module.exports = { MODES, FULL_ACCESS_OPTIONS, approvalChoice, resolveApproval, roomApproval, runApproval };
