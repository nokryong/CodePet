(function (root, factory) {
  const parse = factory();
  if (typeof module === "object" && module.exports) module.exports = parse;
  else root.parseDiffLines = parse;
})(globalThis, function () {
  function parseDiffLines(lines) {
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
  }

  // Pair consecutive deletion/addition runs inside each hunk for side-by-side display,
  // preserving original unified row indices and line anchors for comments and hunk actions.
  function buildSplitDiffRows(lines, anchors = []) {
    const rows = [];
    let inHunk = false;
    let index = 0;
    while (index < lines.length) {
      const text = lines[index];
      if (text.startsWith("diff --")) {
        inHunk = false;
        rows.push({ kind: "meta", index, text });
        index += 1;
        continue;
      }
      if (text.startsWith("@@")) {
        inHunk = true;
        rows.push({ kind: "hunk", index, text });
        index += 1;
        continue;
      }
      if (!inHunk || text.startsWith("\\")) {
        rows.push({ kind: "meta", index, text });
        index += 1;
        continue;
      }
      if (text.startsWith("-") || text.startsWith("+")) {
        const dels = [];
        const adds = [];
        while (index < lines.length && lines[index].startsWith("-")) {
          const anchor = anchors[index] || null;
          dels.push({
            index,
            type: "del",
            prefix: "-",
            code: lines[index].slice(1),
            lineNumber: anchor?.oldLine ?? null,
            anchor,
          });
          index += 1;
        }
        while (index < lines.length && lines[index].startsWith("+")) {
          const anchor = anchors[index] || null;
          adds.push({
            index,
            type: "add",
            prefix: "+",
            code: lines[index].slice(1),
            lineNumber: anchor?.newLine ?? null,
            anchor,
          });
          index += 1;
        }
        const count = Math.max(dels.length, adds.length);
        for (let i = 0; i < count; i += 1) {
          rows.push({ kind: "pair", left: dels[i] || null, right: adds[i] || null });
        }
        continue;
      }
      const anchor = anchors[index] || null;
      const code = text.startsWith(" ") ? text.slice(1) : text;
      const prefix = text.startsWith(" ") ? " " : "";
      rows.push({
        kind: "pair",
        left: { index, type: "ctx", prefix, code, lineNumber: anchor?.oldLine ?? null, anchor },
        right: { index, type: "ctx", prefix, code, lineNumber: anchor?.newLine ?? null, anchor },
      });
      index += 1;
    }
    return rows;
  }

  // Extract old-side and new-side code streams from unified diff lines so Shiki can
  // tokenize each side once with multi-line grammar state preserved.
  function collectDiffSides(lines) {
    const oldLines = [];
    const newLines = [];
    const oldMap = new Map();
    const newMap = new Map();
    let inHunk = false;
    for (let index = 0; index < lines.length; index += 1) {
      const text = lines[index];
      if (text.startsWith("diff --")) {
        inHunk = false;
        continue;
      }
      if (text.startsWith("@@")) {
        inHunk = true;
        continue;
      }
      if (!inHunk || text.startsWith("\\")) continue;
      if (text.startsWith("-")) {
        oldMap.set(index, oldLines.length);
        oldLines.push(text.slice(1));
      } else if (text.startsWith("+")) {
        newMap.set(index, newLines.length);
        newLines.push(text.slice(1));
      } else if (text.startsWith(" ")) {
        const body = text.slice(1);
        oldMap.set(index, oldLines.length);
        oldLines.push(body);
        newMap.set(index, newLines.length);
        newLines.push(body);
      }
    }
    return {
      oldCode: oldLines.join("\n"),
      newCode: newLines.join("\n"),
      oldMap,
      newMap,
    };
  }

  parseDiffLines.buildSplitDiffRows = buildSplitDiffRows;
  parseDiffLines.collectDiffSides = collectDiffSides;
  return parseDiffLines;
});
