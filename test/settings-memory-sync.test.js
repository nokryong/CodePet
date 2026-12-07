const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { mountMemorySyncSettings, normalizeSyncStatus } = require("../src/settings-memory-sync");

class FakeTextNode {
  constructor(text) {
    this.textContent = String(text);
  }
}

class FakeElement {
  constructor(tagName, ownerDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.id = "";
    this.className = "";
    this.children = [];
    this.attributes = new Map();
    this.dataset = {};
    this.listeners = new Map();
    this.hidden = false;
    this.disabled = false;
    this.checked = false;
    this.type = "";
  }
  get textContent() {
    return this.children.map((child) => child.textContent).join("");
  }
  set textContent(value) {
    this.children = value === "" || value == null ? [] : [new FakeTextNode(value)];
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
  matches(selector) {
    if (selector.startsWith("#")) return this.id === selector.slice(1);
    if (selector.startsWith(".")) return this.className.split(/\s+/).includes(selector.slice(1));
    return this.tagName.toLowerCase() === selector.toLowerCase();
  }
  querySelectorAll(selector, out = []) {
    for (const child of this.children) {
      if (child instanceof FakeElement) {
        if (child.matches(selector)) out.push(child);
        child.querySelectorAll(selector, out);
      }
    }
    return out;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

function createFixture() {
  const doc = {
    createElement(tag) {
      return new FakeElement(tag, doc);
    },
  };
  const section = doc.createElement("fieldset");
  section.id = "memory-sync-section";
  const toggle = doc.createElement("input");
  toggle.id = "memory-sync-toggle";
  toggle.type = "checkbox";
  const summary = doc.createElement("small");
  summary.id = "memory-sync-summary";
  const dialog = doc.createElement("div");
  dialog.id = "memory-sync-dialog";
  dialog.hidden = true;
  const details = doc.createElement("div");
  details.id = "memory-sync-details";
  details.hidden = true;
  const projects = doc.createElement("div");
  projects.id = "memory-sync-projects";
  projects.hidden = true;
  section.append(toggle, summary, dialog, details, projects);
  return { section, toggle, summary, dialog, details, projects };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test("기억 동기화 상태 정규화는 다양한 필드 이름을 일관되게 해석한다", () => {
  const normalized = normalizeSyncStatus({
    ok: true,
    enabled: true,
    login: "nokryong",
    repo: "nokryong/codepet-memory",
    lastSyncAt: 1700000000000,
    projects: [
      { projectId: "p1", title: "CodePet", sync: true },
      { projectId: "p2", title: "WorkRepo", localOnly: true },
      { projectId: "p3", title: "PlainFolder", syncable: false },
    ],
  });
  assert.equal(normalized.enabled, true);
  assert.equal(normalized.account, "nokryong");
  assert.equal(normalized.lastSyncedAt, 1700000000000);
  assert.equal(normalized.projects[0].localOnly, false);
  assert.equal(normalized.projects[1].localOnly, true);
  assert.equal(normalized.projects[2].localOnly, true);
  assert.equal(normalized.projects[2].syncable, false);
});

test("기억 동기화는 기본 꺼짐이며 켜기 안내·로그인 코드·계정·프로젝트별 제외·끄기 삭제 확인을 제공한다", async () => {
  const { section, toggle, summary, dialog, details, projects } = createFixture();
  const calls = { enable: [], disable: [], projectSync: [], copied: [], opened: 0 };
  let statusHandler = null;
  let unsubscribed = false;

  const api = {
    async getStatus() {
      return {
        ok: true,
        enabled: false,
        projects: [
          { id: "p1", name: "CodePet", sync: true, syncable: true },
          { id: "p2", name: "NoGit", sync: false, syncable: false },
        ],
      };
    },
    async enable(options) {
      calls.enable.push(options);
      return {
        ok: true,
        enabled: false,
        phase: "authenticating",
        userCode: "ABCD-1234",
        verificationUri: "https://github.com/login/device",
      };
    },
    async disable(options) {
      calls.disable.push(options);
      return { ok: true, enabled: false, projects: [] };
    },
    async openLogin() {
      calls.opened += 1;
      return calls.opened === 1 ? { ok: false } : { ok: true };
    },
    async setProjectSync(projectId, on) {
      calls.projectSync.push({ projectId, on });
      return { ok: true };
    },
    onStatus(fn) {
      statusHandler = fn;
      return () => { unsubscribed = true; };
    },
  };

  const controller = mountMemorySyncSettings(section, {
    api,
    copyText: async (text) => calls.copied.push(text),
    formatDateTime: () => "2026-12-07 10:30",
  });

  await flush();
  assert.equal(toggle.checked, false);
  assert.match(summary.textContent, /꺼짐/);
  assert.equal(dialog.hidden, true);

  // 토글을 켜면 안내·동의 패널이 먼저 열리고 enable()은 아직 호출되지 않는다
  toggle.checked = true;
  toggle.dispatchEvent("change");
  assert.equal(dialog.hidden, false);
  assert.match(dialog.textContent, /codepet-memory/);
  assert.match(dialog.textContent, /언제든 스위치를 꺼서/);
  assert.equal(calls.enable.length, 0);

  // 동의 버튼 클릭 시 enable() 호출 후 로그인 코드·복사·열기 표시
  const confirmBtn = dialog.querySelector(".button-primary");
  confirmBtn.dispatchEvent("click");
  await flush();
  assert.equal(calls.enable.length, 1);
  assert.equal(details.querySelector(".memory-sync-code").textContent, "ABCD-1234");

  const authButtons = details.querySelectorAll("button");
  authButtons[0].dispatchEvent("click");
  await flush();
  assert.deepEqual(calls.copied, ["ABCD-1234"]);
  authButtons[1].dispatchEvent("click");
  await flush();
  assert.equal(calls.opened, 1);
  assert.equal(details.querySelector(".memory-sync-error").textContent, "페이지를 열 수 없습니다.");
  details.querySelectorAll("button")[1].dispatchEvent("click");
  await flush();
  assert.equal(calls.opened, 2);
  assert.equal(details.querySelector(".memory-sync-error"), null);

  // onStatus로 로그인 완료 + 연결된 계정 + 마지막 동기화 시각 + 오류 반영
  statusHandler({
    enabled: true,
    account: "nokryong",
    repo: "nokryong/codepet-memory",
    lastSyncedAt: 1796606400000,
    error: "일시적 네트워크 오류",
    projects: [
      { id: "p1", name: "CodePet", sync: true, syncable: true },
      { id: "p2", name: "NoGit", sync: false, syncable: false },
    ],
  });
  assert.equal(toggle.checked, true);
  assert.match(details.textContent, /@nokryong/);
  assert.match(details.textContent, /2026-12-07 10:30/);
  assert.match(details.querySelector(".memory-sync-error").textContent, /일시적 네트워크 오류/);

  // 프로젝트별 '이 PC에만' 스위치: p1을 이 PC에만(true)으로 켜면 setProjectSync("p1", false)
  const checkboxes = projects.querySelectorAll(".memory-sync-project-checkbox");
  assert.equal(checkboxes.length, 2);
  assert.equal(checkboxes[0].checked, false);
  assert.equal(checkboxes[0].disabled, false);
  assert.equal(checkboxes[1].checked, true);
  assert.equal(checkboxes[1].disabled, true);

  checkboxes[0].checked = true;
  checkboxes[0].dispatchEvent("change");
  await flush();
  assert.deepEqual(calls.projectSync, [{ projectId: "p1", on: false }]);

  // 동기화 끄기: 원격 저장소 삭제 여부 확인창 표시 + 체크박스 선택 반영
  toggle.checked = false;
  toggle.dispatchEvent("change");
  assert.equal(dialog.hidden, false);
  assert.match(dialog.textContent, /원격 저장소도 함께 삭제/);
  assert.equal(calls.disable.length, 0);

  const deleteRemoteBox = dialog.querySelector(".memory-sync-delete-remote");
  assert.equal(deleteRemoteBox.checked, false);
  deleteRemoteBox.checked = true;
  deleteRemoteBox.dispatchEvent("change");

  dialog.querySelector(".button-danger").dispatchEvent("click");
  await flush();
  assert.deepEqual(calls.disable, [{ deleteRemote: true }]);
  assert.equal(toggle.checked, false);

  controller.dispose();
  assert.equal(unsubscribed, true);
});

test("기존 gh 계정이 감지되면 해당 계정 연결 또는 다른 계정 로그인을 선택해 enable 옵션을 전달한다", async () => {
  const { section, toggle, dialog } = createFixture();
  const enableCalls = [];
  const api = {
    async getStatus() {
      return { ok: true, enabled: false, ghAccount: "nokryong", needsAccountChoice: true, projects: [] };
    },
    async enable(options) {
      enableCalls.push(options);
      return { ok: true, enabled: true, account: "nokryong", projects: [] };
    },
    async disable() { return { ok: true, enabled: false }; },
    async setProjectSync() { return { ok: true }; },
    onStatus() { return () => {}; },
  };
  const controller = mountMemorySyncSettings(section, { api });
  await flush();
  toggle.checked = true;
  toggle.dispatchEvent("change");
  assert.match(dialog.textContent, /@nokryong/);
  dialog.querySelector(".button-primary").dispatchEvent("click");
  await flush();
  assert.deepEqual(enableCalls, [{ useExisting: true, account: "nokryong" }]);
  controller.dispose();
});

test("설정 HTML·CSS·JS와 채팅 임베드 HTML에 기억 동기화 섹션이 연결되어 있다", () => {
  const settingsHtml = fs.readFileSync(path.join(__dirname, "..", "src", "settings.html"), "utf8");
  const chatHtml = fs.readFileSync(path.join(__dirname, "..", "src", "chat.html"), "utf8");
  const settingsJs = fs.readFileSync(path.join(__dirname, "..", "src", "settings.js"), "utf8");
  const settingsCss = fs.readFileSync(path.join(__dirname, "..", "src", "settings.css"), "utf8");

  assert.match(settingsHtml, /id="memory-sync-section"/);
  assert.match(settingsHtml, /id="memory-sync-toggle"/);
  assert.match(settingsHtml, /src="\.\/settings-memory-sync\.js"/);
  assert.match(chatHtml, /src="\.\/settings-memory-sync\.js"/);
  assert.match(settingsJs, /mountMemorySyncSettings/);
  assert.match(settingsCss, /\.memory-sync-notice\s*\{/);
  assert.match(settingsCss, /\.memory-sync-code\s*\{/);
});
