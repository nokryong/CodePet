const test = require("node:test");
const assert = require("node:assert/strict");
const parseDiffLines = require("../src/chat-diff-lines");
const { highlightCode } = require("../src/chat-syntax");
const { renderSingleTokenLine } = require("../src/chat-code-highlight");

const SAMPLE_DIFF = [
  "diff --git a/src/app.js b/src/app.js",
  "index 1111111..2222222 100644",
  "--- a/src/app.js",
  "+++ b/src/app.js",
  "@@ -1,4 +1,5 @@",
  " const a = 1;",
  "-const oldVal = 'hello';",
  "-const removed = true;",
  "+const nextVal = '<img src=x onerror=alert(1)>';",
  "+const added = false;",
  "+const extra = 3;",
  " export { a };",
];

test("buildSplitDiffRows pairs deletions and additions while preserving unified row indices and anchors", () => {
  const anchors = parseDiffLines(SAMPLE_DIFF);
  const rows = parseDiffLines.buildSplitDiffRows(SAMPLE_DIFF, anchors);

  assert.equal(rows.filter((r) => r.kind === "meta").length, 4);
  const hunks = rows.filter((r) => r.kind === "hunk");
  assert.equal(hunks.length, 1);
  assert.equal(hunks[0].index, 4);

  const pairs = rows.filter((r) => r.kind === "pair");
  assert.equal(pairs.length, 5);

  // Context line 1: same unified index on both sides.
  assert.equal(pairs[0].left.index, 5);
  assert.equal(pairs[0].right.index, 5);
  assert.equal(pairs[0].left.lineNumber, 1);
  assert.equal(pairs[0].right.lineNumber, 1);

  // Paired deletions (rows 6, 7) against additions (rows 8, 9), plus unpaired addition (row 10).
  assert.equal(pairs[1].left.index, 6);
  assert.equal(pairs[1].left.type, "del");
  assert.equal(pairs[1].left.lineNumber, 2);
  assert.equal(pairs[1].right.index, 8);
  assert.equal(pairs[1].right.type, "add");
  assert.equal(pairs[1].right.lineNumber, 2);

  assert.equal(pairs[2].left.index, 7);
  assert.equal(pairs[2].right.index, 9);

  assert.equal(pairs[3].left, null);
  assert.equal(pairs[3].right.index, 10);
  assert.equal(pairs[3].right.lineNumber, 4);
  assert.deepEqual(pairs[3].right.anchor, { oldLine: null, newLine: 4 });

  // Trailing context line.
  assert.equal(pairs[4].left.lineNumber, 4);
  assert.equal(pairs[4].right.lineNumber, 5);
});

test("collectDiffSides extracts old/new code streams for Shiki highlighting without HTML injection", async () => {
  const { oldCode, newCode, oldMap, newMap } = parseDiffLines.collectDiffSides(SAMPLE_DIFF);
  assert.equal(oldCode, [
    "const a = 1;",
    "const oldVal = 'hello';",
    "const removed = true;",
    "export { a };",
  ].join("\n"));
  assert.equal(newCode, [
    "const a = 1;",
    "const nextVal = '<img src=x onerror=alert(1)>';",
    "const added = false;",
    "const extra = 3;",
    "export { a };",
  ].join("\n"));

  const [oldRes, newRes] = await Promise.all([
    highlightCode({ code: oldCode, path: "src/app.js" }),
    highlightCode({ code: newCode, path: "src/app.js" }),
  ]);
  assert.equal(oldRes.ok, true);
  assert.equal(newRes.ok, true);

  const tokensForAdded = newRes.lines[newMap.get(8)];
  assert.ok(Array.isArray(tokensForAdded) && tokensForAdded.length > 0);
  assert.equal(tokensForAdded.map((t) => t[0]).join(""), "const nextVal = '<img src=x onerror=alert(1)>';");

  // Verify renderSingleTokenLine builds textContent DOM safely.
  class MockNode {
    constructor(tag) {
      this.tag = tag;
      this.children = [];
      this.className = "";
      this.textContent = "";
      this.classList = { add: (c) => { this.className += ` ${c}`; } };
      this.style = { setProperty: () => {} };
    }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = nodes.flatMap((n) => (n.isFrag ? n.children : [n])); }
  }
  const doc = {
    createElement: (tag) => new MockNode(tag),
    createTextNode: (data) => ({ isText: true, data }),
    createDocumentFragment: () => ({ isFrag: true, children: [], append(...n) { this.children.push(...n); } }),
  };
  const host = doc.createElement("span");
  assert.equal(renderSingleTokenLine(doc, host, tokensForAdded), true);
  assert.equal(host.children.some((n) => n.tag === "img"), false);
  assert.equal(host.children.some((n) => n.tag === "span"), true);
  assert.equal(oldRes.lines[oldMap.get(6)].map((t) => t[0]).join(""), "const oldVal = 'hello';");
});
