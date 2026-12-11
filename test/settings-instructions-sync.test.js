const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { mountInstructionsSyncSettings } = require("../src/settings-instructions-sync");

class FakeTextNode {
  constructor(text) {
    this.textContent = String(text);
  }
}

class FakeClassList {
  constructor(el) {
    this.el = el;
  }
  add(...names) {
    const set = new Set(this.el.className.split(/\s+/).filter(Boolean));
    for (const name of names) set.add(name);
    this.el.className = [...set].join(" ");
  }
  contains(name) {
    return this.el.className.split(/\s+/).includes(name);
  }
}

class FakeElement {
  constructor(tagName, ownerDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.id = "";
    this.className = "";
    this.classList = new FakeClassList(this);
    this.children = [];
    this.attributes = new Map();
    this.dataset = {};
    this.listeners = new Map();
    this.hidden = false;
    this.disabled = false;
    this.checked = false;
    this.type = "";
    this.title = "";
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
    createElement(tag) { return new FakeElement(tag, doc); },
    createTextNode(text) { return new FakeTextNode(text); },
  };
  const panel = doc.createElement("div");
  panel.id = "instructions-sync-panel";
  const toggle = doc.createElement("input");
  toggle.id = "instructions-sync-toggle";
  toggle.type = "checkbox";
  const summary = doc.createElement("small");
  summary.id = "instructions-sync-summary";
  const details = doc.createElement("div");
  details.id = "instructions-sync-details";
  const conflicts = doc.createElement("div");
  conflicts.id = "instructions-sync-conflicts";
  panel.append(toggle, summary, details, conflicts);
  return { panel, toggle, summary, details, conflicts };
}

test("instructions sync settings UI handles toggle, manual upload guard, conflict diff, and auto-applied callback", async () => {
  const fixture = createFixture();
  let dirty = true;
  const calls = [];
  const appliedCallbacks = [];
  let listener = null;

  let currentStatus = {
    enabled: false,
    memorySyncEnabled: true,
    account: "nokryong",
    repo: "codepet-memory",
    items: [],
    conflicts: [],
    applied: [],
  };

  const api = {
    getStatus: async () => currentStatus,
    setEnabled: async (enabled) => {
      calls.push(["setEnabled", enabled]);
      currentStatus = {
        ...currentStatus,
        enabled,
        items: [{ id: "claude", label: "Claude Code", state: "conflict", hasLocalOnly: true }],
        conflicts: [
          {
            id: "claude",
            label: "Claude Code",
            diff: {
              added: 1,
              removed: 1,
              truncated: false,
              lines: [
                { type: "remove", text: "old local line" },
                { type: "add", text: "new remote line" },
              ],
            },
          },
        ],
      };
      return currentStatus;
    },
    upload: async () => {
      calls.push(["upload"]);
      return { ...currentStatus, conflicts: [], applied: [] };
    },
    resolveConflict: async (input) => {
      calls.push(["resolveConflict", input]);
      currentStatus = {
        ...currentStatus,
        items: [{ id: "claude", label: "Claude Code", state: "synced", hasLocalOnly: true }],
        conflicts: [],
        applied: input.choice === "remote" ? [input.id] : [],
      };
      return currentStatus;
    },
    syncNow: async () => {
      calls.push(["syncNow"]);
      return currentStatus;
    },
    onStatus: (handler) => {
      listener = handler;
      return () => { listener = null; };
    },
  };

  const controller = mountInstructionsSyncSettings(fixture.panel, {
    api,
    hasDirtyInstructions: () => dirty,
    onRemoteApplied: (ids) => appliedCallbacks.push(ids),
  });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(fixture.toggle.checked, false);
  assert.match(fixture.summary.textContent, /꺼짐/);

  // Toggle ON -> renders conflict diff card.
  fixture.toggle.checked = true;
  fixture.toggle.dispatchEvent("change");
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(calls[0], ["setEnabled", true]);
  assert.equal(fixture.conflicts.hidden, false);
  assert.match(fixture.conflicts.textContent, /Claude Code 지침 충돌/);
  assert.match(fixture.conflicts.textContent, /- old local line/);
  assert.match(fixture.conflicts.textContent, /\+ new remote line/);

  // Clicking manual upload while editor has unsaved changes must block upload with an error.
  const uploadBtn = fixture.details.querySelector(".instructions-sync-upload-btn");
  uploadBtn.dispatchEvent("click");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.filter((call) => call[0] === "upload").length, 0);
  assert.match(fixture.details.textContent, /저장하지 않은 지침 편집 내용/);

  // Resolving conflict with remote applies and notifies editor refresh callback.
  const remoteBtn = fixture.conflicts.querySelectorAll("button").find((btn) => btn.dataset.choice === "remote");
  remoteBtn.dispatchEvent("click");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls.at(-1), ["resolveConflict", { id: "claude", choice: "remote" }]);
  assert.deepEqual(appliedCallbacks, [["claude"]]);
  assert.equal(fixture.conflicts.hidden, true);

  // Once clean, clicking manual upload invokes api.upload.
  dirty = false;
  const cleanUploadBtn = fixture.details.querySelector(".instructions-sync-upload-btn");
  cleanUploadBtn.dispatchEvent("click");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.filter((call) => call[0] === "upload").length, 1);

  // Incoming background status push with auto-applied agent notifies callback too.
  listener({ ...currentStatus, applied: ["codex"] });
  assert.deepEqual(appliedCallbacks, [["claude"], ["codex"]]);

  controller.dispose();
});

test("settings HTML, embedded chat HTML, preload, and settings.js wire instructions sync cleanly", () => {
  const srcDir = path.join(__dirname, "..", "src");
  const settingsHtml = fs.readFileSync(path.join(srcDir, "settings.html"), "utf8");
  const chatHtml = fs.readFileSync(path.join(srcDir, "chat.html"), "utf8");
  const preload = fs.readFileSync(path.join(srcDir, "settings-preload.js"), "utf8");
  const settingsJs = fs.readFileSync(path.join(srcDir, "settings.js"), "utf8");

  assert.match(settingsHtml, /id="instructions-sync-toggle"/);
  assert.match(settingsHtml, /src="\.\/settings-instructions-sync\.js"/);
  assert.match(chatHtml, /src="\.\/settings-instructions-sync\.js"/);
  assert.match(preload, /chat:instructions-sync:setEnabled/);
  assert.match(preload, /chat:instructions-sync:upload/);
  assert.match(preload, /chat:instructions-sync:resolveConflict/);
  assert.match(settingsJs, /mountInstructionsSyncSettings/);
  assert.match(settingsJs, /로컬 전용 구역 넣기/);
});
