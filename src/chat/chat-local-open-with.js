const { execFile, spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { promisify } = require("node:util");

const run = promisify(execFile);
const WINDOWS_CHOOSER = `
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Runtime.InteropServices;

public static class CodePetOpenWith {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  private struct OpenAsInfo {
    public string File;
    public string Class;
    public uint Flags;
  }

  [DllImport("shell32.dll", ExactSpelling = true)]
  private static extern int SHOpenWithDialog(IntPtr owner, ref OpenAsInfo info);

  public static int Show(string file, long owner) {
    var info = new OpenAsInfo { File = file, Flags = 4 }; // OAIF_EXEC
    return SHOpenWithDialog(new IntPtr(owner), ref info);
  }
}
'@
$result = [CodePetOpenWith]::Show($env:CODEPET_OPEN_WITH_FILE, [long]$env:CODEPET_OPEN_WITH_WINDOW)
if ($result -lt 0 -and $result.ToString('X8') -notin @('800704C7', '80004004')) {
  throw 'SHOpenWithDialog failed.'
}
`;

async function openWithWindows(filePath, win) {
  const owner = win.getNativeWindowHandle();
  const hwnd = owner.length === 8 ? owner.readBigUInt64LE() : owner.readUInt32LE();
  const powershell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  await run(powershell, [
    "-NoLogo", "-NoProfile", "-NonInteractive", "-Sta", "-EncodedCommand",
    Buffer.from(WINDOWS_CHOOSER, "utf16le").toString("base64"),
  ], {
    windowsHide: true,
    env: { ...process.env, CODEPET_OPEN_WITH_FILE: filePath, CODEPET_OPEN_WITH_WINDOW: String(hwnd) },
  });
}

async function openWithMac(filePath) {
  let application;
  try {
    const { stdout } = await run("/usr/bin/osascript", [
      "-e", "set selectedApplication to choose application as alias",
      "-e", "return POSIX path of selectedApplication",
    ]);
    application = stdout.trimEnd();
  } catch (error) {
    if (/\(-128\)/.test(error.stderr)) return;
    throw error;
  }
  await run("/usr/bin/open", ["-a", application, filePath]);
}

async function openWithLinux(filePath) {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  const file = await fs.promises.open(filePath, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || (stat.mode & 0o111)) throw new Error("Not a viewable file");
    // gdbus passes its inherited descriptor to the desktop portal as a Unix FD.
    const child = spawn("gdbus", [
      "call", "--session", "--dest", "org.freedesktop.portal.Desktop",
      "--object-path", "/org/freedesktop/portal/desktop",
      "--method", "org.freedesktop.portal.OpenURI.OpenFile", "", "3", "{'ask': <true>}",
    ], { stdio: ["ignore", "ignore", "ignore", file.fd] });
    await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code) => code === 0 ? resolve() : reject(new Error("Desktop portal unavailable")));
    });
  } finally {
    await file.close();
  }
}

async function openWith(filePath, win) {
  if (process.platform === "win32") return openWithWindows(filePath, win);
  if (process.platform === "darwin") return openWithMac(filePath);
  return openWithLinux(filePath);
}

async function isMacFilePackage(filePath) {
  const { stdout } = await run("/usr/bin/osascript", [
    "-l", "JavaScript", "-e",
    "ObjC.import('AppKit'); function run(args) { return $.NSWorkspace.sharedWorkspace.isFilePackageAtPath(args[0]); }",
    filePath,
  ]);
  return stdout.trim() !== "false";
}

module.exports = { openWith, isMacFilePackage };
