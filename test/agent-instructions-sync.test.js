const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ChatMemoryStore } = require("../src/chat/chat-memory-store");
const {
  createChatMemorySync,
  readSnapshot,
  redactDeletedEvents,
  snapshotText,
} = require("../src/chat/chat-memory-sync");
const {
  META_SCOPE,
  INSTRUCTIONS_SCOPE,
  readMetadata,
  writeMetadata,
} = require("../src/chat/chat-memory-sync-metadata");
const {
  LOCAL_ONLY_START,
  LOCAL_ONLY_END,
  readInstructions,
  saveInstruction,
  splitInstructionContent,
  mergeInstructionContent,
  computeInstructionDiff,
} = require("../src/agent-instructions");
const { createAgentInstructionsSync } = require("../src/agent-instructions-sync");

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const account = { id: 42, login: "penguin" };

function createMemoryProvider() {
  let remote = new Map();
  let writes = 0;
  return {
    get remote() { return remote; },
    set remote(next) { remote = next; },
    get writes() { return writes; },
    provider: {
      tokenFor: async () => "test-token",
      identity: async () => account,
      ensureRepository: async () => ({ id: 77 }),
      withSnapshot: async (_token, _identity, mutate) => {
        const next = await mutate(new Map(remote));
        if (next) {
          remote = next;
          writes += 1;
        }
      },
      deleteRepository: async () => { remote = new Map(); },
    },
  };
}

async function untilReady(sync) {
  for (let i = 0; i < 60; i += 1) {
    if (sync.status().enabled && !sync.status().connecting) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail(JSON.stringify(sync.status()));
}

function makePeer(t, harness, deviceId, nowRef = { value: 1_700_000_000_000 }) {
  const storeRoot = tempDir(t, `codepet-sync-store-${deviceId}-`);
  const home = tempDir(t, `codepet-sync-home-${deviceId}-`);
  const backupDir = path.join(storeRoot, "instruction-backups");
  const instructionOptions = { home, env: {} };
  const store = new ChatMemoryStore({ root: storeRoot, deviceId, resolveWorkspace: () => null });
  let memoryConfig = {};
  let instructionsConfig = {};
  let instructionsSync;
  const sync = createChatMemorySync({
    store,
    transport: harness.provider,
    listProjects: () => [],
    getConfig: () => memoryConfig,
    setConfig: (next) => { memoryConfig = next; },
    onInstructionsChanged: (entries) => { instructionsSync?.reconcileRemote(entries); },
  });
  instructionsSync = createAgentInstructionsSync({
    sync,
    getConfig: () => instructionsConfig,
    setConfig: (next) => { instructionsConfig = next; },
    backupDir,
    deviceId: () => deviceId,
    instructionOptions,
    now: () => {
      nowRef.value += 1000;
      return nowRef.value;
    },
  });
  t.after(() => {
    instructionsSync.close();
    return sync.close();
  });
  return {
    home,
    backupDir,
    instructionOptions,
    store,
    sync,
    instructionsSync,
    memoryConfig: () => memoryConfig,
    instructionsConfig: () => instructionsConfig,
  };
}

test("local-only markers split shared content, preserve local paths on merge, and reject broken markers", () => {
  const localText = [
    "# Shared Rules",
    "Use polite Korean.",
    "",
    LOCAL_ONLY_START,
    "Node path: C:\\nvm4w\\nodejs",
    LOCAL_ONLY_END,
    "",
  ].join("\n");

  const split = splitInstructionContent(localText);
  assert.equal(split.hasLocalOnly, true);
  assert.equal(split.sharedText, "# Shared Rules\nUse polite Korean.");
  assert.doesNotMatch(split.sharedText, /nvm4w/);

  const merged = mergeInstructionContent("# Shared Rules\nUse polite Korean.\nAlways run tests.", localText);
  assert.match(merged, /Always run tests\./);
  assert.match(merged, /C:\\nvm4w\\nodejs/);
  assert.equal(splitInstructionContent(merged).sharedText, "# Shared Rules\nUse polite Korean.\nAlways run tests.");

  // Editing only the local-only block keeps the shared hash identical.
  const localEdited = localText.replace("C:\\nvm4w\\nodejs", "D:\\tools\\node");
  assert.equal(splitInstructionContent(localEdited).sharedHash, split.sharedHash);

  // Broken markers must throw so private local content is never uploaded by mistake.
  assert.throws(() => splitInstructionContent(`${LOCAL_ONLY_START}\nmissing end`), /닫히지 않았습니다/);
  assert.throws(() => splitInstructionContent(`orphan\n${LOCAL_ONLY_END}`), /시작 마커가 없습니다/);
  assert.throws(() => splitInstructionContent(`${LOCAL_ONLY_START}\n${LOCAL_ONLY_START}\n${LOCAL_ONLY_END}\n${LOCAL_ONLY_END}`), /중첩/);
  assert.throws(() => splitInstructionContent(`prefix ${LOCAL_ONLY_START}\n${LOCAL_ONLY_END}`), /단독으로/);

  const diff = computeInstructionDiff("line 1\nold line\nline 3", "line 1\nnew line\nline 3");
  assert.equal(diff.removed, 1);
  assert.equal(diff.added, 1);
  assert.ok(diff.lines.some((entry) => entry.type === "remove" && entry.text === "old line"));
  assert.ok(diff.lines.some((entry) => entry.type === "add" && entry.text === "new line"));
});

test("manual upload, automatic receive with backup, local-only preservation, and default-off behavior", async (t) => {
  const harness = createMemoryProvider();
  const homePc = makePeer(t, harness, "home-pc");
  const vmPc = makePeer(t, harness, "vm-pc");

  // Default must be off.
  assert.equal(homePc.instructionsSync.status().enabled, false);
  assert.equal(vmPc.instructionsSync.status().enabled, false);

  // Connect GitHub memory sync on both PCs.
  await homePc.sync.enable({ consent: true });
  await homePc.sync.enable({ consent: true, useExisting: true });
  await untilReady(homePc.sync);
  await vmPc.sync.enable({ consent: true });
  await vmPc.sync.enable({ consent: true, useExisting: true });
  await untilReady(vmPc.sync);

  // Write home instructions including a PC-specific local-only section.
  saveInstruction({
    id: "claude",
    text: [
      "# Shared Claude Rule v1",
      "",
      LOCAL_ONLY_START,
      "HOME_ONLY_PATH=C:\\home\\tools",
      LOCAL_ONLY_END,
      "",
    ].join("\n"),
    mtimeMs: 0,
  }, homePc.instructionOptions);

  // Turning instruction sync on must NOT auto-upload (upload is manual only).
  await homePc.instructionsSync.setEnabled(true);
  assert.equal(homePc.sync.instructionsMetadata().size, 0);

  // Manual upload publishes only the shared section (without HOME_ONLY_PATH).
  const uploaded = await homePc.instructionsSync.upload();
  assert.equal(uploaded.items.find((item) => item.id === "claude").state, "synced");
  const wireKey = `${INSTRUCTIONS_SCOPE}/instruction-claude.jsonl`;
  assert.ok(harness.remote.has(wireKey));
  assert.doesNotMatch(harness.remote.get(wireKey), /HOME_ONLY_PATH/);

  // VM has a local-only block and empty shared content, with instruction sync still OFF.
  saveInstruction({
    id: "claude",
    text: [LOCAL_ONLY_START, "VM_ONLY_PATH=C:\\nvm4w\\nodejs", LOCAL_ONLY_END, ""].join("\n"),
    mtimeMs: 0,
  }, vmPc.instructionOptions);

  // Syncing memory while instruction sync is OFF does not modify VM's instruction file.
  await vmPc.sync.syncNow();
  assert.doesNotMatch(
    readInstructions(vmPc.instructionOptions).find((item) => item.id === "claude").text,
    /Shared Claude Rule v1/
  );

  // Turning instruction sync ON on VM automatically receives remote v1, keeps VM_ONLY_PATH, and saves a backup.
  const vmAfterOn = await vmPc.instructionsSync.setEnabled(true);
  const vmClaudeItem = vmAfterOn.items.find((item) => item.id === "claude");
  assert.equal(vmClaudeItem.state, "synced");
  assert.ok(vmClaudeItem.lastBackupPath && fs.existsSync(vmClaudeItem.lastBackupPath));
  assert.match(fs.readFileSync(vmClaudeItem.lastBackupPath, "utf8"), /VM_ONLY_PATH/);

  const vmClaudeText = readInstructions(vmPc.instructionOptions).find((item) => item.id === "claude").text;
  assert.match(vmClaudeText, /# Shared Claude Rule v1/);
  assert.match(vmClaudeText, /VM_ONLY_PATH=C:\\nvm4w\\nodejs/);
  assert.doesNotMatch(vmClaudeText, /HOME_ONLY_PATH/);

  // VM edits ONLY its local-only section; home uploads v2 -> VM auto-applies v2 without conflict!
  const vmCurrent = readInstructions(vmPc.instructionOptions).find((item) => item.id === "claude");
  saveInstruction({
    id: "claude",
    text: vmCurrent.text.replace("C:\\nvm4w\\nodejs", "C:\\nvm4w\\v22"),
    mtimeMs: vmCurrent.mtimeMs,
  }, vmPc.instructionOptions);

  const homeCurrent = readInstructions(homePc.instructionOptions).find((item) => item.id === "claude");
  saveInstruction({
    id: "claude",
    text: homeCurrent.text.replace("Rule v1", "Rule v2"),
    mtimeMs: homeCurrent.mtimeMs,
  }, homePc.instructionOptions);
  await homePc.instructionsSync.upload({ id: "claude" });

  await vmPc.sync.syncNow();
  assert.equal(vmPc.instructionsSync.status().conflicts.length, 0);
  const vmAfterV2 = readInstructions(vmPc.instructionOptions).find((item) => item.id === "claude").text;
  assert.match(vmAfterV2, /# Shared Claude Rule v2/);
  assert.match(vmAfterV2, /C:\\nvm4w\\v22/);
});

test("conflicting edits are never overwritten and support remote, local, and upload-local resolutions", async (t) => {
  const harness = createMemoryProvider();
  const homePc = makePeer(t, harness, "home-pc");
  const vmPc = makePeer(t, harness, "vm-pc");

  await homePc.sync.enable({ consent: true });
  await homePc.sync.enable({ consent: true, useExisting: true });
  await untilReady(homePc.sync);
  await vmPc.sync.enable({ consent: true });
  await vmPc.sync.enable({ consent: true, useExisting: true });
  await untilReady(vmPc.sync);

  // Home uploads v1 for codex and agy.
  saveInstruction({ id: "codex", text: "Shared Codex v1\n", mtimeMs: 0 }, homePc.instructionOptions);
  saveInstruction({ id: "agy", text: "Shared Agy v1\n", mtimeMs: 0 }, homePc.instructionOptions);
  await homePc.instructionsSync.setEnabled(true);
  await homePc.instructionsSync.upload();

  // VM already has different local instructions before turning sync on -> must report conflicts, not overwrite!
  saveInstruction({
    id: "codex",
    text: ["VM Codex Local", "", LOCAL_ONLY_START, "VM_LOCAL_CODEX=1", LOCAL_ONLY_END, ""].join("\n"),
    mtimeMs: 0,
  }, vmPc.instructionOptions);
  saveInstruction({ id: "agy", text: "VM Agy Local\n", mtimeMs: 0 }, vmPc.instructionOptions);

  const vmStatus = await vmPc.instructionsSync.setEnabled(true);
  assert.equal(vmStatus.conflicts.length, 2);
  const codexConflict = vmStatus.conflicts.find((entry) => entry.id === "codex");
  assert.equal(codexConflict.localSharedText, "VM Codex Local");
  assert.equal(codexConflict.remoteSharedText, "Shared Codex v1");
  assert.ok(codexConflict.diff.removed >= 1 && codexConflict.diff.added >= 1);

  // Files remain untouched until user chooses.
  assert.match(readInstructions(vmPc.instructionOptions).find((item) => item.id === "codex").text, /VM Codex Local/);

  // Resolve codex with "remote": creates backup, applies remote, preserves VM local-only block.
  const afterRemote = await vmPc.instructionsSync.resolveConflict({ id: "codex", choice: "remote" });
  assert.equal(afterRemote.conflicts.length, 1);
  const codexAfter = readInstructions(vmPc.instructionOptions).find((item) => item.id === "codex").text;
  assert.match(codexAfter, /Shared Codex v1/);
  assert.match(codexAfter, /VM_LOCAL_CODEX=1/);
  assert.ok(afterRemote.items.find((item) => item.id === "codex").lastBackupPath);

  // Resolve agy with "local": keeps VM file and suppresses repeat conflict for the same remote hash.
  const afterLocal = await vmPc.instructionsSync.resolveConflict({ id: "agy", choice: "local" });
  assert.equal(afterLocal.conflicts.length, 0);
  assert.equal(readInstructions(vmPc.instructionOptions).find((item) => item.id === "agy").text, "VM Agy Local\n");
  await vmPc.sync.syncNow();
  assert.equal(vmPc.instructionsSync.status().conflicts.length, 0);

  // If home uploads agy v2, conflict surfaces again for VM because remote hash changed.
  const homeAgy = readInstructions(homePc.instructionOptions).find((item) => item.id === "agy");
  saveInstruction({ id: "agy", text: "Shared Agy v2\n", mtimeMs: homeAgy.mtimeMs }, homePc.instructionOptions);
  await homePc.instructionsSync.upload({ id: "agy" });
  await vmPc.sync.syncNow();
  assert.equal(vmPc.instructionsSync.status().conflicts.length, 1);

  // Resolve agy with "upload-local": pushes VM's version to remote, home auto-applies it!
  await vmPc.instructionsSync.resolveConflict({ id: "agy", choice: "upload-local" });
  await homePc.sync.syncNow();
  assert.equal(readInstructions(homePc.instructionOptions).find((item) => item.id === "agy").text, "VM Agy Local\n");
});

test("manual upload refuses to overwrite a newer remote version and routes it to conflicts until upload-local is chosen", async (t) => {
  const harness = createMemoryProvider();
  const homePc = makePeer(t, harness, "home-pc");
  const vmPc = makePeer(t, harness, "vm-pc");

  await homePc.sync.enable({ consent: true });
  await homePc.sync.enable({ consent: true, useExisting: true });
  await untilReady(homePc.sync);
  await vmPc.sync.enable({ consent: true });
  await vmPc.sync.enable({ consent: true, useExisting: true });
  await untilReady(vmPc.sync);

  // Both PCs start synced on v1 for claude and codex.
  saveInstruction({ id: "claude", text: "Claude v1\n", mtimeMs: 0 }, homePc.instructionOptions);
  saveInstruction({ id: "codex", text: "Codex v1\n", mtimeMs: 0 }, homePc.instructionOptions);
  await homePc.instructionsSync.setEnabled(true);
  await homePc.instructionsSync.upload();
  await vmPc.instructionsSync.setEnabled(true);

  // 1. VM updates and uploads claude v2.
  const vmClaude = readInstructions(vmPc.instructionOptions).find((item) => item.id === "claude");
  saveInstruction({ id: "claude", text: "Claude VM v2\n", mtimeMs: vmClaude.mtimeMs }, vmPc.instructionOptions);
  await vmPc.instructionsSync.upload({ id: "claude" });

  // 2. Before homePc receives VM v2, homePc edits both claude (conflicting) and codex (non-conflicting).
  const homeClaude = readInstructions(homePc.instructionOptions).find((item) => item.id === "claude");
  const homeCodex = readInstructions(homePc.instructionOptions).find((item) => item.id === "codex");
  saveInstruction({ id: "claude", text: "Claude Home v2\n", mtimeMs: homeClaude.mtimeMs }, homePc.instructionOptions);
  saveInstruction({ id: "codex", text: "Codex Home v2\n", mtimeMs: homeCodex.mtimeMs }, homePc.instructionOptions);

  // 3. Home clicks manual upload: codex uploads normally, claude does NOT overwrite VM v2 and opens a conflict.
  const afterUpload = await homePc.instructionsSync.upload();
  assert.equal(afterUpload.conflicts.length, 1);
  assert.equal(afterUpload.conflicts[0].id, "claude");
  assert.equal(afterUpload.conflicts[0].localSharedText, "Claude Home v2");
  assert.equal(afterUpload.conflicts[0].remoteSharedText, "Claude VM v2");
  assert.equal(homePc.sync.instructionsMetadata().get("claude").text, "Claude VM v2");
  assert.equal(homePc.sync.instructionsMetadata().get("codex").text, "Codex Home v2");

  // 4. Choosing "upload-local" in conflict resolution explicitly overwrites remote with home's version.
  const afterForce = await homePc.instructionsSync.resolveConflict({ id: "claude", choice: "upload-local" });
  assert.equal(afterForce.conflicts.length, 0);
  assert.equal(homePc.sync.instructionsMetadata().get("claude").text, "Claude Home v2");

  // VM picks up both updates automatically on sync.
  await vmPc.sync.syncNow();
  assert.equal(readInstructions(vmPc.instructionOptions).find((item) => item.id === "claude").text, "Claude Home v2\n");
  assert.equal(readInstructions(vmPc.instructionOptions).find((item) => item.id === "codex").text, "Codex Home v2\n");
});

test("older CodePet snapshot clients accept and preserve synced instruction entries intact", async (t) => {
  const harness = createMemoryProvider();
  const homePc = makePeer(t, harness, "home-pc");
  await homePc.sync.enable({ consent: true });
  await homePc.sync.enable({ consent: true, useExisting: true });
  await untilReady(homePc.sync);

  saveInstruction({ id: "claude", text: "Keep compatible with old clients\n", mtimeMs: 0 }, homePc.instructionOptions);
  await homePc.instructionsSync.setEnabled(true);
  await homePc.instructionsSync.upload({ id: "claude" });

  // Simulate an older CodePet client (v1.8.13~1.8.15) that only knows META_SCOPE,
  // passes all other scopes through LOG + redactDeletedEvents, and rewrites META_SCOPE metadata.
  const wireText = snapshotText(harness.remote);
  const olderFiles = readSnapshot(wireText);
  const olderAllows = (scope) => typeof scope === "string" && scope !== META_SCOPE;
  assert.doesNotThrow(() => redactDeletedEvents(olderFiles, olderAllows));
  const olderMeta = readMetadata(olderFiles);
  olderFiles.set("user/old-pc.jsonl", `${JSON.stringify({ v: 2, at: 1, record: { id: "m1", status: "active", rev: 1, type: "fact", text: "old pc memory" } })}\n`);
  writeMetadata(olderFiles, olderMeta);
  const repacked = readSnapshot(snapshotText(olderFiles));

  const wireKey = `${INSTRUCTIONS_SCOPE}/instruction-claude.jsonl`;
  assert.equal(repacked.get(wireKey), harness.remote.get(wireKey));
});

test("idle close() returns null synchronously for both memorySync and instructionsSync", (t) => {
  const harness = createMemoryProvider();
  const peer = makePeer(t, harness, "idle-pc");
  assert.equal(peer.instructionsSync.close(), null);
  assert.equal(peer.sync.close(), null);
});
