const test = require("node:test");
const assert = require("node:assert/strict");
const { badgeBitmap, badgeLabel, withAttentionDot } = require("../src/chat-attention-badge");

const pixel = (bitmap, size, x, y) => {
  const offset = (y * size + x) * 4;
  return { b: bitmap[offset], g: bitmap[offset + 1], r: bitmap[offset + 2], a: bitmap[offset + 3] };
};

test("the badge label caps at 9+ and is empty with nothing to check", () => {
  assert.equal(badgeLabel(0), "");
  assert.equal(badgeLabel(-3), "");
  assert.equal(badgeLabel("x"), "");
  assert.equal(badgeLabel(1), "1");
  assert.equal(badgeLabel(9), "9");
  assert.equal(badgeLabel(10), "9+");
});

test("the taskbar overlay is a red circle with a white count on a transparent square", () => {
  const size = 32;
  assert.ok(badgeBitmap(0, size).every((byte) => byte === 0), "no count draws nothing");
  for (const count of [1, 7, 12]) {
    const bitmap = badgeBitmap(count, size);
    assert.equal(bitmap.length, size * size * 4);
    assert.equal(pixel(bitmap, size, 0, 0).a, 0, "corners stay transparent");
    assert.equal(pixel(bitmap, size, size - 1, size - 1).a, 0);
    const edge = pixel(bitmap, size, 2, 16);
    assert.deepEqual({ r: edge.r, a: edge.a > 0 }, { r: 0xe5, a: true }, "the circle fills toward its edge");
    let white = 0;
    for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) if (pixel(bitmap, size, x, y).b === 0xff) white += 1;
    assert.ok(white > 20, `count ${count} draws its digits`);
  }
  assert.notDeepEqual(badgeBitmap(1, size), badgeBitmap(2, size), "different counts look different");
});

test("the tray dot keeps the icon and marks only its top-right corner", () => {
  const size = 32;
  const icon = Buffer.alloc(size * size * 4, 0x40);
  const marked = withAttentionDot(icon, size);
  assert.deepEqual(pixel(marked, size, 2, size - 3), pixel(icon, size, 2, size - 3), "the rest of the icon is untouched");
  const dot = pixel(marked, size, size - 9, 8);
  assert.deepEqual(dot, { b: 0x3b, g: 0x3b, r: 0xe5, a: 255 });
  assert.equal(icon[0], 0x40, "the original icon buffer is not changed");
});
