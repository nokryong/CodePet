const { createHash } = require("node:crypto");
const { normalizeUsage } = require("./chat-memory-usage");

// Older CodePet versions preserve these logs when rewriting memory.json. The
// reserved scope cannot be selected as a project and the entries are not memories.
const META_SCOPE = `git-${"0".repeat(64)}`;
// Dedicated reserved scope for synced agent instructions. Older CodePet versions
// reject unknown entries inside META_SCOPE, whereas a separate reserved git scope
// with valid v2 JSONL records passes older LOG/redact checks and is preserved intact.
const INSTRUCTIONS_SCOPE = `git-${"0".repeat(63)}2`;
const USAGE = /^usage\/([A-Za-z0-9][A-Za-z0-9_-]{0,63})\.json$/u;
const SLEEP = /^sleep\/(\d{4}-\d{2}-\d{2}|config)\.json$/u;
const INSTRUCTION_WIRE = /^instruction-(claude|codex|agy)\.jsonl$/u;
const INSTRUCTION_AGENTS = new Set(["claude", "codex", "agy"]);
const MAX_METADATA_BYTES = 2 * 1024 * 1024;
const MAX_INSTRUCTION_BYTES = 768 * 1024;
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

function instructionWirePath(agentId) {
  if (!INSTRUCTION_AGENTS.has(agentId)) throw new Error("Unknown agent instruction path.");
  return `${INSTRUCTIONS_SCOPE}/instruction-${agentId}.jsonl`;
}

function validInstructionValue(agentId, value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value))
    && value.agentId === agentId
    && typeof value.text === "string"
    && typeof value.hash === "string" && /^[0-9a-f]{64}$/u.test(value.hash)
    && Number.isFinite(value.updatedAt)
    && typeof value.updatedBy === "string";
}

function readInstructionsEntries(files) {
  const entries = new Map();
  const prefix = `${INSTRUCTIONS_SCOPE}/`;
  for (const [wirePath, text] of files) {
    if (!wirePath.startsWith(prefix)) continue;
    const match = INSTRUCTION_WIRE.exec(wirePath.slice(prefix.length));
    if (!match) continue;
    const agentId = match[1];
    if (Buffer.byteLength(text) > MAX_INSTRUCTION_BYTES) throw new Error("Synced agent instruction is too large.");
    const parsed = JSON.parse(text);
    const record = parsed?.record;
    if (parsed?.v !== 2 || record?.id !== `instructions/${agentId}.md` || record?.status !== "active"
      || !Number.isSafeInteger(record?.rev) || record.rev < 1 || !validInstructionValue(agentId, record.value)) {
      throw new Error("The GitHub agent instruction entry is invalid.");
    }
    entries.set(agentId, { ...record.value, rev: record.rev });
  }
  return entries;
}

function writeInstructionsEntries(files, entries) {
  const prefix = `${INSTRUCTIONS_SCOPE}/`;
  for (const key of files.keys()) if (key.startsWith(prefix)) files.delete(key);
  for (const [agentId, entry] of entries) {
    if (!INSTRUCTION_AGENTS.has(agentId) || !validInstructionValue(agentId, entry)) {
      throw new Error("The GitHub agent instruction entry is invalid.");
    }
    const rev = Number.isSafeInteger(entry.rev) && entry.rev > 0 ? entry.rev : 1;
    const value = {
      agentId,
      text: entry.text,
      hash: entry.hash,
      updatedAt: entry.updatedAt,
      updatedBy: entry.updatedBy,
    };
    const text = `${JSON.stringify({ v: 2, record: { id: `instructions/${agentId}.md`, status: "active", rev, value } })}\n`;
    if (Buffer.byteLength(text) > MAX_INSTRUCTION_BYTES) throw new Error("Synced agent instruction is too large.");
    files.set(instructionWirePath(agentId), text);
  }
}

module.exports = {
  META_SCOPE,
  INSTRUCTIONS_SCOPE,
  USAGE,
  SLEEP,
  readMetadata,
  writeMetadata,
  instructionWirePath,
  readInstructionsEntries,
  writeInstructionsEntries,
};
