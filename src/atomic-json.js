const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { performance } = require("node:perf_hooks");

const TRANSIENT_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const RETRY_DELAYS_MS = [5, 10, 15, 20, 30, 30, 30, 30, 30];
const MAX_RETRY_MS = 200;

function retryFileOperation(operation) {
  const start = performance.now();
  for (let attempt = 0; ; attempt += 1) {
    try { return operation(); }
    catch (error) {
      const delay = RETRY_DELAYS_MS[attempt];
      if (!TRANSIENT_CODES.has(error?.code) || delay === undefined ||
          performance.now() - start + delay > MAX_RETRY_MS) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
    }
  }
}

function writeJsonAtomic(file, value) {
  // Serialize first, then create a unique sibling. Never unlink the destination.
  const data = JSON.stringify(value, null, 2);
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${randomUUID()}.tmp`);
  let owned = false;
  let fd;
  try {
    fd = fs.openSync(tmp, "wx", 0o600);
    owned = true;
    fs.writeFileSync(fd, data, "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    retryFileOperation(() => fs.renameSync(tmp, file));
    owned = false;
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch {}
    if (owned) try { retryFileOperation(() => fs.rmSync(tmp, { force: true })); } catch {}
  }
}

function readSettingsFile(file, retry = false) {
  let raw;
  try {
    const read = () => fs.readFileSync(file);
    raw = retry ? retryFileOperation(read) : read();
  } catch (error) {
    if (error?.code === "ENOENT") return { settings: {} };
    throw error;
  }
  try {
    const settings = JSON.parse(raw.toString("utf8").replace(/^\uFEFF/, ""));
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw new Error("Invalid settings object");
    return { settings };
  } catch {
    return { settings: {}, corrupt: raw };
  }
}

function backupCorruptSettings(file, raw) {
  // Keep the exact original bytes, even if the file is not valid UTF-8/JSON.
  // A failed backup must abort the save; exclusive creation never overwrites another backup.
  const backup = `${file}.corrupt-${Date.now()}-${randomUUID()}`;
  let fd;
  let owned = false;
  try {
    fd = fs.openSync(backup, "wx", 0o600);
    owned = true;
    fs.writeFileSync(fd, raw);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    return backup;
  } catch (error) {
    if (fd !== undefined) try { fs.closeSync(fd); } catch {}
    if (owned) try { fs.rmSync(backup, { force: true }); } catch {}
    throw error;
  }
}

function updateSettingsFile(file, buildNext, { recoverCorrupt = false } = {}) {
  const { settings, corrupt } = readSettingsFile(file, true);
  // Native pet background saves must not recover a corrupt file silently.
  if (corrupt !== undefined && !recoverCorrupt) throw new Error("Settings file is invalid");
  const next = buildNext(settings);
  if (next === undefined) return false;
  if (corrupt !== undefined) {
    const backup = backupCorruptSettings(file, corrupt);
    console.warn("[desktop-pet] Invalid settings preserved in", backup);
  }
  writeJsonAtomic(file, next);
  return true;
}

module.exports = { retryFileOperation, writeJsonAtomic, readSettingsFile, updateSettingsFile };
