const test = require("node:test");
const assert = require("node:assert/strict");
const { taskbarRows, createTaskbar } = require("../src/windows-taskbar");

test("hidden taskbar starts no process and rapid hide/show waits for the old host to exit", (t) => {
  const { EventEmitter } = require("node:events");
  const { PassThrough } = require("node:stream");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const hosts = [];
  const bar = createTaskbar({ platform: "win32", visible: false, onClick() {}, spawnProcess: () => {
    const host = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill() { this.killed = true; } });
    hosts.push(host);
    return host;
  } });
  assert.equal(hosts.length, 0);
  bar.setVisible(true);
  assert.equal(hosts.length, 1);
  bar.setVisible(false);
  assert.equal(hosts[0].stdin.writableEnded, true);
  bar.setVisible(true);
  assert.equal(hosts.length, 1);
  hosts[0].emit("close");
  assert.equal(hosts.length, 2);
  t.mock.timers.tick(2000);
  assert.equal(hosts[0].killed, undefined);
  bar.dispose();
  hosts[1].emit("close");
  t.mock.timers.tick(10000);
  assert.equal(hosts.length, 2);
});
test("taskbar protocol contains no credentials or account identity and preserves unknown values", () => {
  const rows = taskbarRows({ providers: [
    { label: "Codex", account: "private@example.com", token: "secret", connected: true, gauges: [{ usedPercent: null }] },
    { label: "Claude", connected: true, stale: true, gauges: [{ usedPercent: 22 }, { usedPercent: 87.6 }] },
    { label: "AGY", connected: false, gauges: [{ usedPercent: 99 }] },
  ] });
  assert.deepEqual(rows, [{ label: "Codex", remainingPercent: null, stale: false }, { label: "Claude", remainingPercent: 12, stale: true }]);
});
test("taskbar displays the smallest remaining quota, including zero and full balances", () => {
  const rows = taskbarRows({ providers: [0, 23, 100, -10, 120].map((usedPercent) => ({ label: "Codex", connected: true, gauges: [{ usedPercent }] })) });
  assert.deepEqual(rows.map((row) => row.remainingPercent), [100, 77, 0, 100]);
  assert.equal(taskbarRows({ providers: [{ label: "AGY", connected: true, gauges: [{ usedPercent: 120 }] }] })[0].remainingPercent, 0);
  const agy = { label: "AGY", connected: true, gauges: [{ usedPercent: 42 }, { usedPercent: 97, optional: true }] };
  assert.equal(taskbarRows({ providers: [agy] })[0].remainingPercent, 58);
  assert.equal(taskbarRows({ providers: [{ ...agy, gauges: agy.gauges.slice(1) }] })[0].remainingPercent, null);
});
test("filter unavailable balances before limiting taskbar slots, without hiding zero or stale balances", () => {
  const snapshot = { providers: [null, 0, 75, 30, 20].map((remaining, index) => ({
    label: "P" + index, connected: true, stale: index === 2,
    gauges: remaining === null ? [] : [{ usedPercent: 100 - remaining }],
  })) };
  assert.deepEqual(taskbarRows(snapshot).map(row => row.remainingPercent), [null, 0, 75, 30]);
  assert.deepEqual(taskbarRows(snapshot, { taskbarHideUnavailable: true }).map(row => row.remainingPercent), [0, 75, 30, 20]);
  assert.equal(taskbarRows(snapshot, { taskbarHideUnavailable: true })[1].stale, true);
  assert.equal(taskbarRows({ providers: [snapshot.providers[0]] }, { taskbarHideUnavailable: true }).length, 0);
});

test("the taskbar host can hide/restore the icon and unknown rows independently at runtime", () => {
  const { EventEmitter } = require("node:events");
  const { PassThrough, Writable } = require("node:stream");
  const lines = [];
  const host = Object.assign(new EventEmitter(), {
    stdin: new Writable({ write(chunk, encoding, done) { lines.push(String(chunk)); done(); } }),
    stdout: new PassThrough(), stderr: new PassThrough(), kill() {},
  });
  const options = { taskbarHideIcon: true, taskbarHideUnavailable: false };
  const snapshot = { providers: [{ label: "Unknown", connected: true }, { label: "Known", connected: true, gauges: [{ usedPercent: 100 }] }] };
  const bar = createTaskbar({ platform: "win32", preferences: options, spawnProcess: () => host });
  const last = () => JSON.parse(lines.at(-1));
  assert.equal(last().hideIcon, true, "start with the saved icon setting");
  try {
    bar.update(snapshot);
    assert.equal(last().hideIcon, true);
    assert.deepEqual(last().rows.map(row => row.label), ["Unknown", "Known"]);
    bar.update(snapshot, { taskbarHideIcon: false, taskbarHideUnavailable: true });
    assert.equal(last().hideIcon, false);
    assert.equal(last().rows[0].remainingPercent, 0);
    assert.equal(last().rows.length, 1);
    assert.doesNotMatch(last().tooltip, /Unknown/);
    bar.update(snapshot, { taskbarHideIcon: false, taskbarHideUnavailable: false });
    assert.match(last().tooltip, /Unknown/);
  } finally {
    bar.dispose();
    host.emit("close");
  }
});

test("non-Windows platforms never launch a floating bar", () => {
  const bar = createTaskbar({ platform: "linux", onClick() { throw new Error("unexpected"); } });
  bar.update({ providers: [] }); bar.setVisible(true); assert.equal(bar.getBounds(), null); bar.dispose();
});

test("native renderer submits a clickable, theme-aware quota surface to a hidden layered child", { skip: process.platform !== "win32", timeout: 30000 }, () => {
  const { execFileSync } = require("node:child_process");
  const path = require("node:path");
  const output = execFileSync(path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Sta", "-File", path.join(__dirname, "../scripts/test-taskbar-renderer.ps1")],
    { windowsHide: true, encoding: "utf8", timeout: 25000 });
  assert.match(output, /PASS: hidden layered child, native surface submitted/);
});
