const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { win32 } = path;

// Multi-size ICO for taskbar buttons on Windows. Other platforms use the bundle icon.
function windowIcon({ platform = process.platform, resourcesPath = process.resourcesPath, exists = fs.existsSync } = {}) {
  if (platform !== "win32") return undefined;
  return [resourcesPath && path.join(resourcesPath, "icon.ico"), path.join(__dirname, "..", "build", "icon.ico")]
    .find((file) => file && exists(file));
}

function isInside(file, dir) {
  const relative = win32.relative(win32.resolve(dir), win32.resolve(file));
  return Boolean(relative) && !relative.startsWith("..") && !win32.isAbsolute(relative);
}

// The shell can use the icon of the Start menu shortcut that shares the
// AppUserModelID. The portable build unpacks itself into a new Temp folder
// on each launch, so that shortcut ends up pointing at a deleted exe and Windows shows a blank
// app icon. Point it at the stable portable launcher (or the running exe) on startup.
// Shortcuts that point at an existing exe outside Temp (an installed copy) are left alone.
const OWN_APP_IDS = /^(?:electron\.app\.CodePet|app\.codepet\.desktop)$/;

function launcher(env, execPath, exists) {
  const file = env.PORTABLE_EXECUTABLE_FILE;
  return file && win32.isAbsolute(file) && /\.exe$/i.test(file) && !file.includes('"') && exists(file)
    ? file : execPath;
}

// Set the shell properties before the first show. A pinned taskbar button
// must not depend on the lifetime of the portable extraction directory.
function registerWindowIcons(app, { platform = process.platform, env = process.env,
  execPath = process.execPath, exists = fs.existsSync } = {}) {
  if (platform !== "win32" || !app.isPackaged) return;
  const target = launcher(env, execPath, exists);
  const icon = windowIcon({ platform, exists });
  app.on("browser-window-created", (_event, win) => {
    if (icon) win.setIcon(icon);
    win.setAppDetails({
      appId: "app.codepet.desktop", appIconPath: target, appIconIndex: 0,
      relaunchCommand: `"${target}" --chat`, relaunchDisplayName: "CodePet",
    });
  });
}

function repairStartMenuShortcut({
  shell, packaged, env = process.env, execPath = process.execPath, platform = process.platform,
  tempDir = os.tmpdir(), exists = fs.existsSync,
  file = win32.join(env.APPDATA || "", "Microsoft", "Windows", "Start Menu", "Programs", "CodePet.lnk"),
} = {}) {
  if (platform !== "win32" || !packaged || typeof shell?.readShortcutLink !== "function") return "skipped";
  if (!env.APPDATA || !exists(file)) return "missing";
  let link;
  try { link = shell.readShortcutLink(file); } catch { return "unreadable"; }
  if (!OWN_APP_IDS.test(link.appUserModelId || "")) return "foreign";
  const stale = !link.target || !exists(link.target) || isInside(link.target, tempDir);
  if (!stale) return "ok";
  const target = launcher(env, execPath, exists);
  if (isInside(target, tempDir) && link.target === target && link.icon) return "ok";
  try {
    const written = shell.writeShortcutLink(file, "update", {
      target, cwd: win32.dirname(target), icon: target, iconIndex: 0, appUserModelId: link.appUserModelId,
    });
    return written ? "repaired" : "failed";
  } catch { return "failed"; }
}

module.exports = { windowIcon, registerWindowIcons, repairStartMenuShortcut };
