// NSIS normally cleans up on exit. Keep a receipt in our own profile so a
// killed launcher or a transient sharing violation can be handled next time.
// Never scan the desktop or try to identify other programs by a Temp glob.
const fs = (process.versions.electron ? require("original-fs") : require("node:fs")).promises;
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const stageFiles = new Set(["previous.exe", "update.exe", "helper.pid", "ready", "apply", "started"]);
const receiptName = /^cleanup-[0-9a-f-]{36}\.json$/;

function running(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return true;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code !== "ESRCH"; }
}

async function directoryId(dir) {
  const stat = await fs.lstat(dir, { bigint: true });
  if (!stat.isDirectory() || stat.isSymbolicLink() || !stat.ino) return null;
  return [stat.dev, stat.ino, stat.birthtimeNs].join(":");
}

function validName(kind, name) {
  return typeof name === "string" && (kind === "run" ? /^ns[a-z0-9]{4,6}\.tmp$/i.test(name)
    : kind === "stage" && /^\.codepet-update-[a-z0-9]{6}$/i.test(name));
}

async function remember(cache, kind, dir, pids, extra = {}) {
  const name = path.basename(dir);
  if (!validName(kind, name)) return;
  const id = await directoryId(dir);
  if (!id) return;
  await fs.mkdir(cache, { recursive: true });
  if (!await directoryId(cache)) return;
  const receipt = { kind, name, id, pids, ...extra };
  await fs.writeFile(path.join(cache, 'cleanup-' + randomUUID() + '.json'), JSON.stringify(receipt), { flag: "wx" });
}

async function cleanStage(dir, files, target, receipt, fileHash) {
  if (files.some(file => !file.isFile() || !stageFiles.has(file.name))) return false;
  const has = name => files.some(file => file.name === name);
  if (has("helper.pid") && running(Number(await fs.readFile(path.join(dir, "helper.pid"), "utf8")))) return false;
  // A crash between EXE replacement and successful startup leaves the only
  // usable backup here. A failed rollback also leaves a log (unknown above).
  if (has("previous.exe") && (!has("started") || receipt.target !== target
    || await fileHash(target) !== receipt.sha256)) return false;
  for (const file of files) await fs.unlink(path.join(dir, file.name));
  await fs.rmdir(dir);
  return true;
}

async function cleanRun(dir, files) {
  if (files.some(file => file.name === "app" ? !file.isDirectory()
    : !file.isFile() || !["StdUtils.dll", "System.dll"].includes(file.name))) return false;
  // Unlink known launcher files only. fs.rm unlinks nested junctions rather
  // than traversing their targets, and the app root may not itself be a link.
  await fs.rm(path.join(dir, "app"), { recursive: true, force: true, maxRetries: 3 });
  for (const file of files) if (file.isFile()) await fs.unlink(path.join(dir, file.name));
  await fs.rmdir(dir);
  return true;
}

async function recover({ cache, target, fileHash, temp = os.tmpdir() }) {
  if (!await directoryId(cache).catch(() => null)) return;
  for (const entry of await fs.readdir(cache, { withFileTypes: true })) {
    if (!entry.isFile() || !receiptName.test(entry.name)) continue;
    const file = path.join(cache, entry.name);
    try {
      const receipt = JSON.parse(await fs.readFile(file, "utf8"));
      const { kind, name, id, pids } = receipt;
      if (!validName(kind, name) || !id || !Array.isArray(pids) || !pids.length) continue;
      if (kind === "stage" && receipt.target !== target) continue;
      const dir = path.join(kind === "run" ? temp : path.dirname(target), name);
      const current = await directoryId(dir).catch(error => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      if (current === id) {
        if (pids.some(running)) continue;
        const files = await fs.readdir(dir, { withFileTypes: true });
        if (kind === "stage" ? !await cleanStage(dir, files, target, receipt, fileHash)
          : !await cleanRun(dir, files)) continue;
      }
      await fs.unlink(file);
    } catch { /* Locked or incomplete. Never block startup or discard a backup. */ }
  }
}

async function trackPortableStartup({ cache, target, fileHash }) {
  const app = path.dirname(process.execPath);
  const dir = path.dirname(app);
  if (path.basename(app) === "app" && path.basename(process.execPath) === "CodePet.exe"
    && await fs.realpath(path.dirname(dir)) === await fs.realpath(os.tmpdir())) {
    await remember(cache, "run", dir, [process.pid, process.ppid]);
  }
  await recover({ cache, target, fileHash });
}

module.exports = { remember, recover, trackPortableStartup };
