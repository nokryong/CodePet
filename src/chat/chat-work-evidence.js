const { safeText } = require("./chat-traces");

const CHECKS = {
  test: /\b(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test|node\s+--test|(?:cargo|go|dotnet)\s+test|pytest|vitest|jest)\b/i,
  lint: /\b(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?lint|eslint|ruff\s+check)\b/i,
  typecheck: /\b(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?typecheck|tsc)\b/i,
  build: /\b(?:npm|pnpm|yarn|bun|cargo|go|dotnet)\s+(?:run\s+)?build\b/i,
};

function toolName(event, call) {
  return event.tool || call?.tool || "";
}

function toolFailed(event) {
  return Boolean(event.error) || /error|fail|denied|reject/i.test(event.state || "") ||
    (event.exitCode != null && Number(event.exitCode) !== 0);
}

function readable(value, limit) {
  if (value == null) return "";
  return safeText(typeof value === "string" ? value : JSON.stringify(value)).slice(0, limit);
}

function failurePreview(event, call) {
  return {
    tool: readable(toolName(event, call), 80),
    input: readable(event.command ?? call?.command ?? event.input ?? call?.input, 320),
    error: readable(typeof event.error === "string" ? event.error : event.error?.message || event.stderr || event.output, 900),
    ...(event.exitCode == null ? {} : { exitCode: event.exitCode }),
  };
}

function createWorkEvidence() {
  const calls = new Map();
  const files = new Set();
  const checks = new Map();

  function addFile(value) {
    if (typeof value === "string" && value.length && value.length <= 500 && files.size < 30) files.add(safeText(value));
  }

  function observe(event) {
    if (event.kind === "tool-call" && event.id != null) calls.set(event.id, event);
    if (event.kind === "file-change" && Array.isArray(event.changes) && !/fail|declin/i.test(event.status || "")) {
      for (const change of event.changes) addFile(change?.path);
    }
    if (event.kind !== "tool-result" || /^(?:active|running|in_?progress|pending)$/i.test(event.state || "")) return;
    const call = calls.get(event.id);
    calls.delete(event.id);
    const failed = toolFailed(event);
    const tool = toolName(event, call);
    const input = event.input ?? call?.input;
    if (!failed && /^(?:edit|write|multiedit|notebookedit)$/i.test(tool)) addFile(input?.file_path);
    const command = event.command ?? call?.command ?? input?.command;
    const words = Array.isArray(command) ? command.join(" ") : command;
    if (typeof words !== "string") return;
    for (const [check, pattern] of Object.entries(CHECKS)) {
      if (pattern.test(words)) checks.set(check, failed ? "failed" : "passed");
    }
  }

  return {
    observe,
    get fileCount() { return files.size; },
    startProcess() { calls.clear(); },
    summary() { return { files: [...files], checks: Object.fromEntries(checks) }; },
  };
}

module.exports = { createWorkEvidence, failurePreview };
