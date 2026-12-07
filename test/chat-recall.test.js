const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ChatStore } = require("../src/chat/chat-store");
const { recallConversation } = require("../src/chat/chat-recall");
const { runWithTraceAccess, parseRecallRequest, traceEventFilter } = require("../src/chat/chat-trace-access");

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-recall-"));
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const store = new ChatStore({ root: path.join(root, "store") }).init();
  const workspace = name => { const dir = path.join(root, name); fs.mkdirSync(dir); return dir; };
  const projectA = store.createProject(workspace("a")).id;
  const projectB = store.createProject(workspace("b")).id;
  let seq = 0;
  const room = (projectId, title, texts) => {
    const id = store.createSession({ projectId, title }).id;
    for (const [author, text] of texts) {
      seq += 1;
      store.appendEvent(id, { kind: "message", message: {
        id: `m${seq}`, author, authorType: author === "user" ? "user" : "agent", text, ts: seq,
      } });
    }
    return id;
  };
  return { store, projectA, projectB, room };
}

test("recall searches only rooms of the same project and reads around a hit", async t => {
  const { store, projectA, projectB, room } = setup(t);
  const old = room(projectA, "배포 논의", [
    ["user", "배포 순서 정하자"],
    ["claude", "먼저 빌드부터 해요"],
    ["user", "배포 전에 Windows 스모크 테스트를 돌려"],
    ["codex", "알겠어요, 스모크 테스트 넣을게요"],
    ["user", "고마워"],
  ]);
  room(projectB, "다른 회사 프로젝트", [["user", "스모크 테스트는 Linux에서만 해"]]);
  const current = room(projectA, "새 방", [["user", "지난번 테스트 어떻게 하기로 했지?"]]);
  const loose = room(null, "프로젝트 없는 방", [["user", "스모크 테스트 얘기"]]);
  const otherLoose = room(null, "다른 프로젝트 없는 방", [["user", "스모크 테스트 다른 얘기"]]);

  const found = await recallConversation(store, current, { query: "스모크 테스트", offset: 0 });
  const elsewhere = found.results.filter(hit => !hit.currentRoom);
  assert.ok(elsewhere.length >= 2);
  assert.ok(elsewhere.every(hit => hit.sessionId === old));
  assert.ok(found.results.filter(hit => hit.currentRoom).every(hit => hit.sessionId === current));
  assert.ok(!JSON.stringify(found).includes("Linux"));

  const hit = found.results.find(entry => entry.snippet.includes("Windows"));
  const context = await recallConversation(store, current, { sessionId: old, messageId: hit.messageId });
  assert.equal(context.title, "배포 논의");
  assert.equal(context.focus, hit.messageId);
  assert.deepEqual(context.messages.map(message => message.text), [
    "배포 순서 정하자", "먼저 빌드부터 해요", "배포 전에 Windows 스모크 테스트를 돌려", "알겠어요, 스모크 테스트 넣을게요", "고마워",
  ]);

  // 작업 범위가 다른 방은 id를 알아도 읽을 수 없습니다.
  const otherRooms = store.listSessions().filter(entry => entry.projectId === projectB);
  assert.equal((await recallConversation(store, current, { sessionId: otherRooms[0].id, messageId: "m6" })).status, "not_found");
  const fromLoose = await recallConversation(store, loose, { query: "스모크" });
  assert.deepEqual(fromLoose.results.map(entry => entry.sessionId), [loose]);
  assert.equal((await recallConversation(store, loose, { sessionId: otherLoose, messageId: "m9" })).status, "not_found");
  assert.equal((await recallConversation(store, current, { query: "쿠버네티스" })).status, "no_evidence");
});

test("recall requests are parsed strictly and hidden from the stream", () => {
  assert.deepEqual(parseRecallRequest('[[CODEPET_RECALL:{"query":"  배포   순서 "}]]'), { query: "배포 순서", offset: 0 });
  assert.deepEqual(parseRecallRequest('[[CODEPET_RECALL:{"sessionId":"s1-a","messageId":"m9"}]]'), { sessionId: "s1-a", messageId: "m9" });
  assert.equal(parseRecallRequest('[[CODEPET_RECALL:{"query":"x","rm":true}]]'), null);
  assert.equal(parseRecallRequest('[[CODEPET_RECALL:{"sessionId":"../x","messageId":"m"}]]'), null);
  assert.equal(parseRecallRequest('[[CODEPET_RECALL:{"query":"x","offset":999}]]'), null);

  const seen = [];
  const filter = traceEventFilter(event => seen.push(event));
  filter({ kind: "delta", text: "[[CODEPET_RE" });
  filter({ kind: "delta", text: 'CALL:{"query":"배포"}]]' });
  filter({ kind: "final", text: '[[CODEPET_RECALL:{"query":"배포"}]]' });
  assert.deepEqual(seen, []);
});

test("an agent recalls, then answers with the found context in the next prompt", async () => {
  const prompts = [];
  const answers = ['[[CODEPET_RECALL:{"query":"스모크"}]]', "지난 방 '배포 논의'에서 Windows로 정했어요."];
  const reads = [];
  const run = runWithTraceAccess({
    traceStore: null,
    recall: { read: async request => { reads.push(request); return { results: [{ title: "배포 논의", snippet: "Windows 스모크" }] }; } },
    sessionId: "s1", agentId: "claude", runId: "r1", prompt: "질문",
    startRun: ({ prompt, onEvent }) => {
      prompts.push(prompt);
      const text = answers[prompts.length - 1];
      onEvent({ kind: "final", text });
      return { promise: Promise.resolve({ ok: true, text }), cancel() {} };
    },
  });
  const result = await run.promise;
  assert.equal(result.text, "지난 방 '배포 논의'에서 Windows로 정했어요.");
  assert.deepEqual(reads, [{ query: "스모크", offset: 0 }]);
  assert.match(prompts[0], /지난 대화 회상/);
  assert.match(prompts[1], /Windows 스모크/);
});
