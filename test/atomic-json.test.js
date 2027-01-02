const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { writeJsonAtomic, updateSettingsFile, readSettingsFile } = require("../src/atomic-json");

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-atomic-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, file: path.join(dir, "settings.json") };
}
function errorWith(code) { return Object.assign(new Error(code), { code }); }
const original = { petKey: "pet", windowSize: 1, chatMainAgent: "codex", fontSize: 16, chatAgentPresets: { a: {} } };
const update = file => updateSettingsFile(file, value => ({ ...value, colorMode: "dark" }), { recoverCorrupt: true });

test("settings save accepts a BOM and merges every existing key", t => {
  const { dir, file } = fixture(t);
  fs.writeFileSync(file, "\uFEFF" + JSON.stringify(original));
  assert.equal(update(file), true);
  assert.deepEqual(readSettingsFile(file).settings, { ...original, colorMode: "dark" });
  assert.deepEqual(fs.readdirSync(dir), ["settings.json"]);
});

test("settings save retries a transient read without discarding original keys", t => {
  const { file } = fixture(t);
  fs.writeFileSync(file, JSON.stringify(original));
  const real = fs.readFileSync;
  let reads = 0;
  t.mock.method(fs, "readFileSync", (name, ...args) => {
    if (name === file && reads++ < 2) throw errorWith("EPERM");
    return real(name, ...args);
  });
  assert.equal(update(file), true);
  assert.deepEqual(JSON.parse(real(file)), { ...original, colorMode: "dark" });
});

test("persistent read failure never overwrites settings", t => {
  const { dir, file } = fixture(t);
  const bytes = JSON.stringify(original);
  fs.writeFileSync(file, bytes);
  const real = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (name, ...args) => {
    if (name === file) throw errorWith("EBUSY");
    return real(name, ...args);
  });
  assert.throws(() => update(file), { code: "EBUSY" });
  assert.equal(real(file, "utf8"), bytes);
  assert.deepEqual(fs.readdirSync(dir), ["settings.json"]);
});

test("missing settings are initialized, corrupt originals are preserved byte-for-byte", t => {
  const { dir, file } = fixture(t);
  assert.equal(update(file), true);
  assert.deepEqual(readSettingsFile(file).settings, { colorMode: "dark" });
  for (const raw of [Buffer.from('{"petKey":"old",}'), Buffer.from(""), Buffer.from("[1]"), Buffer.from([0xff, 0x7b])]) {
    fs.writeFileSync(file, raw);
    const oldNames = new Set(fs.readdirSync(dir));
    assert.equal(update(file), true);
    const names = fs.readdirSync(dir).filter(name => !oldNames.has(name));
    assert.equal(names.length, 1);
    assert.match(names[0], /^settings\.json\.corrupt-/);
    assert.deepEqual(fs.readFileSync(path.join(dir, names[0])), raw);
    assert.deepEqual(readSettingsFile(file).settings, { colorMode: "dark" });
  }
});

test("failed corrupt backup and background save preserve malformed settings", t => {
  const { dir, file } = fixture(t);
  const raw = '{"petKey":"old",}';
  fs.writeFileSync(file, raw);
  assert.throws(() => updateSettingsFile(file, value => ({ ...value, hideDesktopPet: true })), /invalid/);
  const open = fs.openSync;
  t.mock.method(fs, "openSync", (name, ...args) => {
    if (String(name).includes(".corrupt-")) throw errorWith("ENOSPC");
    return open(name, ...args);
  });
  assert.throws(() => update(file), { code: "ENOSPC" });
  assert.equal(fs.readFileSync(file, "utf8"), raw);
  assert.deepEqual(fs.readdirSync(dir), ["settings.json"]);
});

test("atomic save retries sharing errors, leaves old value intact on persistent error and removes its tmp", t => {
  const { dir, file } = fixture(t);
  fs.writeFileSync(file, JSON.stringify(original));
  const rename = fs.renameSync;
  let calls = 0;
  let alwaysFail = false;
  t.mock.method(fs, "renameSync", (from, to) => {
    if (to === file && (alwaysFail || calls++ < 2)) throw errorWith("EPERM");
    return rename(from, to);
  });
  writeJsonAtomic(file, { kept: true });
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), { kept: true });
  alwaysFail = true;
  assert.throws(() => writeJsonAtomic(file, { lost: true }), { code: "EPERM" });
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), { kept: true });
  assert.deepEqual(fs.readdirSync(dir), ["settings.json"]);
});

test("non-sharing rename failure is not retried", t => {
  const { dir, file } = fixture(t);
  fs.writeFileSync(file, JSON.stringify(original));
  let calls = 0;
  t.mock.method(fs, "renameSync", () => { calls++; throw errorWith("EIO"); });
  assert.throws(() => writeJsonAtomic(file, { lost: true }), { code: "EIO" });
  assert.equal(calls, 1);
  assert.deepEqual(fs.readdirSync(dir), ["settings.json"]);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), original);
});
