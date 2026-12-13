import { inflateSync } from 'node:zlib';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export interface PngInfo {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
  interlace: number;
}

export interface DecodedPng {
  width: number;
  height: number;
  rgba: Uint8Array;
}

export function readPngInfo(buffer: Buffer): PngInfo {
  if (buffer.length < 33 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Invalid PNG signature');
  }
  const ihdrLen = buffer.readUInt32BE(8);
  const ihdrType = buffer.subarray(12, 16).toString('ascii');
  if (ihdrType !== 'IHDR' || ihdrLen < 13) {
    throw new Error('Missing valid IHDR chunk');
  }
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
    bitDepth: buffer.readUInt8(24),
    colorType: buffer.readUInt8(25),
    interlace: buffer.readUInt8(28),
  };
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** Decodes an 8-bit non-interlaced RGB or RGBA PNG buffer to raw RGBA bytes. */
export function decodePngRgba(buffer: Buffer): DecodedPng {
  const info = readPngInfo(buffer);
  if (info.bitDepth !== 8 || info.interlace !== 0 || (info.colorType !== 2 && info.colorType !== 6)) {
    throw new Error(`Unsupported PNG format: bitDepth=${info.bitDepth}, colorType=${info.colorType}, interlace=${info.interlace}`);
  }

  const idatChunks: Buffer[] = [];
  let offset = 8;
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buffer.length) {
      throw new Error('Truncated PNG chunk');
    }
    if (type === 'IDAT') {
      idatChunks.push(buffer.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }

  const compressed = Buffer.concat(idatChunks);
  const raw = inflateSync(compressed);
  const bpp = info.colorType === 6 ? 4 : 3;
  const stride = info.width * bpp;
  const expectedLength = info.height * (1 + stride);
  if (raw.length !== expectedLength) {
    throw new Error(`Unexpected inflated PNG byte length: ${raw.length} !== ${expectedLength}`);
  }

  const reconstructed = new Uint8Array(info.height * stride);
  for (let y = 0; y < info.height; y++) {
    const srcRowStart = y * (1 + stride);
    const filter = raw[srcRowStart]!;
    const dstRowStart = y * stride;

    for (let x = 0; x < stride; x++) {
      const val = raw[srcRowStart + 1 + x]!;
      const left = x >= bpp ? reconstructed[dstRowStart + x - bpp]! : 0;
      const up = y > 0 ? reconstructed[dstRowStart - stride + x]! : 0;
      const upLeft = y > 0 && x >= bpp ? reconstructed[dstRowStart - stride + x - bpp]! : 0;

      let out: number;
      switch (filter) {
        case 0:
          out = val;
          break;
        case 1:
          out = (val + left) & 0xff;
          break;
        case 2:
          out = (val + up) & 0xff;
          break;
        case 3:
          out = (val + ((left + up) >> 1)) & 0xff;
          break;
        case 4:
          out = (val + paethPredictor(left, up, upLeft)) & 0xff;
          break;
        default:
          throw new Error(`Unsupported PNG filter type: ${filter}`);
      }
      reconstructed[dstRowStart + x] = out;
    }
  }

  const rgba = new Uint8Array(info.width * info.height * 4);
  if (bpp === 4) {
    rgba.set(reconstructed);
  } else {
    const pixelCount = info.width * info.height;
    for (let i = 0; i < pixelCount; i++) {
      rgba[i * 4] = reconstructed[i * 3]!;
      rgba[i * 4 + 1] = reconstructed[i * 3 + 1]!;
      rgba[i * 4 + 2] = reconstructed[i * 3 + 2]!;
      rgba[i * 4 + 3] = 255;
    }
  }

  return { width: info.width, height: info.height, rgba };
}
