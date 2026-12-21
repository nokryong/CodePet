const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { readChatRenderer } = require("./helpers/chat-renderer");

const chatSource = readChatRenderer();
const snippetMatch = chatSource.match(
  /const MEMORY_WARNING_TEXT\s*=[\s\S]*?window\.chatApi\.onMemoryWarning\?\.\(handleMemoryWarning\);/
);

function loadMemoryWarning(withApi = true) {
  assert.ok(snippetMatch, "채팅 창 스크립트에 onMemoryWarning 연동 코드가 없습니다.");
  let handler = null;
  let uiCalls = 0;
  const notices = [];
  const ctx = {
    activeSessionId: "room-1",
    uiText: (text) => ((uiCalls += 1), text),
    flashNotice: (text, isError = true) => notices.push({ text, isError }),
    window: { chatApi: withApi ? { onMemoryWarning: (fn) => { handler = fn; } } : {} },
  };
  vm.runInNewContext(snippetMatch[0], ctx);
  return { ctx, notices, handler, getUiCalls: () => uiCalls };
}

test("활성 방의 4가지 reason만 기억 탭 안내로 표시하고 raw 데이터를 노출하지 않는다", () => {
  const { notices, handler, getUiCalls } = loadMemoryWarning();
  const runIdx = chatSource.indexOf("window.chatApi.onRunEvent(handleRunEvent);");
  assert.ok(runIdx !== -1 && runIdx < snippetMatch.index);
  assert.equal(typeof handler, "function");

  const reasons = ["conflict", "not_found", "failed", "needs_review"];
  for (const reason of reasons) {
    handler({ sessionId: "room-1", agentId: "secret-agent", reason, raw: "RAW_DUMP" });
  }
  assert.equal(notices.length, 4);
  assert.equal(getUiCalls(), 4);
  notices.forEach(({ text, isError }, idx) => {
    assert.match(text, /기억 탭/);
    assert.equal(isError, reasons[idx] !== "needs_review");
    for (const forbidden of ["room-1", "secret-agent", "RAW_DUMP", reasons[idx]]) {
      assert.ok(!text.includes(forbidden), `raw 노출 감지: ${forbidden}`);
    }
  });
});

test("비활성 방, 미지원 reason, API 미제공 시 안전하게 무시한다", () => {
  const { ctx, notices, handler } = loadMemoryWarning();
  handler({ sessionId: "room-2", agentId: "a1", reason: "conflict" });
  handler({ sessionId: "room-1", agentId: "a1", reason: "unknown_raw" });
  handler({ sessionId: "room-1", agentId: "a1", reason: "__proto__" });
  ctx.activeSessionId = null;
  handler({ sessionId: "room-1", agentId: "a1", reason: "failed" });
  assert.equal(notices.length, 0);
  assert.doesNotThrow(() => loadMemoryWarning(false));
});
