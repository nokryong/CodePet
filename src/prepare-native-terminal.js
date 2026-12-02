const fs = require("node:fs");
const path = require("node:path");

function prepareMacTerminal() {
  let packageFile;
  try {
    packageFile = require.resolve("node-pty/package.json");
  } catch (error) {
    if (error.code === "MODULE_NOT_FOUND") return;
    throw error;
  }
  // node-pty 1.1.0 ships these prebuild helpers without executable bits.
  // Both helpers are needed for Electron's universal DMG.
  for (const arch of ["arm64", "x64"]) {
    const helper = path.join(path.dirname(packageFile), "prebuilds", `darwin-${arch}`, "spawn-helper");
    const stat = fs.statSync(helper, { throwIfNoEntry: false });
    if (stat?.isFile()) fs.chmodSync(helper, stat.mode | 0o111);
  }
}

if (process.platform === "darwin") prepareMacTerminal();
