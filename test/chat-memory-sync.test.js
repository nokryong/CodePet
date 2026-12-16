const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ChatMemoryStore, canonicalGitOrigin } = require("../src/chat/chat-memory-store");
const { createChatMemorySync, createGitHubTransport, readSnapshot } = require("../src/chat/chat-memory-sync");

function root(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-memory-sync-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const SHARED = "a".repeat(64);
const EXCLUDED = "b".repeat(64);
const account = { id: 8, login: "penguin" };
const projects = [{ id: "app", name: "App" }, { id: "laptop-only", name: "Laptop only" }, { id: "local", name: "Local" }];

function makeDevice(t, provider, deviceId, persisted = {}) {
  const store = new ChatMemoryStore({ root: root(t), deviceId, deviceName: deviceId + "-host",
    resolveWorkspace: id => id,
    rootCommit: id => ({ app: SHARED, "laptop-only": EXCLUDED })[id] || null });
  let config = persisted;
  const sync = createChatMemorySync({ store, transport: provider, listProjects: () => projects,
    getConfig: () => config, setConfig: next => { config = next; } });
  t.after(() => sync.close());
  return { store, sync, config: () => config };
}

async function untilReady(sync) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (sync.status().enabled && !sync.status().connecting) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.fail(JSON.stringify(sync.status()));
}

test("consent gates uploads, computers share project and personal logs, and deletions scrub published contents", async t => {
  let remote = new Map();
  let creates = 0;
  let writes = 0;
  const provider = {
    tokenFor: async () => "test-only",
    identity: async () => account,
    ensureRepository: async (_token, identity, { create } = {}) => {
      assert.equal(identity.id, account.id);
      if (create) creates += 1;
      return { id: 19 };
    },
    withSnapshot: async (_token, _identity, mutate) => {
      const next = await mutate(new Map(remote));
      if (next) { remote = next; writes += 1; }
    },
    deleteRepository: async (_token, _identity, id) => { assert.equal(id, 19); remote = new Map(); },
  };
  const home = makeDevice(t, provider, "home");
  home.store.remember("user", { type: "preference", text: "짧게 답하기" });
  const original = home.store.remember("app", { key: "build tool", type: "decision", text: "Build with npm", importance: 2 }).memory;
  home.store.remember("laptop-only", { type: "fact", text: "keep private fixture" });
  home.store.remember("local", { type: "fact", text: "keep outside Git fixture" });
  home.sync.setProjectSync("laptop-only", false);
  await home.sync.syncNow();
  await assert.rejects(home.sync.enable(), /Confirm/);
  assert.equal((await home.sync.enable({ consent: true })).needsAccountChoice, true);
  assert.deepEqual([creates, writes], [0, 0]);
  await home.sync.enable({ consent: true, useExisting: true });
  await untilReady(home.sync);
  assert.deepEqual([...remote.keys()].sort(), [`git-${SHARED}/home.jsonl`, "user/home.jsonl"]);
  const laptop = makeDevice(t, provider, "laptop");
  await laptop.sync.enable({ consent: true });
  await laptop.sync.enable({ consent: true, useExisting: true });
  await untilReady(laptop.sync);
  assert.equal(laptop.store.list("user")[0].text, "짧게 답하기");
  assert.equal(Object.hasOwn(laptop.store.list("user")[0], "importance"), false);
  assert.equal(laptop.store.list("app")[0].text, "Build with npm");
  const previous = laptop.store.list("app")[0];
  assert.equal(previous.source.device, "home-host");
  assert.equal(previous.importance, 2);
  laptop.store.correct("app", previous.id, { text: "Build with pnpm", importance: 5 });
  await laptop.sync.syncNow();
  await home.sync.syncNow();
  assert.equal(home.store.list("app")[0].text, "Build with pnpm");
  assert.equal(home.store.list("app")[0].source.device, "laptop-host");
  assert.equal(home.store.list("app")[0].importance, 5);
  const other = laptop.store.remember("app", { type: "fact", text: "Requires Node on Windows", pinned: true }).memory;
  const offline = laptop.store.merge("app", [laptop.store.list("app").find(memory => memory.key === "build tool").id, other.id], {
    text: "Build with pnpm on Windows", trust: "inferred",
  });
  assert.equal(offline.ok, true);
  assert.equal(offline.memory.pinned, true);
  assert.equal(offline.memory.importance, 5);
  assert.equal(laptop.store.remember("app", { key: "old script", type: "procedure", text: original.text, source: original.source }).ok, true);
  home.store.forget("app", home.store.list("app")[0].id);
  await home.sync.syncNow();
  assert.doesNotMatch([...remote.values()].join(" "), /Build with (?:npm|pnpm)/);
  await laptop.sync.syncNow();
  assert.doesNotMatch([...remote.values()].join(" "), /Build with (?:npm|pnpm)/);
  assert.deepEqual(laptop.store.list("app").map(memory => [memory.id, memory.pinned]), [[other.id, true]]);
  await home.sync.syncNow();
  assert.deepEqual(home.store.list("app"), laptop.store.list("app"));
  await home.sync.disable({ deleteRemote: true });
  assert.equal(home.sync.status().enabled, false);
  assert.equal(remote.size, 0);
  assert.equal(home.store.list("user")[0].text, "짧게 답하기");
});

test("an account change and a lookalike or public repository fail before opening the sync snapshot", async t => {
  const provider = { tokenFor: async () => "test-only", identity: async () => ({ id: 9, login: "other" }),
    ensureRepository: async () => assert.fail("wrong account reached the repository") };
  const device = makeDevice(t, provider, "home", { enabled: true, account: { ...account, mode: "existing" }, repoId: 19 });
  await device.sync.syncNow();
  assert.match(device.sync.status().error, /differs/);
  const transport = createGitHubTransport({ fetchRequest: async () => new Response(JSON.stringify({
    id: 19, name: "codepet-memory", owner: account, private: false, description: "CodePet managed private memory sync (v1)",
  }), { status: 200 }) });
  await assert.rejects(transport.ensureRepository("test-only", account, { create: true }), /verify/);
  assert.throws(() => readSnapshot(JSON.stringify({ format: "CodePet Memory Sync", version: 1, files: [["../device-id", "bad"]] })), /invalid/);
});

test("snapshot cleanup removes Git files without masking a Git error on Windows", async t => {
  const makeTemp = fs.mkdtempSync;
  const removeSync = fs.rmSync;
  let snapshotDir;
  t.after(async () => {
    if (snapshotDir) await fs.promises.rm(snapshotDir, { recursive: true, force: true });
  });
  t.mock.method(fs, "mkdtempSync", (prefix, options) => {
    const dir = makeTemp(prefix, options);
    if (prefix === path.join(os.tmpdir(), "codepet-memory-git-")) {
      snapshotDir = dir;
      // Abort Git before it can reach the network.
      fs.writeFileSync(path.join(dir, ".git"), "gitdir: missing\n", { mode: 0o444 });
    }
    return dir;
  });
  t.mock.method(fs, "rmSync", (target, options) => {
    if (target === snapshotDir) throw Object.assign(new Error("Permission denied"), { code: "EPERM" });
    return removeSync(target, options);
  });

  const transport = createGitHubTransport();
  await assert.rejects(transport.withSnapshot("test-only", account, () => assert.fail("Unexpected snapshot")),
    /The GitHub memory repository could not be reached with Git/);
  assert.ok(snapshotDir);
  assert.equal(fs.existsSync(snapshotDir), false);
});

test("SSH and HTTPS identify the same GitHub repository, while a fork keeps its own memory", () => {
  assert.equal(canonicalGitOrigin("https://github.com/Owner/Repo.git"), canonicalGitOrigin("git@github.com:owner/repo"));
  assert.notEqual(canonicalGitOrigin("git@github.com:fork/repo"), canonicalGitOrigin("git@github.com:owner/repo"));
  assert.equal(canonicalGitOrigin("C:/private/path"), null);
});
