const { createHash } = require("node:crypto");
const { normalizeUsage } = require("./chat-memory-usage");

// Older CodePet versions preserve these logs when rewriting memory.json. The
// reserved scope cannot be selected as a project and the entries are not memories.
const META_SCOPE = `git-${"0".repeat(64)}`;
const USAGE = /^usage\/([A-Za-z0-9][A-Za-z0-9_-]{0,63})\.json$/u;
const SLEEP = /^sleep\/(\d{4}-\d{2}-\d{2}|config)\.json$/u;
const MAX_METADATA_BYTES = 2 * 1024 * 1024;
const ACTIONS = new Set(["merge", "correct", "promote", "archive", "restore"]);
const STATES = new Set(["running", "done", "failed", "undoing"]);
const SCOPE = /^(?:user|git-[0-9a-f]{40,64}|shared-[0-9a-f]{32})$/u;
const ID = /^[A-Za-z0-9_-]{1,100}$/u;

function validRef(value) {
  return typeof value?.id === "string" && ID.test(value.id) && Number.isSafeInteger(value.rev) && value.rev > 0;
}

function validOperation(value) {
  return ACTIONS.has(value?.action) && typeof value.scopeKey === "string" && SCOPE.test(value.scopeKey)
    && Array.isArray(value.before) && value.before.length <= 6 && value.before.every(validRef)
    && Array.isArray(value.after) && value.after.length === 1 && value.after.every(validRef);
}

function validSleep(name, value) {
  if (name === "sleep/config.json") return typeof value.enabled === "boolean" && typeof value.time === "string";
  return name === `sleep/${value.date}.json` && STATES.has(value.status) && typeof value.device === "string"
    && typeof value.token === "string" && Number.isFinite(value.startedAt)
    && Array.isArray(value.operations) && value.operations.every(validOperation);
}

function metadataWirePath(name) {
  if (!USAGE.test(name) && !SLEEP.test(name)) throw new Error("Unknown memory metadata path.");
  const hash = createHash("sha256").update(name).digest("hex");
  return `${META_SCOPE}/${hash}.jsonl`;
}

function readMetadata(files) {
  const entries = new Map();
  for (const [wirePath, text] of files) {
    if (!wirePath.startsWith(`${META_SCOPE}/`)) continue;
    if (Buffer.byteLength(text) > MAX_METADATA_BYTES) throw new Error("Memory metadata is too large.");
    const { record } = JSON.parse(text);
    const { id, value } = record || {};
    if (typeof id !== "string" || metadataWirePath(id) !== wirePath || !value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("The GitHub memory metadata is invalid.");
    }
    if (SLEEP.test(id) && !validSleep(id, value)) throw new Error("The GitHub memory sleep history is invalid.");
    entries.set(id, USAGE.test(id) ? normalizeUsage(value) : value);
  }
  return entries;
}

function writeMetadata(files, entries) {
  for (const key of files.keys()) if (key.startsWith(`${META_SCOPE}/`)) files.delete(key);
  for (const [id, value] of entries) {
    const text = `${JSON.stringify({ v: 2, record: { id, status: "active", rev: 1, value } })}\n`;
    if (Buffer.byteLength(text) > MAX_METADATA_BYTES) throw new Error("Memory metadata is too large.");
    files.set(metadataWirePath(id), text);
  }
}

module.exports = { META_SCOPE, USAGE, SLEEP, readMetadata, writeMetadata };
