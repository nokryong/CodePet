const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  normalizePcTarget,
  isFeatureUnsupported,
  applyRemoteMirrorUi,
} = require("../src/chat-remote-mirror");
const desktopContract = require("../src/remote/desktop-chat-contract");
const { readChatRenderer } = require("./helpers/chat-renderer");

class FakeClassList {
  constructor(el) {
    this.el = el;
    this.set = new Set();
  }
  add(...names) {
    for (const name of names) if (name) this.set.add(name);
  }
  remove(...names) {
    for (const name of names) this.set.delete(name);
  }
  contains(name) {
    return this.set.has(name);
  }
}

class FakeNode {
  constructor(tag, { id = "", classes = [], attrs = {} } = {}) {
    this.tagName = tag.toUpperCase();
    this.id = id;
    this.classList = new FakeClassList(this);
    for (const cls of classes) this.classList.add(cls);
    this.attrs = new Map(Object.entries(attrs));
    this.dataset = {};
    this.hidden = false;
    this.disabled = false;
    this.title = "";
    this.textContent = "";
  }
  setAttribute(name, value) {
    this.attrs.set(name, String(value));
  }
  getAttribute(name) {
    return this.attrs.get(name) ?? null;
  }
  removeAttribute(name) {
    this.attrs.delete(name);
  }
  closest(selector) {
    if (selector === '[data-remote-unsupported="true"]' && this.dataset.remoteUnsupported === "true") {
      return this;
    }
    return null;
  }
}

function createFakeDoc(nodes) {
  const listeners = new Map();
  const body = new FakeNode("body");
  return {
    body,
    getElementById(id) {
      return nodes.find((node) => node.id === id) || null;
    },
    querySelectorAll(selector) {
      if (selector.startsWith("#")) {
        const found = this.getElementById(selector.slice(1));
        return found ? [found] : [];
      }
      if (selector.startsWith(".side-panel-tab[data-tab=")) {
        const match = selector.match(/data-tab="([^"]+)"/);
        return nodes.filter((node) => node.classList.contains("side-panel-tab") && node.getAttribute("data-tab") === match?.[1]);
      }
      if (selector.startsWith(".")) {
        const cls = selector.slice(1);
        return nodes.filter((node) => node.classList.contains(cls));
      }
      return [];
    },
    addEventListener(type, fn, capture) {
      listeners.set(`${type}:${Boolean(capture)}`, fn);
    },
    removeEventListener(type, fn, capture) {
      if (listeners.get(`${type}:${Boolean(capture)}`) === fn) listeners.delete(`${type}:${Boolean(capture)}`);
    },
    dispatchClick(target) {
      let prevented = false;
      let stopped = false;
      const fn = listeners.get("click:true");
      if (fn) {
        fn({
          target,
          preventDefault() { prevented = true; },
          stopImmediatePropagation() { stopped = true; },
          stopPropagation() { stopped = true; },
        });
      }
      return { prevented, stopped };
    },
  };
}

test("로컬 pcTarget({ remote: false })에서는 원격 배너와 비활성화가 적용되지 않는다", () => {
  const banner = new FakeNode("div", { id: "remote-mirror-banner" });
  const bannerText = new FakeNode("span", { id: "remote-mirror-banner-text" });
  const workspaceBtn = new FakeNode("button", { id: "btn-workspace" });
  const doc = createFakeDoc([banner, bannerText, workspaceBtn]);

  const ui = applyRemoteMirrorUi({
    doc,
    pcTarget: { remote: false, pcName: "이 PC", unsupported: desktopContract.unsupported },
  });

  assert.equal(ui.active, false);
  assert.equal(doc.body.classList.contains("is-remote-mirror"), false);
  assert.equal(banner.hidden, true);
  assert.equal(workspaceBtn.disabled, false);
  assert.equal(ui.isUnsupported("workspaceBrowser"), false);
  ui.dispose();
});

test("원격 미러에서 하단 메뉴를 유지하고 대상 PC 기능에 따라 작업 탭을 갱신한다", () => {
  const banner = new FakeNode("div", { id: "remote-mirror-banner" });
  banner.hidden = true;
  const bannerText = new FakeNode("span", { id: "remote-mirror-banner-text" });
  const titlebar = new FakeNode("div", { classes: ["titlebar"] });
  const btnMin = new FakeNode("button", { id: "btn-minimize" });
  const btnClose = new FakeNode("button", { id: "btn-close" });
  const btnSettings = new FakeNode("button", { id: "btn-settings" });
  const btnAccounts = new FakeNode("button", { id: "btn-sidebar-accounts" });
  const btnUsage = new FakeNode("button", { id: "btn-workspace-usage" });
  const btnWorkspace = new FakeNode("button", { id: "btn-workspace" });
  const btnExport = new FakeNode("button", { id: "btn-export-session" });
  const btnAddAgent = new FakeNode("button", { id: "btn-add-agent" });
  const btnNewProject = new FakeNode("button", { id: "btn-new-project" });
  const tabTerminal = new FakeNode("button", { classes: ["side-panel-tab"], attrs: { "data-tab": "terminal" } });
  const tabBrowser = new FakeNode("button", { classes: ["side-panel-tab"], attrs: { "data-tab": "browser" } });
  const tabChanges = new FakeNode("button", { classes: ["side-panel-tab"], attrs: { "data-tab": "changes" } });
  const doc = createFakeDoc([
    banner, bannerText, titlebar, btnMin, btnClose, btnSettings, btnAccounts, btnUsage,
    btnWorkspace, btnExport, btnAddAgent, btnNewProject, tabTerminal, tabBrowser, tabChanges,
  ]);

  const blockedMessages = [];
  let unsupported = [...desktopContract.unsupported, ...desktopContract.hostActions];
  const ui = applyRemoteMirrorUi({
    doc,
    getPcTarget: () => ({ remote: true, pcName: "집 PC", unsupported }),
    onBlocked: (msg) => blockedMessages.push(msg),
  });

  assert.equal(ui.active, true);
  assert.equal(doc.body.classList.contains("is-remote-mirror"), true);
  assert.equal(banner.hidden, false);
  assert.equal(bannerText.textContent, "집 PC에서 작업 중");

  // 바깥 창의 컨트롤을 사용하고 하단 메뉴는 그대로 둔다.
  assert.equal(titlebar.hidden, true);
  assert.equal(btnMin.hidden, true);
  assert.equal(btnClose.hidden, true);
  for (const button of [btnSettings, btnAccounts, btnUsage]) {
    assert.equal(button.hidden, false);
    assert.equal(button.disabled, false);
  }

  // unsupported 항목은 회색 비활성 + 툴팁
  for (const el of [btnWorkspace, btnExport, btnNewProject, tabTerminal, tabBrowser]) {
    assert.equal(el.disabled, true);
    assert.equal(el.classList.contains("is-remote-unsupported"), true);
    assert.equal(el.title, "원격에서는 아직 지원하지 않아요");
  }

  // 변경사항 탭은 원격에서도 사용할 수 있습니다.
  assert.equal(tabChanges.disabled, false);

  // 미지원 버튼 클릭 차단 및 안내 전달
  const res = doc.dispatchClick(tabTerminal);
  assert.equal(res.prevented, true);
  assert.equal(res.stopped, true);
  assert.deepEqual(blockedMessages, ["원격에서는 아직 지원하지 않아요"]);

  // 상태 갱신 후 reapply로 비활성화 재보장
  btnWorkspace.disabled = false;
  ui.reapply();
  assert.equal(btnWorkspace.disabled, true);

  unsupported = [...desktopContract.unsupported, "workspaceChanges"];
  ui.reapply();
  assert.equal(tabChanges.disabled, true);
  unsupported = desktopContract.unsupported;
  ui.reapply();
  for (const el of [btnWorkspace, btnNewProject, btnExport]) assert.equal(el.disabled, false);
  assert.equal(tabChanges.disabled, false);
  assert.equal(tabChanges.getAttribute("aria-disabled"), null);

  ui.dispose();
});

test("chat.html·chat.css·chat.js에 원격 미러 배너와 pcTarget 가드가 연결되어 있다", () => {
  const root = path.join(__dirname, "..");
  const html = fs.readFileSync(path.join(root, "src", "chat.html"), "utf8");
  const css = fs.readFileSync(path.join(root, "src", "chat.css"), "utf8");
  const chatJs = readChatRenderer();

  assert.match(html, /id="remote-mirror-banner"/);
  assert.match(html, /src="\.\/chat-remote-mirror\.js"/);
  assert.match(css, /\.remote-mirror-banner\s*\{/);
  assert.match(css, /body\.is-remote-mirror\s+\.titlebar/);
  assert.match(css, /\.is-remote-unsupported\s*\{/);
  assert.match(chatJs, /window\.chatRemoteMirror\?\.applyRemoteMirrorUi/);
  assert.match(chatJs, /remoteMirrorUi\?\.reapply\(\)/);

  const normalized = normalizePcTarget({ remote: true, pcName: "집 PC", unsupported: ["workspacePty"] });
  assert.equal(isFeatureUnsupported(normalized, "workspacePty"), true);
});
