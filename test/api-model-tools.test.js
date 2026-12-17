const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const {
  createWorkspaceToolExecutor,
  workspaceToolDefinitions,
} = require("../src/chat/api-model-tools");

async function makeTempWorkspace(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "codepet-api-tools-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.mkdir(path.join(dir, "src"), { recursive: true });
  await fs.writeFile(path.join(dir, "src", "app.js"), "const greeting = 'hello';\nconsole.log(greeting);\n", "utf8");
  await fs.writeFile(path.join(dir, "README.md"), "# Demo\nSample workspace\n", "utf8");
  return dir;
}

test("approval catches equal-size edits even when the filesystem reports identical timestamps", async t => {
  const workspace = await makeTempWorkspace(t);
  const file = path.join(workspace, "README.md");
  const sync = require("node:fs");
  const lstat = sync.lstatSync;
  t.mock.method(sync, "lstatSync", (target, options) => {
    const stat = lstat(target, options);
    if (target === file && options?.bigint && stat) stat.mtimeNs = stat.ctimeNs = 1n;
    return stat;
  });
  const executor = createWorkspaceToolExecutor({ workspace, permissionMode: "workspace-write",
    onCommandApproval: async () => { await fs.writeFile(file, "Demo B"); return true; },
  });
  for (const name of ["write_file", "delete_file", "edit_file"]) {
    await fs.writeFile(file, "Demo A");
    const result = await executor.execute({ name, arguments: {
      path: "README.md", content: "new", target: "Demo", replacement: "test",
    } });
    assert.equal(result.ok, false, name);
    assert.match(result.error, /승인 대기/);
    assert.equal(await fs.readFile(file, "utf8"), "Demo B");
  }
});

test("approval cannot overwrite or delete concurrent edits, or truncate an oversized file", async t => {
  const workspace = await makeTempWorkspace(t);
  const file = path.join(workspace, "README.md");
  let count = 0;
  const executor = createWorkspaceToolExecutor({ workspace, permissionMode: "workspace-write",
    onCommandApproval: async () => {
      await fs.writeFile(file, "concurrent change " + (++count));
      return true;
    },
  });
  for (const name of ["edit_file", "write_file", "delete_file"]) {
    const result = await executor.execute({ name, arguments: {
      path: "README.md", content: "new", target: "Demo", replacement: "test",
    } });
    assert.equal(result.ok, false);
    assert.match(result.error, /승인 대기/);
    assert.equal(await fs.readFile(file, "utf8"), "concurrent change " + count);
  }
  const large = "Demo" + "a".repeat(512 * 1024);
  await fs.writeFile(file, large);
  const result = await executor.execute({ name: "edit_file", arguments: {
    path: "README.md", target: "Demo", replacement: "",
  } });
  assert.equal(result.ok, false);
  assert.equal(await fs.readFile(file, "utf8"), large);
  assert.equal(count, 3);
});

test("workspaceToolDefinitions exposes tools strictly according to permissionMode", () => {
  assert.deepEqual(workspaceToolDefinitions("chat", "/tmp/w"), []);
  assert.deepEqual(workspaceToolDefinitions("workspace-write", null), []);
  assert.deepEqual(
    workspaceToolDefinitions("workspace-read", "/tmp/w").map(d => d.function.name),
    ["list_files", "search_files", "read_file", "grep_text"]
  );
  assert.deepEqual(
    workspaceToolDefinitions("workspace-write", "/tmp/w").map(d => d.function.name),
    ["list_files", "search_files", "read_file", "grep_text", "write_file", "edit_file", "delete_file", "run_command"]
  );
});

test("workspace-read allows reading and searching while blocking writes and commands", async (t) => {
  const workspace = await makeTempWorkspace(t);
  const events = [];
  const executor = createWorkspaceToolExecutor({
    workspace,
    permissionMode: "workspace-read",
    emitEvent: (event) => events.push(event),
  });

  const listed = await executor.execute({ id: "t1", name: "list_files", arguments: "{}" });
  assert.equal(listed.ok, true);
  assert.deepEqual(listed.entries.map(e => e.name), ["src", "README.md"]);

  const searched = await executor.execute({ id: "t2", name: "search_files", arguments: JSON.stringify({ query: "app" }) });
  assert.equal(searched.ok, true);
  assert.deepEqual(searched.matches, ["src/app.js"]);

  const read = await executor.execute({ id: "t3", name: "read_file", arguments: JSON.stringify({ path: "src/app.js", start_line: 1, end_line: 1 }) });
  assert.equal(read.ok, true);
  assert.equal(read.content, "1: const greeting = 'hello';");

  const grepped = await executor.execute({ id: "t4", name: "grep_text", arguments: JSON.stringify({ query: "Sample" }) });
  assert.equal(grepped.ok, true);
  assert.equal(grepped.matches.length, 1);
  assert.equal(grepped.matches[0].path, "README.md");

  const blockedWrite = await executor.execute({ id: "t5", name: "write_file", arguments: JSON.stringify({ path: "new.txt", content: "nope" }) });
  assert.equal(blockedWrite.ok, false);
  assert.match(blockedWrite.error, /권한 모드/);

  const blockedCmd = await executor.execute({ id: "t6", name: "run_command", arguments: JSON.stringify({ command: "echo hi" }) });
  assert.equal(blockedCmd.ok, false);
  assert.equal(executor.hasSideEffects(), false);
  assert.ok(events.some(e => e.kind === "step" && e.step.id === "t3" && e.step.status === "done"));
});

test("workspace-write requires approval for file edits, deletes, and commands unless autoApprove is true", async (t) => {
  const workspace = await makeTempWorkspace(t);
  const approvals = [];
  let decision = false;
  const executor = createWorkspaceToolExecutor({
    workspace,
    permissionMode: "workspace-write",
    autoApprove: false,
    onCommandApproval: async (approval) => {
      approvals.push(approval);
      return decision;
    },
  });

  // Denied write leaves workspace untouched.
  const deniedWrite = await executor.execute({
    id: "w1",
    name: "write_file",
    arguments: JSON.stringify({ path: "notes.txt", content: "secret plan\n" }),
  });
  assert.equal(deniedWrite.ok, false);
  assert.equal(deniedWrite.denied, true);
  assert.equal(approvals.length, 1);
  assert.match(approvals[0].detail, /notes\.txt/);
  await assert.rejects(fs.access(path.join(workspace, "notes.txt")));

  // Approved write creates the file.
  decision = true;
  const okWrite = await executor.execute({
    id: "w2",
    name: "write_file",
    arguments: JSON.stringify({ path: "notes.txt", content: "hello world\n" }),
  });
  assert.equal(okWrite.ok, true);
  assert.equal(await fs.readFile(path.join(workspace, "notes.txt"), "utf8"), "hello world\n");
  assert.equal(executor.hasSideEffects(), true);

  // Approved edit modifies the target text.
  const okEdit = await executor.execute({
    id: "e1",
    name: "edit_file",
    arguments: JSON.stringify({ path: "notes.txt", target: "world", replacement: "CodePet" }),
  });
  assert.equal(okEdit.ok, true);
  assert.equal(await fs.readFile(path.join(workspace, "notes.txt"), "utf8"), "hello CodePet\n");

  // Denied delete preserves file; approved delete removes it.
  decision = false;
  const deniedDel = await executor.execute({ id: "d1", name: "delete_file", arguments: JSON.stringify({ path: "notes.txt" }) });
  assert.equal(deniedDel.ok, false);
  assert.equal(deniedDel.denied, true);
  await fs.access(path.join(workspace, "notes.txt"));

  decision = true;
  const okDel = await executor.execute({ id: "d2", name: "delete_file", arguments: JSON.stringify({ path: "notes.txt" }) });
  assert.equal(okDel.ok, true);
  await assert.rejects(fs.access(path.join(workspace, "notes.txt")));

  // Approved command runs in workspace.
  const okCmd = await executor.execute({
    id: "c1",
    name: "run_command",
    arguments: JSON.stringify({ command: "node -e \"console.log('ok-from-tool')\"" }),
  });
  assert.equal(okCmd.ok, true);
  assert.equal(okCmd.exitCode, 0);
  assert.match(okCmd.output, /ok-from-tool/);
});

test("workspace tools reject path traversal and .git access", async (t) => {
  const workspace = await makeTempWorkspace(t);
  await fs.mkdir(path.join(workspace, ".git"), { recursive: true });
  await fs.writeFile(path.join(workspace, ".git", "config"), "[core]\n", "utf8");

  const executor = createWorkspaceToolExecutor({
    workspace,
    permissionMode: "workspace-write",
    autoApprove: true,
  });

  const escapeRead = await executor.execute({ id: "p1", name: "read_file", arguments: JSON.stringify({ path: "../outside.txt" }) });
  assert.equal(escapeRead.ok, false);
  assert.match(escapeRead.error, /밖/);

  const escapeWrite = await executor.execute({ id: "p2", name: "write_file", arguments: JSON.stringify({ path: "../pwn.txt", content: "x" }) });
  assert.equal(escapeWrite.ok, false);
  assert.match(escapeWrite.error, /밖/);

  const gitRead = await executor.execute({ id: "p3", name: "read_file", arguments: JSON.stringify({ path: ".git/config" }) });
  assert.equal(gitRead.ok, false);
  assert.match(gitRead.error, /\.git/);

  const gitWrite = await executor.execute({ id: "p4", name: "write_file", arguments: JSON.stringify({ path: ".git/HEAD", content: "ref" }) });
  assert.equal(gitWrite.ok, false);
  assert.match(gitWrite.error, /\.git/);
});

test("run_command aborts promptly when signal is cancelled", async (t) => {
  const workspace = await makeTempWorkspace(t);
  const controller = new AbortController();
  let stopped = false;
  const executor = createWorkspaceToolExecutor({
    workspace,
    permissionMode: "workspace-write",
    autoApprove: true,
    signal: controller.signal,
    commandRunner: (_cwd, _cmd, _onEvent) => {
      queueMicrotask(() => controller.abort());
      return {
        stop() { stopped = true; },
      };
    },
  });

  const pending = executor.execute({ id: "cmd-cancel", name: "run_command", arguments: JSON.stringify({ command: "long-cmd" }) });
  const result = await pending;
  assert.equal(result.ok, false);
  assert.equal(result.cancelled, true);
  assert.equal(stopped, true);
});
