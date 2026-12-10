const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const childProcess = require('node:child_process');
const { acquireWriter } = require('../src/chat/chat-writer-lock');
const { ChatStore } = require('../src/chat/chat-store');

function root(t) {
  // macOS maps the temp folder through a symlink; the lock uses the real path.
  const value = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codepet-writer-')));
  t.after(() => fs.rmSync(value, { recursive: true, force: true }));
  return value;
}

for (const owner of [
  { hostname: 'foreign-' + os.hostname(), pid: 2147483000, token: 'foreign-owner' },
  { pid: 2147483000, token: 'legacy-owner' },
]) {
  test('does not probe or reclaim a foreign/unknown host lock: ' + owner.token, t => {
    const dir = root(t), file = path.join(dir, '.writer-lock');
    const before = JSON.stringify(owner); fs.writeFileSync(file, before);
    let probes = 0;
    t.mock.method(process, 'kill', () => { probes++; throw Object.assign(new Error('not local'), { code: 'ESRCH' }); });
    assert.throws(() => acquireWriter(dir), /소유 호스트/);
    assert.equal(probes, 0);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
    assert.deepEqual(fs.readdirSync(dir), ['.writer-lock']);
  });
}

test('same-host live writer stays locked and dead writer can be recovered', t => {
  const dir = root(t), file = path.join(dir, '.writer-lock');
  const release = acquireWriter(dir);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).hostname, os.hostname());
  assert.throws(() => acquireWriter(dir), /writer/);
  release();
  fs.writeFileSync(file, JSON.stringify({ hostname: os.hostname(), pid: 2147483000, token: 'dead' }));
  t.mock.method(process, 'kill', () => { throw Object.assign(new Error('dead'), { code: 'ESRCH' }); });
  const recovered = acquireWriter(dir);
  assert.notEqual(JSON.parse(fs.readFileSync(file, 'utf8')).token, 'dead');
  recovered(); assert.deepEqual(fs.readdirSync(dir), []);
});

test('Windows recovers a recycled PID and keeps a matching or unverified writer', { skip: process.platform !== 'win32' }, t => {
  const dir = root(t), file = path.join(dir, '.writer-lock');
  const pid = 2147483000;
  const startedAt = '2026-12-01T13:10:00.1234567Z';
  const owner = { hostname: os.hostname(), pid, token: 'fixture', startedAt };
  let reportedStart = startedAt;
  t.mock.method(process, 'kill', () => true);
  const execFileSync = childProcess.execFileSync;
  t.mock.method(childProcess, 'execFileSync', (executable, args, options) => {
    if (!args.at(-1).includes(`-Id ${pid} `)) return execFileSync(executable, args, options);
    if (!reportedStart) throw new Error('Cannot read creation time');
    return reportedStart;
  });
  fs.writeFileSync(file, JSON.stringify(owner));
  assert.throws(() => acquireWriter(dir), /다른 writer/);
  reportedStart = null;
  assert.throws(() => acquireWriter(dir), /다른 writer/);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), owner);
  reportedStart = '2026-12-02T00:09:51.5618243Z';
  const release = acquireWriter(dir);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).pid, process.pid);
  release();
});

test('Windows recovers a legacy lock from before boot and preserves a current boot lock', { skip: process.platform !== 'win32' }, t => {
  const dir = root(t), file = path.join(dir, '.writer-lock');
  const pid = 2147483000;
  const now = Date.now();
  const bootUptime = 60;
  const execFileSync = childProcess.execFileSync;
  t.mock.method(process, 'kill', () => true);
  t.mock.method(os, 'uptime', () => bootUptime);
  t.mock.method(childProcess, 'execFileSync', (executable, args, options) =>
    args.at(-1).includes(`-Id ${pid} `) ? new Date(now - 30000).toISOString() : execFileSync(executable, args, options));
  fs.writeFileSync(file, JSON.stringify({ hostname: os.hostname(), pid, token: 'legacy' }));
  assert.throws(() => acquireWriter(dir), /다른 writer/);
  const statSync = fs.statSync;
  t.mock.method(fs, 'statSync', (target, ...args) => {
    if (target === file) return { birthtimeMs: now - 120000, mtimeMs: now - 120000 };
    return statSync(target, ...args);
  });
  const release = acquireWriter(dir);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).pid, process.pid);
  release();
});

for (const code of ['ENOTSUP', 'EPERM']) {
  test('unsupported hardlinks fail closed without changing stored data: ' + code, t => {
    const dir = root(t); fs.writeFileSync(path.join(dir, 'sentinel'), 'unchanged');
    t.mock.method(fs, 'linkSync', () => { throw Object.assign(new Error('fixture'), { code }); });
    assert.throws(() => new ChatStore({ root: dir }).init(), error => /하드 링크/.test(error.message) && error.cause.code === code);
    assert.deepEqual(fs.readdirSync(dir), ['sentinel']);
    assert.equal(fs.readFileSync(path.join(dir, 'sentinel'), 'utf8'), 'unchanged');
  });
}

test('recovers empty or truncated JSON locks and preserves unknown plain-text lock files', t => {
  const dir = root(t), file = path.join(dir, '.writer-lock');
  for (const corrupt of ['', '   \n', '{"hostname":"' + os.hostname()]) {
    fs.writeFileSync(file, corrupt);
    const release = acquireWriter(dir);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).pid, process.pid);
    release();
    assert.deepEqual(fs.readdirSync(dir), []);
  }

  fs.writeFileSync(file, 'external-lock-format');
  assert.throws(() => acquireWriter(dir), /소유 호스트/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'external-lock-format');
});

test('recovers a pre-boot lock with startedAt even when process start lookup fails', t => {
  const dir = root(t), file = path.join(dir, '.writer-lock');
  const pid = 2147483000;
  const now = Date.now();
  const owner = {
    hostname: os.hostname(),
    pid,
    token: 'vm-reboot-stale',
    startedAt: new Date(now - 180000).toISOString(),
  };
  fs.writeFileSync(file, JSON.stringify(owner));
  t.mock.method(process, 'kill', () => true);
  t.mock.method(os, 'uptime', () => 60);
  const execFileSync = childProcess.execFileSync;
  t.mock.method(childProcess, 'execFileSync', (executable, args, options) => {
    if (args.at(-1).includes(`-Id ${pid} `)) throw new Error('Access is denied');
    return execFileSync(executable, args, options);
  });
  const statSync = fs.statSync;
  t.mock.method(fs, 'statSync', (target, ...args) => {
    if (target === file) return { birthtimeMs: now - 120000, mtimeMs: now - 120000 };
    return statSync(target, ...args);
  });

  const release = acquireWriter(dir);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).pid, process.pid);
  release();
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('recovers when a corrupt .writer-lock.recovery file was left behind', t => {
  const dir = root(t);
  const file = path.join(dir, '.writer-lock');
  const recovery = path.join(dir, '.writer-lock.recovery');
  fs.writeFileSync(file, JSON.stringify({ hostname: os.hostname(), pid: 2147483000, token: 'dead' }));
  fs.writeFileSync(recovery, '');
  t.mock.method(process, 'kill', () => { throw Object.assign(new Error('dead'), { code: 'ESRCH' }); });

  const release = acquireWriter(dir);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).pid, process.pid);
  assert.equal(fs.existsSync(recovery), false);
  release();
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('retries cleanly if the previous lock disappears right after EEXIST', t => {
  const dir = root(t), file = path.join(dir, '.writer-lock');
  fs.writeFileSync(file, JSON.stringify({ hostname: os.hostname(), pid: 2147483000, token: 'vanishing' }));
  const readFileSync = fs.readFileSync;
  let injected = false;
  t.mock.method(fs, 'readFileSync', (target, ...args) => {
    if (!injected && target === file) {
      injected = true;
      fs.unlinkSync(file);
      throw Object.assign(new Error('gone'), { code: 'ENOENT' });
    }
    return readFileSync(target, ...args);
  });

  const release = acquireWriter(dir);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).pid, process.pid);
  release();
  assert.deepEqual(fs.readdirSync(dir), []);
});
