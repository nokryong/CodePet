const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const { remember, recover } = require("../src/windows-portable-cleanup");

async function fixture(t) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "codepet-portable-"));
  t.after(() => fs.rm(temp, { recursive: true, force: true, maxRetries: 4 }));
  const cache = path.join(temp, "profile");
  const target = path.join(temp, "CodePet.exe");
  const dead = Number(execFileSync(process.execPath, ["-p", "process.pid"], { windowsHide: true }));
  const cleanup = () => recover({ cache, temp, target, fileHash: file => fs.readFile(file, "utf8") });
  await fs.writeFile(target, "new");
  return { cache, temp, target, dead, cleanup };
}

test("only abandoned portable runs from this profile are removed", async t => {
  const { cache, temp, dead, cleanup } = await fixture(t);
  for (const name of ["nsa0001.tmp", "nsa0002.tmp", "nsa0003.tmp", "nsa0004.tmp", "nsa0005.tmp"]) {
    const dir = path.join(temp, name);
    await fs.mkdir(path.join(dir, "app"), { recursive: true });
    await fs.writeFile(path.join(dir, "app", "CodePet.exe"), "app");
    await fs.writeFile(path.join(dir, "System.dll"), "plugin");
    if (name === "nsa0003.tmp") continue;
    await remember(cache, "run", dir, name === "nsa0002.tmp" ? [dead, process.pid] : [dead]);
    if (name === "nsa0004.tmp") {
      await fs.rename(dir, dir + ".original");
      await fs.mkdir(dir);
    }
    if (name === "nsa0005.tmp") await fs.writeFile(path.join(dir, "personal.txt"), "preserve");
  }
  await cleanup();
  await assert.rejects(fs.stat(path.join(temp, "nsa0001.tmp")), { code: "ENOENT" });
  for (const name of ["nsa0002.tmp", "nsa0003.tmp", "nsa0004.tmp", "nsa0005.tmp"]) {
    assert.ok((await fs.stat(path.join(temp, name))).isDirectory());
  }
  assert.equal((await fs.readdir(cache)).length, 2);
});

test("a linked app directory cannot redirect cleanup", async t => {
  const { cache, temp, dead, cleanup, target } = await fixture(t);
  const dir = path.join(temp, "nsf1200.tmp");
  await fs.mkdir(dir);
  await fs.symlink(temp, path.join(dir, "app"), "junction");
  await remember(cache, "run", dir, [dead]);
  await cleanup();
  assert.equal(await fs.readFile(target, "utf8"), "new");
  assert.ok((await fs.lstat(path.join(dir, "app"))).isSymbolicLink());
});

test("staging cleanup preserves active helpers, rollback evidence and unconfirmed backups", async t => {
  const { cache, temp, target, dead, cleanup } = await fixture(t);
  for (const mode of ["ready", "live", "rollback", "mismatch", "pending", "confirmed", "extra"]) {
    const stage = await fs.mkdtemp(path.join(temp, ".codepet-update-"));
    await remember(cache, "stage", stage, [dead], { target, sha256: mode === "mismatch" ? "different" : "new" });
    await fs.writeFile(path.join(stage, "helper.pid"), String(mode === "live" ? process.pid : dead));
    if (mode === "ready") await fs.writeFile(path.join(stage, "update.exe"), "new");
    else await fs.writeFile(path.join(stage, "previous.exe"), "old");
    if (mode !== "pending") await fs.writeFile(path.join(stage, "started"), "started");
    if (mode === "rollback") await fs.writeFile(path.join(stage, "update.log"), "failed");
    if (mode === "extra") await fs.writeFile(path.join(stage, "other.txt"), "preserve");
    await cleanup();
    if (mode === "ready" || mode === "confirmed") {
      await assert.rejects(fs.stat(stage), { code: "ENOENT" });
    } else {
      assert.equal(await fs.readFile(path.join(stage, "previous.exe"), "utf8"), "old", mode);
    }
  }
});
