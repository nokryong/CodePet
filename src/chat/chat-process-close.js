// A background command can inherit the CLI's pipes. Node emits "exit" for
// the CLI itself, but "close" may then be hours away. Allow pending output
// to drain, and only release our own pipe handles if the deadline expires.
const PIPE_GRACE_MS = 1000;

function watchProcessClose(child, onClose) {
  let timer;
  let drained = false;
  let exited = false;
  let resolveExit;
  const exit = new Promise(resolve => { resolveExit = resolve; });

  function markExited() {
    exited = true;
    resolveExit(true);
  }

  function drain(code) {
    if (drained) return;
    drained = true;
    clearTimeout(timer);
    onClose(code);
  }

  function release(code = child.exitCode) {
    if (drained) return;
    child.stdin?.destroy();
    child.stdout?.destroy();
    child.stderr?.destroy();
    if (!exited) child.unref?.();
    drain(code);
  }

  child.once("exit", code => {
    markExited();
    if (drained) return;
    timer = setTimeout(() => release(code), PIPE_GRACE_MS);
    child.stdout?.resume();
    child.stderr?.resume();
  });
  child.once("close", code => {
    markExited();
    drain(code);
  });

  return {
    get exited() { return exited; },
    release,
    async waitForExit(ms = PIPE_GRACE_MS, interrupt) {
      if (exited) return true;
      let deadline;
      try {
        const timeout = new Promise(resolve => { deadline = setTimeout(resolve, ms); });
        await Promise.race(interrupt ? [exit, timeout, interrupt] : [exit, timeout]);
        return exited;
      } finally { clearTimeout(deadline); }
    },
  };
}

module.exports = { watchProcessClose };
