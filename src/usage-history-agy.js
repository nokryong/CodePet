// Antigravity's SQLite metadata layout is described by the ccusage adapter.
// Only traverse the small subset of protobuf fields needed for token accounting.
// Never deserialize step_payload, tool results or the conversation contents.
const path = require("node:path");
const { digest } = require("./usage-history-logs");
const { DatabaseSync } = require("node:sqlite");

function varint(data, cursor) {
  let n = 0;
  for (let power = 0; power < 70 && cursor.i < data.length; power += 7) {
    const byte = data[cursor.i++];
    n += (byte & 127) * 2 ** power;
    if (byte < 128) return n;
  }
  throw new Error("Invalid metadata integer");
}

function fields(data, keep) {
  const out = new Map();
  if (!data) return out;
  const cursor = { i: 0 };
  while (cursor.i < data.length) {
    const tag = varint(data, cursor);
    const field = Math.floor(tag / 8);
    const wire = tag % 8;
    if (!field || tag > 0xffffffff || ![0, 1, 2, 5].includes(wire)) throw new Error("Invalid metadata tag");
    let value;
    if (!wire) value = varint(data, cursor);
    else {
      const size = wire === 2 ? varint(data, cursor) : wire === 1 ? 8 : 4;
      if (size > data.length - cursor.i) throw new Error("Incomplete metadata");
      if (wire === 2 && keep.includes(field)) value = data.subarray(cursor.i, cursor.i + size);
      cursor.i += size;
    }
    if (value !== undefined && keep.includes(field)) {
      if (!out.has(field)) out.set(field, []);
      const list = out.get(field);
      if (list.length >= 4096) throw new Error("Too many metadata fields");
      list.push(value);
    }
  }
  return out;
}

const first = (map, id) => map.get(id)?.[0];
const bytes = (map, id) => first(map, id) instanceof Uint8Array ? first(map, id) : null;
const count = (map, id) => Number.isSafeInteger(first(map, id)) ? first(map, id) : 0;

function timestamp(data) {
  const time = fields(data, [1, 2]);
  const seconds = count(time, 1);
  return seconds && seconds < 1e11 ? seconds * 1000 + Math.floor(Math.min(count(time, 2), 999999999) / 1e6) : 0;
}

function usage(data) {
  const record = fields(data, [2, 3, 4, 5, 7, 9, 10, 11, 12]);
  const input = count(record, 2);
  const output = Math.max(count(record, 3), count(record, 9) + count(record, 10));
  const cacheWrite = count(record, 4), cacheRead = count(record, 5);
  if (!(input + output + cacheRead + cacheWrite)) return null;
  const ids = [];
  for (const field of [11, 12, 7]) {
    const id = bytes(record, field);
    if (id?.length && id.length <= 512) ids.push(field + ":" + Buffer.from(id).toString("hex"));
  }
  return { ids, input, output, cacheRead, cacheWrite };
}

function parseMetadata(data, generation, idx, session) {
  const root = generation ? fields(data, [1, 2]) : fields(data, [1, 8, 9, 28]);
  const model = generation ? fields(bytes(root, 1), [4, 9, 17]) : root;
  const at = timestamp(generation ? bytes(fields(bytes(model, 9), [4]), 4) : bytes(model, 8) || bytes(model, 1));
  const steps = [];
  if (generation) {
    for (const raw of root.get(2) || []) {
      if (typeof raw === "number") steps.push(raw);
      else {
        const cursor = { i: 0 };
        while (cursor.i < raw.length && steps.length < 4096) steps.push(varint(raw, cursor));
      }
    }
  } else steps.push(idx);
  const refs = steps.map(n => session + ":step:" + n);
  if (!refs.length) refs.push(session + ":gen:" + idx);
  const primary = usage(bytes(model, generation ? 4 : 9));
  const records = primary ? [primary] : [];
  let mirrored = false;
  for (const entry of model.get(generation ? 17 : 28) || []) {
    const retry = usage(bytes(fields(entry, [2]), 2));
    if (!retry) continue;
    // One retry entry can be a second representation of the primary attempt.
    if (primary && !mirrored && retry.ids.every(id => primary.ids.includes(id))
      && ["input", "output", "cacheRead", "cacheWrite"].every(key => retry[key] === primary[key])) {
      mirrored = true;
    } else records.push(retry);
  }
  for (const [i, record] of records.entries()) {
    if (!record.ids.length) record.ids = record === primary ? refs : refs.map(ref => ref + ":retry:" + i);
  }
  return { at, refs, records };
}

function readAgy(file, warn) {
  const session = path.basename(file, ".db");
  const db = new DatabaseSync(file, { readOnly: true, allowExtension: false });
  const samples = [], times = new Map();
  let fallback = 0;
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN");
    const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row => row.name));
    if (!tables.has("gen_metadata") && !tables.has("steps")) {
      if (tables.size) warn();
      return [];
    }
    if (tables.has("trajectory_metadata_blob")) {
      for (const row of db.prepare("SELECT data FROM trajectory_metadata_blob WHERE length(data) <= 1048576").iterate()) {
        try { fallback = timestamp(bytes(fields(row.data, [2]), 2)); } catch { warn(); }
        if (fallback) break;
      }
    }
    for (const [table, column] of [["steps", "metadata"], ["gen_metadata", "data"]]) {
      if (!tables.has(table)) continue;
      // Cap each blob before SQLite hands it over to JS, even for a damaged log.
      const sql = "SELECT idx, CASE WHEN length(" + column + ") <= 33554432 THEN " + column +
        " END AS value FROM " + table + " WHERE " + column + " IS NOT NULL ORDER BY idx";
      for (const row of db.prepare(sql).iterate()) {
        if (!(row.value instanceof Uint8Array)) { warn(); continue; }
        try {
          const { at, refs, records } = parseMetadata(row.value, table === "gen_metadata", row.idx, session);
          if (at) for (const ref of refs) times.set(ref, at);
          for (const record of records) {
            if (at) for (const id of record.ids) times.set(id, at);
            samples.push({ ...record, at, refs });
          }
        } catch { warn(); }
      }
    }
  } finally { db.close(); }
  for (const entry of samples) {
    entry.at ||= [...entry.ids, ...entry.refs].map(id => times.get(id)).find(Boolean) || fallback;
    if (!entry.at) warn();
    entry.ids = entry.ids.map(digest);
    delete entry.refs;
  }
  return samples;
}

module.exports = { readAgy };
