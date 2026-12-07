(function attachCodePetQrSvg(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.codepetQrSvg = api;
})(globalThis, () => {
  // ISO/IEC 18004 Byte Mode QR encoder (EC Level M, Versions 1..10, up to 213 UTF-8 bytes).
  const VERSION_SPECS = [
    null,
    { version: 1, size: 21, ecPerBlock: 10, groups: [[1, 16]], align: [] },
    { version: 2, size: 25, ecPerBlock: 16, groups: [[1, 28]], align: [6, 18] },
    { version: 3, size: 29, ecPerBlock: 26, groups: [[1, 44]], align: [6, 22] },
    { version: 4, size: 33, ecPerBlock: 18, groups: [[2, 32]], align: [6, 26] },
    { version: 5, size: 37, ecPerBlock: 24, groups: [[2, 43]], align: [6, 30] },
    { version: 6, size: 41, ecPerBlock: 16, groups: [[4, 27]], align: [6, 34] },
    { version: 7, size: 45, ecPerBlock: 18, groups: [[4, 31]], align: [6, 22, 38] },
    { version: 8, size: 49, ecPerBlock: 22, groups: [[2, 38], [2, 39]], align: [6, 24, 42] },
    { version: 9, size: 53, ecPerBlock: 22, groups: [[3, 36], [2, 37]], align: [6, 26, 46] },
    { version: 10, size: 57, ecPerBlock: 26, groups: [[4, 43], [1, 44]], align: [6, 28, 50] },
  ];

  // GF(256) with primitive polynomial 0x11d
  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  {
    let x = 1;
    for (let i = 0; i < 255; i += 1) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i += 1) GF_EXP[i] = GF_EXP[i - 255];
  }

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGenerator(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i += 1) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = GF_EXP[i];
      for (let j = 0; j < poly.length; j += 1) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsRemainder(data, ecCount) {
    const gen = rsGenerator(ecCount);
    const rem = new Uint8Array(ecCount);
    for (let i = 0; i < data.length; i += 1) {
      const factor = data[i] ^ rem[0];
      rem.copyWithin(0, 1);
      rem[ecCount - 1] = 0;
      if (factor !== 0) {
        for (let j = 0; j < ecCount; j += 1) {
          rem[j] ^= gfMul(gen[j + 1], factor);
        }
      }
    }
    return rem;
  }

  function utf8Bytes(text) {
    if (typeof TextEncoder === "function") return new TextEncoder().encode(String(text));
    return Uint8Array.from(Buffer.from(String(text), "utf8"));
  }

  function selectVersion(byteLen) {
    for (let v = 1; v < VERSION_SPECS.length; v += 1) {
      const spec = VERSION_SPECS[v];
      const totalDataBytes = spec.groups.reduce((sum, [blocks, cw]) => sum + blocks * cw, 0);
      const countBits = v <= 9 ? 8 : 16;
      const neededBits = 4 + countBits + byteLen * 8;
      if (neededBits <= totalDataBytes * 8) return { spec, totalDataBytes, countBits };
    }
    throw new Error("QR payload exceeds supported length");
  }

  function buildCodewords(bytes, spec, totalDataBytes, countBits) {
    const bits = [];
    const pushBits = (value, width) => {
      for (let i = width - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1);
    };
    pushBits(0b0100, 4); // Byte mode
    pushBits(bytes.length, countBits);
    for (const b of bytes) pushBits(b, 8);

    const capacityBits = totalDataBytes * 8;
    const terminator = Math.min(4, capacityBits - bits.length);
    for (let i = 0; i < terminator; i += 1) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);

    const dataBytes = new Uint8Array(totalDataBytes);
    let idx = 0;
    for (let i = 0; i < bits.length; i += 8) {
      let byte = 0;
      for (let j = 0; j < 8; j += 1) byte = (byte << 1) | bits[i + j];
      dataBytes[idx++] = byte;
    }
    const pad = [0xec, 0x11];
    for (let p = 0; idx < totalDataBytes; p += 1) {
      dataBytes[idx++] = pad[p & 1];
    }

    const dataBlocks = [];
    const ecBlocks = [];
    let offset = 0;
    for (const [blockCount, blockLen] of spec.groups) {
      for (let b = 0; b < blockCount; b += 1) {
        const block = dataBytes.subarray(offset, offset + blockLen);
        offset += blockLen;
        dataBlocks.push(block);
        ecBlocks.push(rsRemainder(block, spec.ecPerBlock));
      }
    }

    const result = [];
    const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
    for (let i = 0; i < maxDataLen; i += 1) {
      for (const block of dataBlocks) {
        if (i < block.length) result.push(block[i]);
      }
    }
    for (let i = 0; i < spec.ecPerBlock; i += 1) {
      for (const ec of ecBlocks) result.push(ec[i]);
    }
    return result;
  }

  function computeFormatBits(mask) {
    // EC Level M = 0b00
    const data = (0b00 << 3) | (mask & 7);
    let rem = data << 10;
    for (let i = 14; i >= 10; i -= 1) {
      if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10);
    }
    return ((data << 10) | rem) ^ 0x5412;
  }

  function computeVersionBits(version) {
    let rem = version << 12;
    for (let i = 17; i >= 12; i -= 1) {
      if ((rem >>> i) & 1) rem ^= 0x1f25 << (i - 12);
    }
    return (version << 12) | rem;
  }

  function createBaseMatrix(spec) {
    const n = spec.size;
    const grid = Array.from({ length: n }, () => new Uint8Array(n));
    const isFunc = Array.from({ length: n }, () => new Uint8Array(n));

    const setFunc = (r, c, val) => {
      if (r < 0 || c < 0 || r >= n || c >= n) return;
      grid[r][c] = val ? 1 : 0;
      isFunc[r][c] = 1;
    };

    const drawFinder = (top, left) => {
      for (let r = -1; r <= 7; r += 1) {
        for (let c = -1; c <= 7; c += 1) {
          const inBox = r >= 0 && r <= 6 && c >= 0 && c <= 6;
          const dark = inBox && (
            r === 0 || r === 6 || c === 0 || c === 6 ||
            (r >= 2 && r <= 4 && c >= 2 && c <= 4)
          );
          setFunc(top + r, left + c, dark);
        }
      }
    };

    drawFinder(0, 0);
    drawFinder(0, n - 7);
    drawFinder(n - 7, 0);

    for (let i = 8; i < n - 8; i += 1) {
      setFunc(6, i, i % 2 === 0);
      setFunc(i, 6, i % 2 === 0);
    }

    for (const r of spec.align) {
      for (const c of spec.align) {
        // Only the three finder patterns replace alignment patterns. Other
        // alignment patterns can cross a timing row or column in versions 7+.
        if ((r === 6 && (c === 6 || c === n - 7)) || (c === 6 && r === n - 7)) continue;
        for (let dr = -2; dr <= 2; dr += 1) {
          for (let dc = -2; dc <= 2; dc += 1) {
            const dist = Math.max(Math.abs(dr), Math.abs(dc));
            setFunc(r + dr, c + dc, dist === 2 || dist === 0);
          }
        }
      }
    }

    // Reserve format info areas and dark module
    for (let i = 0; i <= 8; i += 1) {
      if (!isFunc[8][i]) setFunc(8, i, 0);
      if (!isFunc[i][8]) setFunc(i, 8, 0);
    }
    for (let i = 0; i < 8; i += 1) {
      setFunc(8, n - 1 - i, 0);
      setFunc(n - 1 - i, 8, 0);
    }
    setFunc(n - 8, 8, 1);

    // Version info for v >= 7
    if (spec.version >= 7) {
      const vBits = computeVersionBits(spec.version);
      for (let i = 0; i < 18; i += 1) {
        const bit = (vBits >>> i) & 1;
        const a = Math.floor(i / 3);
        const b = n - 11 + (i % 3);
        setFunc(a, b, bit);
        setFunc(b, a, bit);
      }
    }

    return { grid, isFunc };
  }

  function placeData(grid, isFunc, codewords) {
    const n = grid.length;
    let bitIdx = 0;
    const totalBits = codewords.length * 8;
    let upward = true;

    for (let right = n - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let step = 0; step < n; step += 1) {
        const r = upward ? n - 1 - step : step;
        for (let j = 0; j < 2; j += 1) {
          const c = right - j;
          if (isFunc[r][c]) continue;
          let bit = 0;
          if (bitIdx < totalBits) {
            bit = (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
            bitIdx += 1;
          }
          grid[r][c] = bit;
        }
      }
      upward = !upward;
    }
  }

  function applyFormatBits(grid, mask) {
    const n = grid.length;
    const bits = computeFormatBits(mask);
    // ISO/IEC 18004 Figure 25: bit 14 is MSB, bit 0 is LSB.
    // Copy 1 (around top-left finder)
    for (let i = 0; i <= 5; i += 1) grid[8][i] = (bits >>> (14 - i)) & 1;
    grid[8][7] = (bits >>> 8) & 1;
    grid[8][8] = (bits >>> 7) & 1;
    grid[7][8] = (bits >>> 6) & 1;
    for (let i = 0; i <= 5; i += 1) grid[5 - i][8] = (bits >>> (5 - i)) & 1;

    // Copy 2 (bottom-left 7 bits: 14..8, dark module at (n-8,8), top-right 8 bits: 7..0)
    for (let i = 0; i < 7; i += 1) grid[n - 1 - i][8] = (bits >>> (14 - i)) & 1;
    grid[n - 8][8] = 1;
    for (let i = 0; i < 8; i += 1) grid[8][n - 8 + i] = (bits >>> (7 - i)) & 1;
  }

  function maskBit(mask, r, c) {
    switch (mask) {
      case 0: return (r + c) % 2 === 0;
      case 1: return r % 2 === 0;
      case 2: return c % 3 === 0;
      case 3: return (r + c) % 3 === 0;
      case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
      case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
      case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
      default: return false;
    }
  }

  function penaltyScore(grid) {
    const n = grid.length;
    let score = 0;
    let dark = 0;

    // Rule 1: horizontal & vertical runs
    for (let r = 0; r < n; r += 1) {
      let runColor = grid[r][0];
      let runLen = 1;
      dark += runColor;
      for (let c = 1; c < n; c += 1) {
        dark += grid[r][c];
        if (grid[r][c] === runColor) {
          runLen += 1;
          if (runLen === 5) score += 3;
          else if (runLen > 5) score += 1;
        } else {
          runColor = grid[r][c];
          runLen = 1;
        }
      }
    }
    for (let c = 0; c < n; c += 1) {
      let runColor = grid[0][c];
      let runLen = 1;
      for (let r = 1; r < n; r += 1) {
        if (grid[r][c] === runColor) {
          runLen += 1;
          if (runLen === 5) score += 3;
          else if (runLen > 5) score += 1;
        } else {
          runColor = grid[r][c];
          runLen = 1;
        }
      }
    }

    // Rule 2: 2x2 blocks
    for (let r = 0; r < n - 1; r += 1) {
      for (let c = 0; c < n - 1; c += 1) {
        const v = grid[r][c];
        if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) {
          score += 3;
        }
      }
    }

    // Rule 4: balance
    const ratio = Math.abs((dark * 100) / (n * n) - 50);
    score += Math.floor(ratio / 5) * 10;
    return score;
  }

  function encodeQrMatrix(text) {
    const bytes = utf8Bytes(text);
    const { spec, totalDataBytes, countBits } = selectVersion(bytes.length);
    const codewords = buildCodewords(bytes, spec, totalDataBytes, countBits);
    const { grid: base, isFunc } = createBaseMatrix(spec);
    placeData(base, isFunc, codewords);

    let bestGrid = null;
    let bestMask = 0;
    let bestScore = Infinity;

    for (let mask = 0; mask < 8; mask += 1) {
      const candidate = base.map((row) => row.slice());
      for (let r = 0; r < spec.size; r += 1) {
        for (let c = 0; c < spec.size; c += 1) {
          if (!isFunc[r][c] && maskBit(mask, r, c)) candidate[r][c] ^= 1;
        }
      }
      applyFormatBits(candidate, mask);
      const score = penaltyScore(candidate);
      if (score < bestScore) {
        bestScore = score;
        bestMask = mask;
        bestGrid = candidate;
      }
    }

    return { version: spec.version, size: spec.size, mask: bestMask, modules: bestGrid };
  }

  function renderQrSvgElement(text, doc = globalThis.document, { quietZone = 4, pixelSize = 180 } = {}) {
    const { size, modules } = encodeQrMatrix(text);
    const total = size + quietZone * 2;
    const ns = "http://www.w3.org/2000/svg";
    const svg = doc.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", `0 0 ${total} ${total}`);
    svg.setAttribute("width", String(pixelSize));
    svg.setAttribute("height", String(pixelSize));
    svg.setAttribute("role", "img");
    svg.setAttribute("shape-rendering", "crispEdges");

    const bg = doc.createElementNS(ns, "rect");
    bg.setAttribute("width", String(total));
    bg.setAttribute("height", String(total));
    bg.setAttribute("fill", "#ffffff");
    svg.appendChild(bg);

    const parts = [];
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        if (modules[r][c]) {
          parts.push(`M${c + quietZone},${r + quietZone}h1v1h-1z`);
        }
      }
    }
    const pathEl = doc.createElementNS(ns, "path");
    pathEl.setAttribute("fill", "#111317");
    pathEl.setAttribute("d", parts.join(""));
    svg.appendChild(pathEl);
    return svg;
  }

  return { encodeQrMatrix, renderQrSvgElement };
});
