import { crc32, inflateSync } from 'node:zlib';
import { DocKunError } from '@doc-kun/contracts';

function invalid(): never {
  throw new DocKunError('verification_failed', 'Invalid PNG image or metadata.');
}

// Inspect ancillary text, not compressed pixels. Random IDAT bytes can look like drive paths.
export function pngText(bytes: Buffer): string[] {
  if (!bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) invalid();
  const text: string[] = [];
  let pixels = false;
  let budget = 8 * 1024 * 1024;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const end = offset + 8 + bytes.readUInt32BE(offset);
    if (end + 4 > bytes.length || crc32(bytes.subarray(offset + 4, end)) !== bytes.readUInt32BE(end)) invalid();
    const kind = bytes.toString('ascii', offset + 4, offset + 8);
    const data = bytes.subarray(offset + 8, end);
    if (offset === 8 && (kind !== 'IHDR' || data.length !== 13 || !data.readUInt32BE(0) || !data.readUInt32BE(4)))
      invalid();
    if (kind === 'IDAT') pixels = true;
    if (kind === 'IEND') {
      if (!pixels || data.length || end + 4 !== bytes.length) invalid();
      return text;
    }
    if (kind === 'iTXt' || kind === 'zTXt' || kind === 'tEXt' || kind === 'eXIf') {
      text.push(data.toString());
      if (kind === 'zTXt' || kind === 'iTXt') {
        const keyword = data.indexOf(0);
        if (keyword < 1) invalid();
        if (kind === 'zTXt' || data[keyword + 1] === 1) {
          let start = keyword + 2;
          if (kind === 'iTXt') {
            const language = data.indexOf(0, keyword + 3);
            const translated = data.indexOf(0, language + 1);
            if (language < 0 || translated < 0) invalid();
            start = translated + 1;
          }
          try {
            const decoded = inflateSync(data.subarray(start), { maxOutputLength: budget });
            budget -= decoded.length;
            text.push(decoded.toString(kind === 'zTXt' ? 'latin1' : 'utf8'));
          } catch {
            invalid();
          }
        }
      }
    }
    offset = end + 4;
  }
  invalid();
}
