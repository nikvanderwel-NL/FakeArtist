/**
 * Compacte ISO/IEC 18004 QR-code SVG-generator (Byte mode, ECC Level L, versies 1 t/m 5).
 * Volledig zelfstandig zonder externe dependencies of netwerkverzoeken.
 */

// Versies 1..5, ECC Level L (telkens 1 enkel Reed-Solomon blok)
const VERSION_TABLE_L = [
  null,
  { totalCodewords: 26, ecCodewords: 7, align: [] },
  { totalCodewords: 44, ecCodewords: 10, align: [6, 18] },
  { totalCodewords: 70, ecCodewords: 15, align: [6, 22] },
  { totalCodewords: 100, ecCodewords: 20, align: [6, 26] },
  { totalCodewords: 134, ecCodewords: 26, align: [6, 30] }
];

function gfMul(x, y) {
  let r = 0;
  for (let i = 7; i >= 0; i--) {
    r = (r << 1) ^ ((r >> 7) * 0x11d);
    r ^= ((y >> i) & 1) * x;
  }
  return r;
}

function reedSolomonGenerator(degree) {
  let poly = [1];
  let root = 1;
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
    root = gfMul(root, 0x02);
  }
  return poly.slice(1); // Zonder leidende 1
}

function reedSolomonRemainder(data, degree) {
  const gen = reedSolomonGenerator(degree);
  const rem = new Array(degree).fill(0);
  for (const byte of data) {
    const factor = byte ^ rem.shift();
    rem.push(0);
    for (let j = 0; j < degree; j++) {
      rem[j] ^= gfMul(gen[j], factor);
    }
  }
  return rem;
}

function encodeDataCodewords(text) {
  const bytes = Array.from(Buffer.from(String(text), 'utf8'));
  let version = 1;
  while (version <= 5) {
    const spec = VERSION_TABLE_L[version];
    const dataCapacity = spec.totalCodewords - spec.ecCodewords;
    // 4 bits modus (0100) + 8 bits lengte + 8*N bits data <= dataCapacity * 8
    if (bytes.length + 2 <= dataCapacity) {
      break;
    }
    version++;
  }
  if (version > 5) {
    throw new Error('Tekst te lang voor QR-code (max 106 bytes).');
  }

  const spec = VERSION_TABLE_L[version];
  const dataCapacity = spec.totalCodewords - spec.ecCodewords;
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) {
      bits.push((val >>> i) & 1);
    }
  };

  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, 8);
  for (const b of bytes) {
    pushBits(b, 8);
  }

  // Terminator (max 4 nul-bits)
  const capacityBits = dataCapacity * 8;
  const terminatorLen = Math.min(4, capacityBits - bits.length);
  pushBits(0, terminatorLen);

  while (bits.length % 8 !== 0) {
    bits.push(0);
  }

  const dataBytes = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) {
      byte = (byte << 1) | bits[i + j];
    }
    dataBytes.push(byte);
  }

  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (dataBytes.length < dataCapacity) {
    dataBytes.push(padBytes[padIdx % 2]);
    padIdx++;
  }

  const ecBytes = reedSolomonRemainder(dataBytes, spec.ecCodewords);
  return { version, codewords: dataBytes.concat(ecBytes) };
}

function drawFormatBits(modules, isFunction, size, mask) {
  // ECC Level L = 01 (1)
  const data = (0b01 << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) {
    rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  }
  const formatBits = ((data << 10) | rem) ^ 0x5412;

  const setModule = (r, c, dark) => {
    modules[r][c] = Boolean(dark);
    isFunction[r][c] = true;
  };

  for (let i = 0; i <= 5; i++) setModule(i, 8, (formatBits >>> i) & 1);
  setModule(7, 8, (formatBits >>> 6) & 1);
  setModule(8, 8, (formatBits >>> 7) & 1);
  setModule(8, 7, (formatBits >>> 8) & 1);
  for (let i = 9; i < 15; i++) setModule(8, 14 - i, (formatBits >>> i) & 1);

  for (let i = 0; i < 8; i++) setModule(8, size - 1 - i, (formatBits >>> i) & 1);
  for (let i = 8; i < 15; i++) setModule(size - 15 + i, 8, (formatBits >>> i) & 1);
  setModule(size - 8, 8, true); // Vast donker moduul
}

function buildMatrix(version, codewords, mask = 0) {
  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => new Array(size).fill(false));
  const isFunction = Array.from({ length: size }, () => new Array(size).fill(false));

  const setFn = (r, c, dark) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    modules[r][c] = Boolean(dark);
    isFunction[r][c] = true;
  };

  // Finder patterns + witte rand
  const drawFinder = (topR, leftC) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
        const dark = dist !== 2 && dist !== 4;
        setFn(topR + dr, leftC + dc, dark);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  const align = VERSION_TABLE_L[version].align;
  for (const r of align) {
    for (const c of align) {
      if ((r === 6 && c === 6) || (r === 6 && c === size - 7) || (r === size - 7 && c === 6)) {
        continue;
      }
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          setFn(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
        }
      }
    }
  }

  // Reserveer format-bits vooraf zodat zigzag ze overslaat
  drawFormatBits(modules, isFunction, size, mask);

  // Zigzag plaatsing van bits
  let bitIndex = 0;
  const totalBits = codewords.length * 8;
  let upward = true;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      const row = upward ? size - 1 - vert : vert;
      for (let j = 0; j < 2; j++) {
        const col = right - j;
        if (!isFunction[row][col]) {
          let dark = false;
          if (bitIndex < totalBits) {
            const byte = codewords[bitIndex >>> 3];
            dark = Boolean((byte >>> (7 - (bitIndex & 7))) & 1);
            bitIndex++;
          }
          // Masker toepassen
          const invert =
            mask === 0
              ? (row + col) % 2 === 0
              : mask === 1
              ? row % 2 === 0
              : (row + col) % 3 === 0;
          modules[row][col] = invert ? !dark : dark;
        }
      }
    }
    upward = !upward;
  }

  drawFormatBits(modules, isFunction, size, mask);
  return modules;
}

function generateQrSvg(text, { margin = 3, pixelSize = 220 } = {}) {
  const { version, codewords } = encodeDataCodewords(text);
  const matrix = buildMatrix(version, codewords, 0);
  const size = matrix.length;
  const total = size + margin * 2;

  const rects = [];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (matrix[r][c]) {
        rects.push(`M${c + margin},${r + margin}h1v1h-1z`);
      }
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${pixelSize}" height="${pixelSize}" shape-rendering="crispEdges" role="img" aria-label="QR-code voor kamerlink"><rect width="100%" height="100%" fill="#ffffff"/><path d="${rects.join('')}" fill="#111111"/></svg>`;
}

module.exports = { generateQrSvg, buildMatrix, encodeDataCodewords };
