const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// Multi-size ICO for taskbar buttons on Windows. Other platforms use the bundle icon.
function windowIcon({ platform = process.platform, resourcesPath = process.resourcesPath, exists = fs.existsSync } = {}) {
  if (platform !== "win32") return undefined;
  return [resourcesPath && path.join(resourcesPath, "icon.ico"), path.join(__dirname, "..", "build", "icon.ico")]
    .find((file) => file && exists(file));
}

function isInside(file, dir) {
  const relative = path.relative(path.resolve(dir), path.resolve(file));
  return Boolean(relative) && !relative.startsWith("..") && !path.isAbsolute(relative);
}

// Windows draws every CodePet taskbar button with the icon of the Start menu shortcut that
// shares CodePet's AppUserModelID. The portable build unpacks itself into a new Temp folder
// on each launch, so that shortcut ends up pointing at a deleted exe and Windows shows a blank
// app icon. Point it at the stable portable launcher (or the running exe) on startup.
// Shortcuts that point at an existing exe outside Temp (an installed copy) are left alone.
const OWN_APP_IDS = /^(?:electron\.app\.CodePet|app\.codepet\.desktop)$/;

function repairStartMenuShortcut({
  shell, packaged, env = process.env, execPath = process.execPath, platform = process.platform,
  tempDir = os.tmpdir(), exists = fs.existsSync,
  file = path.join(env.APPDATA || "", "Microsoft", "Windows", "Start Menu", "Programs", "CodePet.lnk"),
} = {}) {
  if (platform !== "win32" || !packaged || typeof shell?.readShortcutLink !== "function") return "skipped";
  if (!env.APPDATA || !exists(file)) return "missing";
  let link;
  try { link = shell.readShortcutLink(file); } catch { return "unreadable"; }
  if (!OWN_APP_IDS.test(link.appUserModelId || "")) return "foreign";
  const stale = !link.target || !exists(link.target) || isInside(link.target, tempDir);
  if (!stale) return "ok";
  const target = env.PORTABLE_EXECUTABLE_FILE && exists(env.PORTABLE_EXECUTABLE_FILE) ? env.PORTABLE_EXECUTABLE_FILE : execPath;
  if (isInside(target, tempDir) && link.target === target && link.icon) return "ok";
  const written = shell.writeShortcutLink(file, "update", {
    target, cwd: path.dirname(target), icon: target, iconIndex: 0, appUserModelId: link.appUserModelId,
  });
  return written ? "repaired" : "failed";
}

module.exports = { windowIcon, repairStartMenuShortcut };
