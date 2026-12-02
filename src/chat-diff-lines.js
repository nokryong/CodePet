(function (root, factory) {
  const parse = factory();
  if (typeof module === "object" && module.exports) module.exports = parse;
  else root.parseDiffLines = parse;
})(globalThis, function () {
  return function parseDiffLines(lines) {
    let left = 0;
    let right = 0;
    let leftRemaining = 0;
    let rightRemaining = 0;
    return lines.map((text) => {
      if (text.startsWith("diff --")) leftRemaining = rightRemaining = 0;
      const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);
      if (hunk) {
        left = Number(hunk[1]);
        right = Number(hunk[3]);
        leftRemaining = Number(hunk[2] ?? 1);
        rightRemaining = Number(hunk[4] ?? 1);
        return null;
      }
      const prefix = text[0];
      const hasLeft = leftRemaining > 0 && (prefix === " " || prefix === "-");
      const hasRight = rightRemaining > 0 && (prefix === " " || prefix === "+");
      if (!hasLeft && !hasRight) return null;
      if (hasLeft) leftRemaining--;
      if (hasRight) rightRemaining--;
      return { oldLine: hasLeft ? left++ : null, newLine: hasRight ? right++ : null };
    });
  };
});
