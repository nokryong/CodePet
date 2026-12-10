const { t: uiText } = require("../ui-i18n");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { randomUUID } = require("node:crypto");
const childProcess = require("node:child_process");
const owned = new Set();
process.once("exit", () => { for (const release of owned) release(); });

let ownStartedAt;

function alive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== "ESRCH"; }
}

function windowsProcessStart(pid) {
  const powershell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const command = `((Get-Process -Id ${pid} -ErrorAction Stop).StartTime).ToUniversalTime().ToString('o', [CultureInfo]::InvariantCulture)`;
  try {
    const startedAt = childProcess.execFileSync(powershell, ["-NoProfile", "-NonInteractive", "-Command", command], {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000, windowsHide: true,
    }).trim();
    return Number.isFinite(Date.parse(startedAt)) ? startedAt : null;
  } catch {
    return null;
  }
}

function parseOwner(raw) {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isRecoverableCorruptLock(raw) {
  const trimmed = String(raw || "").trim();
  return trimmed === "" || trimmed.startsWith("{");
}

function lockedBeforeBoot(owner, file) {
  const uptime = os.uptime();
  if (!Number.isFinite(uptime) || uptime <= 0) return false;
  const bootTime = Date.now() - uptime * 1000;
  let stat;
  try { stat = fs.statSync(file); } catch { return false; }
  const lastLockTime = Math.max(stat.birthtimeMs || 0, stat.mtimeMs || 0);
  if (!Number.isFinite(lastLockTime) || lastLockTime <= 0) return false;
  if (lastLockTime + 2000 >= bootTime) return false;
  if (owner.startedAt != null) {
    const startedMs = Date.parse(owner.startedAt);
    if (!Number.isFinite(startedMs) || startedMs + 2000 >= bootTime) return false;
  }
  return true;
}

function ownerStillRunning(owner, file) {
  const { pid, startedAt } = owner;
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid) return true;
  if (!alive(pid)) return false;
  if (lockedBeforeBoot(owner, file)) return false;
  if (process.platform !== "win32") return true;

  const actualStart = windowsProcessStart(pid);
  if (!actualStart) return alive(pid);
  if (startedAt != null) {
    return !Number.isFinite(Date.parse(startedAt)) || startedAt === actualStart;
  }

  // Older Windows locks only have a PID. Require both a later boot and a
  // later process start before replacing a live PID in one of those locks.
  const { birthtimeMs, mtimeMs } = fs.statSync(file);
  const lastLockTime = Math.max(birthtimeMs, mtimeMs);
  const bootTime = Date.now() - os.uptime() * 1000;
  if (lastLockTime <= 0 || !Number.isFinite(lastLockTime)) return true;
  return lastLockTime + 2000 >= Math.min(bootTime, Date.parse(actualStart));
}

function acquire(file, depth = 0) {
  if (depth > 8) throw new Error(uiText("저장소 잠금 복구가 필요합니다."));
  const hostname = os.hostname();
  if (process.platform === "win32" && !ownStartedAt) ownStartedAt = windowsProcessStart(process.pid);
  const token = JSON.stringify({ hostname, pid: process.pid, token: randomUUID(), startedAt: ownStartedAt ?? null });
  const temporary = `${file}.${randomUUID()}.tmp`;
  fs.writeFileSync(temporary, token, { flag: "wx", mode: 0o600 });
  try {
    try { fs.linkSync(temporary, file); }
    catch (error) {
      if (error.code !== "EEXIST") {
        if (["ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EPERM", "EXDEV"].includes(error.code)) {
          throw new Error(uiText("저장소 writer 잠금을 만들 수 없습니다. 하드 링크를 지원하는 로컬 폴더를 사용해 주세요."), { cause: error });
        }
        throw error;
      }
      let previous;
      try { previous = fs.readFileSync(file, "utf8"); }
      catch (readError) {
        if (readError.code === "ENOENT") return acquire(file, depth + 1);
        throw readError;
      }
      const owner = parseOwner(previous);
      if (owner) {
        // A PID is meaningful only on its own host. Unknown/legacy owners must
        // also stay locked rather than risk reclaiming another machine's writer.
        if (!hostname || owner.hostname !== hostname) {
          throw new Error(uiText("저장소 writer의 소유 호스트를 확인할 수 없습니다. 공유 저장소를 사용하지 말고 잠금 소유자를 확인해 주세요."));
        }
        if (ownerStillRunning(owner, file)) {
          throw new Error(uiText("다른 writer가 이 저장소를 사용 중입니다."));
        }
      } else if (!isRecoverableCorruptLock(previous)) {
        throw new Error(uiText("저장소 writer의 소유 호스트를 확인할 수 없습니다. 공유 저장소를 사용하지 말고 잠금 소유자를 확인해 주세요."));
      }
      // Serialize stale-owner recovery. New writers can only claim the main
      // file after unlink; no reclaimer removes a replacement owner's file.
      const releaseRecovery = acquire(`${file}.recovery`, depth + 1);
      try {
        let current;
        try { current = fs.readFileSync(file, "utf8"); }
        catch (readError) {
          if (readError.code === "ENOENT") {
            try { fs.linkSync(temporary, file); }
            catch (linkError) {
              if (linkError.code === "EEXIST") throw new Error(uiText("저장소 writer가 변경되었습니다."));
              throw linkError;
            }
            current = null;
          } else {
            throw readError;
          }
        }
        if (current !== null) {
          if (current !== previous) throw new Error(uiText("저장소 writer가 변경되었습니다."));
          fs.unlinkSync(file);
          fs.linkSync(temporary, file);
        }
      } finally { releaseRecovery(); }
    }
  } finally {
    try { fs.unlinkSync(temporary); }
    catch (unlinkError) { if (unlinkError.code !== "ENOENT") throw unlinkError; }
  }
  const release = () => {
    try { if (fs.readFileSync(file, "utf8") === token) fs.unlinkSync(file); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    owned.delete(release);
  };
  owned.add(release);
  return release;
}

function acquireWriter(root) {
  fs.mkdirSync(root, { recursive: true });
  return acquire(path.join(fs.realpathSync(root), ".writer-lock"));
}
module.exports = { acquireWriter };
