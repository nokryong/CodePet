const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const {
  mountMemoryPanel,
  normalizeMemoryItem,
  filterMemories,
  clarityInfo,
  scopeShareInfo,
  normalizeSleepReport,
} = require("../src/chat-memory-panel");
const { ChatMemoryStore } = require("../src/chat/chat-memory-store");
const { createChatFeature } = require("../src/chat/chat-ipc");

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
      memoriesDelete: async () => ({ ok: true }),
    },
  });
  await flush();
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

test("작업 패널 HTML·CSS·렌더러에 기억 탭과 모듈이 연결되어 있다", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "src", "chat.html"), "utf8");
  const css = require("./helpers/chat-css").readChatCss();
  const renderer = fs.readFileSync(path.join(__dirname, "..", "src", "chat.js"), "utf8");

  assert.match(html, /data-tab="memory"/);
  assert.match(html, /id="side-tab-memory"/);
  assert.match(html, /src="\.\/chat-memory-panel\.js"/);
  assert.match(css, /#side-tab-memory\[hidden\]\s*\{\s*display:\s*none/);
  assert.match(css, /\.memory-card\s*\{/);
  assert.match(css, /\.memory-inferred-badge\s*\{/);
  assert.match(css, /\.memory-edit-form\s*\{/);
  assert.match(renderer, /window\.chatMemoryPanel\?\.mountMemoryPanel/);
  assert.match(renderer, /memoryView\?\.dispose\?\.\(\)/);

  const preload = fs.readFileSync(path.join(__dirname, "..", "src", "chat-preload.js"), "utf8");
  const ipc = fs.readFileSync(path.join(__dirname, "..", "src", "chat", "chat-ipc.js"), "utf8");
  assert.match(preload, /memoriesCorrect:/);
  assert.match(preload, /memoriesPin:/);
  assert.match(ipc, /"chat:memory:correct"/);
  assert.match(ipc, /"chat:memory:pin"/);
});

test("추정 배지·출처 보기·인라인 수정·고정 토글이 동작한다", async () => {
  const doc = createFakeDocument();
  const panel = doc.createElement("section");
  const correctCalls = [];
  const pinCalls = [];

  let records = [
    {
      id: "m-1",
      key: "배포 원칙",
      type: "decision",
      text: "자체 서버 없이 동작한다.",
      trust: "conversation",
      pinned: false,
      rev: 1,
      updatedAt: 1700000001000,
      source: { sessionId: "s-1", messageId: "msg-1", title: "설계 논의방", author: "user", ts: 1700000001000 },
      history: [],
    },
    {
      id: "m-2",
      key: "응답 스타일",
      type: "preference",
      text: "설명은 표로 정리하는 편을 선호한다.",
      trust: "inferred",
      pinned: false,
      rev: 2,
      reason: "최근 대화에서 표 요청이 반복됨",
      updatedAt: 1700000002000,
      source: { sessionId: "s-2", messageId: "msg-9", title: "개편 회의", author: "claude", ts: 1700000002000 },
      history: [],
    },
  ];

  let failNextCorrect = false;
  const api = {
    async memoriesList() {
      return { ok: true, projectId: "proj-1", scope: "project", memories: records, readOnly: false };
    },
    async memoriesCorrect(payload) {
      correctCalls.push(payload);
      if (failNextCorrect) {
        failNextCorrect = false;
        return { ok: false, error: "수정 충돌이 발생했어요." };
      }
      const prev = records.find((r) => r.id === payload.id);
      const next = {
        ...prev,
        id: `${payload.id}-v2`,
        type: payload.type || prev.type,
        text: payload.text,
        trust: "conversation",
        rev: 1,
        history: [{ text: prev.text, updatedAt: prev.updatedAt }],
      };
      records = records.map((r) => (r.id === payload.id ? next : r));
      return { ok: true, memory: next };
    },
    async memoriesPin(payload) {
      pinCalls.push(payload);
      const prev = records.find((r) => r.id === payload.id);
      const next = { ...prev, pinned: payload.pinned, rev: (prev.rev || 1) + 1 };
      records = records.map((r) => (r.id === payload.id ? next : r));
      return { ok: true, memory: next };
    },
    async memoriesDelete() {
      return { ok: true };
    },
  };

  const view = mountMemoryPanel(panel, {
    sessionId: "s-cur",
    projectId: "proj-1",
    api,
  });
  await flush();

  // 추정 배지와 출처 보기 표시 확인
  const cards = panel.findAll((el) => el.classList.contains("memory-card"));
  assert.equal(cards.length, 2);
  assert.equal(cards[0].find((el) => el.classList.contains("memory-inferred-badge")), null);
  assert.equal(cards[1].find((el) => el.classList.contains("memory-inferred-badge")).textContent, "추정");
  const sourceDetails = cards[1].find((el) => el.classList.contains("memory-source-details"));
  assert.ok(sourceDetails);
  assert.match(sourceDetails.textContent, /출처 보기/);
  assert.match(sourceDetails.textContent, /개편 회의/);
  assert.match(sourceDetails.textContent, /최근 대화에서 표 요청이 반복됨/);

  // 고정 토글 시 상단 정렬 + 고정 배지 + aria-pressed 갱신
  cards[1].find((el) => el.classList.contains("memory-pin-btn")).dispatchEvent("click");
  await flush();
  assert.deepEqual(pinCalls, [{ sessionId: "s-cur", projectId: "proj-1", scope: "project", id: "m-2", rev: 2, pinned: true }]);
  const sortedCards = panel.findAll((el) => el.classList.contains("memory-card"));
  assert.equal(sortedCards[0].dataset.memoryId, "m-2");
  assert.equal(sortedCards[0].classList.contains("is-pinned"), true);
  assert.equal(sortedCards[0].find((el) => el.classList.contains("memory-pinned-badge")).textContent, "고정");
  assert.equal(sortedCards[0].find((el) => el.classList.contains("memory-pin-btn")).getAttribute("aria-pressed"), "true");

  // 수정 모드 진입 → 빈 문자열 방어 → 실패 시 편집 유지 → 정상 저장 시 추정 해제
  sortedCards[0].find((el) => el.classList.contains("memory-edit-btn")).dispatchEvent("click");
  let editInput = panel.find((el) => el.classList.contains("memory-edit-input"));
  let typeSelect = panel.find((el) => el.classList.contains("memory-edit-type"));
  assert.ok(editInput);
  assert.equal(editInput.value, "설명은 표로 정리하는 편을 선호한다.");

  editInput.value = "   ";
  editInput.dispatchEvent("input");
  panel.find((el) => el.classList.contains("memory-save-btn")).dispatchEvent("click");
  await flush();
  assert.equal(correctCalls.length, 0);
  assert.match(panel.find((el) => el.classList.contains("memory-status")).textContent, /입력해 주세요/);

  editInput.value = "핵심 비교는 마크다운 표로 정리한다.";
  editInput.dispatchEvent("input");
  typeSelect.value = "procedure";
  typeSelect.dispatchEvent("change");

  failNextCorrect = true;
  panel.find((el) => el.classList.contains("memory-save-btn")).dispatchEvent("click");
  await flush();
  assert.equal(correctCalls.length, 1);
  assert.ok(panel.find((el) => el.classList.contains("memory-edit-input")));
  assert.match(panel.find((el) => el.classList.contains("memory-status")).textContent, /수정 충돌/);

  panel.find((el) => el.classList.contains("memory-save-btn")).dispatchEvent("click");
  await flush();
  assert.equal(correctCalls.length, 2);
  assert.deepEqual(correctCalls[1], {
    sessionId: "s-cur",
    projectId: "proj-1",
    scope: "project",
    id: "m-2",
    rev: 3,
    text: "핵심 비교는 마크다운 표로 정리한다.",
    type: "procedure",
  });
  assert.equal(panel.find((el) => el.classList.contains("memory-edit-form")), null);
  const updatedFirst = panel.findAll((el) => el.classList.contains("memory-card"))[0];
  assert.equal(updatedFirst.dataset.memoryId, "m-2-v2");
  assert.equal(updatedFirst.find((el) => el.classList.contains("memory-inferred-badge")), null);
  assert.match(updatedFirst.find((el) => el.classList.contains("memory-card-text")).textContent, /핵심 비교는 마크다운 표로 정리한다/);
  assert.match(updatedFirst.find((el) => el.classList.contains("memory-history")).textContent, /이전 내용 1건/);

  // Escape 키로 편집 취소
  updatedFirst.find((el) => el.classList.contains("memory-edit-btn")).dispatchEvent("click");
  panel.find((el) => el.classList.contains("memory-edit-input")).dispatchEvent("keydown", { key: "Escape" });
  assert.equal(panel.find((el) => el.classList.contains("memory-edit-form")), null);

  view.dispose();
});

test("읽기 전용 응답에서는 수정·고정·삭제 버튼이 모두 비활성화된다", async () => {
  const doc = createFakeDocument();
  const panel = doc.createElement("section");
  const view = mountMemoryPanel(panel, {
    sessionId: "s1",
    projectId: "p1",
    api: {
      memoriesList: async () => ({
        ok: true,
        projectId: "p1",
        readOnly: true,
        memories: [{ id: "m1", type: "fact", text: "읽기 전용 항목", trust: "inferred", pinned: false, rev: 1 }],
      }),
      memoriesCorrect: async () => ({ ok: true }),
      memoriesPin: async () => ({ ok: true }),
      memoriesDelete: async () => ({ ok: true }),
    },
  });
  await flush();
  assert.equal(panel.find((el) => el.classList.contains("memory-pin-btn")).disabled, true);
  assert.equal(panel.find((el) => el.classList.contains("memory-edit-btn")).disabled, true);
  assert.equal(panel.find((el) => el.classList.contains("memory-delete-btn")).disabled, true);
  view.dispose();
});

test("정규화와 로컬 필터링은 추정·고정·주제·사유 필드를 반영한다", () => {
  const item = normalizeMemoryItem({
    id: "m-inf",
    key: "원격 규칙",
    type: "decision",
    text: "별도 앱 없이 동작해야 한다.",
    trust: "inferred",
    pinned: true,
    reason: "반복 언급",
    source: { sessionId: "s1", messageId: "msg1", title: "원격 방", author: "user", ts: 1700000005000, excerpt: "앱 설치 없이" },
  });
  assert.equal(item.key, "원격 규칙");
  assert.equal(item.trust, "inferred");
  assert.equal(item.pinned, true);
  assert.equal(item.reason, "반복 언급");
  assert.equal(item.source.ts, 1700000005000);
  assert.equal(item.source.excerpt, "앱 설치 없이");
  assert.equal(filterMemories([item], "추정").length, 1);
  assert.equal(filterMemories([item], "고정").length, 1);
  assert.equal(filterMemories([item], "원격 규칙").length, 1);
  assert.equal(filterMemories([item], "반복 언급").length, 1);
});

test("chat:memory:list/correct/pin IPC가 출처 제목·수정 확정·고정 상태를 처리한다", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-memory-ipc-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const chatPageUrl = pathToFileURL(path.join(__dirname, "..", "src", "chat.html")).href;

  const project = { id: "proj-1", name: "테스트 프로젝트", path: null };
  const session = { id: "sess-1", title: "장기기억 회의", projectId: project.id, workspace: null, readOnly: false };
  let config = { activeSessionId: session.id, memorySync: { enabled: false }, remote: { enabled: false } };
  const fakeStore = {
    root,
    readOnly: false,
    projectsById: new Map([[project.id, project]]),
    now: () => Date.now(),
    listProjects: () => [project],
    listSessions: () => [session],
    hasSession: (id) => id === session.id,
    readMeta: (id) => (id === session.id ? session : null),
    getConfig: () => config,
    patchConfig: (patch) => { config = { ...config, ...patch }; return config; },
    setSessionAttention: () => false,
    close() {},
  };
  const memoryStore = ChatMemoryStore.forChatStore(fakeStore);
  const created = memoryStore.remember(project.id, {
    key: "원격 정책",
    type: "decision",
    text: "자체 서버 없이 동작한다.",
    trust: "inferred",
    source: { sessionId: session.id, messageId: "m-1", author: "claude", ts: 1700000000000, device: "other-host" },
  });
  assert.equal(created.ok, true);

  const handlers = new Map();
  const broadcasts = [];
  class FakeBrowserWindow {
    constructor() {
      this.webContents = {
        mainFrame: { url: chatPageUrl },
        send: (channel, payload) => broadcasts.push({ channel, payload }),
        on() {},
        once() {},
        setWindowOpenHandler() {},
      };
    }
    on() {}
    once() {}
    isDestroyed() { return false; }
    isMinimized() { return false; }
    loadFile() { return Promise.resolve(); }
    show() {}
    focus() {}
    setMenuBarVisibility() {}
    removeMenu() {}
  }

  const feature = createChatFeature({
    store: fakeStore,
    storeRoot: root,
    remote: false,
    electron: {
      ipcMain: { handle: (name, handler) => handlers.set(name, handler), on() {} },
      dialog: {},
      BrowserWindow: FakeBrowserWindow,
      shell: {},
    },
  });
  t.after(() => feature.shutdown());
  feature.registerIpcHandlers();
  const win = feature.openWindow(session.id);
  const event = { sender: win.webContents, senderFrame: win.webContents.mainFrame };

  const listed = await handlers.get("chat:memory:list")(event, {
    sessionId: session.id,
    projectId: project.id,
    scope: "project",
    query: "",
  });
  assert.equal(listed.ok, true);
  assert.equal(listed.memories.length, 1);
  assert.equal(listed.memories[0].trust, "inferred");
  assert.equal(listed.memories[0].pinned, false);
  assert.equal(listed.memories[0].source.title, "장기기억 회의");

  const pinned = await handlers.get("chat:memory:pin")(event, {
    sessionId: session.id,
    projectId: project.id,
    scope: "project",
    id: created.memory.id,
    rev: created.memory.rev,
    pinned: true,
  });
  assert.equal(pinned.ok, true);
  assert.equal(pinned.memory.pinned, true);
  assert.equal(pinned.memory.source.title, "장기기억 회의");

  const corrected = await handlers.get("chat:memory:correct")(event, {
    sessionId: session.id,
    projectId: project.id,
    scope: "project",
    id: pinned.memory.id,
    rev: pinned.memory.rev,
    text: "자체 서버 없이 로컬과 동기화로 동작한다.",
    type: "decision",
  });
  assert.equal(corrected.ok, true);
  assert.equal(corrected.memory.trust, "conversation");
  assert.equal(corrected.memory.pinned, true);
  assert.equal(corrected.memory.text, "자체 서버 없이 로컬과 동기화로 동작한다.");
  assert.equal(corrected.memory.source.title, "장기기억 회의");
  assert.equal(corrected.memory.source.device, os.hostname());
  assert.equal(corrected.memory.history[0].source.device, "other-host");
  assert.equal(corrected.memory.history.length, 1);
  assert.ok(broadcasts.some((entry) => entry.channel === "chat:memory:changed"));
});

test("기억 선명도 단계와 수면 정리 리포트 정규화가 동작한다", () => {
  const vivid = normalizeMemoryItem({ id: "m1", type: "decision", text: "핵심 규칙", score: 0.86, usage: { count: 4, lastUsedAt: 1700000000000 } });
  const moderate = normalizeMemoryItem({ id: "m2", type: "fact", text: "일반 사실", score: 0.5 });
  const fading = normalizeMemoryItem({ id: "m3", type: "error", text: "오래된 오류", score: 0.18 });
  const archived = normalizeMemoryItem({ id: "m4", type: "fact", text: "잠든 사실", status: "archived", score: 0.08 });
  const legacy = normalizeMemoryItem({ id: "m5", type: "fact", text: "점수 없음" });

  assert.deepEqual(clarityInfo(vivid), { tier: "vivid", label: "선명함", percent: 86 });
  assert.deepEqual(clarityInfo(moderate), { tier: "moderate", label: "보통", percent: 50 });
  assert.deepEqual(clarityInfo(fading), { tier: "fading", label: "희미함", percent: 18 });
  assert.deepEqual(clarityInfo(archived), { tier: "dormant", label: "잠듦", percent: 8 });
  assert.equal(clarityInfo(legacy), null);
  assert.equal(vivid.usageCount, 4);

  const report = normalizeSleepReport({
    date: "2026-12-10",
    entries: [
      { id: "e1", action: "merge", summary: "중복 릴리스 기억 2건 병합", memoryIds: ["a", "b"] },
      { id: "e2", action: "archive", text: "오래된 임시 메모 잠듦" },
    ],
  });
  assert.equal(report.date, "2026-12-10");
  assert.equal(report.entries.length, 2);
  assert.equal(report.entries[0].action, "merge");
  assert.equal(report.entries[1].action, "archive");
  assert.equal(normalizeSleepReport(null), null);

  const historyReport = normalizeSleepReport({
    date: "2026-12-10",
    status: "done",
    finishedAt: 1700001000000,
    undoneAt: 1700002000000,
    operations: [{ op: "promote", text: "공통 규칙 승격" }],
  });
  assert.equal(historyReport.undone, true);
  assert.equal(historyReport.ranAt, 1700001000000);
  assert.equal(historyReport.entries[0].action, "promote");
});

test("기억 선명도 표시, 잠든 기억 칸 분리, 검색 자동 펼침과 되살리기가 동작한다", async () => {
  const doc = createFakeDocument();
  const panel = doc.createElement("section");
  const restoreCalls = [];
  const listCalls = [];
  let storeItems = [
    { id: "m-vivid", type: "decision", text: "배포 전 스모크 테스트 실행", score: 0.91, usage: { count: 7 }, rev: 2 },
    { id: "m-fading", type: "error", text: "임시 빌드 캐시 오류", score: 0.22, rev: 1 },
    { id: "m-sleep", type: "fact", text: "예전 테스트 포트 7421 기록", status: "archived", score: 0.09, rev: 3 },
  ];

  const view = mountMemoryPanel(panel, {
    sessionId: "s-clarity",
    projectId: "proj-1",
    debounceMs: 5,
    api: {
      memoriesList: async (input) => {
        listCalls.push(input);
        return { ok: true, scope: input.scope, memories: storeItems };
      },
      memoriesRestore: async (input) => {
        restoreCalls.push(input);
        storeItems = storeItems.map((entry) =>
          entry.id === input.id ? { ...entry, status: "active", score: 0.65, rev: entry.rev + 1 } : entry
        );
        return { ok: true, memory: storeItems.find((entry) => entry.id === input.id) };
      },
    },
  });
  await flush();

  assert.equal(listCalls[0].includeArchived, true);
  assert.equal(panel.find((el) => el.classList.contains("memory-count")).textContent, "기억 2개 · 잠듦 1개");

  const vividCard = panel.find((el) => el.dataset.memoryId === "m-vivid");
  const fadingCard = panel.find((el) => el.dataset.memoryId === "m-fading");
  const clarityEl = vividCard.find((el) => el.classList.contains("memory-clarity"));
  assert.equal(clarityEl.dataset.clarityTier, "vivid");
  assert.equal(clarityEl.dataset.clarityPercent, "91");
  assert.match(clarityEl.title, /선명도 91% · 7회 회상/);
  assert.ok(fadingCard.classList.contains("is-clarity-fading"));

  const archivedSection = panel.find((el) => el.classList.contains("memory-archived-section"));
  assert.ok(archivedSection);
  assert.equal(archivedSection.open, false);
  assert.match(archivedSection.find((el) => el.classList.contains("memory-archived-summary")).textContent, /잠든 기억 1개/);

  // 잠든 기억 키워드 검색 시 잠든 기억 섹션이 자동으로 펼쳐짐
  const searchInput = panel.find((el) => el.classList.contains("memory-search-input"));
  searchInput.value = "7421";
  searchInput.dispatchEvent("input");
  const expandedSection = panel.find((el) => el.classList.contains("memory-archived-section"));
  assert.equal(expandedSection.open, true);

  // 검색 초기화 후 되살리기 클릭
  searchInput.value = "";
  searchInput.dispatchEvent("input");
  await new Promise((resolve) => setTimeout(resolve, 20));
  await flush();

  const restoreBtn = panel.find((el) => el.classList.contains("memory-restore-btn"));
  assert.ok(restoreBtn);
  restoreBtn.dispatchEvent("click");
  await flush();

  assert.equal(restoreCalls.length, 1);
  assert.equal(restoreCalls[0].id, "m-sleep");
  assert.equal(restoreCalls[0].rev, 3);
  assert.equal(panel.find((el) => el.classList.contains("memory-archived-section")), null);
  assert.equal(panel.find((el) => el.classList.contains("memory-count")).textContent, "기억 3개");
  assert.equal(panel.find((el) => el.classList.contains("memory-status")).textContent, "잠든 기억을 되살렸어요.");
  view.dispose();
});

test("매일 정리 시각 설정, 지금 정리 실행, 어젯밤 정리 내역 표시와 되돌리기가 동작한다", async () => {
  const doc = createFakeDocument();
  const panel = doc.createElement("section");
  const configureCalls = [];
  const runCalls = [];
  const undoCalls = [];
  let sleepState = {
    enabled: true,
    time: "04:00",
    running: false,
    lastReport: {
      date: "2026-12-09",
      runId: "sleep-2026-12-09",
      entries: [
        { id: "e1", action: "merge", summary: "Git 계정 규칙 2건 병합" },
        { id: "e2", action: "archive", summary: "오래된 임시 오류 잠듦" },
      ],
    },
  };

  const view = mountMemoryPanel(panel, {
    sessionId: "s-sleep",
    projectId: "proj-1",
    api: {
      memoriesList: async () => ({
        ok: true,
        scope: "project",
        memories: [{ id: "m1", type: "decision", text: "Git 계정은 nokryong 사용", score: 0.9 }],
      }),
      memoriesSleepStatus: async () => ({ ok: true, sleep: sleepState }),
      memoriesSleepConfigure: async (input) => {
        configureCalls.push(input);
        sleepState = { ...sleepState, enabled: input.enabled, time: input.time };
        return { ok: true, sleep: sleepState };
      },
      memoriesSleepRun: async (input) => {
        runCalls.push(input);
        sleepState = {
          ...sleepState,
          lastReport: {
            date: "2026-12-10",
            runId: "sleep-2026-12-10",
            entries: [
              { id: "e10", action: "promote", summary: "개인 기억으로 승격" },
              { id: "e11", action: "archive", summary: "낡은 기록 잠듦" },
            ],
          },
        };
        return { ok: true, sleep: sleepState, report: sleepState.lastReport };
      },
      memoriesSleepUndo: async (input) => {
        undoCalls.push(input);
        return { ok: true };
      },
    },
  });
  await flush();

  const sleepBar = panel.find((el) => el.classList.contains("memory-sleep-bar"));
  assert.equal(sleepBar.hidden, false);
  const timeInput = sleepBar.find((el) => el.classList.contains("memory-sleep-time"));
  assert.equal(timeInput.value, "04:00");

  // 정리 시각 변경
  timeInput.value = "02:30";
  timeInput.dispatchEvent("change");
  await flush();
  assert.deepEqual(configureCalls[0], { enabled: true, time: "02:30" });
  assert.match(sleepBar.find((el) => el.classList.contains("memory-sleep-meta")).textContent, /매일 02:30 자동 정리/);

  // 지금 정리 실행
  const runBtn = sleepBar.find((el) => el.classList.contains("memory-sleep-run-btn"));
  runBtn.dispatchEvent("click");
  await flush();
  assert.equal(runCalls.length, 1);
  assert.equal(panel.find((el) => el.classList.contains("memory-status")).textContent, "기억 정리를 완료했어요.");

  const reportCard = panel.find((el) => el.classList.contains("memory-sleep-report"));
  assert.ok(reportCard);
  assert.equal(reportCard.open, true);
  assert.match(reportCard.find((el) => el.classList.contains("memory-sleep-report-title")).textContent, /2026-12-10/);

  // 항목 개별 되돌리기
  const entryUndoBtns = reportCard.findAll((el) => el.classList.contains("memory-sleep-undo-entry-btn"));
  assert.equal(entryUndoBtns.length, 2);
  entryUndoBtns[0].dispatchEvent("click");
  await flush();
  assert.deepEqual(undoCalls[0], { date: "2026-12-10", runId: "sleep-2026-12-10", entryId: "e10" });

  // 전체 되돌리기
  const undoAllBtn = panel.find((el) => el.classList.contains("memory-sleep-undo-all-btn"));
  assert.ok(undoAllBtn);
  undoAllBtn.dispatchEvent("click");
  await flush();
  assert.deepEqual(undoCalls[1], { date: "2026-12-10", runId: "sleep-2026-12-10" });
  assert.ok(panel.find((el) => el.classList.contains("memory-sleep-report")).classList.contains("is-undone"));
  assert.equal(panel.find((el) => el.classList.contains("memory-sleep-undo-all-btn")), null);
  view.dispose();
});

test("프로젝트 기억 공유 방식(폴더 이름표·Git·로컬) 표시와 memorySleep preload 연동이 동작한다", async () => {
  assert.equal(scopeShareInfo("shared-abc123").kind, "shared");
  assert.equal(scopeShareInfo("git-0123456789abcdef").kind, "git");
  assert.equal(scopeShareInfo("local-proj1").kind, "local");
  assert.equal(scopeShareInfo("user"), null);

  const doc = createFakeDocument();
  const panel = doc.createElement("section");
  const undoCalls = [];
  let changeHandler = null;
  let sleepStatus = {
    ok: true,
    enabled: true,
    time: "04:00",
    running: false,
    syncEnabled: true,
    history: [
      {
        date: "2026-12-10",
        status: "done",
        finishedAt: 1700001000000,
        operations: [{ op: "merge", text: "공유 폴더 기억 2건 병합" }],
      },
    ],
  };

  const view = mountMemoryPanel(panel, {
    sessionId: "s-shared",
    projectId: "proj-gdrive",
    api: {
      memoriesList: async (input) => ({
        ok: true,
        scope: input.scope,
        scopeKey: input.scope === "project" ? "shared-gdrive01" : "user",
        memories: [{ id: "m1", type: "fact", text: "구글 드라이브 작업 폴더 규칙", score: 0.8 }],
      }),
      memorySleep: {
        getStatus: async () => sleepStatus,
        configure: async (input) => ({ ...sleepStatus, ...input }),
        runNow: async () => sleepStatus,
        undo: async (input) => {
          undoCalls.push(input);
          sleepStatus = {
            ...sleepStatus,
            history: [{ ...sleepStatus.history[0], undoneAt: 1700002000000 }],
          };
          return sleepStatus;
        },
        onChange: (handler) => {
          changeHandler = handler;
          return () => { changeHandler = null; };
        },
      },
    },
  });
  await flush();

  const shareBar = panel.find((el) => el.classList.contains("memory-share-bar"));
  assert.equal(shareBar.hidden, false);
  assert.equal(shareBar.dataset.shareKind, "shared");
  assert.equal(shareBar.find((el) => el.classList.contains("memory-share-badge")).textContent, "폴더 이름표로 공유");
  assert.match(shareBar.find((el) => el.classList.contains("memory-share-note")).textContent, /\.codepet\/project\.json/);

  // memorySleep.undo는 일자 전체 되돌리기만 지원하므로 항목별 버튼은 숨기고 전체 되돌리기만 표시
  assert.equal(panel.findAll((el) => el.classList.contains("memory-sleep-undo-entry-btn")).length, 0);
  const undoAllBtn = panel.find((el) => el.classList.contains("memory-sleep-undo-all-btn"));
  assert.ok(undoAllBtn);
  undoAllBtn.dispatchEvent("click");
  await flush();
  assert.equal(undoCalls[0].date, "2026-12-10");
  assert.ok(panel.find((el) => el.classList.contains("memory-sleep-report")).classList.contains("is-undone"));

  // 동기화가 꺼져도 이 PC의 예약과 수동 정리를 쓸 수 있습니다.
  changeHandler({ ...sleepStatus, syncEnabled: false });
  await flush();
  assert.equal(panel.find((el) => el.classList.contains("memory-sleep-run-btn")).disabled, false);
  assert.match(panel.find((el) => el.classList.contains("memory-sleep-meta")).textContent, /매일 04:00 자동 정리.*이 PC.*Codex CLI/);

  // 내 기억 탭으로 전환하면 프로젝트 공유 배지는 숨김
  const userTab = panel.find((el) => el.classList.contains("memory-scope-btn") && el.dataset.scope === "user");
  userTab.dispatchEvent("click");
  await flush();
  assert.equal(shareBar.hidden, true);
  view.dispose();
});
