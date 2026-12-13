import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

// Print embeds its typefaces. The isolated page is offline and blocks every request,
// so each face travels as a data URI. Static weights keep Chromium on Type0 fonts with
// ToUnicode maps, which pdfText reads. Variable fonts would be emitted as Type3.
const require = createRequire(import.meta.url);
const FACES = [
  { family: 'Geist', pkg: '@fontsource/geist', weights: [400, 500, 600] },
  { family: 'Geist Mono', pkg: '@fontsource/geist-mono', weights: [400, 500] },
] as const;

let cached: string | undefined;

/** `@font-face` rules for the print stylesheet, one per weight and Unicode subset. */
export function fontFaces(): string {
  if (cached !== undefined) return cached;
  let css = '';
  for (const { family, pkg, weights } of FACES) {
    const root = dirname(require.resolve(pkg + '/package.json'));
    for (const weight of weights) {
      const sheet = readFileSync(join(root, weight + '.css'), 'utf8');
      for (const [block] of sheet.matchAll(/@font-face\s*\{[^}]*\}/g)) {
        const file = /url\(\.\/files\/([\w-]+\.woff2)\)/.exec(block)?.[1];
        const range = /unicode-range:\s*([^;}]+)/.exec(block)?.[1];
        if (!file || !range || !/^[\sU+0-9A-Fa-f,?-]+$/.test(range)) continue;
        const data = readFileSync(join(root, 'files', file)).toString('base64');
        css += `@font-face{font-family:"${family}";font-style:normal;font-weight:${weight};src:url(data:font/woff2;base64,${data}) format("woff2");unicode-range:${range.trim()}}\n`;
      }
    }
  }
  return (cached = css);
}
