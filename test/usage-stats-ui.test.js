const test = require("node:test");
const assert = require("node:assert/strict");
const { summarize } = require("../src/usage-history-report");
const { createStatsDashboard, monthDeltaInfo, heatmapLevel } = require("../src/usage-stats-view");
const i18n = require("../src/ui-i18n");

class MockElement {
  constructor(tag) {
    this.tag = tag;
    this.className = "";
    this.children = [];
    this.attributes = {};
    this.listeners = new Map();
    this.textContent = "";
    this.value = "";
    this.disabled = false;
  }
  append(...nodes) {
    for (const node of nodes) this.children.push(node);
  }
  replaceChildren(...nodes) {
    this.children = [...nodes];
  }
  setAttribute(key, value) {
    this.attributes[key] = String(value);
  }
  addEventListener(name, handler) {
    if (!this.listeners.has(name)) this.listeners.set(name, []);
    this.listeners.get(name).push(handler);
  }
  trigger(name) {
    for (const handler of this.listeners.get(name) || []) handler({ target: this });
  }
}

function descendants(node) {
  if (!node || typeof node !== "object") return [];
  return [node, ...(node.children || []).flatMap(descendants)];
}

function createDoc() {
  return {
    createElement: (tag) => new MockElement(tag),
    createElementNS: (_ns, tag) => new MockElement(tag),
  };
}

function makeSnapshot() {
  return {
    ok: true,
    generatedAt: Date.UTC(2026, 2, 15, 10, 0),
    from: "2025-12-16",
    through: "2026-03-15",
    providers: [
      {
        id: "codex",
        skipped: 2,
        accounts: [
          {
            id: "codex:work",
            label: "work@example.com",
            hours: [
              { date: "2026-02-10", hour: 9, input: 1000, cacheRead: 200, cacheWrite: 0, output: 300, total: 1500 },
              { date: "2026-03-14", hour: 14, input: 2000, cacheRead: 500, cacheWrite: 100, output: 400, total: 3000 },
              { date: "2026-03-15", hour: 11, input: 800, cacheRead: 100, cacheWrite: 0, output: 100, total: 1000 },
            ],
          },
          {
            id: "codex:shared",
            label: null,
            hours: [
              { date: "2026-03-10", hour: 16, input: 400, cacheRead: 0, cacheWrite: 0, output: 100, total: 500 },
            ],
          },
        ],
      },
      {
        id: "claude",
        skipped: 0,
        accounts: [
          {
            id: "claude:main",
            label: "claude@example.com",
            hours: [
              { date: "2026-03-15", hour: 11, input: 500, cacheRead: 100, cacheWrite: 0, output: 200, total: 800 },
            ],
          },
        ],
      },
      {
        id: "agy",
        skipped: 1,
        accounts: [],
      },
    ],
  };
}

test("monthDeltaInfo and heatmapLevel compute clear comparisons and buckets", () => {
  assert.deepEqual(monthDeltaInfo(0, 0, i18n.t), { label: "기록 없음", tone: "neutral" });
  assert.deepEqual(monthDeltaInfo(500, 0, i18n.t), { label: "지난달 같은 기간 기록 없음", tone: "neutral" });
  assert.deepEqual(monthDeltaInfo(1000, 1000, i18n.t), { label: "지난달 같은 기간과 동일", tone: "neutral" });
  assert.deepEqual(monthDeltaInfo(1500, 1000, i18n.t), { label: "지난달 같은 기간보다 +50%", tone: "up" });
  assert.deepEqual(monthDeltaInfo(750, 1000, i18n.t), { label: "지난달 같은 기간보다 -25%", tone: "down" });

  assert.equal(heatmapLevel(0, 100), 0);
  assert.equal(heatmapLevel(10, 100), 1);
  assert.equal(heatmapLevel(30, 100), 2);
  assert.equal(heatmapLevel(60, 100), 3);
  assert.equal(heatmapLevel(90, 100), 4);
});

test("dashboard renders loading, error retry, skipped notice, filters, SVG trend, accounts, and 7x24 heatmap", () => {
  const doc = createDoc();
  const root = doc.createElement("div");
  let retries = 0;
  const view = createStatsDashboard({
    doc,
    container: root,
    uiText: i18n.t,
    getLocale: () => "ko",
    summarize,
    onRetry: () => { retries += 1; },
  });

  // Loading state explains first-open latency.
  view.setLoading();
  let nodes = descendants(root);
  assert.ok(nodes.some((n) => n.textContent.includes("로컬 사용량 기록을 집계하고 있어요")));
  assert.ok(nodes.some((n) => n.textContent.includes("최근 90일")));

  // Error state supports retry.
  view.setError();
  nodes = descendants(root);
  const retryBtn = nodes.find((n) => n.className === "stats-retry-btn");
  assert.ok(retryBtn);
  retryBtn.trigger("click");
  assert.equal(retries, 1);

  // Ready state with full snapshot.
  view.setSnapshot(makeSnapshot());
  nodes = descendants(root);
  // Skipped notice sums codex(2) + agy(1) = 3.
  assert.ok(nodes.some((n) => n.className === "stats-notice is-warning" && n.textContent.includes("3건")));
  // Unassigned account is explicitly labeled and footnoted.
  assert.ok(nodes.some((n) => n.className === "stats-account-name is-unassigned" && n.textContent.includes("계정 미확인")));
  assert.ok(nodes.some((n) => n.className === "stats-footnote"));
  // The month badge compares this month with the same days of last month.
  assert.ok(nodes.some((n) => n.className.startsWith("stats-delta-badge") && n.textContent.startsWith("지난달 같은 기간보다")));
  // Heatmap renders 7 * 24 = 168 cells with no inline style attributes.
  const cells = nodes.filter((n) => n.className.startsWith("heatmap-cell "));
  assert.equal(cells.length, 168);
  assert.ok(nodes.every((n) => !Object.hasOwn(n.attributes, "style")));

  // Switch trend granularity from daily to weekly.
  const weeklyBtn = nodes.find((n) => n.className === "stats-seg-btn" && n.textContent === "주별");
  assert.ok(weeklyBtn);
  weeklyBtn.trigger("click");
  nodes = descendants(root);
  assert.ok(nodes.some((n) => n.tag === "svg" && n.attributes["aria-label"] === "주별 사용량 추이"));

  // Filter by provider = claude updates skipped notice (claude has 0 skipped) and accounts.
  const providerSelect = nodes.find((n) => n.attributes["aria-label"] === "에이전트 필터");
  providerSelect.value = "claude";
  providerSelect.trigger("change");
  nodes = descendants(root);
  assert.equal(nodes.some((n) => n.className === "stats-notice is-warning"), false);
  const accRows = nodes.filter((n) => n.className === "stats-account-row");
  assert.equal(accRows.length, 1);
  assert.ok(descendants(accRows[0]).some((n) => n.textContent === "claude@example.com"));
});

test("dashboard renders cleanly across all five supported locales", (t) => {
  t.after(() => i18n.setLocale(["ko"]));
  for (const locale of ["ko", "en", "ja", "zh-Hans", "zh-Hant"]) {
    i18n.setLocale([locale]);
    const doc = createDoc();
    const root = doc.createElement("div");
    const view = createStatsDashboard({
      doc,
      container: root,
      uiText: i18n.t,
      getLocale: () => i18n.locale,
      summarize,
    });
    view.setSnapshot(makeSnapshot());
    const nodes = descendants(root);
    assert.ok(nodes.some((n) => n.tag === "svg"), `${locale}: missing SVG trend`);
    assert.equal(nodes.filter((n) => n.className.startsWith("heatmap-cell ")).length, 168, `${locale}: heatmap cells`);
  }
});
