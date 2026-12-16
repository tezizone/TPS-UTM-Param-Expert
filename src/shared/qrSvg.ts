/**
 * Zero-dependency ISO/IEC 18004 QR Code (Byte mode, ECC Level L, Versions 1–10) SVG generator.
 * Produces real, camera-scannable QR codes for generated campaign URLs up to 271 UTF-8 bytes.
 */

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

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], GF_EXP[i]);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGeneratorPoly(ecLen);
  const out = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ out[0];
    out.copyWithin(0, 1);
    out[ecLen - 1] = 0;
    for (let j = 0; j < ecLen; j++) {
      out[j] ^= gfMul(gen[j + 1], factor);
    }
  }
  return out;
}

// Level L parameters for QR versions 1..10: [dataCodewords, ecPerBlock, blocks1, block1Data, blocks2, block2Data, alignmentCoords]
const VERSION_SPEC_L: Record<
  number,
  {
    totalData: number;
    ecPerBlock: number;
    groups: Array<[number, number]>;
    align: number[];
  }
> = {
  1: { totalData: 19, ecPerBlock: 7, groups: [[1, 19]], align: [] },
  2: { totalData: 34, ecPerBlock: 10, groups: [[1, 34]], align: [6, 18] },
  3: { totalData: 55, ecPerBlock: 15, groups: [[1, 55]], align: [6, 22] },
  4: { totalData: 80, ecPerBlock: 20, groups: [[1, 80]], align: [6, 26] },
  5: { totalData: 108, ecPerBlock: 26, groups: [[1, 108]], align: [6, 30] },
  6: { totalData: 136, ecPerBlock: 18, groups: [[2, 68]], align: [6, 34] },
  7: { totalData: 156, ecPerBlock: 20, groups: [[2, 78]], align: [6, 22, 38] },
  8: { totalData: 194, ecPerBlock: 24, groups: [[2, 97]], align: [6, 24, 42] },
  9: { totalData: 232, ecPerBlock: 30, groups: [[2, 116]], align: [6, 26, 46] },
  10: { totalData: 274, ecPerBlock: 18, groups: [[2, 68], [2, 69]], align: [6, 28, 50] },
};

// Format information strings for ECC Level L (01) and Mask 0..7
const FORMAT_BITS_L = [
  0x77c4, 0x72f3, 0x7daa, 0x789d, 0x662f, 0x6318, 0x6c41, 0x6976,
];

// Version information strings for versions 7..10
const VERSION_BITS: Record<number, number> = {
  7: 0x07c94,
  8: 0x085bc,
  9: 0x09a99,
  10: 0x0a4d3,
};

function selectVersion(byteLen: number): number {
  for (let v = 1; v <= 10; v++) {
    const countBits = v <= 9 ? 8 : 16;
    const overheadBits = 4 + countBits;
    const capacityBytes = Math.floor((VERSION_SPEC_L[v].totalData * 8 - overheadBits) / 8);
    if (byteLen <= capacityBytes) return v;
  }
  return 10;
}

function encodeDataCodewords(bytes: Uint8Array, version: number): Uint8Array {
  const spec = VERSION_SPEC_L[version];
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };

  // Mode indicator: Byte (0100)
  pushBits(0b0100, 4);
  const countBits = version <= 9 ? 8 : 16;
  const maxBytes = Math.floor((spec.totalData * 8 - 4 - countBits) / 8);
  const truncated = bytes.slice(0, maxBytes);
  pushBits(truncated.length, countBits);
  for (const b of truncated) pushBits(b, 8);

  const totalBits = spec.totalData * 8;
  const terminator = Math.min(4, totalBits - bits.length);
  pushBits(0, terminator);
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords = new Uint8Array(spec.totalData);
  let idx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let j = 0; j < 8; j++) val = (val << 1) | bits[i + j];
    codewords[idx++] = val;
  }
  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (idx < spec.totalData) {
    codewords[idx++] = padBytes[padIdx % 2];
    padIdx++;
  }
  return codewords;
}

function interleaveBlocks(data: Uint8Array, version: number): Uint8Array {
  const spec = VERSION_SPEC_L[version];
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;

  for (const [count, size] of spec.groups) {
    for (let i = 0; i < count; i++) {
      const slice = data.slice(offset, offset + size);
      offset += size;
      dataBlocks.push(slice);
      ecBlocks.push(rsRemainder(slice, spec.ecPerBlock));
    }
  }

  const out: number[] = [];
  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) out.push(blk[i]);
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const blk of ecBlocks) {
      out.push(blk[i]);
    }
  }
  return new Uint8Array(out);
}

export function generateQrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  const version = selectVersion(bytes.length);
  const size = version * 4 + 17;
  const spec = VERSION_SPEC_L[version];

  const modules: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));
  const isFunction: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));

  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    modules[r][c] = dark;
    isFunction[r][c] = true;
  };

  // Finder patterns + separators
  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const isBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const isInner = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFunc(r, c, inOuter && (isBorder || isInner));
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  for (const r of spec.align) {
    for (const c of spec.align) {
      if (isFunction[r][c]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFunc(r + dr, c + dc, dist === 2 || dist === 0);
        }
      }
    }
  }

  // Reserve format info + dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFunc(8, i, false);
      setFunc(i, 8, false);
    }
  }
  for (let i = size - 8; i < size; i++) {
    setFunc(8, i, false);
    setFunc(i, 8, false);
  }
  setFunc(size - 8, 8, true);

  // Version info for v >= 7
  if (version >= 7 && VERSION_BITS[version] !== undefined) {
    const vBits = VERSION_BITS[version];
    for (let i = 0; i < 18; i++) {
      const bit = ((vBits >>> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFunc(a, b, bit);
      setFunc(b, a, bit);
    }
  }

  // Place interleaved codewords using Mask 0: (r + c) % 2 === 0
  const data = interleaveBlocks(encodeDataCodewords(bytes, version), version);
  const maskIndex = 0;
  let bitIdx = 0;
  let upward = true;

  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col = 5;
    for (let step = 0; step < size; step++) {
      const row = upward ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        if (isFunction[row][c]) continue;
        const bytePos = bitIdx >>> 3;
        const bit = bytePos < data.length ? ((data[bytePos] >>> (7 - (bitIdx & 7))) & 1) === 1 : false;
        bitIdx++;
        const invert = (row + c) % 2 === 0;
        modules[row][c] = invert ? !bit : bit;
      }
    }
    upward = !upward;
  }

  // Write Format Info for Level L + Mask 0
  const fmt = FORMAT_BITS_L[maskIndex];
  for (let i = 0; i <= 5; i++) setFunc(8, i, ((fmt >>> (14 - i)) & 1) === 1);
  setFunc(8, 7, ((fmt >>> 8) & 1) === 1);
  setFunc(8, 8, ((fmt >>> 7) & 1) === 1);
  setFunc(7, 8, ((fmt >>> 6) & 1) === 1);
  for (let i = 9; i < 15; i++) setFunc(14 - i, 8, ((fmt >>> (14 - i)) & 1) === 1);

  for (let i = 0; i < 8; i++) setFunc(8, size - 1 - i, ((fmt >>> i) & 1) === 1);
  for (let i = 8; i < 15; i++) setFunc(size - 15 + i, 8, ((fmt >>> i) & 1) === 1);

  return modules;
}

export function generateQrSvg(text: string, pixelSize = 200): string {
  const matrix = generateQrMatrix(text);
  const quietZone = 4;
  const dim = matrix.length + quietZone * 2;
  const rects: string[] = [];

  for (let r = 0; r < matrix.length; r++) {
    for (let c = 0; c < matrix.length; c++) {
      if (matrix[r][c]) {
        rects.push(`M${c + quietZone},${r + quietZone}h1v1h-1z`);
      }
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" width="${pixelSize}" height="${pixelSize}" role="img" aria-label="QR code for campaign URL"><rect width="100%" height="100%" fill="#ffffff"/><path d="${rects.join('')}" fill="#0f172a"/></svg>`;
}
