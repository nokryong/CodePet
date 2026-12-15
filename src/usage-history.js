const { Worker } = require("node:worker_threads");
const path = require("node:path");

// The popup can request a snapshot but cannot choose file paths, accounts or SQL.
function createUsageHistory({ getProfiles = () => ({}), cacheFile, workerOptions = {} } = {}) {
  let pending, cancel;
  function load() {
    if (pending) return pending;
    pending = new Promise(resolve => {
      const profiles = {};
      const saved = getProfiles();
      for (const id of ["codex", "claude"]) {
        profiles[id] = (saved[id] || []).map(({ key, label, email }) => ({ key, label: label || email || null }));
      }
      const worker = new Worker(path.join(__dirname, "usage-history-worker.js"), {
        workerData: { ...workerOptions, profiles, cacheFile },
      });
      let done = false;
      const timeout = setTimeout(() => finish({ ok: false }), 5 * 60 * 1000);
      function finish(data) {
        if (done) return;
        done = true;
        clearTimeout(timeout);
        void worker.terminate();
        resolve(data);
      }
      cancel = () => finish({ ok: false });
      worker.once("message", finish);
      worker.once("error", cancel);
      worker.once("exit", cancel);
    }).catch(() => ({ ok: false })).finally(() => { pending = null; cancel = null; });
    return pending;
  }
  return { load, dispose() { cancel?.(); } };
}

module.exports = { createUsageHistory };
