import { inflateSync } from 'node:zlib';
import { DocKunError } from '@doc-kun/contracts';

// Chromium emits Type0 fonts with ToUnicode maps and hex Tj/TJ operands.
// This is an additional inspection of our own PDFs. The complete print input is
// also scanned before layout since line wrapping and font changes split text.
export function pdfText(bytes: Buffer): string {
  const raw = bytes.toString('latin1');
  if (!raw.startsWith('%PDF-')) throw new DocKunError('verification_failed', 'Invalid PDF.');
  const objects = new Map<number, string>();
  for (const item of raw.matchAll(/(\d+) 0 obj\s*([\s\S]*?)endobj/g)) {
    const body = item[2]!;
    if (body.includes('/Subtype /Image')) continue;
    const stream = /stream\r?\n([\s\S]*?)\r?\n?endstream/.exec(body);
    let value = body;
    if (stream) {
      // Chromium supplies a direct byte length. A final compressed CR or LF is payload.
      const length = body.slice(0, stream.index).match(/\/Length\s+(\d+)\b(?!\s+\d+\s+R)/)?.[1];
      const start = stream.index + stream[0].indexOf('\n') + 1;
      const payload = length ? body.slice(start, start + Number(length)) : stream[1]!;
      if (length && !/^\r?\n?endstream/.test(body.slice(start + Number(length)))) {
        throw new DocKunError('verification_failed', 'Invalid PDF stream length.');
      }
      const data = Buffer.from(payload, 'latin1');
      value = body.includes('/FlateDecode')
        ? inflateSync(data, { maxOutputLength: 32 * 1024 * 1024 }).toString('latin1')
        : payload;
    }
    objects.set(Number(item[1]), value);
  }
  const fonts = new Map<string, Map<number, string>>();
  for (const body of objects.values()) {
    for (const ref of body.matchAll(/\/(F\d+)\s+(\d+) 0 R/g)) {
      const font = objects.get(Number(ref[2]));
      const map = objects.get(Number(font?.match(/\/ToUnicode\s+(\d+) 0 R/)?.[1]));
      if (!map || fonts.has(ref[1]!)) continue;
      const codes = new Map<number, string>();
      for (const pair of map.matchAll(/^<([\da-f]+)>\s+<([\da-f]+)>(?:\s+<([\da-f]+)>)?$/gim)) {
        const start = parseInt(pair[1]!, 16),
          end = pair[3] ? parseInt(pair[2]!, 16) : start;
        if (start > 65535 || end > 65535) continue;
        for (let n = start; n <= end; n++) {
          const hex = pair[3] ? (parseInt(pair[3], 16) + n - start).toString(16).padStart(4, '0') : pair[2]!;
          codes.set(n, Buffer.from(hex, 'hex').swap16().toString('utf16le'));
        }
      }
      fonts.set(ref[1]!, codes);
    }
  }
  let text = '';
  for (const body of objects.values()) {
    if (!body.includes('BT')) continue;
    let codes: Map<number, string> | undefined;
    for (const item of body.matchAll(/\/(F\d+)\s+[\d.]+\s+Tf|<([\da-f]+)>/gi)) {
      if (item[1]) codes = fonts.get(item[1]);
      else if (codes) for (const c of item[2]!.match(/.{4}/g) ?? []) text += codes.get(parseInt(c, 16)) ?? '';
    }
    text += '\n';
  }
  if (!text.trim()) throw new DocKunError('verification_failed', 'PDF text unavailable for inspection.');
  return text + '\n' + raw.replace(/stream\r?\n[\s\S]*?endstream/g, '');
}
