const test = require("node:test");
const assert = require("node:assert/strict");
const { checkMemoryFinish, isPendingMemory, isWorkFollowUp, preservesWorkResult } = require("../src/chat/chat-memory-finish");

test("작업 요약이 커밋이나 검증 단계를 바꾸면 거부한다", () => {
  const inputs = [{ text: "오류 수정 완료. abcd123 커밋을 푸시했다." }, { text: "다른 PC에서 실기기 확인 완료." }];
  assert.ok(preservesWorkResult(inputs, "abcd123 푸시 및 실기기 확인 완료"));
  for (const text of ["abcd123 푸시와 배포 및 실기기 확인 완료", "abcd123 푸시 완료",
    "abcd123 푸시 및 실기기 확인 예정", "abcd124 푸시 및 실기기 확인 완료", "푸시 및 실기기 확인 완료"]) {
    assert.equal(preservesWorkResult(inputs, text), false, text);
  }
});

const apk = { id: "apk", scope: "project", type: "error", key: "APK 배포", text: "APK 서명 후 배포하지 못함. 키스토어 비밀번호가 필요하다." };
const room = { id: "room", scope: "project", type: "decision", key: "에이전트룸", text: "에이전트룸 출시 구상 중" };
const none = { pendingIds: [], blocker: false };
const check = (responseText, extra = {}) =>
  checkMemoryFinish({ entries: [apk, room], responseText, userText: "", sessionId: "s1", ...extra });


test("isPendingMemory는 미완료 작업과 구상 중인 기억만 참으로 본다", () => {
  assert.equal(isPendingMemory(apk), true);
  assert.equal(isPendingMemory(room), true);
  assert.equal(isPendingMemory({ type: "fact", text: "1.8.19 배포 완료" }), false);
  assert.equal(isPendingMemory({ type: "procedure", text: "배포 전에 Windows 스모크 테스트를 실행한다." }), false);
  assert.equal(isPendingMemory({ type: "preference", text: "아직 정하지 못한 색상" }), false);
  assert.equal(isPendingMemory(null), false);
  assert.equal(isPendingMemory({ type: "preference", text: "구상 중. 방에서 작업하는 모습" }), true);
  assert.equal(isPendingMemory({ type: "fact", text: "릴리즈와 실사용 확인은 아직이다." }), true);
});

test("짧은 작업 후속 요청과 새 주제를 구분한다", () => {
  for (const query of ["@짚 푸시해줄래?", "좋아 릴리즈해!", "이어서 진행해", "계속", "push it"]) assert.ok(isWorkFollowUp(query), query);
  for (const query of ["푸시 알림 설정 설명해줘", "테스트 데이터는 어디 있어?", "알림 기능 추가", "이메일 서명"]) assert.equal(isWorkFollowUp(query), false, query);
});

test("막힌 작업을 기억으로 남기지 않으면 blocker", () => {
  assert.deepEqual(check("APK 배포하지 못했어요. 키스토어가 없어요.", { entries: [] }), { pendingIds: [], blocker: true });
  const recorded = { op: "remember", scope: "project", key: "APK 배포", type: "error", text: "APK 배포하지 못함" };
  assert.deepEqual(check("APK 배포하지 못했어요.", { entries: [], updates: [recorded] }), none);
  assert.deepEqual(check("APK 배포하지 못했어요."), { pendingIds: ["apk"], blocker: false });
  assert.deepEqual(check("APK 배포 완료하지 못했어요."), { pendingIds: ["apk"], blocker: false });
});

test("명시적 완료는 같은 주제의 미완료 기억만 갱신 대상으로 고른다", () => {
  assert.deepEqual(check("APK 서명 및 배포 완료"), { pendingIds: ["apk"], blocker: false });
  assert.deepEqual(check("에이전트룸을 출시했어요."), { pendingIds: ["room"], blocker: false });
  assert.deepEqual(check("", { userText: "APK 배포 완료했어" }).pendingIds, ["apk"]);
});

test("미래 계획, 동사 없는 제목, 질문, 일반 푸시, 다른 주제는 무시한다", () => {
  for (const text of [
    "에이전트룸 출시는 다음에 할게요.",
    "에이전트룸 출시",
    "APK 배포 완료했나요?",
    "푸시 완료했어요.",
    "깃허브 푸시 완료",
    "설정 화면 배포 완료했어요.",
    "실패 없이 테스트를 마쳤어요.",
    "테스트가 실패했지만 다시 실행해서 통과했어요.",
    "Tests: 100 passed, 0 failed.",
    "APK 배포 실패 시 로그를 확인하세요.",
    "APK 배포가 완료되면 알려드릴게요.",
  ]) assert.deepEqual(check(text), none, text);
});

test("인용, 코드, 기억 줄과 이미 갱신한 기억은 제외한다", () => {
  const quoted = '로그에 "APK 배포하지 못했어요"라고 적혀 있었어요.\n> APK 배포 실패했어요\n'
    + "```\nAPK 배포 실패했어요\n```\n`APK 서명 및 배포 완료`";
  assert.deepEqual(check(quoted), none);
  const updated = { op: "remember", id: "apk", key: "APK 배포", type: "fact", text: "APK 배포 완료" };
  assert.deepEqual(check("APK 서명 및 배포 완료했어요.", { updates: [updated] }), none);
});

test("개인 기억과 잘못된 입력은 건드리지 않는다", () => {
  const personal = { ...apk, id: "mine", scope: "user" };
  assert.deepEqual(check("APK 서명 및 배포 완료", { entries: [personal] }), none);
  assert.deepEqual(check("APK 배포하지 못했어요.", { sessionId: "" }), none);
  assert.deepEqual(checkMemoryFinish(), none);
});
