const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { performance } = require("node:perf_hooks");
const { AntigravityWatcher } = require("../src/antigravity-watcher");

const CONVERSATION_COUNT = 640;
const STEPS_PER_CONVERSATION = 4;

const INITIAL_ROW = JSON.stringify({
  step_index: 1,
  type: "USER_INPUT",
  status: "DONE",
  created_at: "2026-01-01T00:00:00Z",
  content: "initial seed",
}) + "\n";

function spyFsTraversal(t) {
  const visitedDirs = [];
  const statPaths = [];
  const origReaddirSync = fs.readdirSync;
  const origReaddirAsync = fs.promises.readdir;
  const origStatSync = fs.statSync;
  const origLstatSync = fs.lstatSync;
  const origStatAsync = fs.promises.stat;

  t.mock.method(fs, "readdirSync", function patchedReaddirSync(target, ...rest) {
    visitedDirs.push(String(target));
    return origReaddirSync.call(this, target, ...rest);
  });
  t.mock.method(fs.promises, "readdir", function patchedReaddirAsync(target, ...rest) {
    visitedDirs.push(String(target));
    return origReaddirAsync.call(this, target, ...rest);
  });
  t.mock.method(fs, "statSync", function patchedStatSync(target, ...rest) {
    statPaths.push(String(target));
    return origStatSync.call(this, target, ...rest);
  });
  t.mock.method(fs, "lstatSync", function patchedLstatSync(target, ...rest) {
    statPaths.push(String(target));
    return origLstatSync.call(this, target, ...rest);
  });
  t.mock.method(fs.promises, "stat", function patchedStatAsync(target, ...rest) {
    statPaths.push(String(target));
    return origStatAsync.call(this, target, ...rest);
  });

  return {
    reset() {
      visitedDirs.length = 0;
      statPaths.length = 0;
    },
    get readdirCount() {
      return visitedDirs.length;
    },
    get statCount() {
      return statPaths.length;
    },
    unrelatedDirs() {
      return visitedDirs.filter((dir) => /(?:^|[\\/])(?:steps|tasks|scratch)(?:$|[\\/])/i.test(dir));
    },
  };
}

function mockNativeWatch(t) {
  const handles = [];
  t.mock.method(fs, "watch", (root, _options, notify) => {
    const handle = Object.assign(new EventEmitter(), {
      root,
      notify,
      closed: false,
      close() {
        this.closed = true;
      },
    });
    handles.push(handle);
    return handle;
  });
  return handles;
}

describe("AntigravityWatcher 640-conversation scale regression (#50)", () => {
  let root;
  const transcripts = [];

  before(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-agy-scale-"));
    for (let i = 0; i < CONVERSATION_COUNT; i += 1) {
      const convDir = path.join(root, `conv-${String(i).padStart(4, "0")}`);
      const logsDir = path.join(convDir, ".system_generated", "logs");
      fs.mkdirSync(logsDir, { recursive: true });
      const transcript = path.join(logsDir, "transcript.jsonl");
      fs.writeFileSync(transcript, INITIAL_ROW);
      transcripts.push(transcript);

      for (let step = 1; step <= STEPS_PER_CONVERSATION; step += 1) {
        const stepDir = path.join(convDir, ".system_generated", "steps", String(step));
        fs.mkdirSync(stepDir, { recursive: true });
        fs.writeFileSync(path.join(stepDir, "output.txt"), `step ${step}`);
      }
      const scratchDir = path.join(convDir, "scratch");
      fs.mkdirSync(scratchDir, { recursive: true });
      fs.writeFileSync(path.join(scratchDir, "note.txt"), "scratch");
    }
  });

  after(() => {
    if (root && fs.existsSync(root)) {
      assert.ok(fs.realpathSync(root).startsWith(fs.realpathSync(os.tmpdir()) + path.sep));
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("seeds 640 conversations in a single root readdir without descending into steps or scratch", (t) => {
    const handles = mockNativeWatch(t);
    const spy = spyFsTraversal(t);

    const watcher = new AntigravityWatcher({ roots: [root], pollMs: 60_000 });
    t.after(() => watcher.stop());

    const startMs = performance.now();
    watcher.start();
    const seedDurationMs = performance.now() - startMs;

    assert.equal(handles.length, 1);
    assert.equal(watcher.offsets.size, CONVERSATION_COUNT);
    assert.deepEqual(
      spy.unrelatedDirs(),
      [],
      `initial seed descended into unrelated subdirectories (${spy.unrelatedDirs().length} calls, ${seedDurationMs.toFixed(1)}ms)`
    );
    assert.equal(
      spy.readdirCount,
      1,
      `expected 1 root readdir for 640 conversations, got ${spy.readdirCount} (${seedDurationMs.toFixed(1)}ms)`
    );
  });

  it("ignores unrelated step and scratch rename bursts without rescanning or statting 640 conversations", (t) => {
    const handles = mockNativeWatch(t);
    const spy = spyFsTraversal(t);

    const watcher = new AntigravityWatcher({ roots: [root], pollMs: 60_000 });
    t.after(() => watcher.stop());
    watcher.start();

    spy.reset();
    const startMs = performance.now();
    for (let round = 0; round < 5; round += 1) {
      handles[0].notify("rename", path.join("conv-0000", ".system_generated", "steps", "1", "output.txt"));
      handles[0].notify("rename", path.join("conv-0001", "scratch", "note.txt"));
      watcher.poll();
    }
    const elapsedMs = performance.now() - startMs;

    assert.deepEqual(spy.unrelatedDirs(), []);
    assert.equal(
      spy.readdirCount,
      0,
      `unrelated rename bursts rescanned root ${spy.readdirCount} time(s) (${elapsedMs.toFixed(1)}ms)`
    );
    assert.equal(
      spy.statCount,
      0,
      `unrelated rename bursts statted ${spy.statCount} file(s) (${elapsedMs.toFixed(1)}ms)`
    );
  });

  it("detects live appends and a 641st new session with a dotted ID via single-session checks", (t) => {
    const handles = mockNativeWatch(t);
    const spy = spyFsTraversal(t);

    const watcher = new AntigravityWatcher({ roots: [root], pollMs: 60_000, quietMs: 60_000 });
    t.after(() => watcher.stop());

    const userMessages = [];
    const toolActivities = [];
    const agentMessages = [];
    watcher.on("user-message", (message) => userMessages.push(message));
    watcher.on("tool-activity", (activity) => toolActivities.push(activity));
    watcher.on("agent-message", (message) => agentMessages.push(message));

    watcher.start();
    spy.reset();

    const targetTranscript = transcripts[320];
    const freshConvDir = path.join(root, "conv.0640");
    t.after(() => {
      fs.writeFileSync(targetTranscript, INITIAL_ROW);
      fs.rmSync(freshConvDir, { recursive: true, force: true });
    });

    fs.appendFileSync(
      targetTranscript,
      [
        JSON.stringify({
          step_index: 2,
          type: "USER_INPUT",
          status: "DONE",
          created_at: "2026-01-01T00:01:00Z",
          content: "check issue 50",
        }),
        JSON.stringify({
          step_index: 3,
          type: "RUN_COMMAND",
          status: "DONE",
          created_at: "2026-01-01T00:01:01Z",
          content: "npm test",
        }),
      ].join("\n") + "\n"
    );
    handles[0].notify("change", path.relative(root, targetTranscript));
    watcher.poll();

    assert.deepEqual(userMessages, ["check issue 50"]);
    assert.equal(toolActivities.length, 1);
    assert.equal(toolActivities[0].command, "npm test");
    assert.equal(spy.readdirCount, 0);
    assert.equal(spy.statCount, 1);

    const freshLogs = path.join(freshConvDir, ".system_generated", "logs");
    fs.mkdirSync(freshLogs, { recursive: true });
    const freshTranscript = path.join(freshLogs, "transcript.jsonl");
    fs.writeFileSync(
      freshTranscript,
      JSON.stringify({
        step_index: 1,
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-01-01T00:02:00Z",
        content: "fresh conversation reply",
      }) + "\n"
    );
    handles[0].notify("rename", "conv.0640");
    watcher.poll();

    assert.deepEqual(agentMessages, ["fresh conversation reply"]);
    assert.equal(watcher.offsets.size, CONVERSATION_COUNT + 1);
    assert.equal(spy.readdirCount, 0);
    assert.deepEqual(spy.unrelatedDirs(), []);
  });

  it("keeps repeated reconciliation scans bounded to one root readdir per pass across 640 conversations", (t) => {
    mockNativeWatch(t);
    const spy = spyFsTraversal(t);

    const watcher = new AntigravityWatcher({ roots: [root], pollMs: 60_000 });
    t.after(() => watcher.stop());
    watcher.start();

    let now = Date.now();
    watcher.fileIndex.now = () => now;
    spy.reset();

    const startMs = performance.now();
    for (let round = 0; round < 5; round += 1) {
      now += watcher.fileIndex.reconcileMs + 1;
      watcher.poll();
    }
    const elapsedMs = performance.now() - startMs;

    assert.deepEqual(spy.unrelatedDirs(), []);
    assert.equal(
      spy.readdirCount,
      5,
      `expected exactly 1 root readdir per reconcile (5 total), got ${spy.readdirCount} (${elapsedMs.toFixed(1)}ms)`
    );
  });
});
