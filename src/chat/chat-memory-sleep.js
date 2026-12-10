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

function createMemorySleep({ sync, store, run, undo, onStatus = () => {}, formatStatus = value => value,
  idle = () => true, now = Date.now, autoStart = true }) {
  const device = store.deviceId();
  const journal = path.join(store.memoryRoot(), "sleep", `${device}.pending`);
  const compactionState = path.join(store.memoryRoot(), "sleep", `${device}.compacted`);
  let pending = null;
  let stopped = false;
  let error = null;
  let controller = null;
  let attemptedAt = -Infinity;
  let compactedDay;
  const readConfig = () => sleepConfig(sync.sleepMetadata().get(CONFIG));
  const status = () => formatStatus({ ...readConfig(), running: Boolean(pending), syncEnabled: sync.status().enabled, error,
    history: history(sync.sleepMetadata()).slice(0, HISTORY_LIMIT).map(({ token, leaseUntil, ...entry }) => entry) });

  function configure(input) {
    if (typeof input?.enabled !== "boolean" || typeof input.time !== "string" || !TIME.test(input.time)) {
      throw new Error("Invalid memory sleep schedule.");
    }
    return sync.updateSleepMetadata(entries => {
      const previous = sleepConfig(entries.get(CONFIG));
      entries.set(CONFIG, { enabled: input.enabled, time: input.time, enabledAt: input.enabled && !previous.enabled ? now() : previous.enabledAt });
    }).then(() => { onStatus(status()); return status(); });
  }

  function compactCompletedRun() {
    const completed = history(sync.sleepMetadata()).find(entry => entry.status === "done");
    if (!completed) return;
    try {
      compactedDay ??= readJson(compactionState, "");
      if (compactedDay >= completed.date) return;
      const results = store.compactAll();
      if (Object.values(results).some(({ before, after }) => after < before)) sync.schedule();
      writeJson(compactionState, completed.date);
      compactedDay = completed.date;
    } catch {
      // A failed local maintenance pass can retry on the next tick.
      console.warn("[code-pet] 기억 로그 압축 실패");
    }
  }

  async function finish(record) {
    const key = `sleep/${record.date}.json`;
    const saved = await sync.updateSleepMetadata(entries => {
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
    const unfinished = readJson(journal, null);
    if (unfinished && DATE.test(unfinished.date) && typeof unfinished.token === "string" && unfinished.device === store.deviceId()) {
      const saved = await finish(unfinished);
      if (saved && unfinished.date === date && (isUndo ? unfinished.undoneAt : unfinished.status === "done")) return;
    }
    const key = `sleep/${date}.json`;
    const token = randomUUID();
    const timestamp = now();
    const claim = await sync.updateSleepMetadata(entries => {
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
    const permit = () => !stopped && !controller.signal.aborted && sync.updateSleepMetadata(entries => {
      const current = entries.get(key);
      return !stopped && !controller.signal.aborted && current?.token === token && current.leaseUntil > now();
    });
    let result;
    let failure;
    const operations = [...claim.operations];
    try {
      result = isUndo ? await undo(claim.operations, { permit, signal: controller.signal })
        : await run({ date, permit, signal: controller.signal, report: operation => operations.push(operation) });
    } catch (caught) { failure = caught; }
    const { leaseUntil, ...settled } = claim;
    const record = { ...settled, status: isUndo || !failure ? "done" : "failed",
      finishedAt: isUndo ? claim.finishedAt : now(), operations,
      ...(isUndo && !failure ? { undoneAt: now(), skipped: result?.skipped || 0 } : {}) };
    writeJson(journal, record);
    if (!await finish(record) && record.operations.length) throw new Error("Memory sleep changed on another PC.");
    if (failure) throw failure;
    if (!stopped && !isUndo) compactCompletedRun();
  }

  function start(date, isUndo = false, manual = false) {
    if (pending) return pending;
    if (stopped || !DATE.test(date) || !sync.status().enabled) return Promise.resolve(status());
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
    if (stopped || pending || !sync.status().enabled || !idle()) return;
    compactCompletedRun();
    if (now() - attemptedAt < TICK_MS) return;
    const config = readConfig();
    if (!config.enabled) return;
    const date = lastDue(now(), config);
    if (!date) return;
    const latest = sync.sleepMetadata().get(`sleep/${date}.json`);
    if (latest?.status === "done" || (["running", "undoing"].includes(latest?.status) && latest.leaseUntil > now())) return;
    void start(date);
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
