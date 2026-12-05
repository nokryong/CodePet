// Draws the unread-thread badge (a red circle with a count) as a raw BGRA bitmap, so the
// Windows taskbar overlay needs no image asset and no canvas. Pure, so it can be tested in Node.

// 3x5 glyphs, one string per row, "#" = filled.
const GLYPHS = Object.freeze({
  0: ["###", "#.#", "#.#", "#.#", "###"],
  1: [".#.", "##.", ".#.", ".#.", "###"],
  2: ["###", "..#", "###", "#..", "###"],
  3: ["###", "..#", "###", "..#", "###"],
  4: ["#.#", "#.#", "###", "..#", "..#"],
  5: ["###", "#..", "###", "..#", "###"],
  6: ["###", "#..", "###", "#.#", "###"],
  7: ["###", "..#", ".#.", ".#.", ".#."],
  8: ["###", "#.#", "###", "#.#", "###"],
  9: ["###", "#.#", "###", "..#", "###"],
  "+": ["...", ".#.", "###", ".#.", "..."],
});

const FILL = Object.freeze({ b: 0x3b, g: 0x3b, r: 0xe5 });
const INK = Object.freeze({ b: 0xff, g: 0xff, r: 0xff });

function badgeLabel(count) {
  const value = Math.max(0, Math.floor(Number(count) || 0));
  if (!value) return "";
  return value > 9 ? "9+" : String(value);
}

function badgeBitmap(count, size = 32) {
  const label = badgeLabel(count);
  const buffer = Buffer.alloc(size * size * 4);
  if (!label) return buffer;
  const center = (size - 1) / 2;
  const radius = size / 2 - 0.5;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      // Four samples per pixel keep the circle edge smooth at taskbar size.
      let covered = 0;
      for (const [dx, dy] of [[-0.25, -0.25], [0.25, -0.25], [-0.25, 0.25], [0.25, 0.25]]) {
        if (Math.hypot(x + dx - center, y + dy - center) <= radius) covered += 1;
      }
      if (!covered) continue;
      const offset = (y * size + x) * 4;
      buffer[offset] = FILL.b;
      buffer[offset + 1] = FILL.g;
      buffer[offset + 2] = FILL.r;
      buffer[offset + 3] = Math.round((covered / 4) * 255);
    }
  }
  const glyphs = [...label].map((char) => GLYPHS[char]);
  const gap = 1;
  const scale = Math.max(1, Math.floor((size * (glyphs.length > 1 ? 0.7 : 0.45)) / (glyphs.length * 3 + (glyphs.length - 1) * gap)));
  const width = (glyphs.length * 3 + (glyphs.length - 1) * gap) * scale;
  const height = 5 * scale;
  const left = Math.round((size - width) / 2);
  const top = Math.round((size - height) / 2);
  glyphs.forEach((glyph, index) => {
    const glyphLeft = left + index * (3 + gap) * scale;
    glyph.forEach((row, gy) => {
      [...row].forEach((cell, gx) => {
        if (cell !== "#") return;
        for (let py = 0; py < scale; py += 1) {
          for (let px = 0; px < scale; px += 1) {
            const x = glyphLeft + gx * scale + px;
            const y = top + gy * scale + py;
            if (x < 0 || y < 0 || x >= size || y >= size) continue;
            const offset = (y * size + x) * 4;
            buffer[offset] = INK.b;
            buffer[offset + 1] = INK.g;
            buffer[offset + 2] = INK.r;
            buffer[offset + 3] = 255;
          }
        }
      });
    });
  });
  return buffer;
}

// Puts a red dot with a light ring on the top-right of an existing square BGRA icon (the tray icon),
// where a number would be too small to read.
function withAttentionDot(bitmap, size) {
  const out = Buffer.from(bitmap);
  const radius = size * 0.24;
  const ring = Math.max(1, size / 16);
  const center = size - radius - ring;
  const centerY = radius + ring;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const distance = Math.hypot(x - center, y - centerY);
      if (distance > radius + ring) continue;
      const color = distance <= radius ? FILL : INK;
      const offset = (y * size + x) * 4;
      out[offset] = color.b;
      out[offset + 1] = color.g;
      out[offset + 2] = color.r;
      out[offset + 3] = 255;
    }
  }
  return out;
}

module.exports = { badgeBitmap, badgeLabel, withAttentionDot };
