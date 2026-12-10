const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const DEVICE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u;
const SCOPE = /^(?:user|git-[0-9a-f]{40,64}|shared-[0-9a-f]{32}|local-[A-Za-z0-9_-]{1,128})$/u;
const ID = /^[A-Za-z0-9_-]{1,100}$/u;

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
    return fallback;
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!fs.lstatSync(path.dirname(file)).isDirectory()) throw new Error("Invalid memory metadata folder.");
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, `${JSON.stringify(value)}\n`, { flag: "wx", mode: 0o600 });
    fs.renameSync(temp, file);
  } finally { fs.rmSync(temp, { force: true }); }
}

function validUsage(entry) {
  return entry && Number.isSafeInteger(entry.count) && entry.count > 0
    && Number.isSafeInteger(entry.lastUsedAt) && entry.lastUsedAt >= 0;
}

function normalizeUsage(value) {
  const result = Object.create(null);
  for (const [id, entry] of Object.entries(value || {})) {
    if (ID.test(id) && validUsage(entry)) result[id] = { count: entry.count, lastUsedAt: entry.lastUsedAt };
  }
  return result;
}

function createMemoryUsage(store, { now = Date.now } = {}) {
  const dir = path.join(store.memoryRoot(), "usage");
  const counts = new Map();
  const filename = device => path.join(dir, `${device}.json`);
  const scopeFile = path.join(dir, "scopes.state");
  let scopes;
  let totals;

  function load() {
    if (scopes) return;
    scopes = Object.assign(Object.create(null), readJson(scopeFile, {}));
    let files;
    try { files = fs.readdirSync(dir); } catch (error) { if (error.code !== "ENOENT") throw error; }
    for (const file of files || []) {
      const device = file.endsWith(".json") ? file.slice(0, -5) : "";
      if (DEVICE.test(device)) counts.set(device, normalizeUsage(readJson(filename(device), {})));
    }
  }

  function record(entries) {
    load();
    const device = store.deviceId();
    const usage = Object.assign(Object.create(null), counts.get(device));
    const nextScopes = Object.assign(Object.create(null), scopes);
    const timestamp = now();
    let changed = false;
    let scopesChanged = false;
    for (const { id, scopeKey } of entries) {
      if (typeof id !== "string" || !ID.test(id) || typeof scopeKey !== "string" || !SCOPE.test(scopeKey)) continue;
      if (nextScopes[id] !== scopeKey) {
        nextScopes[id] = scopeKey;
        scopesChanged = true;
      }
      const previous = usage[id];
      usage[id] = { count: Math.min((previous?.count || 0) + 1, Number.MAX_SAFE_INTEGER), lastUsedAt: Math.max(previous?.lastUsedAt || 0, timestamp) };
      changed = true;
    }
    if (!changed) return false;
    if (scopesChanged) {
      writeJson(scopeFile, nextScopes);
      scopes = nextScopes;
    }
    writeJson(filename(device), usage);
    counts.set(device, usage);
    totals = null;
    return true;
  }

  function aggregate() {
    load();
    if (totals) return totals;
    const next = Object.create(null);
    for (const usage of counts.values()) {
      for (const [id, entry] of Object.entries(usage)) {
        const current = next[id];
        next[id] = { count: Math.min((current?.count || 0) + entry.count, Number.MAX_SAFE_INTEGER),
          lastUsedAt: Math.max(current?.lastUsedAt || 0, entry.lastUsedAt) };
      }
    }
    totals = next;
    return totals;
  }

  function exportOwn(allowed) {
    load();
    return Object.fromEntries(Object.entries(counts.get(store.deviceId()) || {}).filter(([id]) => {
      const scope = scopes[id];
      return SCOPE.test(scope) && !scope.startsWith("local-") && allowed(scope, id);
    }));
  }

  function importDevices(next, allowed) {
    load();
    let changed = false;
    const ownDevice = store.deviceId();
    const remoteDevices = new Set(next.map(([device]) => device));
    for (const device of counts.keys()) {
      if (device === ownDevice || remoteDevices.has(device)) continue;
      fs.rmSync(filename(device), { force: true });
      counts.delete(device);
      changed = true;
    }
    for (const [device, raw] of next) {
      if (!DEVICE.test(device) || device === ownDevice) continue;
      const usage = Object.fromEntries(Object.entries(normalizeUsage(raw)).filter(([id]) => allowed(id)));
      if (JSON.stringify(counts.get(device) || {}) === JSON.stringify(usage)) continue;
      writeJson(filename(device), usage);
      counts.set(device, usage);
      changed = true;
    }
    if (changed) totals = null;
    return changed;
  }

  return { record, aggregate, exportOwn, importDevices };
}

module.exports = { createMemoryUsage, normalizeUsage, readJson, writeJson };
