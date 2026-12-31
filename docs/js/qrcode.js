/**
 * 完全オフライン純JS QRコード生成器 (Model 2, Byte mode, ECC Level L, Version 1〜10)
 * 外部ライブラリ・外部API一切不要。SVG文字列を返す。
 */

// GF(256) exp/log テーブル (primitive polynomial 0x11d)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGenerator(degree) {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly;
}

function rsEncode(data, ecCount) {
  const gen = rsGenerator(ecCount);
  const res = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ res[0];
    res.copyWithin(0, 1);
    res[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) {
        res[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return res;
}

// Version 1..10, ECC Level L: [totalCodewords, ecPerBlock, [numBlocksG1, dataPerBlockG1, numBlocksG2, dataPerBlockG2], alignmentCenters]
// ISO/IEC 18004 Table 9準拠
const VERSION_SPECS = {
  1:  { total: 26,  ec: 7,  g: [1, 19, 0, 0],   align: [] },
  2:  { total: 44,  ec: 10, g: [1, 34, 0, 0],   align: [6, 18] },
  3:  { total: 70,  ec: 15, g: [1, 55, 0, 0],   align: [6, 22] },
  4:  { total: 100, ec: 20, g: [1, 80, 0, 0],   align: [6, 26] },
  5:  { total: 134, ec: 26, g: [1, 108, 0, 0],  align: [6, 30] },
  6:  { total: 172, ec: 18, g: [2, 68, 0, 0],   align: [6, 34] },
  7:  { total: 196, ec: 20, g: [2, 78, 0, 0],   align: [6, 22, 38] },
  8:  { total: 242, ec: 24, g: [2, 97, 0, 0],   align: [6, 24, 42] },
  9:  { total: 292, ec: 30, g: [2, 116, 0, 0],  align: [6, 26, 46] },
  10: { total: 346, ec: 18, g: [2, 68, 2, 69],  align: [6, 28, 50] },
};

function selectVersion(byteLen) {
  for (let v = 1; v <= 10; v++) {
    const sp = VERSION_SPECS[v];
    const dataCw = sp.g[0] * sp.g[1] + sp.g[2] * sp.g[3];
    const ccBits = v <= 9 ? 8 : 16;
    const maxBytes = Math.floor((dataCw * 8 - 4 - ccBits) / 8);
    if (byteLen <= maxBytes) return v;
  }
  return 0;
}

function buildCodewords(bytes, version) {
  const sp = VERSION_SPECS[version];
  const dataCw = sp.g[0] * sp.g[1] + sp.g[2] * sp.g[3];
  const ccBits = version <= 9 ? 8 : 16;

  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };

  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, ccBits);
  for (const b of bytes) pushBits(b, 8);

  const maxBits = dataCw * 8;
  const termLen = Math.min(4, maxBits - bits.length);
  pushBits(0, termLen);
  while (bits.length % 8 !== 0) bits.push(0);

  const cw = [];
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
    cw.push(v);
  }
  let padIdx = 0;
  const pads = [0xec, 0x11];
  while (cw.length < dataCw) {
    cw.push(pads[padIdx % 2]);
    padIdx++;
  }

  // Split into blocks & compute RS EC
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  const [n1, d1, n2, d2] = sp.g;
  for (let i = 0; i < n1; i++) {
    const blk = Uint8Array.from(cw.slice(offset, offset + d1));
    offset += d1;
    dataBlocks.push(blk);
    ecBlocks.push(rsEncode(blk, sp.ec));
  }
  for (let i = 0; i < n2; i++) {
    const blk = Uint8Array.from(cw.slice(offset, offset + d2));
    offset += d2;
    dataBlocks.push(blk);
    ecBlocks.push(rsEncode(blk, sp.ec));
  }

  const out = [];
  const maxD = Math.max(d1, d2);
  for (let i = 0; i < maxD; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) out.push(blk[i]);
    }
  }
  for (let i = 0; i < sp.ec; i++) {
    for (const blk of ecBlocks) out.push(blk[i]);
  }
  return out;
}

function makeMatrix(size) {
  return Array.from({ length: size }, () => new Int8Array(size)); // 0=empty, 1=white, 2=black
}

function setFunc(m, isFunc, r, c, dark) {
  m[r][c] = dark ? 2 : 1;
  isFunc[r][c] = 1;
}

function drawFinder(m, isFunc, r0, c0) {
  const size = m.length;
  for (let dr = -1; dr <= 7; dr++) {
    for (let dc = -1; dc <= 7; dc++) {
      const r = r0 + dr;
      const c = c0 + dc;
      if (r < 0 || r >= size || c < 0 || c >= size) continue;
      const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      const dark = inBox && (
        dr === 0 || dr === 6 || dc === 0 || dc === 6 ||
        (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)
      );
      setFunc(m, isFunc, r, c, dark);
    }
  }
}

function drawAlignment(m, isFunc, r0, c0) {
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
      setFunc(m, isFunc, r0 + dr, c0 + dc, dark);
    }
  }
}

function bchFormatBits(mask) {
  // ECC L = 01
  const data = (0b01 << 3) | mask;
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) {
    if ((rem >> i) & 1) rem ^= 0x537 << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function bchVersionBits(version) {
  let rem = version << 12;
  for (let i = 17; i >= 12; i--) {
    if ((rem >> i) & 1) rem ^= 0x1f25 << (i - 12);
  }
  return (version << 12) | rem;
}

function placeFormat(m, isFunc, mask) {
  const size = m.length;
  const bits = bchFormatBits(mask);
  const get = (i) => ((bits >> i) & 1) === 1;

  for (let i = 0; i <= 5; i++) setFunc(m, isFunc, 8, i, get(14 - i));
  setFunc(m, isFunc, 8, 7, get(8));
  setFunc(m, isFunc, 8, 8, get(7));
  setFunc(m, isFunc, 7, 8, get(6));
  for (let i = 9; i <= 14; i++) setFunc(m, isFunc, 14 - i, 8, get(14 - i));

  for (let i = 0; i <= 6; i++) setFunc(m, isFunc, size - 1 - i, 8, get(14 - i));
  for (let i = 7; i <= 14; i++) setFunc(m, isFunc, 8, size - 15 + i, get(14 - i));
}

function placeVersion(m, isFunc, version) {
  if (version < 7) return;
  const size = m.length;
  const bits = bchVersionBits(version);
  for (let i = 0; i < 18; i++) {
    const dark = ((bits >> i) & 1) === 1;
    const r = Math.floor(i / 3);
    const c = (i % 3) + size - 11;
    setFunc(m, isFunc, r, c, dark);
    setFunc(m, isFunc, c, r, dark);
  }
}

function maskCond(mask, r, c) {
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
  // Rule 1: 5+ consecutive same color in rows/cols
  for (let r = 0; r < n; r++) {
    let run = 1;
    for (let c = 1; c < n; c++) {
      if (grid[r][c] === grid[r][c - 1]) {
        run++;
      } else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  for (let c = 0; c < n; c++) {
    let run = 1;
    for (let r = 1; r < n; r++) {
      if (grid[r][c] === grid[r - 1][c]) {
        run++;
      } else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  // Rule 2: 2x2 blocks
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = grid[r][c];
      if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) score += 3;
    }
  }
  // Rule 3: finder-like patterns
  const p1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
  const p2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c <= n - 11; c++) {
      let m1 = true, m2 = true;
      for (let k = 0; k < 11; k++) {
        if (grid[r][c + k] !== p1[k]) m1 = false;
        if (grid[r][c + k] !== p2[k]) m2 = false;
      }
      if (m1 || m2) score += 40;
    }
  }
  for (let c = 0; c < n; c++) {
    for (let r = 0; r <= n - 11; r++) {
      let m1 = true, m2 = true;
      for (let k = 0; k < 11; k++) {
        if (grid[r + k][c] !== p1[k]) m1 = false;
        if (grid[r + k][c] !== p2[k]) m2 = false;
      }
      if (m1 || m2) score += 40;
    }
  }
  // Rule 4: dark ratio
  let dark = 0;
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (grid[r][c]) dark++;
  const pct = (dark * 100) / (n * n);
  score += Math.floor(Math.abs(pct - 50) / 5) * 10;
  return score;
}

export function encodeQR(text) {
  const bytes = Array.from(new TextEncoder().encode(text));
  const version = selectVersion(bytes.length);
  if (!version) return null;

  const size = version * 4 + 17;
  const sp = VERSION_SPECS[version];
  const codewords = buildCodewords(bytes, version);

  const base = makeMatrix(size);
  const isFunc = makeMatrix(size);

  drawFinder(base, isFunc, 0, 0);
  drawFinder(base, isFunc, 0, size - 7);
  drawFinder(base, isFunc, size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFunc(base, isFunc, 6, i, i % 2 === 0);
    setFunc(base, isFunc, i, 6, i % 2 === 0);
  }
  // Dark module
  setFunc(base, isFunc, 4 * version + 9, 8, true);

  // Alignment patterns
  const centers = sp.align;
  for (const r of centers) {
    for (const c of centers) {
      if (isFunc[r][c]) continue;
      if ((r === 6 && c === 6) || (r === 6 && c === size - 7) || (r === size - 7 && c === 6)) continue;
      drawAlignment(base, isFunc, r, c);
    }
  }

  // Reserve format area
  placeFormat(base, isFunc, 0);
  placeVersion(base, isFunc, version);

  // Place data bits (zigzag)
  const bitStream = [];
  for (const cw of codewords) {
    for (let i = 7; i >= 0; i--) bitStream.push((cw >> i) & 1);
  }
  let bi = 0;
  let upward = true;
  for (let c = size - 1; c >= 1; c -= 2) {
    if (c === 6) c = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const cc = c - dx;
        if (isFunc[r][cc]) continue;
        const bit = bi < bitStream.length ? bitStream[bi++] : 0;
        base[r][cc] = bit ? 2 : 1;
      }
    }
    upward = !upward;
  }

  // Try all 8 masks & pick lowest penalty
  let bestGrid = null;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const mCopy = base.map((row) => Int8Array.from(row));
    const fCopy = isFunc.map((row) => Int8Array.from(row));
    placeFormat(mCopy, fCopy, mask);

    const grid = Array.from({ length: size }, (_, r) => {
      const row = new Uint8Array(size);
      for (let c = 0; c < size; c++) {
        let dark = mCopy[r][c] === 2;
        if (!fCopy[r][c] && maskCond(mask, r, c)) dark = !dark;
        row[c] = dark ? 1 : 0;
      }
      return row;
    });
    const sc = penaltyScore(grid);
    if (sc < bestScore) {
      bestScore = sc;
      bestGrid = grid;
    }
  }
  return { version, size, grid: bestGrid };
}

export function renderQrSvg(text, { pixelSize = 200, margin = 3 } = {}) {
  const qr = encodeQR(text);
  if (!qr) {
    return `<div class="qr-fallback">URLが長すぎるためQR生成不可</div>`;
  }
  const { size, grid } = qr;
  const vb = size + margin * 2;
  let paths = '';
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (grid[r][c]) {
        paths += `M${c + margin},${r + margin}h1v1h-1z`;
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${vb} ${vb}" width="${pixelSize}" height="${pixelSize}" shape-rendering="crispEdges" role="img" aria-label="QRコード">
    <rect width="${vb}" height="${vb}" fill="#ffffff" rx="0.8"/>
    <path d="${paths}" fill="#0f172a"/>
  </svg>`;
}
