const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  LIVE_VISIBLE_LIMIT,
  STEP_TYPES,
  stepTypeLabel,
  normalizeStep,
  upsertStep,
  createLiveStepsView,
  createCompletedStepsView,
} = require("../src/chat-run-steps-ui");
const { createRemoteState } = require("../src/remote-web/state");

class FakeTextNode {
  constructor(text) {
    this.nodeType = 3;
    this.textContent = String(text);
  }
}

class FakeClassList {
  constructor(el) {
    this.el = el;
    this.set = new Set();
  }
  add(...names) {
    for (const n of names) if (n) this.set.add(n);
    this.sync();
  }
  remove(...names) {
    for (const n of names) this.set.delete(n);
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
  setFromString(val) {
    this.set = new Set(String(val || "").split(/\s+/).filter(Boolean));
  }
  sync() {
    this.el._className = [...this.set].join(" ");
  }
}

class FakeElement {
  constructor(tag, doc) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = doc;
    this.children = [];
    this.attributes = new Map();
    this.dataset = {};
    this.listeners = new Map();
    this._className = "";
    this.classList = new FakeClassList(this);
    this.hidden = false;
    this.open = false;
    this.title = "";
    this.type = "";
  }
  get className() {
    return this._className;
  }
  set className(val) {
    this._className = String(val || "");
    this.classList.setFromString(this._className);
  }
  get textContent() {
    return this.children.map((c) => c.textContent).join("");
  }
  set textContent(val) {
    this.children = val === "" || val == null ? [] : [new FakeTextNode(val)];
  }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    if (name === "class") this.className = value;
  }
  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }
  append(...nodes) {
    for (const n of nodes) {
      this.children.push(typeof n === "string" ? new FakeTextNode(n) : n);
    }
  }
  replaceChildren(...nodes) {
    this.children = [];
    this.append(...nodes);
  }
  addEventListener(type, fn) {
    const list = this.listeners.get(type) || [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  dispatchEvent(type, event = {}) {
    for (const fn of this.listeners.get(type) || []) fn({ type, target: this, preventDefault() {}, ...event });
  }
  findAll(pred, out = []) {
    for (const c of this.children) {
      if (c instanceof FakeElement) {
        if (pred(c)) out.push(c);
        c.findAll(pred, out);
      }
    }
    return out;
  }
  find(pred) {
    return this.findAll(pred)[0] || null;
  }
}

function createFakeDoc() {
  const doc = {
    createElement(tag) {
      return new FakeElement(tag, doc);
    },
    createElementNS(_ns, tag) {
      return new FakeElement(tag, doc);
    },
    createTextNode(text) {
      return new FakeTextNode(text);
    },
  };
  return doc;
}

test("11종 단계 유형 레이블과 신규·레거시 단계 정규화 및 upsert가 동작한다", () => {
  const expectedLabels = {
    read: "읽음",
    edit: "수정",
    write: "작성",
    delete: "삭제",
    command: "실행",
    search: "검색",
    web: "웹",
    plan: "계획",
    agent: "하위 작업",
    think: "생각",
    tool: "도구",
  };
  assert.equal(STEP_TYPES.length, 11);
  for (const type of STEP_TYPES) {
    assert.equal(stepTypeLabel(type), expectedLabels[type]);
  }

  const legacy = normalizeStep({ id: "s1", toolName: "Bash", state: "error", summary: "npm test" });
  assert.deepEqual(legacy, {
    id: "s1",
    type: "tool",
    tool: "Bash",
    target: "npm test",
    detail: null,
    status: "failed",
    at: null,
  });

  let list = [];
  list = upsertStep(list, { id: "c1", type: "command", tool: "Bash", target: "npm test", status: "running", at: 100 });
  list = upsertStep(list, { id: "c1", type: "command", status: "failed", detail: "종료 코드 1", at: 200 });
  assert.equal(list.length, 1);
  assert.equal(list[0].target, "npm test");
  assert.equal(list[0].status, "failed");
  assert.equal(list[0].detail, "종료 코드 1");
  assert.equal(list[0].at, 100);
});

test("작업 중 라이브 단계 목록은 기본 3줄만 보이고 전체 보기/접기 토글과 실패·스피너 상태를 표시한다", () => {
  const doc = createFakeDoc();
  const live = createLiveStepsView(doc);
  assert.equal(live.el.hidden, true);

  live.push({ id: "1", type: "read", target: "src/chat.js", status: "done" });
  live.push({ id: "2", type: "search", target: "handleRunEvent", status: "done" });
  live.push({ id: "3", type: "edit", target: "src/chat-content.css", detail: "+12 -3", status: "done" });
  assert.equal(live.el.hidden, false);
  assert.equal(live.el.findAll((el) => el.classList.contains("run-step-item")).length, LIVE_VISIBLE_LIMIT);
  assert.equal(live.el.find((el) => el.classList.contains("run-steps-toggle")).hidden, true);

  // 4번째(실패), 5번째(실행 중) 추가 시 최근 3개만 보이고 전체 보기 버튼 표시
  live.push({ id: "4", type: "command", target: "npm test", detail: "종료 코드 1", status: "failed" });
  live.push({ id: "5", type: "web", target: "https://example.com", status: "running" });

  const previewItems = live.el.findAll((el) => el.classList.contains("run-step-item"));
  assert.equal(previewItems.length, 3);
  assert.deepEqual(previewItems.map((el) => el.dataset.stepId), ["3", "4", "5"]);
  assert.ok(previewItems[1].classList.contains("is-failed"));
  assert.ok(previewItems[2].find((el) => el.classList.contains("run-step-spinner")));

  const toggleBtn = live.el.find((el) => el.classList.contains("run-steps-toggle"));
  assert.equal(toggleBtn.hidden, false);
  assert.equal(toggleBtn.getAttribute("aria-expanded"), "false");
  assert.equal(toggleBtn.textContent, "전체 보기 (5단계)");

  // 전체 보기 클릭 → 5개 전부 표시
  toggleBtn.dispatchEvent("click");
  assert.equal(live.isExpanded(), true);
  assert.equal(toggleBtn.getAttribute("aria-expanded"), "true");
  assert.equal(toggleBtn.textContent, "접기");
  assert.equal(live.el.findAll((el) => el.classList.contains("run-step-item")).length, 5);

  // 접기 클릭 → 다시 최근 3개
  toggleBtn.dispatchEvent("click");
  assert.equal(live.isExpanded(), false);
  assert.equal(live.el.findAll((el) => el.classList.contains("run-step-item")).length, 3);
});

test("완료된 메시지의 단계 목록은 접힌 details로 N단계 작업함과 실패 건수를 표시한다", () => {
  const doc = createFakeDoc();
  assert.equal(createCompletedStepsView(doc, []), null);

  const el = createCompletedStepsView(doc, [
    { id: "a", type: "read", target: "src/chat.js", status: "done" },
    { id: "b", type: "command", target: "npm test", detail: "exit 1", status: "failed" },
    { id: "c", type: "edit", target: "src/chat.js", status: "done" },
  ]);
  assert.ok(el);
  assert.equal(el.tagName, "DETAILS");
  assert.equal(el.open, false);
  assert.ok(el.classList.contains("has-failed"));
  assert.equal(el.find((node) => node.classList.contains("run-steps-done-label")).textContent, "3단계 작업함");
  assert.equal(el.find((node) => node.classList.contains("run-steps-fail-pill")).textContent, "실패 1건");
  assert.equal(el.findAll((node) => node.classList.contains("run-step-item")).length, 3);
});

test("remote-web 상태 스토어는 run.step과 레거시 step.updated 이벤트를 모두 반영하고 데스크톱 HTML/미러에 연결되어 있다", () => {
  const store = createRemoteState();
  store.applyEvent({
    event: "run.step",
    data: {
      sessionId: "room-1",
      agentId: "claude",
      step: { id: "t1", type: "read", target: "src/chat.js", status: "running", at: 10 },
    },
  });
  store.applyEvent({
    event: "run.step",
    data: {
      sessionId: "room-1",
      agent: "claude",
      step: { id: "t1", type: "read", status: "done", detail: "120줄" },
    },
  });
  const steps = store.getState().stepsByRoom["room-1"].claude;
  assert.equal(steps.length, 1);
  assert.equal(steps[0].target, "src/chat.js");
  assert.equal(steps[0].status, "done");
  assert.equal(steps[0].detail, "120줄");

  const chatHtml = fs.readFileSync(path.join(__dirname, "..", "src", "chat.html"), "utf8");
  const desktopWin = fs.readFileSync(path.join(__dirname, "..", "src", "remote", "desktop-window.js"), "utf8");
  assert.match(chatHtml, /chat-run-steps-ui\.js/);
  assert.match(desktopWin, /"chat-run-steps-ui"/);
});
