import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cropPngRegion,
  decodePngToRgba,
  encodeRgbaToPng,
  readImageDimensions,
} from '../src/png-utils.mjs';

test('encodes, inspects, decodes, and crops RGBA PNG accurately', () => {
  const width = 4;
  const height = 4;
  const rgba = new Uint8Array(width * height * 4);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      rgba[i] = x * 50; // R
      rgba[i + 1] = y * 50; // G
      rgba[i + 2] = 200; // B
      rgba[i + 3] = 255; // A
    }
  }

  const png = encodeRgbaToPng(width, height, rgba);
  const dims = readImageDimensions(png);
  assert.equal(dims.format, 'png');
  assert.equal(dims.width, 4);
  assert.equal(dims.height, 4);

  const decoded = decodePngToRgba(png);
  assert.ok(decoded);
  assert.equal(decoded.width, 4);
  assert.equal(decoded.height, 4);

  const croppedBuf = cropPngRegion(decoded, { x: 1, y: 2, width: 2, height: 2 });
  assert.ok(croppedBuf);
  const croppedDims = readImageDimensions(croppedBuf);
  assert.equal(croppedDims.width, 2);
  assert.equal(croppedDims.height, 2);

  const croppedRgba = decodePngToRgba(croppedBuf);
  // Top-left pixel of crop corresponds to (x=1, y=2) => R=50, G=100, B=200, A=255
  assert.deepEqual(Array.from(croppedRgba.data.subarray(0, 4)), [50, 100, 200, 255]);
});
