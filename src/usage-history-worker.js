const { parentPort, workerData } = require("node:worker_threads");
const { DatabaseSync } = require("node:sqlite");
const fs = require("node:fs");
const { readHistory } = require("./usage-history-reader");

// Persist derived counts, timestamps and opaque deduplication keys only.
// Never store prompts, responses, paths, account names or authentication data.
function openCache(file) {
  if (!file) return new Map();
  let db;
  try {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat && !stat.isFile()) return new Map();
    db = new DatabaseSync(file, { allowExtension: false });
    db.exec("PRAGMA trusted_schema=OFF; CREATE TABLE IF NOT EXISTS counts_v1 (id TEXT PRIMARY KEY, data TEXT NOT NULL)");
    const read = db.prepare("SELECT data FROM counts_v1 WHERE id=?");
    const write = db.prepare("INSERT OR REPLACE INTO counts_v1 VALUES (?,?)");
    const remove = db.prepare("DELETE FROM counts_v1 WHERE id=?");
    const all = db.prepare("SELECT id FROM counts_v1");
    // Read-only profiles, disk pressure and a damaged cache must not lose real usage.
    return {
      get(key) { try { return JSON.parse(read.get(key)?.data || "null"); } catch { return null; } },
      set(key, value) { try { write.run(key, JSON.stringify(value)); } catch {} },
      keys() { try { return all.all().map(row => row.id); } catch { return []; } },
      delete(key) { try { remove.run(key); } catch {} },
      close() { db.close(); },
    };
  } catch {
    db?.close();
    return new Map();
  }
}

async function load(options) {
  const cache = openCache(options.cacheFile);
  try { return await readHistory(options, cache); }
  finally { cache.close?.(); }
}

load(workerData).then(data => parentPort.postMessage(data), () => parentPort.postMessage({ ok: false }));
