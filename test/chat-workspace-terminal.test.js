const assert = require("node:assert/strict");
const { EventEmitter, once } = require("node:events");
const test = require("node:test");
const { startWorkspaceTerminal } = require("../src/chat/chat-workspace-terminal");

test("interactive terminal applies backpressure and delivers the last output before exit", async () => {
  const ptyEvents = new EventEmitter();
  const terminalEvents = new EventEmitter();
  const operations = [];
  const subscribe = (name) => (listener) => {
    ptyEvents.on(name, listener);
    return { dispose: () => ptyEvents.off(name, listener) };
  };
  const workspace = process.cwd();
  const terminal = startWorkspaceTerminal(workspace, { cols: 80, rows: 24 }, (event) => {
    terminalEvents.emit("batch", event);
  }, () => ({
    spawn(_shell, _args, options) {
      assert.equal(options.cwd, workspace);
      assert.equal(options.name, "xterm-256color");
      assert.equal(options.cols, 80);
      assert.equal(options.rows, 24);
      return {
        cols: 80, rows: 24,
        onData: subscribe("data"), onExit: subscribe("exit"),
        pause: () => operations.push("pause"), resume: () => operations.push("resume"),
        write: (text) => operations.push(text), resize: (cols, rows) => operations.push([cols, rows]),
      };
    },
  }));

  try {
    terminal.resize(80, 24);
    terminal.resize(100, 30);
    terminal.write("\u0003");
    assert.throws(() => terminal.resize(0, 100), /크기/);
    assert.throws(() => terminal.write("x".repeat(32769)), /입력/);
    const first = once(terminalEvents, "batch");
    ptyEvents.emit("data", "prompt");
    ptyEvents.emit("data", "> ");
    assert.deepEqual(await first, [{ text: "prompt> ", sequence: 1 }]);

    const output = "x".repeat(64 * 1024);
    ptyEvents.emit("data", output);
    terminal.acknowledge(123);
    assert.deepEqual(operations, [[100, 30], "\u0003", "pause"]);
    const second = once(terminalEvents, "batch");
    terminal.acknowledge(1);
    assert.deepEqual(await second, [{ text: output, sequence: 2 }]);
    const third = once(terminalEvents, "batch");
    terminal.acknowledge(2);
    assert.equal(operations.at(-1), "resume");
    ptyEvents.emit("data", "last output");
    ptyEvents.emit("exit", { exitCode: 7 });
    assert.deepEqual(await third, [{ text: "last output", sequence: 3 }]);
    const last = once(terminalEvents, "batch");
    terminal.acknowledge(3);
    assert.deepEqual(await last, [{ done: true, code: 7 }]);
  } finally {
    terminal.stop();
  }
  assert.equal(ptyEvents.listenerCount("data"), 0);
  assert.equal(ptyEvents.listenerCount("exit"), 0);
});

test("a missing native PTY leaves the existing command runner available", () => {
  const error = new Error("native binding not available");
  const terminal = startWorkspaceTerminal(process.cwd(), { cols: 80, rows: 24 }, () => {}, () => { throw error; });
  assert.deepEqual(terminal, { fallback: true, error });
});

test("Windows releases an idle terminal's transport even when close precedes its first output", { skip: process.platform !== "win32" }, () => {
  const operations = [];
  const listener = () => ({ dispose() {} });
  const pty = {
    _isReady: false,
    _agent: {
      kill: () => operations.push("kill"),
      inSocket: { destroy: () => operations.push("close-input") },
      _conoutSocketWorker: { dispose: () => operations.push("release-worker") },
    },
    onData: listener,
    onExit: listener,
    destroy: () => operations.push("deferred-close"),
  };
  const terminal = startWorkspaceTerminal(process.cwd(), { cols: 80, rows: 24 }, () => {}, () => ({ spawn: () => pty }));
  terminal.stop();
  terminal.stop();
  assert.deepEqual(operations, ["kill", "close-input", "release-worker"]);
});
