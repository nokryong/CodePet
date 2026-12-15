// Synchronous filesystem work belongs exclusively in the history worker.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { defaultRoot } = require("./chat/chat-store");
const { CodexChatRuntime } = require("./chat/codex-chat-runtime");
const { readClaude, readCodex, digest } = require("./usage-history-logs");
const { readAgy } = require("./usage-history-agy");

const readers = { codex: readCodex, claude: readClaude, agy: readAgy };
const two = value => String(value).padStart(2, "0");
const dateKey = date => [date.getFullYear(), two(date.getMonth() + 1), two(date.getDate())].join("-");
const list = text => (text || "").split(",").map(v => v.trim()).filter(v => v && path.isAbsolute(v));

function directories(dir, warn) {
  try {
    if (!fs.lstatSync(dir).isDirectory()) return [];
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code !== "ENOENT") warn();
    return [];
  }
}

function sources(provider, { home, env, root }, warn) {
  const roots = new Map();
  const add = (dir, key = null) => {
    const full = path.resolve(dir);
    if (!roots.has(full) || key) roots.set(full, key);
  };
  const subdirs = dir => directories(dir, warn).filter(e => e.isDirectory()).map(e => e.name);
  if (provider === "codex") {
    const runtimeRoot = path.join(root, "runtime", "codex");
    const runtime = new CodexChatRuntime({ root: runtimeRoot });
    const live = [path.join(home, ".codex"), ...list(env.CODEX_HOME)];
    const saved = path.join(home, ".codepet", "codex-switch", "profiles");
    const names = subdirs(saved);
    const owners = new Map();
    for (const key of names) {
      const profile = path.join(saved, key);
      add(profile, key);
      for (const source of [...live, profile]) owners.set(runtime.homeFor(source, key), key);
    }
    for (const hash of subdirs(runtimeRoot)) {
      if (!/^[0-9a-f]{64}$/i.test(hash)) continue;
      const dir = path.join(runtimeRoot, hash);
      add(dir, owners.get(dir) || null);
    }
    for (const dir of live) add(dir);
  } else if (provider === "claude") {
    const saved = path.join(home, ".codepet", "claude-switch", "chat");
    for (const key of subdirs(saved)) add(path.join(saved, key), key);
    for (const dir of [path.join(home, ".claude"), path.join(home, ".config", "claude"), ...list(env.CLAUDE_CONFIG_DIR)]) add(dir);
  } else {
    const custom = list(env.ANTIGRAVITY_DATA_DIR);
    const defaults = ["antigravity", "antigravity-cli", "antigravity-ide", "antigravity-acp", "antigravity-backup"]
      .map(dir => path.join(home, ".gemini", dir));
    defaults.push(path.join(home, ".config", "antigravity"));
    if (env.XDG_CONFIG_HOME && path.isAbsolute(env.XDG_CONFIG_HOME)) defaults.push(path.join(env.XDG_CONFIG_HOME, "antigravity"));
    for (const dir of custom.length ? custom : defaults) {
      add(path.basename(dir) === "conversations" ? dir : path.join(dir, "conversations"));
    }
  }
  // Prefer explicit profile roots when a CLI log is copied into a shared home.
  return [...roots].sort((a, b) => Number(!!b[1]) - Number(!!a[1]));
}

function* logFiles(provider, base, warn) {
  function* walk(dir, depth, accept) {
    for (const entry of directories(dir, warn)) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory() && depth > 0) yield* walk(file, depth - 1, accept);
      else if (entry.isFile() && accept.test(entry.name)) yield file;
    }
  }
  if (provider === "codex") {
    for (const folder of ["sessions", "archived_sessions"]) yield* walk(path.join(base, folder), 3, /^rollout-.*\.jsonl(?:\.zst)?$/);
  } else if (provider === "claude") yield* walk(path.join(base, "projects"), 4, /\.jsonl$/);
  else yield* walk(base, 0, /\.db$/);
}

// Multiple AGY metadata tables and retries can link the same generation using
// different IDs. A later entry can connect two previously separate groups.
function mergeRecord(index, sample, account) {
  const matches = new Set(sample.ids.map(id => index.get(id)).filter(Boolean));
  const row = { ...sample, account, ids: new Set(sample.ids) };
  for (const other of matches) {
    row.at = Math.min(row.at, other.at);
    if (other.account) row.account = other.account;
    for (const field of ["input", "output", "cacheRead", "cacheWrite"]) row[field] = Math.max(row[field], other[field]);
    for (const id of other.ids) row.ids.add(id);
  }
  for (const id of row.ids) index.set(id, row);
}

function fingerprint(stat) {
  return [stat.size, stat.mtimeMs, stat.ctimeMs, stat.ino].join(":");
}

async function collect(provider, options, start, end, cache, visited) {
  let skipped = 0;
  const warn = () => { skipped++; };
  const index = new Map();
  for (const [dir, account] of sources(provider, options, warn)) {
    for (const file of logFiles(provider, dir, warn)) {
      try {
        const stat = fs.lstatSync(file);
        if (!stat.isFile()) continue;
        let signature = fingerprint(stat);
        let updated = stat.mtimeMs;
        if (provider === "agy") {
          const wal = fs.lstatSync(file + "-wal", { throwIfNoEntry: false });
          if (wal) {
            signature += ":" + fingerprint(wal);
            updated = Math.max(updated, wal.mtimeMs);
          }
        }
        if (updated < start) continue;
        const key = digest(provider + ":" + file);
        visited.add(key);
        let entry = cache.get(key);
        if (entry?.signature !== signature) {
          let partial = false;
          const rows = await readers[provider](file, () => { partial = true; });
          entry = { signature, rows, partial };
          cache.set(key, entry);
        }
        if (entry.partial) warn();
        for (const row of entry.rows) {
          if (row.at >= start && row.at < end) mergeRecord(index, row, account);
        }
      } catch { warn(); }
    }
  }
  const accounts = new Map();
  for (const row of new Set(index.values())) {
    const sum = row.input + row.output + row.cacheRead + row.cacheWrite;
    if (!Number.isSafeInteger(sum) || !sum) continue;
    const time = new Date(row.at);
    const date = dateKey(time), hour = time.getHours();
    if (!accounts.has(row.account)) accounts.set(row.account, new Map());
    const hours = accounts.get(row.account);
    const key = date + ":" + hour;
    if (!hours.has(key)) hours.set(key, { date, hour, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 });
    const bucket = hours.get(key);
    for (const field of ["input", "output", "cacheRead", "cacheWrite"]) bucket[field] += row[field];
    bucket.total += sum;
  }
  return { id: provider, skipped, accounts: [...accounts].map(([key, hours]) => ({
    id: provider + ":" + (key ? digest(key) : "shared"),
    label: key ? options.profiles[provider]?.find(profile => profile.key === key)?.label || null : null,
    hours: [...hours.values()].sort((a, b) => a.date.localeCompare(b.date) || a.hour - b.hour),
  })) };
}

async function readHistory({ home = os.homedir(), env = process.env, root = defaultRoot(env),
  profiles = {}, now = Date.now() } = {}, cache = new Map()) {
  const today = new Date(now);
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 89);
  const end = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  const options = { home, env, root, profiles: { codex: [], claude: [], ...profiles } };
  const visited = new Set();
  const providers = await Promise.all(Object.keys(readers).map(id => collect(id, options, +start, +end, cache, visited)));
  for (const key of cache.keys()) if (!visited.has(key)) cache.delete(key);
  return { ok: true, generatedAt: now, from: dateKey(start), through: dateKey(today), providers };
}

module.exports = { readHistory };
