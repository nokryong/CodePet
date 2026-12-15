const test = require("node:test");
const assert = require("node:assert/strict");
const { captureRect, cleanPick, PICKER_SOURCE } = require("../src/chat/chat-browser-picker");

test("capture area adds context and stays inside the visible viewport", () => {
  const viewport = { width: 800, height: 600 };
  assert.deepEqual(captureRect({ rect: { x: 100, y: 50, width: 40, height: 20 }, viewport }), { x: 92, y: 42, width: 56, height: 36 });
  assert.deepEqual(captureRect({ rect: { x: -30, y: 590, width: 100, height: 100 }, viewport }), { x: 0, y: 582, width: 78, height: 18 });
  assert.equal(captureRect({ rect: { x: 900, y: 10, width: 10, height: 10 }, viewport }), null);
  assert.equal(captureRect({ rect: { x: 10, y: 10, width: 0, height: 0 }, viewport }, 0), null);
  assert.equal(captureRect(null), null);
});

test("picked element data is bounded and typed before leaving the page", () => {
  assert.equal(cleanPick(null), null);
  assert.equal(cleanPick({ selector: 3 }), null);
  const pick = cleanPick({
    selector: "x".repeat(5000), tag: "button", text: "t".repeat(500), html: "<b>".repeat(500),
    rect: { x: 1, y: "2", width: Infinity, height: 4 }, viewport: { width: 800 }, url: "http://localhost/", extra: "dropped",
  });
  assert.equal(pick.selector.length, 2000);
  assert.equal(pick.text.length, 200);
  assert.equal(pick.html.length, 600);
  assert.deepEqual(pick.rect, { x: 1, y: 0, width: 0, height: 4 });
  assert.deepEqual(pick.viewport, { width: 800, height: 0 });
  assert.equal(Object.hasOwn(pick, "extra"), false);
});

test("picker source is a self-contained expression", () => {
  assert.doesNotThrow(() => new Function(`return ${PICKER_SOURCE}`));
  assert.doesNotMatch(PICKER_SOURCE, /require\(|setAttribute\("style"/);
});
