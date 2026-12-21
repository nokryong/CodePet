const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const display = require("../src/quota-display");
const i18n = require("../src/ui-i18n");
const { readChatRenderer } = require("./helpers/chat-renderer");
const source = readChatRenderer();
const snippet = source.slice(source.indexOf("const USAGE_MINI_COLORS ="), source.indexOf("\nlet projectPickerKey ="));

class Element {
  constructor(tag) { this.tag = tag; this.children = []; this.dataset = {}; this.attributes = {}; this.listeners = {}; this.style = { setProperty() {} }; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children.flatMap(child => child.tag === "fragment" ? child.children : [child]); }
  setAttribute(key, value) { this.attributes[key] = value; }
  addEventListener(key, fn) { this.listeners[key] = fn; }
  click() { this.listeners.click?.(); }
}
function fixture(storage = new Map()) {
  const bars = new Element("div"), button = new Element("button");
  const localStorage = storage instanceof Map ? { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) } : storage;
  const roomState = { usage(rows) { this.rows = rows; } };
  const context = vm.createContext({
    roomState,
    usageMiniBars: bars, codepetQuotaDisplay: display, codepetI18n: { locale: "ko" }, uiText: i18n.t,
    localStorage,
    document: { createElement: tag => new Element(tag), createDocumentFragment: () => new Element("fragment"), getElementById: () => button },
  });
  vm.runInContext(snippet, context);
  return { bars, button, roomState, render: rows => context.renderUsageMini(rows), setThreshold: (value, live = true) => context.applyUsageWarningThreshold(value, live) };
}
const row = (id, weekly = 36, hours = 72) => ({ id, label: id === "agy" ? "Antigravity" : id === "claude" ? "Claude" : "Codex", remaining: Math.min(weekly, hours), windows: [
  { label: id === "codex" ? "주간" : "7일", remaining: weekly, resetText: "3일 후 초기화" },
  { label: "5시간", remaining: hours },
] });

test("weekly display unifies provider labels and preserves explicit model qualifiers in every UI language", () => {
  try {
    for (const locale of ["ko", "en", "ja", "zh-CN", "zh-TW"]) {
      i18n.setLocale([locale]);
      for (const label of ["7일", "7 days", "7 日", "7 天", "주간", "Weekly", "주간 한도"]) {
        assert.equal(display.displayLabel(label, i18n.t), i18n.t("주간"));
        assert.equal(display.periodKey(label), "weekly");
      }
      assert.equal(display.displayLabel("7일 · Sonnet", i18n.t), `${i18n.t("주간")} · Sonnet`);
      assert.equal(display.displayLabel("5시간", i18n.t), i18n.t("5시간"));
      assert.equal(display.periodKey("14일"), null);
      assert.equal(display.periodKey("사용 한도"), null);
    }
  } finally { i18n.setLocale(["ko"]); }
});

test("switching display period preserves the limiting balance for the agent room", () => {
  const ui = fixture();
  const input = [row("codex", 70, 0)];
  ui.render(input);
  assert.equal(ui.roomState.rows[0].remaining, 0);
  ui.button.click();
  assert.equal(ui.roomState.rows[0].remaining, 0);
  ui.render([row("codex", 70, 19)]);
  assert.equal(ui.roomState.rows[0].remaining, 19);
});

test("one click switches all provider rows and changing the most restrictive window does not switch them back", () => {
  const ui = fixture();
  const input = [row("codex", 90, 12), row("agy"), row("claude", 55, 10)];
  const original = JSON.stringify(input);
  ui.render(input);
  assert.equal(ui.button.textContent, "주간");
  assert.deepEqual(ui.bars.children.map(node => node.children[3].textContent), ["주간", "주간", "주간"]);
  assert.deepEqual(ui.bars.children.map(node => node.children[4].textContent), ["90%", "36%", "55%"]);
  ui.button.click();
  assert.equal(ui.button.textContent, "5시간");
  assert.deepEqual(ui.bars.children.map(node => node.children[4].textContent), ["12%", "72%", "10%"]);
  assert.ok(ui.bars.children.every(node => node.children[3].textContent === "5시간"));
  ui.render([row("agy", 5, 80)]);
  assert.equal(ui.bars.children[0].children[4].textContent, "80%");
  assert.equal(JSON.stringify(input), original, "display selection must not rewrite backend delegation balances");
  assert.match(ui.button.attributes["aria-label"], /5시간/);
});

test("the manually chosen period survives reopening the renderer and read/write storage failures", () => {
  const storage = new Map();
  const first = fixture(storage);
  first.render([row("agy")]); first.button.click();
  const reopened = fixture(storage);
  reopened.render([row("agy")]);
  assert.equal(reopened.bars.children[0].children[3].textContent, "5시간");
  const blocked = fixture({ getItem() { throw Error("blocked"); }, setItem() { throw Error("blocked"); } });
  blocked.render([row("agy")]); blocked.button.click();
  assert.equal(blocked.bars.children[0].children[4].textContent, "72%");
});

test("single-window fallback names the actual period while unknown values and stale/reset details stay intact", () => {
  const ui = fixture();
  ui.render([{ ...row("agy"), stale: true, updatedAt: 123 }]);
  assert.match(ui.bars.children[0].title, /주간 36% \(3일 후 초기화\)/);
  assert.match(ui.bars.children[0].title, /이전 조회값/);
  ui.render([{ id: "agy", label: "Antigravity", remaining: 80, windows: [{ label: "5시간", remaining: 80 }] }]);
  assert.equal(ui.bars.children[0].children[4].textContent, "80%");
  assert.equal(ui.bars.children[0].children[3].textContent, "5시간");
  assert.match(ui.bars.children[0].title, /선택한 기간의 정보가 없어/);
  ui.render([row("agy")]);
  assert.equal(ui.bars.children[0].children[4].textContent, "36%", "fallback must not overwrite the user's preferred period");
  ui.button.click();
  assert.equal(ui.bars.children[0].children[4].textContent, "72%");
  ui.render([{ id: "agy", label: "Antigravity", remaining: null, windows: [] }]);
  assert.equal(ui.bars.children[0].children[4].textContent, "—");
  assert.deepEqual(display.selectedWindow({ remaining: 50, window: "사용 한도" }, "weekly"), { label: "", remaining: 50 });
});

test("clicking the bar area and keyboard Enter/Space switch every row without changing backend quotas", () => {
  const ui = fixture();
  ui.render([row("codex"), row("agy")]);
  ui.bars.click();
  assert.ok(ui.bars.children.every(node => node.children[3].textContent === "5시간"));
  let prevented = false;
  ui.bars.listeners.keydown({ key: "Enter", target: ui.bars, preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.ok(ui.bars.children.every(node => node.children[3].textContent === "주간"));
  ui.bars.listeners.keydown({ key: " ", target: ui.bars, preventDefault() {} });
  assert.ok(ui.bars.children.every(node => node.children[3].textContent === "5시간"));
});

test("a low unselected window warns on the displayed bar and clears when every window recovers", () => {
  const ui = fixture();
  ui.render([row("claude", 55, 10)]);
  assert.equal(ui.bars.children[0].children[4].textContent, "55%");
  assert.match(ui.bars.children[0].className, /is-critical/);
  assert.match(ui.bars.children[0].title, /한도 부족: 5시간 10%/);
  assert.match(ui.bars.attributes["aria-description"], /한도 부족/);
  ui.bars.click();
  assert.match(ui.bars.children[0].className, /is-critical/);
  ui.render([row("claude", 55, 11)]);
  assert.doesNotMatch(ui.bars.children[0].className, /is-critical/);
  ui.render([{ id: "agy", label: "Antigravity", remaining: null, windows: [] }]);
  assert.doesNotMatch(ui.bars.children[0].className, /is-critical/);
});

test("F1: generic quota labels retain a valid 40% balance without inventing a period", () => {
  const { limitingQuotaSummary } = require("../src/usage-monitor");
  for (const label of ["사용 한도", "Usage limit", "利用上限", "使用额度", "使用額度"]) {
    const summary = limitingQuotaSummary([{ label, usedPercent: 60 }]);
    const ui = fixture();
    ui.render([{ id: "agy", label: "Antigravity", ...summary }]);
    assert.equal(ui.bars.children[0].children[3].textContent, "");
    assert.equal(ui.bars.children[0].children[4].textContent, "40%");
    assert.match(ui.bars.children[0].title, /선택한 기간의 정보가 없어/);
    assert.deepEqual(display.selectedWindow({ remaining: 40, windows: [{ label, remaining: 40 }] }, "weekly"), { label: "", remaining: 40 });
  }
  assert.equal(display.selectedWindow({ remaining: null, windows: [] }, "weekly"), null);
  assert.equal(display.selectedWindow({ remaining: NaN, windows: [] }, "weekly"), null);
});

test("F1: monthly-only windows retain the actual label and select the lowest other valid window", () => {
  const ui = fixture();
  ui.render([{ id: "codex", label: "Codex", remaining: 30, windows: [{ label: "월간", remaining: 30 }] }]);
  assert.equal(ui.bars.children[0].children[3].textContent, "월간");
  assert.equal(ui.bars.children[0].children[4].textContent, "30%");
  ui.bars.click();
  assert.equal(ui.bars.children[0].children[4].textContent, "30%");
  assert.match(ui.bars.children[0].title, /선택한 기간의 정보가 없어/);
  assert.deepEqual(display.selectedWindow({ remaining: 20, windows: [{ label: "월간", remaining: 30 }, { label: "연간", remaining: 20 }, { label: "other", remaining: NaN }] }, "weekly"), { label: "연간", remaining: 20 });
});

test("F1: an unrecognized AGY CLI window survives parsing, summary and mini rendering", () => {
  const { parseAgyUsageJson } = require("../src/provider-usage");
  const { limitingQuotaSummary } = require("../src/usage-monitor");
  const payload = { command: { data: { groups: [{ name: "Gemini Models", buckets: [{ window: "Future Window", remaining_fraction: 0.4 }] }] } } };
  const gauges = parseAgyUsageJson(payload);
  assert.equal(gauges.length, 1);
  const summary = limitingQuotaSummary(gauges);
  const ui = fixture();
  ui.render([{ id: "agy", label: "Antigravity", ...summary }]);
  assert.equal(ui.bars.children[0].children[3].textContent, "Future Window");
  assert.equal(ui.bars.children[0].children[4].textContent, "40%");
  assert.match(ui.bars.children[0].title, /선택한 기간의 정보가 없어/);
  assert.deepEqual(display.selectedWindow({ remaining: 40, windows: [] }, "weekly"), { label: "", remaining: 40 });
});

test("F2: live delegation thresholds recolor cached bars and win over an older initial-state response", () => {
  const ui = fixture();
  ui.render([row("claude", 55, 12)]);
  assert.doesNotMatch(ui.bars.children[0].className, /is-critical/);
  ui.setThreshold(15, false);
  assert.match(ui.bars.children[0].className, /is-critical/);
  assert.equal(ui.bars.children[0].children[4].textContent, "55%");
  ui.setThreshold(11);
  assert.doesNotMatch(ui.bars.children[0].className, /is-critical/);
  ui.setThreshold(15, false);
  assert.doesNotMatch(ui.bars.children[0].className, /is-critical/, "stale initial state must not replace a live update");
  ui.setThreshold(12);
  assert.match(ui.bars.children[0].className, /is-critical/);
  ui.bars.click();
  assert.equal(ui.bars.children[0].children[4].textContent, "12%");
  assert.match(ui.bars.children[0].className, /is-critical/);
  ui.setThreshold(10);
  assert.doesNotMatch(ui.bars.children[0].className, /is-critical/);
});
