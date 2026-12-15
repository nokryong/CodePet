const fs = require("node:fs");
const { pipeline } = require("node:stream/promises");
const { createZstdDecompress } = require("node:zlib");
const path = require("node:path");
const { createHash } = require("node:crypto");

const digest = text => createHash("sha256").update(text).digest("hex").slice(0, 32);
const number = n => Number.isSafeInteger(n) && n >= 0 ? n : 0;
const MAX_LINE = 16 * 1024 * 1024;

// Rollouts can span gigabytes and include base64 attachments. Scan in the worker,
// ignoring unrelated lines before JSON decoding, and keep only numeric samples.
async function visitLines(file, warn, visit, relevant) {
  const chunkSize = 512 * 1024;
  const streams = file.endsWith(".zst") ? [createZstdDecompress({ chunkSize })] : [];
  streams.unshift(fs.createReadStream(file, { highWaterMark: chunkSize }));
  await pipeline(...streams, async chunks => {
    let carry = [], length = 0, ignored = false;
    function finish(tail) {
      if (!ignored) {
        if (length + tail.length > MAX_LINE) warn();
        else if (length) visit(Buffer.concat([...carry, tail]));
        else if (tail.length) visit(tail);
      }
      length = 0;
      ignored = false;
      carry = [];
    }
    for await (const bytes of chunks) {
      let start = 0, end;
      while ((end = bytes.indexOf(10, start)) >= 0) {
        finish(bytes.subarray(start, end));
        start = end + 1;
      }
      if (start < bytes.length && !ignored) {
        const tail = bytes.subarray(start);
        if (!length && relevant && tail.length >= 512 && !relevant(tail)) ignored = true;
        length += tail.length;
        if (!ignored && length <= MAX_LINE) carry.push(Buffer.from(tail));
      }
    }
    if (length) finish(Buffer.alloc(0));
  });
}

function parse(line, warn) {
  try { return JSON.parse(line.toString("utf8")); } catch { warn(); return null; }
}

async function readClaude(file, warn) {
  const rows = [];
  await visitLines(file, warn, line => {
    if (!line.includes('"usage"')) return;
    const row = parse(line, warn);
    const msg = row?.message;
    const u = msg?.usage;
    const at = Date.parse(row?.timestamp);
    if (row?.type !== "assistant" || !u || msg.model === "<synthetic>" || !Number.isFinite(at)) return;
    // A single assistant response can be split across a text and several tool blocks.
    const id = msg.id || row.requestId || row.uuid;
    if (!id) { warn(); return; }
    rows.push({ ids: [digest(String(id))], at, input: number(u.input_tokens), output: number(u.output_tokens),
      cacheWrite: number(u.cache_creation_input_tokens), cacheRead: number(u.cache_read_input_tokens) });
  });
  return rows;
}

// Codex includes cached input in input_tokens and reasoning in output_tokens.
function counts(u, before) {
  const delta = key => Math.max(0, number(u[key]) - number(before?.[key]));
  const input = delta("input_tokens");
  const cacheRead = Math.min(input, delta("cached_input_tokens"));
  const cacheWrite = Math.min(input - cacheRead, delta("cache_creation_input_tokens"));
  return { input: input - cacheRead - cacheWrite, output: delta("output_tokens"), cacheRead, cacheWrite };
}

const total = u => number(u.total_tokens) || number(u.input_tokens) + number(u.output_tokens);

async function readCodex(file, warn) {
  const rows = [];
  const fallback = path.basename(file).replace(/\.jsonl(?:\.zst)?$/, "");
  let session, previous, pending, foreign = false;
  const compacted = new Set(), responses = new Map();
  function relevant(line) {
    const head = line.subarray(0, 512);
    return head.includes('"token_count"') || head.includes('"session_meta"') || head.includes('"compacted"') ||
      head.includes('"token_usage_record"') || head.includes('"thread_settings_applied"');
  }
  await visitLines(file, warn, line => {
    if (!relevant(line)) return;
    const row = parse(line, warn);
    const p = row?.payload;
    if (!p) return;
    if (row.type === "session_meta") {
      // A fork can replay its parent’s session_meta after its own header.
      if (!session && typeof p.id === "string" && p.id.length < 256) session = p.id;
      return;
    }
    if (row.type === "compacted" && typeof p.compaction_response_id === "string") {
      compacted.add("response:" + digest(p.compaction_response_id));
      return;
    }
    const at = Date.parse(row.timestamp);
    if (!Number.isFinite(at)) return;
    if (row.type === "token_usage_record" || (row.type === "event_msg" && p.type === "thread_settings_applied")) {
      if (session && p.thread_id) foreign = p.thread_id !== session;
      if (row.type === "token_usage_record" && p.usage && p.response_id) {
        pending = { ids: ["response:" + digest(p.response_id)], at, ...counts(p.usage) };
        if (!foreign) responses.set(pending.ids[0], pending);
      }
      return;
    }
    if (row.type !== "event_msg" || p.type !== "token_count" || !p.info) return;
    const cumulative = p.info.total_token_usage;
    const last = p.info.last_token_usage;
    const before = previous;
    if (cumulative) previous = cumulative;
    if (cumulative && before && total(cumulative) === total(before)) return;
    if (!last && !cumulative) return;
    const usage = last ? counts(last) : counts(cumulative, before);
    // Newer Codex writes a per-response record AND a cumulative snapshot.
    // Keep the response id and the snapshot key so migrated older copies also match.
    const key = digest((session || fallback) + ":" + (cumulative ? total(cumulative) : at) + ":" + at);
    if (pending && !foreign && ["input", "output", "cacheRead", "cacheWrite"].every(k => pending[k] === usage[k])) {
      pending.at = at;
      pending.ids.push(key);
      responses.delete(pending.ids[0]);
      rows.push(pending);
    } else if (!foreign) rows.push({ ids: [key], at, ...usage });
    pending = null;
  }, relevant);
  // Remote compaction may omit the snapshot. A standalone record with no
  // snapshot or compaction marker can still be an interrupted request.
  for (const id of compacted) if (responses.has(id)) rows.push(responses.get(id));
  return rows;
}

module.exports = { readClaude, readCodex, digest };
