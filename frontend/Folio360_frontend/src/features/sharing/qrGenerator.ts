/**
 * Pure TypeScript ISO/IEC 18004 QR Code Generator (Byte mode, ECC Level M, Versions 1-12).
 * Generates scannable QR matrices, SVG strings, and PNG downloads without third-party APIs.
 */

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(deg: number): number[] {
  let poly = [1];
  for (let i = 0; i < deg; i += 1) {
    const next = new Array<number>(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEcc(data: number[], eccLen: number): number[] {
  const gen = rsGeneratorPoly(eccLen);
  const res = [...data, ...new Array<number>(eccLen).fill(0)];
  for (let i = 0; i < data.length; i += 1) {
    const coef = res[i];
    if (coef !== 0) {
      for (let j = 0; j < gen.length; j += 1) {
        res[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return res.slice(data.length);
}

interface QrVersionSpec {
  version: number;
  size: number;
  dataCodewords: number;
  eccCodewords: number;
  blocks: number;
  alignPos: number[];
}

// Level M specifications for Versions 1-12 (supports up to 287 bytes in Byte mode)
const QR_SPECS: QrVersionSpec[] = [
  { version: 1, size: 21, dataCodewords: 16, eccCodewords: 10, blocks: 1, alignPos: [] },
  { version: 2, size: 25, dataCodewords: 28, eccCodewords: 16, blocks: 1, alignPos: [6, 18] },
  { version: 3, size: 29, dataCodewords: 44, eccCodewords: 26, blocks: 1, alignPos: [6, 22] },
  { version: 4, size: 33, dataCodewords: 64, eccCodewords: 18, blocks: 2, alignPos: [6, 26] },
  { version: 5, size: 37, dataCodewords: 86, eccCodewords: 24, blocks: 2, alignPos: [6, 30] },
  { version: 6, size: 41, dataCodewords: 108, eccCodewords: 16, blocks: 4, alignPos: [6, 34] },
  { version: 7, size: 45, dataCodewords: 124, eccCodewords: 18, blocks: 4, alignPos: [6, 22, 38] },
  { version: 8, size: 49, dataCodewords: 154, eccCodewords: 22, blocks: 4, alignPos: [6, 24, 42] },
  { version: 9, size: 53, dataCodewords: 182, eccCodewords: 22, blocks: 5, alignPos: [6, 26, 46] },
  { version: 10, size: 57, dataCodewords: 216, eccCodewords: 26, blocks: 5, alignPos: [6, 28, 50] },
  { version: 11, size: 61, dataCodewords: 254, eccCodewords: 30, blocks: 5, alignPos: [6, 30, 54] },
  { version: 12, size: 65, dataCodewords: 290, eccCodewords: 22, blocks: 8, alignPos: [6, 32, 58] },
];

// Precomputed 15-bit BCH format strings for Level M (00) + Masks 0..7
const FORMAT_BITS_M = [
  0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0,
];

function encodeBytePayload(text: string): { spec: QrVersionSpec; bits: number[] } {
  const bytes = Array.from(new TextEncoder().encode(text));
  const spec =
    QR_SPECS.find((s) => bytes.length + (s.version >= 10 ? 3 : 2) <= s.dataCodewords) ??
    QR_SPECS[QR_SPECS.length - 1];

  const countBits = spec.version >= 10 ? 16 : 8;
  const overheadBytes = countBits === 16 ? 3 : 2;
  const maxBytes = Math.min(bytes.length, spec.dataCodewords - overheadBytes);

  const bitBuf: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i -= 1) {
      bitBuf.push((val >>> i) & 1);
    }
  };

  // Mode indicator 0100 (Byte) + char count
  pushBits(0b0100, 4);
  pushBits(maxBytes, countBits);
  for (let i = 0; i < maxBytes; i += 1) {
    pushBits(bytes[i], 8);
  }
  // Terminator
  const totalDataBits = spec.dataCodewords * 8;
  const termLen = Math.min(4, totalDataBits - bitBuf.length);
  pushBits(0, termLen);
  while (bitBuf.length % 8 !== 0) {
    bitBuf.push(0);
  }
  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (bitBuf.length < totalDataBits) {
    pushBits(padBytes[padIdx % 2], 8);
    padIdx += 1;
  }

  const dataWords: number[] = [];
  for (let i = 0; i < bitBuf.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j += 1) {
      b = (b << 1) | bitBuf[i + j];
    }
    dataWords.push(b);
  }

  // Split into RS blocks & interleave
  const blockSize = Math.floor(spec.dataCodewords / spec.blocks);
  const extraBlocks = spec.dataCodewords % spec.blocks;
  const dataBlocks: number[][] = [];
  const eccBlocks: number[][] = [];
  let offset = 0;
  for (let b = 0; b < spec.blocks; b += 1) {
    const len = blockSize + (b >= spec.blocks - extraBlocks ? 1 : 0);
    const slice = dataWords.slice(offset, offset + len);
    offset += len;
    dataBlocks.push(slice);
    eccBlocks.push(rsComputeEcc(slice, spec.eccCodewords));
  }

  const interleaved: number[] = [];
  const maxDataLen = blockSize + (extraBlocks > 0 ? 1 : 0);
  for (let i = 0; i < maxDataLen; i += 1) {
    for (let b = 0; b < spec.blocks; b += 1) {
      if (i < dataBlocks[b].length) interleaved.push(dataBlocks[b][i]);
    }
  }
  for (let i = 0; i < spec.eccCodewords; i += 1) {
    for (let b = 0; b < spec.blocks; b += 1) {
      interleaved.push(eccBlocks[b][i]);
    }
  }

  const finalBits: number[] = [];
  for (const word of interleaved) {
    for (let i = 7; i >= 0; i -= 1) {
      finalBits.push((word >>> i) & 1);
    }
  }
  return { spec, bits: finalBits };
}

function buildMatrix(spec: QrVersionSpec): {
  modules: boolean[][];
  isFunction: boolean[][];
} {
  const n = spec.size;
  const modules = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));
  const isFunction = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));

  const setFn = (r: number, c: number, val: boolean) => {
    if (r >= 0 && r < n && c >= 0 && c < n) {
      modules[r][c] = val;
      isFunction[r][c] = true;
    }
  };

  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= n || c < 0 || c >= n) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const inBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inInner = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFn(r, c, inOuter && (inBorder || inInner));
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, n - 7);
  drawFinder(n - 7, 0);

  // Timing patterns
  for (let i = 8; i < n - 8; i += 1) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  const pos = spec.alignPos;
  for (const r of pos) {
    for (const c of pos) {
      if ((r === 6 && c === 6) || (r === 6 && c === n - 7) || (r === n - 7 && c === 6)) {
        continue;
      }
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const val = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
          setFn(r + dr, c + dc, val);
        }
      }
    }
  }

  // Reserve format info + dark module
  for (let i = 0; i < 9; i += 1) {
    if (i !== 6) {
      setFn(8, i, false);
      setFn(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i += 1) {
    setFn(8, n - 1 - i, false);
    setFn(n - 1 - i, 8, false);
  }
  setFn(n - 8, 8, true);

  // Version information blocks for Version 7+
  if (spec.version >= 7) {
    let rem = spec.version;
    for (let i = 0; i < 12; i += 1) {
      rem = (rem << 1) ^ (((rem >>> 11) & 1) * 0x1f25);
    }
    const versionBits = (spec.version << 12) | rem;
    for (let i = 0; i < 18; i += 1) {
      const bit = ((versionBits >>> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = n - 11 + (i % 3);
      setFn(a, b, bit);
      setFn(b, a, bit);
    }
  }

  return { modules, isFunction };
}

function applyFormatBits(modules: boolean[][], mask: number): void {
  const n = modules.length;
  const bits = FORMAT_BITS_M[mask];
  for (let i = 0; i < 15; i += 1) {
    const bit = ((bits >>> i) & 1) === 1;
    if (i < 6) modules[i][8] = bit;
    else if (i < 8) modules[i + 1][8] = bit;
    else modules[n - 15 + i][8] = bit;

    if (i < 8) modules[8][n - 1 - i] = bit;
    else if (i < 9) modules[8][15 - i] = bit;
    else modules[8][14 - i] = bit;
  }
}

export function generateQrMatrix(text: string): boolean[][] {
  const { spec, bits } = encodeBytePayload(text || 'https://folio360.in');
  const { modules, isFunction } = buildMatrix(spec);
  const n = spec.size;

  // Place data bits in zig-zag columns
  let bitIdx = 0;
  let upward = true;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right -= 1;
    for (let step = 0; step < n; step += 1) {
      const r = upward ? n - 1 - step : step;
      for (let colOffset = 0; colOffset < 2; colOffset += 1) {
        const c = right - colOffset;
        if (!isFunction[r][c]) {
          modules[r][c] = bitIdx < bits.length ? bits[bitIdx] === 1 : false;
          bitIdx += 1;
        }
      }
    }
    upward = !upward;
  }

  // Evaluate mask 0 (i + j) % 2 === 0 vs mask 2 (j % 3 === 0) and pick lower penalty
  const maskFns = [
    (r: number, c: number) => (r + c) % 2 === 0,
    (r: number) => r % 2 === 0,
    (_r: number, c: number) => c % 3 === 0,
    (r: number, c: number) => (r + c) % 3 === 0,
  ];

  let bestMask = 0;
  let bestScore = Number.POSITIVE_INFINITY;
  let bestGrid = modules;

  for (let m = 0; m < maskFns.length; m += 1) {
    const candidate = modules.map((row, r) =>
      row.map((val, c) => (isFunction[r][c] ? val : val !== maskFns[m](r, c))),
    );
    applyFormatBits(candidate, m);

    let score = 0;
    for (let r = 0; r < n; r += 1) {
      let run = 1;
      for (let c = 1; c < n; c += 1) {
        if (candidate[r][c] === candidate[r][c - 1]) {
          run += 1;
          if (run === 5) score += 3;
          else if (run > 5) score += 1;
        } else {
          run = 1;
        }
      }
    }
    if (score < bestScore) {
      bestScore = score;
      bestMask = m;
      bestGrid = candidate;
    }
  }

  void bestMask;
  return bestGrid;
}

export function qrMatrixToSvg(matrix: boolean[][], sizePx = 220): string {
  const n = matrix.length;
  const quiet = 4;
  const total = n + quiet * 2;
  const rects: string[] = [];
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      if (matrix[r][c]) {
        rects.push(`<rect x="${c + quiet}" y="${r + quiet}" width="1" height="1" />`);
      }
    }
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" ` +
    `width="${sizePx}" height="${sizePx}" shape-rendering="crispEdges">` +
    `<rect width="100%" height="100%" fill="#ffffff" />` +
    `<g fill="#111827">${rects.join('')}</g>` +
    `</svg>`
  );
}

export function downloadQrSvg(matrix: boolean[][], filename = 'folio360-qr.svg'): void {
  const svg = qrMatrixToSvg(matrix, 512);
  const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function downloadQrPng(
  matrix: boolean[][],
  filename = 'folio360-qr.png',
  sizePx = 512,
): void {
  const n = matrix.length;
  const quiet = 4;
  const total = n + quiet * 2;
  const scale = Math.max(4, Math.floor(sizePx / total));
  const canvasSize = total * scale;

  const canvas = document.createElement('canvas');
  canvas.width = canvasSize;
  canvas.height = canvasSize;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvasSize, canvasSize);
  ctx.fillStyle = '#111827';

  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      if (matrix[r][c]) {
        ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
      }
    }
  }

  const dataUrl = canvas.toDataURL('image/png');
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = filename;
  a.click();
}
