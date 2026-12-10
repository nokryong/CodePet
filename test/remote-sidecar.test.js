const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const path = require("node:path");
const { PassThrough } = require("node:stream");
const test = require("node:test");
const { createRemoteSidecarFactory } = require("../src/remote-sidecar");

test("sidecar keeps the bridge secret off its command line and rejects forged login URLs", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.kill = () => {
    child.stdout.end();
    child.emit("close", 0, null);
  };
  const stateDir = path.resolve("fixture");
  const secret = "private bridge fixture";
  const factory = createRemoteSidecarFactory({ stateDir, executable: process.execPath, spawnProcess(file, args, opts) {
    assert.equal(file, process.execPath);
    assert.deepEqual(args, ["--state-dir", stateDir, "--hostname", "codepet-test", "--bridge-port", "12345"]);
    assert.equal(opts.env.CODEPET_REMOTE_BRIDGE_SECRET, secret);
    assert.equal(opts.windowsHide, true);
    setImmediate(() => child.emit("spawn"));
    return child;
  } });
  const sidecar = factory({ bridgePort: 12345, secret, hostname: "codepet-test" });
  const states = [];
  sidecar.on("status", (state) => states.push(state));
  await sidecar.start();
  child.stdout.write('{"state":"NeedsLogin","authUrl":"https://login.tailscale.com.example.com/a/invalid"}\n');
  child.stdout.write('{"state":"NeedsLogin","authUrl":"https://login.tailscale.com/a/fixture"}\n');
  child.stdout.write('{"state":"Running","host":"codepet.example.ts.net","login":"user@example.com"}\n');
  await sidecar.stop();
  assert.deepEqual(states, [
    { state: "NeedsLogin" },
    { state: "NeedsLogin", authUrl: "https://login.tailscale.com/a/fixture" },
    { state: "Running", host: "codepet.example.ts.net", login: "user@example.com" },
  ]);
});

test("desktop requests reach only the sidecar loopback and require its current port", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.kill = () => child.emit("close", 0, null);
  const factory = createRemoteSidecarFactory({
    stateDir: path.resolve("fixture"), executable: process.execPath,
    spawnProcess() {
      setImmediate(() => child.emit("spawn"));
      return child;
    },
    fetchImpl(url, options) {
      assert.equal(url, "http://127.0.0.1:47111/peers");
      assert.equal(options.headers.get("X-CodePet-Sidecar"), "local-secret");
      assert.equal(options.redirect, "error");
      return Promise.resolve(Response.json({ peers: [] }));
    },
  });
  const sidecar = factory({ bridgePort: 12345, secret: "local-secret", hostname: "codepet-test" });
  const states = [];
  sidecar.on("status", (state) => states.push(state));
  await sidecar.start();
  assert.equal(sidecar.requestDesktop("/peers", {}), null);
  child.stdout.write('{"state":"Running","clientPort":47111}\n');
  assert.equal(sidecar.hasDesktopClient(), true);
  assert.deepEqual(states, [{ state: "Running" }]);
  assert.deepEqual(await (await sidecar.requestDesktop("/peers", {})).json(), { peers: [] });
  assert.equal(sidecar.requestDesktop("//example.org/peers", {}), null);
  await sidecar.stop();
  assert.equal(sidecar.hasDesktopClient(), false);
});
