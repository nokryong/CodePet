const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { mountMemoryPanel, normalizeMemoryItem, filterMemories } = require("../src/chat-memory-panel");

class FakeTextNode {
  constructor(text) {
    this.nodeType = 3;
    this.textContent = String(text);
  }
}

class FakeClassList {
  constructor(element) {
    this.element = element;
    this.set = new Set();
  }
  add(...names) {
    for (const name of names) if (name) this.set.add(name);
    this.sync();
  }
  remove(...names) {
    for (const name of names) this.set.delete(name);
    this.sync();
  }
  toggle(name, force) {
    const next = force === undefined ? !this.set.has(name) : Boolean(force);
    if (next) this.set.add(name);
    else this.set.delete(name);
    this.sync();
    return next;
  }
  contains(name) {
    return this.set.has(name);
  }
  setFromString(value) {
    this.set = new Set(String(value || "").split(/\s+/).filter(Boolean));
  }
  sync() {
    this.element._className = [...this.set].join(" ");
  }
}

class FakeElement {
  constructor(tagName, ownerDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.children = [];
    this.attributes = new Map();
    this.dataset = {};
    this.listeners = new Map();
    this._className = "";
    this.classList = new FakeClassList(this);
    this.disabled = false;
    this.value = "";
    this.type = "";
    this.title = "";
    this.placeholder = "";
  }
  get className() {
    return this._className;
  }
  set className(value) {
    this._className = String(value || "");
    this.classList.setFromString(this._className);
  }
  get textContent() {
    return this.children.map((child) => child.textContent).join("");
  }
  set textContent(value) {
    this.children = value === "" || value == null ? [] : [new FakeTextNode(value)];
  }
  get childElementCount() {
    return this.children.filter((child) => child instanceof FakeElement).length;
  }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }
  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }
  append(...nodes) {
    for (const node of nodes) {
      this.children.push(typeof node === "string" ? new FakeTextNode(node) : node);
    }
  }
  replaceChildren(...nodes) {
    this.children = [];
    this.append(...nodes);
  }
  addEventListener(type, listener) {
    const list = this.listeners.get(type) || [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  dispatchEvent(type, event = {}) {
    const payload = { type, target: this, preventDefault() {}, ...event };
    for (const listener of this.listeners.get(type) || []) listener(payload);
  }
  findAll(predicate, result = []) {
    for (const child of this.children) {
      if (child instanceof FakeElement) {
        if (predicate(child)) result.push(child);
        child.findAll(predicate, result);
      }
    }
    return result;
  }
  find(predicate) {
    return this.findAll(predicate)[0] || null;
  }
}

function createFakeDocument() {
  const doc = {
    createElement(tag) {
      return new FakeElement(tag, doc);
    },
    createTextNode(text) {
      return new FakeTextNode(text);
    },
  };
  return doc;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test("기억 항목 정규화와 로컬 필터링은 다양한 필드 형태를 처리한다", () => {
  const item = normalizeMemoryItem({
    id: "m1",
    type: "decision",
    text: "릴리스 전에 Windows 스모크 테스트를 실행한다.",
    rev: 3,
    source: { sessionId: "s1", messageId: "msg1", author: "claude", ts: 1700000000000 },
    history: [{ text: "수동으로만 테스트한다.", updatedAt: 1699999000000 }],
  });
  assert.equal(item.id, "m1");
  assert.equal(item.kind, "decision");
  assert.equal(item.rev, 3);
  assert.equal(item.author, "claude");
  assert.equal(item.source.sessionId, "s1");
  assert.equal(item.source.messageId, "msg1");
  assert.equal(item.history.length, 1);

  assert.equal(filterMemories([item], "스모크").length, 1);
  assert.equal(filterMemories([item], "결정").length, 1);
  assert.equal(filterMemories([item], "없는키워드").length, 0);
});

test("프로젝트 없는 스레드에서도 기억 탭이 열리고 내 기억만 표시한다", async () => {
  const doc = createFakeDocument();
  const panel = doc.createElement("section");
  const calls = [];
  const view = mountMemoryPanel(panel, {
    sessionId: "s-standalone",
    projectId: null,
    api: {
      memoriesList: async (input) => {
        calls.push(input);
        return {
          ok: true,
          scope: "user",
          memories: [{ id: "u1", type: "preference", text: "한국어 존댓말 선호", rev: 1 }],
        };
      },
    },
  });
  await flush();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].scope, "user");
  assert.equal(calls[0].projectId, null);
  const scopeButtons = panel.findAll((el) => el.classList.contains("memory-scope-btn"));
  assert.equal(scopeButtons.length, 1);
  assert.equal(scopeButtons[0].dataset.scope, "user");
  assert.equal(panel.findAll((el) => el.classList.contains("memory-card")).length, 1);
  view.dispose();
});

test("프로젝트 스레드에서는 내 기억과 이 프로젝트를 전환하며 scope를 전달한다", async () => {
  const doc = createFakeDocument();
  const panel = doc.createElement("section");
  const listCalls = [];
  const deleteCalls = [];
  const view = mountMemoryPanel(panel, {
    sessionId: "s-proj",
    projectId: "proj-1",
    confirmDelete: () => true,
    api: {
      memoriesList: async (input) => {
        listCalls.push(input);
        return {
          ok: true,
          scope: input.scope,
          projectId: input.scope === "project" ? "proj-1" : null,
          memories: input.scope === "user"
            ? [{ id: "u1", type: "preference", text: "개인 기억 항목", rev: 4 }]
            : [{ id: "p1", type: "decision", text: "프로젝트 기억 항목", rev: 2 }],
        };
      },
      memoriesDelete: async (input) => {
        deleteCalls.push(input);
        return { ok: true, id: input.id };
      },
    },
  });
  await flush();
  const scopeButtons = panel.findAll((el) => el.classList.contains("memory-scope-btn"));
  assert.deepEqual(scopeButtons.map((btn) => btn.dataset.scope), ["user", "project"]);
  assert.equal(listCalls[0].scope, "project");
  assert.equal(listCalls[0].projectId, "proj-1");

  // 내 기억으로 전환
  scopeButtons[0].dispatchEvent("click");
  await flush();
  assert.equal(listCalls[1].scope, "user");
  assert.equal(listCalls[1].projectId, null);
  assert.match(panel.find((el) => el.classList.contains("memory-card-text")).textContent, /개인 기억 항목/);

  // 내 기억 삭제 시 scope: "user" 전달
  panel.find((el) => el.classList.contains("memory-delete-btn")).dispatchEvent("click");
  await flush();
  assert.deepEqual(deleteCalls, [{ sessionId: "s-proj", projectId: null, scope: "user", id: "u1", rev: 4 }]);
  view.dispose();
});

test("기억 목록·정정 이력·검색·원문 이동·삭제·실시간 갱신이 동작한다", async () => {
  const doc = createFakeDocument();
  const panel = doc.createElement("section");
  const navigated = [];
  const deletedCalls = [];
  const listQueries = [];
  let onUpdatedHandler = null;
  let unsubscribed = false;

  let records = [
    {
      id: "mem-1",
      type: "decision",
      text: "릴리스 전 Windows 스모크 테스트 실행",
      rev: 2,
      updatedAt: 1700000002000,
      source: { sessionId: "s-old", messageId: "m-42", author: "codex" },
      history: [{ text: "배포 전 수동 확인만 진행", updatedAt: 1700000001000 }],
    },
    {
      id: "mem-2",
      type: "error",
      text: "Windows 샌드박스에서 pnpm 설치는 외부 실행",
      rev: 1,
      updatedAt: 1700000003000,
      source: { sessionId: null, messageId: null, author: "claude" },
      history: [],
    },
  ];

  const api = {
    async memoriesList({ sessionId, projectId, query }) {
      listQueries.push({ sessionId, projectId, query });
      const trimmed = String(query || "").trim();
      const matched = !trimmed
        ? records
        : records.filter((entry) => entry.text.includes(trimmed.replace(/는$/, "")));
      return { ok: true, projectId, memories: matched, readOnly: false };
    },
    async memoriesDelete(payload) {
      deletedCalls.push(payload);
      records = records.filter((entry) => entry.id !== payload.id);
      return { ok: true, id: payload.id };
    },
    onMemoriesUpdated(handler) {
      onUpdatedHandler = handler;
      return () => { unsubscribed = true; };
    },
  };

  let confirmAnswer = false;
  const view = mountMemoryPanel(panel, {
    sessionId: "s-cur",
    projectId: "proj-1",
    api,
    debounceMs: 10,
    confirmDelete: () => confirmAnswer,
    navigateToMessage: (sessionId, messageId) => navigated.push({ sessionId, messageId }),
  });

  await flush();
  assert.equal(listQueries.length, 1);
  assert.equal(panel.findAll((el) => el.classList.contains("memory-card")).length, 2);
  assert.match(panel.find((el) => el.classList.contains("memory-history")).textContent, /이전 내용 1건/);

  // 원문 보기: 출처 있는 항목만 활성, 클릭 시 navigateToMessage 호출
  const sourceButtons = panel.findAll((el) => el.classList.contains("memory-source-btn"));
  assert.equal(sourceButtons[0].disabled, false);
  assert.equal(sourceButtons[1].disabled, true);
  sourceButtons[0].dispatchEvent("click");
  assert.deepEqual(navigated, [{ sessionId: "s-old", messageId: "m-42" }]);

  // 검색: 한국어 조사가 붙어도 서버 결과를 유지한다
  const searchInput = panel.find((el) => el.classList.contains("memory-search-input"));
  searchInput.value = "스모크는";
  searchInput.dispatchEvent("input");
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(listQueries.at(-1).query, "스모크는");
  const filteredCards = panel.findAll((el) => el.classList.contains("memory-card"));
  assert.equal(filteredCards.length, 1);
  assert.equal(filteredCards[0].dataset.memoryId, "mem-1");

  // 삭제 취소 시 API 호출 안 함
  const deleteBtn = filteredCards[0].find((el) => el.classList.contains("memory-delete-btn"));
  confirmAnswer = false;
  deleteBtn.dispatchEvent("click");
  await flush();
  assert.equal(deletedCalls.length, 0);

  // 삭제 확인 시 scope와 rev 포함해 호출하고 목록에서 제거
  confirmAnswer = true;
  deleteBtn.dispatchEvent("click");
  await flush();
  assert.deepEqual(deletedCalls, [{ sessionId: "s-cur", projectId: "proj-1", scope: "project", id: "mem-1", rev: 2 }]);
  assert.equal(panel.findAll((el) => el.classList.contains("memory-card")).length, 0);

  // 다른 프로젝트 변경 이벤트는 무시, 같은 프로젝트 변경 이벤트는 새로고침
  searchInput.value = "";
  searchInput.dispatchEvent("keydown", { key: "Enter" });
  await flush();
  const callsBefore = listQueries.length;
  onUpdatedHandler({ projectId: "proj-other" });
  await flush();
  assert.equal(listQueries.length, callsBefore);
  onUpdatedHandler({ projectId: "proj-1" });
  await flush();
  assert.equal(listQueries.length, callsBefore + 1);

  view.dispose();
  assert.equal(unsubscribed, true);
});

test("읽기 전용 응답에서는 삭제 버튼이 비활성화되고, 삭제 실패 시 항목을 유지한다", async () => {
  const doc = createFakeDocument();
  const panel = doc.createElement("section");
  const viewReadOnly = mountMemoryPanel(panel, {
    sessionId: "s1",
    projectId: "p1",
    api: {
      memoriesList: async () => ({
        ok: true,
        projectId: "p1",
        readOnly: true,
        memories: [{ id: "m1", type: "fact", text: "읽기 전용 테스트", rev: 1 }],
      }),
      memoriesCorrect: async () => ({ ok: true }),
      memoriesDelete: async () => ({ ok: true }),
    },
  });
  await flush();
  assert.equal(panel.find((el) => el.classList.contains("memory-edit-btn")).disabled, true);
  assert.equal(panel.find((el) => el.classList.contains("memory-delete-btn")).disabled, true);
  viewReadOnly.dispose();

  const panel2 = doc.createElement("section");
  const viewFail = mountMemoryPanel(panel2, {
    sessionId: "s1",
    projectId: "p1",
    confirmDelete: () => true,
    api: {
      memoriesList: async () => ({
        ok: true,
        projectId: "p1",
        readOnly: false,
        memories: [{ id: "m1", type: "fact", text: "충돌 테스트", rev: 1 }],
      }),
      memoriesDelete: async () => ({ ok: false, error: "이미 수정됐어요." }),
    },
  });
  await flush();
  panel2.find((el) => el.classList.contains("memory-delete-btn")).dispatchEvent("click");
  await flush();
  assert.equal(panel2.findAll((el) => el.classList.contains("memory-card")).length, 1);
  assert.match(panel2.find((el) => el.classList.contains("memory-status")).textContent, /이미 수정됐어요/);
  viewFail.dispose();
});

test("개인·프로젝트 기억을 패널에서 직접 수정하고 오류·취소·검증을 처리한다", async () => {
  const doc = createFakeDocument();
  const panel = doc.createElement("section");
  const correctCalls = [];
  let shouldFail = false;
  let syncUpdate;

  const store = {
    project: [{ id: "p1", type: "decision", text: "기존 프로젝트 규칙", rev: 2, updatedAt: 1700000001000, history: [] }],
    user: [{ id: "u1", type: "preference", text: "기존 개인 선호", rev: 5, updatedAt: 1700000002000, history: [] }],
  };

  const view = mountMemoryPanel(panel, {
    sessionId: "s-edit",
    projectId: "proj-1",
    api: {
      memoriesList: async ({ scope }) => ({
        ok: true,
        scope,
        projectId: scope === "project" ? "proj-1" : null,
        memories: store[scope],
        readOnly: false,
      }),
      memoriesCorrect: async (payload) => {
        correctCalls.push(payload);
        if (shouldFail) return { ok: false, error: "기억이 바뀌었거나 이미 삭제됐어요. 목록을 새로고침해 주세요." };
        const list = store[payload.scope];
        const prev = list.find((entry) => entry.id === payload.id);
        const next = {
          ...prev,
          id: `${payload.id}-next`,
          text: payload.text,
          rev: payload.rev + 1,
          updatedAt: 1700000009000,
          source: { sessionId: payload.sessionId, author: "user" },
          history: [...prev.history, prev],
        };
        store[payload.scope] = list.map((entry) => (entry.id === payload.id ? next : entry));
        return { ok: true, memory: next };
      },
      memoriesDelete: async () => ({ ok: true }),
      onMemoriesUpdated: (handler) => { syncUpdate = handler; return () => {}; },
    },
  });

  await flush();

  // 프로젝트 기억 수정 시작 → 빈 값은 클라이언트 검증에서 막고 편집 모드 유지
  panel.find((el) => el.classList.contains("memory-edit-btn")).dispatchEvent("click");
  let editor = panel.find((el) => el.classList.contains("memory-edit-input"));
  assert.equal(editor.value, "기존 프로젝트 규칙");
  editor.value = "   ";
  editor.dispatchEvent("input");
  panel.find((el) => el.classList.contains("memory-save-btn")).dispatchEvent("click");
  await flush();
  assert.equal(correctCalls.length, 0);
  assert.ok(panel.find((el) => el.classList.contains("memory-edit-input")));
  assert.match(panel.find((el) => el.classList.contains("memory-status")).textContent, /1~300자/);

  // Escape로 편집 취소
  editor.dispatchEvent("keydown", { key: "Escape" });
  assert.equal(panel.find((el) => el.classList.contains("memory-edit-input")), null);

  // 변경 없이 저장하면 IPC 호출 없이 편집 종료
  panel.find((el) => el.classList.contains("memory-edit-btn")).dispatchEvent("click");
  panel.find((el) => el.classList.contains("memory-save-btn")).dispatchEvent("click");
  await flush();
  assert.equal(correctCalls.length, 0);
  assert.equal(panel.find((el) => el.classList.contains("memory-edit-input")), null);

  // 충돌 오류 시 입력 중인 초안을 유지하고 오류 표시
  panel.find((el) => el.classList.contains("memory-edit-btn")).dispatchEvent("click");
  editor = panel.find((el) => el.classList.contains("memory-edit-input"));
  editor.value = "새 프로젝트 규칙";
  editor.dispatchEvent("input");
  const original = store.project[0];
  store.project[0] = { ...original, id: "synced-p1", rev: 3, text: "다른 PC에서 바꾼 프로젝트 규칙" };
  syncUpdate({ projectId: "proj-1" });
  await flush();
  assert.equal(panel.find((el) => el.classList.contains("memory-edit-input")).value, "새 프로젝트 규칙");
  shouldFail = true;
  panel.find((el) => el.classList.contains("memory-save-btn")).dispatchEvent("click");
  await flush();
  assert.equal(correctCalls.length, 1);
  assert.equal(panel.find((el) => el.classList.contains("memory-edit-input")).value, "새 프로젝트 규칙");
  assert.match(panel.find((el) => el.classList.contains("memory-status")).textContent, /새로고침/);

  // 프로젝트 기억 Ctrl+Enter 저장 성공 → 새 내용·이력 반영
  store.project[0] = original;
  shouldFail = false;
  panel.find((el) => el.classList.contains("memory-edit-input")).dispatchEvent("keydown", { key: "Enter", ctrlKey: true });
  await flush();
  assert.deepEqual(correctCalls.at(-1), {
    sessionId: "s-edit",
    projectId: "proj-1",
    scope: "project",
    id: "p1",
    rev: 2,
    text: "새 프로젝트 규칙",
  });
  assert.equal(panel.find((el) => el.classList.contains("memory-edit-input")), null);
  assert.match(panel.find((el) => el.classList.contains("memory-card-text")).textContent, /새 프로젝트 규칙/);
  assert.match(panel.find((el) => el.classList.contains("memory-history")).textContent, /이전 내용 1건/);

  // 내 기억 탭 전환 후 개인 기억 수정 (scope: "user", projectId: null)
  const scopeButtons = panel.findAll((el) => el.classList.contains("memory-scope-btn"));
  scopeButtons[0].dispatchEvent("click");
  await flush();
  panel.find((el) => el.classList.contains("memory-edit-btn")).dispatchEvent("click");
  editor = panel.find((el) => el.classList.contains("memory-edit-input"));
  editor.value = "수정된 개인 선호";
  editor.dispatchEvent("input");
  panel.find((el) => el.classList.contains("memory-save-btn")).dispatchEvent("click");
  await flush();
  assert.deepEqual(correctCalls.at(-1), {
    sessionId: "s-edit",
    projectId: null,
    scope: "user",
    id: "u1",
    rev: 5,
    text: "수정된 개인 선호",
  });
  assert.match(panel.find((el) => el.classList.contains("memory-card-text")).textContent, /수정된 개인 선호/);
  assert.match(panel.find((el) => el.classList.contains("memory-status")).textContent, /기억을 수정했어요/);

  view.dispose();
});

test("작업 패널 HTML·CSS·프리로드·렌더러에 기억 탭과 수정 API가 연결되어 있다", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "src", "chat.html"), "utf8");
  const css = require("./helpers/chat-css").readChatCss();
  const preload = fs.readFileSync(path.join(__dirname, "..", "src", "chat-preload.js"), "utf8");
  const renderer = fs.readFileSync(path.join(__dirname, "..", "src", "chat.js"), "utf8");

  assert.match(html, /data-tab="memory"/);
  assert.match(html, /id="side-tab-memory"/);
  assert.match(html, /src="\.\/chat-memory-panel\.js"/);
  assert.match(css, /#side-tab-memory\[hidden\]\s*\{\s*display:\s*none/);
  assert.match(css, /\.memory-card\s*\{/);
  assert.match(css, /\.memory-edit-input\s*\{/);
  assert.match(preload, /memoriesCorrect:\s*\(\{\s*sessionId,\s*projectId,\s*id,\s*rev,\s*scope,\s*text\s*\}\)\s*=>[\s\S]*?"chat:memory:correct"/);
  assert.match(renderer, /window\.chatMemoryPanel\?\.mountMemoryPanel/);
  assert.match(renderer, /memoryView\?\.dispose\?\.\(\)/);
});
