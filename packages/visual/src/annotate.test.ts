import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { BoxGeometry } from '@doc-kun/contracts';
import { annotate, buildAnnotationSvg, decodePngRgba, readPngInfo } from './index.js';

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function createSolidPng(width: number, height: number, r: number, g: number, b: number): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.writeUInt8(8, 8); // bit depth
  ihdr.writeUInt8(6, 9); // RGBA
  ihdr.writeUInt8(0, 10);
  ihdr.writeUInt8(0, 11);
  ihdr.writeUInt8(0, 12);

  const stride = width * 4;
  const raw = Buffer.alloc(height * (1 + stride));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + stride);
    raw[rowStart] = 0; // filter None
    for (let x = 0; x < width; x++) {
      const p = rowStart + 1 + x * 4;
      raw[p] = r;
      raw[p + 1] = g;
      raw[p + 2] = b;
      raw[p + 3] = 255;
    }
  }

  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

describe('annotate & buildAnnotationSvg', () => {
  it('builds escaped SVG with no external resources and scaled box geometry', () => {
    const boxes: BoxGeometry[] = [
      { elementId: 'save', x: 100, y: 120, width: 80, height: 32, number: 1 },
    ];
    const { svg, markers } = buildAnnotationSvg(boxes, {
      style: 'combined',
      imageWidth: 640,
      imageHeight: 400,
      viewportWidth: 320,
    });

    const svgWithoutXmlns = svg.replace('xmlns="http://www.w3.org/2000/svg"', '');
    expect(svgWithoutXmlns).not.toMatch(/http:|https:|<script|<image|href=|url\(/i);
    expect(markers).toHaveLength(1);
    const padded = markers[0]!.paddedBox;
    // Scale = 2, padding = 12 => expected x = 200 - 12 = 188, y = 240 - 12 = 228
    expect(Math.abs(padded.x - (100 * 2 - 12))).toBeLessThanOrEqual(2);
    expect(Math.abs(padded.y - (120 * 2 - 12))).toBeLessThanOrEqual(2);
    expect(Math.abs(padded.width - (80 * 2 + 24))).toBeLessThanOrEqual(2);
    expect(Math.abs(padded.height - (32 * 2 + 24))).toBeLessThanOrEqual(2);
  });

  it('rejects invalid accent color', () => {
    expect(() =>
      buildAnnotationSvg(
        [{ elementId: 'a', x: 10, y: 10, width: 20, height: 20, number: 1 }],
        { style: 'box', accent: 'red" onload="alert(1)', imageWidth: 200, imageHeight: 200, viewportWidth: 200 },
      ),
    ).toThrow();
  });

  it('composites SVG onto raw PNG preserving dimensions, raw buffer, and outside pixels', async () => {
    const width = 320;
    const height = 220;
    const rawPng = createSolidPng(width, height, 240, 244, 248);
    const rawSnapshot = Buffer.from(rawPng);

    const boxes: BoxGeometry[] = [
      { elementId: 'target-btn', x: 110, y: 80, width: 90, height: 36, number: 1 },
    ];

    const annotated = await annotate(rawPng, boxes, {
      style: 'combined',
      imageWidth: width,
      imageHeight: height,
      viewportWidth: width,
    });

    // Raw buffer was never mutated
    expect(rawPng.equals(rawSnapshot)).toBe(true);

    const info = readPngInfo(annotated);
    expect(info.width).toBe(width);
    expect(info.height).toBe(height);

    const rawDecoded = decodePngRgba(rawPng);
    const annDecoded = decodePngRgba(annotated);

    // Check pixels at the top-left corner and bottom-right corner (well outside overlay) are unchanged
    for (const [px, py] of [
      [5, 5],
      [15, 15],
      [310, 210],
      [10, 200],
    ] as const) {
      const idx = (py * width + px) * 4;
      expect(annDecoded.rgba[idx]).toBe(rawDecoded.rgba[idx]);
      expect(annDecoded.rgba[idx + 1]).toBe(rawDecoded.rgba[idx + 1]);
      expect(annDecoded.rgba[idx + 2]).toBe(rawDecoded.rgba[idx + 2]);
      expect(annDecoded.rgba[idx + 3]).toBe(rawDecoded.rgba[idx + 3]);
    }

    // Check overlay pixels were actually drawn near the padded box border (x = 110 - 6 = 104, y = 80 - 6 = 74)
    let changedNearBox = false;
    for (let x = 101; x <= 107; x++) {
      const idx = (74 * width + x) * 4;
      if (
        annDecoded.rgba[idx] !== rawDecoded.rgba[idx] ||
        annDecoded.rgba[idx + 1] !== rawDecoded.rgba[idx + 1] ||
        annDecoded.rgba[idx + 2] !== rawDecoded.rgba[idx + 2]
      ) {
        changedNearBox = true;
        break;
      }
    }
    expect(changedNearBox).toBe(true);
  });
});
