const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { CodexWindowsSandboxState } = require("../src/chat/codex-windows-sandbox");
const files = [".sandbox-secrets/sandbox_users.json", ".sandbox/setup_marker.json"];
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-sandbox-state-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, "source"), home = path.join(root, "profile");
  fs.mkdirSync(source); fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, "auth.json"), "separate-account");
  const seed = () => files.forEach(name => {
    fs.mkdirSync(path.dirname(path.join(source, name)), { recursive: true });
    fs.writeFileSync(path.join(source, name), "machine-state-fixture");
  });
  const calls = [];
  const run = (shell, argv, options) => {
    calls.push({ shell, argv, options });
    for (const name of files) {
      fs.mkdirSync(path.dirname(path.join(home, name)), { recursive: true });
      fs.copyFileSync(path.join(source, name), path.join(home, name));
    }
  };
  return { source, home, seed, calls, run };
}
test("only machine state is synchronized, unchanged calls are cheap, and rotations invalidate the cache", t => {
  const f = fixture(t); f.seed();
  const state = new CodexWindowsSandboxState({ platform: "win32", run: f.run });
  state.prepare(f.home, f.source); state.prepare(f.home, f.source);
  assert.equal(f.calls.length, 1);
  fs.writeFileSync(path.join(f.source, files[0]), "rotated-machine-state-fixture");
  state.prepare(f.home, f.source);
  assert.equal(f.calls.length, 2);
  assert.equal(fs.readFileSync(path.join(f.home, files[0]), "utf8"), "rotated-machine-state-fixture");
  assert.equal(fs.readFileSync(path.join(f.home, "auth.json"), "utf8"), "separate-account");
  assert.ok(!f.calls[0].argv.join(" ").includes("machine-state-fixture"));
});
test("reparse points are rejected before copying protected sandbox state", t => {
  const f = fixture(t); f.seed();
  fs.symlinkSync(path.join(f.source, ".sandbox"), path.join(f.home, ".sandbox"), process.platform === "win32" ? "junction" : "dir");
  const state = new CodexWindowsSandboxState({ platform: "win32", run: f.run });
  assert.throws(() => state.prepare(f.home, f.source), /실제 폴더/);
  assert.equal(f.calls.length, 0);
});
test("fresh Windows homes initialize the canonical sandbox once before syncing participants", async t => {
  const f = fixture(t); let initializations = 0;
  const state = new CodexWindowsSandboxState({ platform: "win32", run: f.run, bootstrap: input => {
    initializations++;
    assert.ok(input.argv.includes(":read-only"));
    assert.ok(!input.argv.some(arg => /bypass|unelevated/.test(arg)));
    return { promise: new Promise(resolve => setTimeout(() => {
      if (input.env.CODEX_HOME === f.source) f.seed();
      else assert.ok(fs.existsSync(path.join(input.env.CODEX_HOME, files[0])));
      resolve({ ok: true, text: "CODEPET_SANDBOX_READY" });
    }, 5)) };
  } });
  const ensure = () => state.ensure(f.home, f.source, { commandPath: "codex" }, "workspace", ":read-only", {});
  await Promise.all([ensure(), ensure()]);
  assert.equal(initializations, 2);
  assert.equal(f.calls.length, 1);
});
test("non-Windows hosts skip sandbox synchronization", async () => {
  const state = new CodexWindowsSandboxState({ platform: "linux", run: () => { throw new Error("must not run"); } });
  await state.ensure("missing", "missing", null, null);
});

test("manual diagnostics rerun a cached check and bound subprocess time", async t => {
  const f = fixture(t);
  const calls = [];
  const state = new CodexWindowsSandboxState({ platform: "win32", bootstrap: input => {
    calls.push(input);
    return { promise: Promise.resolve({ ok: true, text: "CODEPET_SANDBOX_READY" }) };
  } });
  const args = [f.home, { commandPath: "codex" }, "workspace", ":workspace", {}];
  await state.verify(...args);
  await state.verify(...args);
  assert.equal(calls.length, 1);
  await state.verify(...args, { force: true, timeoutMs: 15000 });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].timeoutMs, 15000);
  assert.deepEqual(calls[1].argv, ["sandbox", "--include-managed-config", "--permission-profile", ":workspace", "--", "cmd.exe", "/d", "/c", "echo", "CODEPET_SANDBOX_READY"]);
});

test("shell diagnostics retain the actual Windows service failure reported on stderr", async t => {
  const f = fixture(t);
  const state = new CodexWindowsSandboxState({ platform: "win32", bootstrap: () => ({
    promise: Promise.resolve({ ok: false, diagnostics: {
      stderrTail: "windows sandbox failed: app runtime provisioning service is unavailable; refusing helper fallback",
    } }),
  }) });
  await assert.rejects(state.verify(f.home, { commandPath: "codex" }, "workspace", ":read-only", {}),
    /서비스에 연결하지 못했습니다.*app runtime provisioning service is unavailable/);
});

test("a working native sandbox without legacy machine credentials needs no state copying", async t => {
  const f = fixture(t); let calls = 0;
  const state = new CodexWindowsSandboxState({ platform: "win32", run: () => { throw new Error("must not copy"); }, bootstrap: () => {
    calls++; return { promise: Promise.resolve({ ok: true, text: "CODEPET_SANDBOX_READY" }) };
  } });
  await state.ensure(f.home, f.source, { commandPath: "codex" }, "workspace", ":read-only", {});
  await state.ensure(f.home, f.source, { commandPath: "codex" }, "workspace", ":read-only", {});
  assert.equal(calls, 2);
});

test("registered Core checks each participant and permission profile, retries failures, and skips legacy credential copies", async t => {
  const f = fixture(t); f.seed();
  const other = path.join(f.source, "second-home");
  fs.mkdirSync(other);
  let broken = true;
  const calls = [];
  const state = new CodexWindowsSandboxState({ platform: "win32", run: f.run, bootstrap: input => {
    calls.push([input.env.CODEX_HOME, input.argv[3]]);
    const result = broken && input.env.CODEX_HOME === other
      ? { ok: false, error: "app runtime provisioning service is unavailable; refusing helper fallback" }
      : { ok: true, text: "CODEPET_SANDBOX_READY" };
    return { promise: Promise.resolve(result) };
  } });
  const env = { CODEX_WINDOWS_REGISTERED_CORE: "1" };
  const check = (home, profile) => state.ensure(home, f.source, { commandPath: "codex" }, "workspace", profile, env);
  await check(f.home, ":workspace");
  await assert.rejects(check(other, ":workspace"), /서비스에 연결하지 못했습니다/);
  broken = false;
  await check(other, ":workspace");
  await check(other, ":read-only");
  await check(other, ":workspace");
  assert.deepEqual(calls, [[f.home, ":workspace"], [other, ":workspace"], [other, ":workspace"], [other, ":read-only"]]);
  assert.equal(f.calls.length, 0);
});
