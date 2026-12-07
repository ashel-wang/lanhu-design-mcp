import zlib from 'node:zlib';

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// Precompute IEEE 802.3 CRC32 lookup table for PNG encoding
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Inspect image dimensions from raw Buffer without external dependencies.
 * Supports PNG, JPEG, WebP, and SVG.
 * @param {Buffer} buf
 */
export function readImageDimensions(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 16) return null;

  // PNG
  if (buf.subarray(0, 8).equals(PNG_SIG) && buf.length >= 24) {
    if (buf.subarray(12, 16).toString('ascii') === 'IHDR') {
      return {
        format: 'png',
        width: buf.readUInt32BE(16),
        height: buf.readUInt32BE(20),
        bitDepth: buf[24],
        colorType: buf[25],
        interlace: buf[28],
      };
    }
  }

  // WebP
  if (
    buf.length >= 30 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    const chunk = buf.subarray(12, 16).toString('ascii');
    if (chunk === 'VP8X' && buf.length >= 30) {
      const w = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
      const h = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
      return { format: 'webp', width: w, height: h };
    }
    if (chunk === 'VP8 ' && buf.length >= 30) {
      const w = buf.readUInt16LE(26) & 0x3fff;
      const h = buf.readUInt16LE(28) & 0x3fff;
      return { format: 'webp', width: w, height: h };
    }
    if (chunk === 'VP8L' && buf.length >= 25) {
      const b1 = buf[21];
      const b2 = buf[22];
      const b3 = buf[23];
      const b4 = buf[24];
      const w = 1 + (((b2 & 0x3f) << 8) | b1);
      const h = 1 + (((b4 & 0xf) << 10) | (b3 << 2) | ((b2 & 0xc0) >> 6));
      return { format: 'webp', width: w, height: h };
    }
  }

  // JPEG
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2;
    while (offset + 4 < buf.length) {
      if (buf[offset] !== 0xff) break;
      const marker = buf[offset + 1];
      offset += 2;
      if (marker === 0xd8 || marker === 0xd9) continue;
      if (offset + 2 > buf.length) break;
      const segLen = buf.readUInt16BE(offset);
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        if (offset + 7 <= buf.length) {
          return {
            format: 'jpeg',
            height: buf.readUInt16BE(offset + 3),
            width: buf.readUInt16BE(offset + 5),
          };
        }
        break;
      }
      if (segLen < 2) break;
      offset += segLen;
    }
  }

  // SVG
  const head = buf.subarray(0, Math.min(buf.length, 512)).toString('utf8').trimStart();
  if (head.startsWith('<svg') || head.startsWith('<?xml')) {
    const vbMatch = head.match(/viewBox=["'][\d.\-+\s]+?([\d.]+)\s+([\d.]+)["']/i);
    const wMatch = head.match(/\bwidth=["']([\d.]+)/i);
    const hMatch = head.match(/\bheight=["']([\d.]+)/i);
    const width = wMatch ? Number(wMatch[1]) : vbMatch ? Number(vbMatch[1]) : null;
    const height = hMatch ? Number(hMatch[1]) : vbMatch ? Number(vbMatch[2]) : null;
    return { format: 'svg', width, height };
  }

  return null;
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Decode a non-interlaced 8-bit PNG buffer into raw RGBA Uint8Array.
 * Supports colorTypes: 0 (Gray), 2 (RGB), 3 (Indexed), 4 (GrayAlpha), 6 (RGBA).
 * Returns null if format is unsupported.
 * @param {Buffer} buf
 */
export function decodePngToRgba(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    return null;
  }

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette = null;
  let trns = null;
  const idatChunks = [];

  let offset = 8;
  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) break;

    const data = buf.subarray(dataStart, dataEnd);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'PLTE') {
      palette = data;
    } else if (type === 'tRNS') {
      trns = data;
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }

    offset = dataEnd + 4;
  }

  if (bitDepth !== 8 || interlace !== 0 || width <= 0 || height <= 0) {
    return null;
  }

  const channelsByType = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
  const bpp = channelsByType[colorType];
  if (!bpp) return null;

  const compressed = Buffer.concat(idatChunks);
  const raw = zlib.inflateSync(compressed);
  const stride = width * bpp;
  if (raw.length < height * (stride + 1)) {
    return null;
  }

  const reconstructed = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    const filter = raw[rowStart];
    const outRow = y * stride;
    const prevRow = (y - 1) * stride;

    for (let x = 0; x < stride; x++) {
      const val = raw[rowStart + 1 + x];
      const a = x >= bpp ? reconstructed[outRow + x - bpp] : 0;
      const b = y > 0 ? reconstructed[prevRow + x] : 0;
      const c = x >= bpp && y > 0 ? reconstructed[prevRow + x - bpp] : 0;

      let recon;
      if (filter === 0) recon = val;
      else if (filter === 1) recon = val + a;
      else if (filter === 2) recon = val + b;
      else if (filter === 3) recon = val + ((a + b) >>> 1);
      else if (filter === 4) recon = val + paethPredictor(a, b, c);
      else return null;

      reconstructed[outRow + x] = recon & 0xff;
    }
  }

  const rgba = new Uint8Array(width * height * 4);
  const totalPixels = width * height;

  if (colorType === 6) {
    rgba.set(reconstructed);
  } else if (colorType === 2) {
    for (let i = 0; i < totalPixels; i++) {
      const s = i * 3;
      const d = i * 4;
      rgba[d] = reconstructed[s];
      rgba[d + 1] = reconstructed[s + 1];
      rgba[d + 2] = reconstructed[s + 2];
      rgba[d + 3] = 255;
    }
  } else if (colorType === 0) {
    for (let i = 0; i < totalPixels; i++) {
      const g = reconstructed[i];
      const d = i * 4;
      rgba[d] = g;
      rgba[d + 1] = g;
      rgba[d + 2] = g;
      rgba[d + 3] = 255;
    }
  } else if (colorType === 4) {
    for (let i = 0; i < totalPixels; i++) {
      const g = reconstructed[i * 2];
      const a = reconstructed[i * 2 + 1];
      const d = i * 4;
      rgba[d] = g;
      rgba[d + 1] = g;
      rgba[d + 2] = g;
      rgba[d + 3] = a;
    }
  } else if (colorType === 3) {
    if (!palette) return null;
    for (let i = 0; i < totalPixels; i++) {
      const idx = reconstructed[i];
      const p = idx * 3;
      const d = i * 4;
      rgba[d] = palette[p] ?? 0;
      rgba[d + 1] = palette[p + 1] ?? 0;
      rgba[d + 2] = palette[p + 2] ?? 0;
      rgba[d + 3] = trns && idx < trns.length ? trns[idx] : 255;
    }
  }

  return { width, height, data: rgba };
}

function makePngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.allocUnsafe(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, crcInput, crcBuf]);
}

/**
 * Encode RGBA Uint8Array into a valid 8-bit RGBA PNG buffer.
 * @param {number} width
 * @param {number} height
 * @param {Uint8Array} rgbaData
 */
export function encodeRgbaToPng(width, height, rgbaData) {
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.allocUnsafe(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const outOff = y * (stride + 1);
    raw[outOff] = 0; // filter None
    const srcStart = y * stride;
    raw.set(rgbaData.subarray(srcStart, srcStart + stride), outOff + 1);
  }

  const compressed = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    PNG_SIG,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Crop a rectangular region from decoded RGBA PNG data and return an encoded PNG Buffer.
 * Clamps coordinates safely within [0, width] x [0, height].
 * @param {{ width: number, height: number, data: Uint8Array }} decodedPng
 * @param {{ x: number, y: number, width: number, height: number }} rect
 * @returns {Buffer | null}
 */
export function cropPngRegion(decodedPng, rect) {
  if (!decodedPng || !rect) return null;
  const x0 = Math.max(0, Math.round(rect.x));
  const y0 = Math.max(0, Math.round(rect.y));
  const x1 = Math.min(decodedPng.width, Math.round(rect.x + rect.width));
  const y1 = Math.min(decodedPng.height, Math.round(rect.y + rect.height));

  const w = x1 - x0;
  const h = y1 - y0;
  if (w <= 0 || h <= 0) return null;

  const out = new Uint8Array(w * h * 4);
  const srcStride = decodedPng.width * 4;
  const dstStride = w * 4;

  for (let row = 0; row < h; row++) {
    const srcStart = (y0 + row) * srcStride + x0 * 4;
    out.set(decodedPng.data.subarray(srcStart, srcStart + dstStride), row * dstStride);
  }

  return encodeRgbaToPng(w, h, out);
}
