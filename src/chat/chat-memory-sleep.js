const { randomUUID } = require("node:crypto");
const path = require("node:path");
const fs = require("node:fs");
const { readJson, writeJson } = require("./chat-memory-usage");

const CONFIG = "sleep/config.json";
const HISTORY_LIMIT = 30;
const LEASE_MS = 20 * 60_000;
const TICK_MS = 60_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/u;
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;
const DEFAULT = Object.freeze({ enabled: false, time: "04:00", enabledAt: 0 });

function localDay(date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((value, i) => String(value).padStart(i ? 2 : 4, "0")).join("-");
}

function lastDue(now, config) {
  const [hours, minutes] = config.time.split(":").map(Number);
  const due = new Date(now);
  due.setHours(hours, minutes, 0, 0);
  if (+due > now) due.setDate(due.getDate() - 1);
  return +due >= config.enabledAt ? localDay(due) : null;
}

function sleepConfig(value) {
  return { enabled: value?.enabled === true, time: typeof value?.time === "string" && TIME.test(value.time) ? value.time : DEFAULT.time,
    enabledAt: Number.isSafeInteger(value?.enabledAt) ? value.enabledAt : 0 };
}

function history(entries) {
  return [...entries].flatMap(([key, value]) => {
    const date = key.slice("sleep/".length, -".json".length);
    return DATE.test(date) && value?.date === date ? [value] : [];
  }).sort((a, b) => b.date.localeCompare(a.date));
}

// The chat store already has a single writer. Keep this device's schedule and
// leases separate from GitHub, even when sync is enabled again mid-run.
function localSleepMetadata(file) {
  const sleepMetadata = () => {
    const entries = new Map(Object.entries(readJson(file, {})));
    for (const [key, entry] of entries) {
      if (key === CONFIG) continue;
      if (!DATE.test(entry?.date) || key !== `sleep/${entry.date}.json` || !Array.isArray(entry.operations)
        || entry.operations.some(op => !Array.isArray(op?.before) || !Array.isArray(op?.after) || !op.after[0]?.id)) {
        throw new Error("Invalid local sleep history.");
      }
    }
    return entries;
  };
  return {
    sleepMetadata,
    async updateSleepMetadata(update) {
      const entries = sleepMetadata();
      const result = update(entries);
      writeJson(file, Object.fromEntries(entries));
      return result;
    },
  };
}

function createMemorySleep({ sync, store, run, undo, onStatus = () => {}, onChanged = () => {}, formatStatus = value => value,
  idle = () => true, now = Date.now, autoStart = true }) {
  const device = store.deviceId();
  const dir = path.join(store.memoryRoot(), "sleep");
  const local = localSleepMetadata(path.join(dir, `${device}.local.json`));
  const backend = () => sync.status().enabled ? sync : local;
  const compactionState = path.join(store.memoryRoot(), "sleep", `${device}.compacted`);
  let pending = null;
  let stopped = false;
  let error = null;
  let controller = null;
  let attemptedAt = -Infinity;
  let compactedDay;
  const status = () => {
    const storage = backend();
    let entries;
    try { entries = storage.sleepMetadata(); }
    catch (failure) { return { ...DEFAULT, running: false, syncEnabled: storage === sync, error: failure.message, history: [] }; }
    return formatStatus({ ...sleepConfig(entries.get(CONFIG)), running: Boolean(pending), syncEnabled: storage === sync, error,
      history: history(entries).slice(0, HISTORY_LIMIT).map(({ token, leaseUntil, ...entry }) => entry) });
  };

  function configure(input) {
    if (typeof input?.enabled !== "boolean" || typeof input.time !== "string" || !TIME.test(input.time)) {
      throw new Error("Invalid memory sleep schedule.");
    }
    return backend().updateSleepMetadata(entries => {
      const previous = sleepConfig(entries.get(CONFIG));
      entries.set(CONFIG, { enabled: input.enabled, time: input.time, enabledAt: input.enabled && !previous.enabled ? now() : previous.enabledAt });
    }).then(() => { onStatus(status()); return status(); });
  }

  function compactCompletedRun(storage, entries = storage.sleepMetadata()) {
    const completed = history(entries).find(entry => entry.status === "done");
    if (!completed) return;
    try {
      compactedDay ??= readJson(compactionState, "");
      if (compactedDay >= completed.date) return;
      const results = store.compactAll();
      if (storage === sync && Object.values(results).some(({ before, after }) => after < before)) sync.schedule();
      writeJson(compactionState, completed.date);
      compactedDay = completed.date;
    } catch {
      // A failed local maintenance pass can retry on the next tick.
      console.warn("[code-pet] 기억 로그 압축 실패");
    }
  }

  async function finish(storage, journal, record) {
    const key = `sleep/${record.date}.json`;
    const saved = await storage.updateSleepMetadata(entries => {
      if (entries.get(key)?.token !== record.token) return false;
      entries.set(key, record);
      for (const old of history(entries).slice(HISTORY_LIMIT)) {
        if (old.status !== "running" && old.status !== "undoing") entries.delete(`sleep/${old.date}.json`);
      }
      return true;
    });
    fs.rmSync(journal, { force: true });
    return saved;
  }

  async function execute(date, isUndo, manual) {
    const storage = backend();
    const journal = path.join(dir, `${device}${storage === local ? ".local" : ""}.pending`);
    const unfinished = readJson(journal, null);
    if (unfinished && DATE.test(unfinished.date) && typeof unfinished.token === "string" && unfinished.device === store.deviceId()) {
      const saved = await finish(storage, journal, unfinished);
      if (saved && unfinished.date === date && (isUndo ? unfinished.undoneAt : unfinished.status === "done")) return;
    }
    const key = `sleep/${date}.json`;
    const token = randomUUID();
    const timestamp = now();
    const claim = await storage.updateSleepMetadata(entries => {
      if (!manual && !isUndo && !sleepConfig(entries.get(CONFIG)).enabled) return null;
      const before = entries.get(key);
      const occupied = ["running", "undoing"].includes(before?.status) && before.leaseUntil > timestamp;
      if (occupied || (isUndo ? !["done", "failed", "undoing"].includes(before?.status) || before.undoneAt || !before.operations.length
        : ["done", "undoing"].includes(before?.status))) return null;
      const record = { date, token, device: store.deviceId(), status: isUndo ? "undoing" : "running",
        startedAt: isUndo ? before.startedAt : timestamp, leaseUntil: timestamp + LEASE_MS,
        operations: before?.operations || [], ...(isUndo ? { finishedAt: before.finishedAt } : {}) };
      entries.set(key, record);
      return record;
    });
    if (!claim) return;
    onStatus(status());
    const permit = async () => !stopped && !controller.signal.aborted && storage === backend() && await storage.updateSleepMetadata(entries => {
      const current = entries.get(key);
      return !stopped && !controller.signal.aborted && current?.token === token && current.leaseUntil > now();
    }) && storage === backend();
    let result;
    let failure;
    const operations = [...claim.operations];
    try {
      const access = { permit, signal: controller.signal, localOnly: storage === local };
      result = isUndo ? await undo(claim.operations, access)
        : await run({ ...access, date, report: operation => operations.push(operation) });
    } catch (caught) { failure = caught; }
    const { leaseUntil, ...settled } = claim;
    const record = { ...settled, status: isUndo || !failure ? "done" : "failed",
      finishedAt: isUndo ? claim.finishedAt : now(), operations,
      ...(isUndo && !failure ? { undoneAt: now(), skipped: result?.skipped || 0 } : {}) };
    writeJson(journal, record);
    if (storage === local && operations.length) onChanged();
    if (!await finish(storage, journal, record) && record.operations.length) throw new Error("Memory sleep changed on another PC.");
    if (failure) throw failure;
    if (!stopped && !isUndo) compactCompletedRun(storage);
  }

  function start(date, isUndo = false, manual = false) {
    if (pending) return pending;
    if (stopped || !DATE.test(date)) return Promise.resolve(status());
    attemptedAt = now();
    error = null;
    controller = new AbortController();
    pending = execute(date, isUndo, manual).catch(failure => { error = failure.message; }).finally(() => {
      pending = null;
      controller = null;
      if (!stopped) onStatus(status());
    }).then(status);
    onStatus(status());
    return pending;
  }

  function tick() {
    if (stopped || pending || !idle()) return;
    const storage = backend();
    if (now() - attemptedAt < TICK_MS) return;
    let entries;
    try { entries = storage.sleepMetadata(); }
    catch (failure) { error = failure.message; return; }
    compactCompletedRun(storage, entries);
    const config = sleepConfig(entries.get(CONFIG));
    if (!config.enabled) return;
    const date = lastDue(now(), config);
    if (!date) return;
    const latest = entries.get(`sleep/${date}.json`);
    if (latest?.status === "done" || (latest?.status === "failed" && now() - latest.finishedAt < 60 * TICK_MS)
      || (["running", "undoing"].includes(latest?.status) && latest.leaseUntil > now())) return;
    return start(date);
  }

  const timer = autoStart ? setInterval(tick, TICK_MS) : null;
  timer?.unref?.();
  return { status, configure, tick, runNow: () => start(localDay(new Date(now())), false, true),
    undo: ({ date } = {}) => start(date, true, true), close() {
      stopped = true;
      clearInterval(timer);
      controller?.abort();
      return pending;
    } };
}

module.exports = { createMemorySleep, lastDue, localDay };
