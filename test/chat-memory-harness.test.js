const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { captureWork, checkWork, cleanWork, workPaths } = require("../src/chat/chat-memory-evidence");
const { embeddingSettings, MemoryEmbeddings } = require("../src/chat/chat-memory-embeddings");
const { ChatMemoryStore } = require("../src/chat/chat-memory-store");
const { applyMemoryUpdates, memoryContext, extractMemoryUpdates } = require("../src/chat/chat-memory-protocol");
const { checkMemoryFinish } = require("../src/chat/chat-memory-finish");
const { createWorkEvidence } = require("../src/chat/chat-work-evidence");

function root(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-harness-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const projectId = "11111111-2222-4333-8444-555555555555";
const head = "a".repeat(40);
const work = { files: ["src/a.js"], head, checks: { test: "passed" } };

test("redacted home paths in a real handoff resolve only inside the current workspace", async () => {
  const cwd = path.join(os.homedir(), "projects", "sample");
  const evidence = createWorkEvidence();
  evidence.observe({ kind: "file-change", changes: [
    { path: path.join(cwd, "src", "a.js") },
    { path: path.join(os.homedir(), "private.js") },
  ] });
  const summary = evidence.summary();
  assert.deepEqual(workPaths(cwd, summary.files), work.files);
  assert.deepEqual((await captureWork(cwd, summary, async () => head)).files, work.files);
  assert.deepEqual(workPaths(cwd, ["~/projects/sample/src/a.js", "~\\projects\\sample\\src\\b.js"]),
    ["src/a.js", "src/b.js"]);
  assert.deepEqual(workPaths(cwd, ["~/projects/elsewhere/file.js", "~/projects/sample/../private.js"]), []);
  assert.equal(cleanWork({ head, files: ["~/projects/sample/src/a.js"] }), null);
});

test("work attribution accepts workspace paths and allowlisted check outcomes only", async t => {
  const cwd = root(t);
  const files = [path.join(cwd, "src/a.js"), "../private", ".git/config", ".env.local", "src/a.js", ":!a", "/../bad"];
  assert.deepEqual(workPaths(cwd, files), work.files);
  assert.equal(cleanWork({ ...work, head: "--help" }), null);
  assert.deepEqual(await captureWork(cwd, { files, checks: { test: "passed", secret: "text" } }, async () => head), work);
  assert.equal(await captureWork(cwd, { files }, async () => { throw Error(); }), null);
});

test("same HEAD still checks unstaged edits, untracked files, and missing revisions without mutating history", async () => {
  const snapshot = { workspace: "repo", entries: ["src/a.js", "src/b.js", "src/c.js"].map(file => ({
    scope: "project", source: { work: { ...work, files: [file] } },
  })) };
  const calls = [];
  const next = await checkWork(snapshot, async (_, args) => {
    calls.push(args);
    return args[0] === "diff" ? "src/a.js\0" : "src/b.js\0";
  });
  assert.equal(calls.length, 2);
  assert.ok(calls[0].includes(head));
  assert.ok(!calls[0].includes("HEAD"));
  assert.match(next.entries[0].validity, /재검증/);
  assert.match(next.entries[1].validity, /재검증/);
  assert.equal(next.entries[2].validity, undefined);
  assert.equal(snapshot.entries[0].validity, undefined);
  const missing = await checkWork(snapshot, async () => { throw Error("not available"); });
  assert.match(memoryContext(missing), /확인 불가/);
});

test("only verified user evidence can connect a correction to a guide without altering its trust", t => {
  const store = new ChatMemoryStore({ root: root(t) });
  const guide = store.remember("user", { key: "화면", text: "기존 배치 유지", type: "procedure", source: { author: "user" } }).memory;
  store.remember("user", { key: "개발", text: "문법 확인", type: "procedure", importance: 5, source: { author: "user" } });
  const memory = { projectId, entries: [{ ...guide, scope: "user" }] };
  const user = { author: "user", id: "u", text: "기존 배치를 또 무시했어요.", ts: Date.now() };
  const update = { op: "remember", type: "error", key: "배치 오류", text: user.text, scope: "user", guidanceId: guide.id, evidence: user.text };
  const parsed = extractMemoryUpdates("[[CODEPET_MEMORY:" + JSON.stringify(update) + "]]");
  assert.ok(applyMemoryUpdates(store, "s", { memory, updates: parsed.updates, userMessages: [user], responseMessage: { text: "" } }));
  assert.equal(store.snapshot("user", { query: "xyz", limit: 1 }).ids[0], guide.id);
  assert.equal(store.get("user", guide.id).rev, guide.rev);
  assert.equal(store.get("user", guide.id).trust, guide.trust);
});

test("work-backed results transfer to another agent by file without counting as direct use", t => {
  const store = new ChatMemoryStore({ root: root(t) });
  const responseMessage = { author: "codex", id: "a", text: "저장 성공", ts: Date.now() };
  const update = { op: "remember", type: "fact", key: "저장", text: responseMessage.text, evidence: responseMessage.text };
  assert.ok(applyMemoryUpdates(store, "s", { memory: { projectId, entries: [] }, updates: [update],
    userMessages: [], responseMessage, work }));
  const result = store.snapshot(projectId, { query: "xyz", files: work.files });
  assert.deepEqual(result.memories[0].source.work, work);
  assert.equal(result.memories[0].selectedBy, "file");
  assert.equal(store.snapshot(projectId, { query: "xyz", semantic: result.ids }).memories[0].selectedBy, "semantic");
});

test("missed cleanup blockers and resolutions are included in existing finish review", () => {
  const check = responseText => checkMemoryFinish({ responseText, sessionId: "s", entries: [] });
  assert.equal(check("임시 파일 삭제에 실패했어요.").blocker, true);
  assert.equal(check("임시 파일 삭제를 완료했어요.").blocker, false);
  const review = checkMemoryFinish({ responseText: "임시 파일을 정리했어요.", sessionId: "s",
    entries: [{ id: "a", key: "임시 파일", type: "fact", text: "정리를 못 했어요." }] });
  assert.deepEqual(review.pendingIds, ["a"]);
});

const server = { mode: "server", url: "http://localhost:11434", model: "example-e5" };
test("semantic search defaults off and remote consent is bound to a secure endpoint", () => {
  assert.equal(embeddingSettings().mode, "off");
  assert.equal(embeddingSettings(server).url, "http://localhost:11434/v1/embeddings");
  for (const url of ["https://localhost.example.org", "https://example.org", "http://user:password@localhost"]) {
    assert.equal(embeddingSettings({ ...server, url }).mode, "off");
  }
  assert.equal(embeddingSettings({ ...server, url: "http://example.org", remote: true }).mode, "off");
  assert.equal(embeddingSettings({ ...server, url: "https://example.org/v1", remote: true }).remote, true);
});

test("concurrent queries share work; local indexes isolate scopes and model revisions", async t => {
  const dir = root(t);
  const calls = [];
  const request = async (_, options) => {
    assert.equal(options.redirect, "error");
    const { input } = JSON.parse(options.body);
    calls.push(input);
    return { ok: true, json: async () => ({ data: input.map((text, index) => ({
      index, embedding: text.includes("unrelated") ? [0, 1] : [1, 0],
    })).reverse() }) };
  };
  const service = new MemoryEmbeddings(dir, server, request);
  const docs = [{ id: "a", text: "related" }, { id: "b", text: "unrelated" }];
  const run = () => service.search("user", docs, "question", 3000);
  assert.deepEqual(await Promise.all([run(), run()]), [["a"], ["a"]]);
  assert.deepEqual(calls, [["passage: related", "passage: unrelated"], ["query: question"]]);
  await run();
  assert.equal(calls.length, 3);
  await service.search("project", docs, "question", 3000);
  assert.equal(calls.length, 5);
  const other = new MemoryEmbeddings(dir, { ...server, model: "new-model" }, request);
  assert.notEqual(other.index, service.index);
  await other.search("user", docs, "question", 3000);
  assert.equal(calls.length, 7);
  await service.search("user", [], "question", 3000);
  await run();
  assert.equal(calls.length, 9);
  await Promise.all([service.close(), other.close()]);
});

test("a server that returns the wrong dimension is ignored and the next query rebuilds the cache", async t => {
  const dir = root(t);
  const service = new MemoryEmbeddings(dir, server, async () => ({
    ok: true, json: async () => ({ data: [{ index: 0, embedding: [0, 1, 0] }] }),
  }));
  const records = [{ id: "key", text: "text" }];
  await service.rank("user", records, "query");
  let count = 0;
  service.request = async () => {
    count++;
    return { ok: true, json: async () => ({ data: [{ index: 0, embedding: [0, 1] }] }) };
  };
  await assert.rejects(service.rank("user", records, "query"), /dimension/);
  assert.deepEqual(await service.rank("user", records, "query"), ["key"]);
  assert.equal(count, 3);
  await service.close();
});

test("a cold model cannot stall the chat and disabled search never calls an endpoint", async t => {
  const dir = root(t);
  const off = new MemoryEmbeddings(dir, undefined, () => assert.fail());
  assert.deepEqual(await off.search("user", [{ id: "a", text: "hello" }], "hello"), []);
  const service = new MemoryEmbeddings(dir, server, async () => {
    await new Promise(resolve => setTimeout(resolve, 30));
    return { ok: true, json: async () => ({ data: [{ index: 0, embedding: [1, 0] }] }) };
  });
  const records = [{ id: "a", text: "hello" }];
  assert.deepEqual(await service.search("user", records, "hello", 1), []);
  assert.deepEqual(await service.search("user", records, "hello", 3000), ["a"]);
  await Promise.all([off.close(), service.close()]);
});
