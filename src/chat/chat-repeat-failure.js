const { failurePreview } = require("./chat-work-evidence");

const THRESHOLD = 3;

function stableJson(value) {
  if (value === undefined) return "";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
}

function textOf(value) {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "object" && typeof value.message === "string") return value.message;
  try { return JSON.stringify(value); } catch { return String(value); }
}

// Timings and timestamps change between otherwise identical failures.
function normalizeError(text) {
  return textOf(text)
    .replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?/g, "<time>")
    .replace(/\b\d+(?:\.\d+)?\s?(?:ms|s)\b/g, "<duration>")
    .replace(/\s+/g, " ")
    .trim();
}

// "failed" | "succeeded" | null (not a finished result).
function outcome(event) {
  if (event.exitCode !== undefined && event.exitCode !== null) return Number(event.exitCode) === 0 ? "succeeded" : "failed";
  if (event.error) return "failed";
  if (typeof event.state === "string") {
    if (/ERROR|FAIL|CANCEL|DENIED|REJECT/i.test(event.state)) return "failed";
    if (/DONE|COMPLETE|SUCCESS|FINISH/i.test(event.state)) return "succeeded";
    return null;
  }
  return "succeeded";
}

function failureKey(event, call) {
  const tool = event.tool || call?.tool;
  const command = event.command ?? call?.command;
  const input = event.input === undefined ? call?.input : event.input;
  if (!tool || (command === undefined && input === undefined)) return null;

  const error = typeof event.error === "boolean" ? "" : textOf(event.error);
  const output = [textOf(event.output), textOf(event.stderr)].filter(Boolean).join("\n");
  const reason = normalizeError(error || output);
  if (!reason && event.exitCode == null) return null;
  return JSON.stringify([tool, stableJson(command), stableJson(input), event.exitCode ?? null, reason]);
}

function createRepeatFailureDetector() {
  const calls = new Map();
  const counted = new Set();
  let lastFailure = null;
  let streak = 0;
  let reported = false;
  let attempts = [];

  function observe(event) {
    if (reported || !event || typeof event !== "object") return null;
    if (event.kind === "tool-call") {
      if (event.id != null && !counted.has(event.id)) calls.set(event.id, event);
      return null;
    }
    if (event.kind !== "tool-result") return null;
    const result = outcome(event);
    if (!result) return null;
    const call = calls.get(event.id);
    if (event.id != null) {
      if (counted.has(event.id)) return null;
      counted.add(event.id);
      calls.delete(event.id);
    }
    const key = result === "failed" ? failureKey(event, call) : null;
    if (key !== lastFailure || !key) attempts = [];
    if (key) attempts.push(failurePreview(event, call));
    streak = attempts.length;
    lastFailure = key;
    if (streak < THRESHOLD) return null;

    reported = true;
    lastFailure = null;
    calls.clear();
    counted.clear();
    return { count: streak };
  }

  return {
    observe,
    attempts() { return attempts.slice(); },
    startProcess() {
      // A new CLI process may reuse tool IDs from the preceding process.
      calls.clear();
      counted.clear();
    },
  };
}

function repeatFailureNotice(name, { count }) {
  return `${name} 실행에서 같은 호출이 같은 오류로 ${count}번 연속 실패했어요. 실행은 계속되고 있어요.`;
}

module.exports = { createRepeatFailureDetector, repeatFailureNotice };
