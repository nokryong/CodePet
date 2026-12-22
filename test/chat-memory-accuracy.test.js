const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ChatRoom } = require("../src/chat/chat-room");
const { ChatMemoryStore } = require("../src/chat/chat-memory-store");
const { findMergeCandidates } = require("../src/chat/chat-memory-consolidate");
const { checkReleased } = require("../src/chat/chat-memory-evidence");
const { isPendingMemory } = require("../src/chat/chat-memory-finish");
const { usedMemories } = require("../src/chat/chat-memory-use");
const { episodeClock, score, shouldArchive } = require("../src/chat/chat-memory-weight");

const PROJECT = "project-a";
const DAY = 24 * 60 * 60 * 1000;

function storeWith(t, rows) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-memory-accuracy-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new ChatMemoryStore({ root });
  const ids = {};
  for (const [key, text, type = "fact"] of rows) {
    ids[key] = store.remember(PROJECT, { key, type, text, source: { author: "claude" } }).memory.id;
  }
  return { store, ids };
}

const matches = (store, query) => store.snapshot(PROJECT, { query }).memories
  .filter(memory => memory.selectedBy === "match").map(memory => memory.key);

test("부르는 말과 흔한 말만 맞은 기억은 관련 기억으로 넣지 않는다", t => {
  const { store } = storeWith(t, [
    ["이모티콘 프롬프트", "완료 전에 기존 짚·젬·클 콘과 실제 결과를 대조한다."],
    ["EXAONE 연결", "LG 공식 주소를 쓴다."],
    ["짚의 정리 습관", "임시 파일을 바로 지운다."],
  ]);
  for (const query of ["@클 어때", "클 어때", "클은 어때", "실제 결과 및 상태"]) assert.deepEqual(matches(store, query), [], query);
  // 이름이 주제인 기억과, 낱말 하나로도 뜻이 분명한 질문은 그대로 찾습니다.
  assert.deepEqual(matches(store, "짚은 요즘 어때"), ["짚의 정리 습관"]);
  assert.deepEqual(matches(store, "EXAONE"), ["EXAONE 연결"]);
  assert.deepEqual(matches(store, "@짚 이모티콘 다시 그려줘"), ["이모티콘 프롬프트"]);
  // 기억 탭의 직접 검색에서는 약하게 맞은 기억도 계속 보입니다.
  assert.equal(store.search(PROJECT, "결과").results[0].weak, true);
});

test("@로 시작하는 패키지 이름은 부르는 말로 지우지 않는다", t => {
  const { store } = storeWith(t, [["의존성", "@electron/get 버전을 고정한다."]]);
  assert.deepEqual(matches(store, "@electron/get 어디서 써?"), ["의존성"]);
});

test("흔한 검색어 여러 개보다 드문 검색어 하나가 앞선다", t => {
  const { store } = storeWith(t, [
    ["서명 키", "키스토어 위치"],
    ...Array.from({ length: 12 }, (_, index) => [`기록 ${index}`, `실제 결과 확인 ${index}`]),
  ]);
  assert.equal(store.search(PROJECT, "실제 결과 키스토어").results[0].key, "서명 키");
});

test("노출은 세지 않고 답변이 기억을 활용했을 때만 센다", () => {
  const files = ["src/a.js"];
  const signing = { id: "signing", key: "APK 서명", text: "키스토어는 금고 폴더에 두고 별칭 codepet으로 서명한다." };
  const release = { id: "release", key: "v1.8.25 배포", text: "4598271 커밋을 배포했다.", source: { work: { files } } };
  const entries = [signing, release];
  const used = options => usedMemories(entries, options).map(entry => entry.id);

  assert.deepEqual(used({ responseText: "확인했어요." }), []);
  assert.deepEqual(used({ responseText: "키스토어는 금고 폴더에 있고 별칭은 codepet이에요." }), ["signing"]);
  // 질문이나 앞선 대화에 이미 있던 말을 되풀이한 것은 근거가 아닙니다.
  const echoed = "키스토어 금고 별칭 codepet";
  assert.deepEqual(used({ responseText: echoed, knownText: echoed }), []);
  assert.deepEqual(used({ responseText: "마지막은 v1.8.25예요." }), ["release"]);
  assert.deepEqual(used({ responseText: "마지막은 v1.8.25예요.", knownText: "v1.8.25 맞지?" }), []);
  assert.deepEqual(used({ responseText: "고쳤어요.", files }), []);
  // 기억을 고쳐 쓴 것은 활용이고, 묶음을 합치는 정리는 활용이 아닙니다.
  assert.deepEqual(used({ updates: [{ op: "remember", id: "signing" }, { op: "merge", ids: ["signing", "release"] }] }), ["signing"]);
});

test("여러 에이전트가 같은 메시지에 답해도 활용한 기억만 한 번 기록한다", async () => {
  const entries = [
    { id: "used", key: "키스토어", text: "금고 폴더에 보관하고 별칭은 codepet이다", scope: "project", selectedBy: "match" },
    { id: "exposed", key: "서명 메모", text: "서명은 매번 다시 한다", scope: "project", selectedBy: "match" },
  ];
  const recorded = [];
  const answers = { claude: "금고 폴더에 보관했고 별칭은 codepet이에요.", codex: "금고 폴더 보관, 별칭 codepet이요." };
  const room = new ChatRoom({
    sessionId: "room",
    agents: ["claude", "codex"].map(id => ({ id, name: id, available: true, enabled: true })),
    readMemory: () => ({ entries, writable: false }),
    recordMemoryUse: (_snapshot, fresh) => recorded.push(...fresh.map(entry => entry.id)),
    runAgent: ({ agent }) => ({ promise: Promise.resolve({ ok: true, text: answers[agent.id] }), cancel() {} }),
  });
  room.sendUserMessage("@모두 서명 어떻게 해?");
  await room.waitForIdle();
  assert.deepEqual(recorded, ["used"]);
});

test("부풀려진 옛 횟수는 상한까지만 반영하고, 직접 말한 일상은 작업 기록보다 오래 남긴다", () => {
  const now = 100 * DAY;
  const said = { status: "active", type: "fact", importance: 2, createdAt: 0, updatedAt: 0, source: { author: "user", ts: 0 } };
  assert.equal(score(said, { count: 8, lastUsedAt: 0 }, now), score(said, { count: 243, lastUsedAt: 0 }, now));
  const later = Array.from({ length: 40 }, (_, index) => ({ ...said, createdAt: index + 1, source: { author: "user", ts: index + 1 } }));
  assert.equal(shouldArchive(said, null, now, episodeClock(later)), true);
  assert.equal(shouldArchive(said, null, now, episodeClock(later, { personal: true })), false);
});

test("버전·PR·컴퓨터가 다른 기록은 문장이 비슷해도 통합 후보로 묶지 않는다", () => {
  const release = (id, version) => ({ id, type: "fact", key: `codepet v${version} 배포`,
    text: `main에 푸시하고 v${version} 정식 배포 완료. 전체 테스트 통과, 세 운영체제 CI와 공개 파일 SHA-256 검증 완료.` });
  const groups = entries => findMergeCandidates(entries).map(group => [...group.ids].sort());
  assert.deepEqual(groups([release("a", "1.8.22"), release("b", "1.8.25")]), []);
  assert.deepEqual(groups([release("a", "1.8.22"), release("b", "1.8.22")]), [["a", "b"]]);
  // 버전이 없는 기억이 다리가 되어 두 버전을 잇지 못합니다.
  const bridge = { id: "c", type: "fact", key: "배포", text: "main에 푸시하고 정식 배포 완료. 전체 테스트 통과, 세 운영체제 CI와 공개 파일 SHA-256 검증 완료." };
  assert.ok(groups([release("a", "1.8.22"), bridge, release("b", "1.8.25")]).every(ids => !(ids.includes("a") && ids.includes("b"))));
  const state = (id, key) => ({ id, type: "fact", key, text: "CodePet main은 GitHub와 일치하고 미푸시 커밋은 없다." });
  assert.deepEqual(groups([state("a", "soon-desktop 동기화 상태"), state("b", "soon_vm_win 동기화 상태")]), []);
  assert.deepEqual(groups([state("a", "soon-vm-win 동기화 상태"), state("b", "soon_vm_win 동기화 상태")]), [["a", "b"]]);
  assert.deepEqual(groups([state("a", "PR #44"), state("b", "PR #50")]), []);
  // 한 메시지에서 여러 배포를 언급해도 서로 다른 사건은 섞지 않습니다.
  const source = { sessionId: "s", messageId: "m" };
  assert.deepEqual(groups([{ ...release("a", "1.8.22"), source }, { ...release("b", "1.8.25"), source }]), []);
  assert.deepEqual(groups([{ ...release("a", "1.8.22"), source }, { ...release("b", "1.8.22"), source }]), [["a", "b"]]);
  assert.deepEqual(groups([state("a", "Code-Pet PR #44"), state("b", "Code-Pet PR #50")]), []);
  assert.deepEqual(groups(["desk", "vm"].map(device => ({ ...state(device, "동기화 상태"), source: { device } }))), []);
});

test("상태나 기능을 설명한 문장은 미완료 작업으로 보지 않는다", () => {
  const pending = text => isPendingMemory({ type: "fact", text });
  for (const text of [
    "원격 브랜치 23개도 정리됐고 main만 남아 있다.",
    "점검이 일부 완료 보고를 감지하지 못하는 현상을 고쳤다.",
    "미완료 작업·중단 이유·재개 방법을 기억하는 지침을 반영했다.",
    "도구가 지정 화풍을 똑같이 재현하지 못하고 어긋난다.",
  ]) assert.equal(pending(text), false, text);
  for (const text of [
    "정식 배포와 실제 Android 기기 검증은 남았다.",
    "실제 업데이트 설치는 미검증이다.",
    "수정·검증 미완료.",
    "아직 수정하지 않았다.",
    "패널에는 아직 연결되지 않았다.",
    "APK 서명 후 배포하지 못함.",
    "빌드가 막혀 있다.",
  ]) assert.equal(pending(text), true, text);
});

test("배포가 남았다는 기억의 커밋이 이미 버전에 들어갔으면 재확인 표시만 붙인다", async () => {
  const entry = (id, text) => ({ id, scope: "project", type: "fact", text });
  const tagged = entry("tagged", "abc1234를 푸시했다. 정식 배포는 남았다.");
  const bumped = entry("bumped", "abc2345를 푸시했다. 릴리즈와 실사용 확인은 남았다.");
  const waiting = entry("waiting", "abc3456을 푸시했다. 정식 배포는 남았다.");
  const elsewhere = entry("elsewhere", "abc4567을 푸시했다. 정식 배포는 남았다.");
  const testing = entry("testing", "abc5678을 배포했다. 실기기 검증은 남았다.");
  const asked = [];
  const git = async (_cwd, args) => {
    asked.push(args.join(" "));
    if (args.includes("abc4567")) throw new Error("unknown revision");
    if (args[0] === "tag") return args.includes("abc1234") ? "v2.0.0\nv2.1.0\n" : "";
    if (args[0] === "show") return JSON.stringify({ version: args[1].startsWith("abc2345") ? "2.0.0" : "2.1.0" });
    return "";
  };
  const snapshot = { workspace: "repo", entries: [tagged, bumped, waiting, elsewhere, testing] };
  const result = await checkReleased(snapshot, git);
  assert.match(result.entries[0].validity, /v2\.0\.0.*재확인/);
  assert.match(result.entries[1].validity, /2\.0\.0에서 2\.1\.0.*재확인/);
  assert.deepEqual(result.entries.slice(2).map(item => item.validity), [undefined, undefined, undefined]);
  assert.ok(!asked.some(command => command.includes("abc5678")));
  assert.equal(tagged.validity, undefined);
  assert.equal(result.entries[0].text, tagged.text);
});
