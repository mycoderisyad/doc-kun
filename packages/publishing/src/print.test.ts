import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { testData } from '../test/TEST-DATA.js';
import { fontFaces } from './fonts.js';
import { renderPdf } from './index.js';
import { prepare } from './model.js';
import { destinationPages } from './pdf-pages.js';
import { pdfText } from './pdf-text.js';
import { cssString, printHtml } from './print.js';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'doc-kun-print-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it('resolves named destinations through a nested page tree and ignores stream bytes', () => {
  const pdf = Buffer.from(
    [
      '%PDF-1.4',
      '1 0 obj << /Type /Catalog /Pages 2 0 R /Dests 9 0 R >> endobj',
      '2 0 obj << /Type /Pages /Kids [3 0 R 6 0 R] /Count 3 >> endobj',
      '3 0 obj << /Type /Pages /Kids [4 0 R 5 0 R] /Count 2 >> endobj',
      '4 0 obj << /Type /Page /Parent 3 0 R >> endobj',
      '5 0 obj << /Type /Page /Parent 3 0 R >> endobj',
      '6 0 obj << /Type /Page /Parent 2 0 R >> endobj',
      '7 0 obj << /Length 40 >> stream\n/section-9 [4 0 R /XYZ 0 0 0] endobj\nendstream endobj',
      '9 0 obj << /section-1 [5 0 R /XYZ 0 829 0] /section-2 [6 0 R /XYZ 0 829 0] /a#20b [4 0 R /Fit] /gone [8 0 R /Fit] >> endobj',
      'trailer << /Root 1 0 R >>',
    ].join('\n'),
    'latin1',
  );
  expect([...destinationPages(pdf)]).toEqual([
    ['section-1', 2],
    ['section-2', 3],
    ['a b', 1],
  ]);
  expect(destinationPages(Buffer.from('%PDF-1.4\ntrailer << >>')).size).toBe(0);
});

it('writes margin-box text as an inert CSS string', () => {
  expect(cssString('Guide v1.2')).toBe('"Guide v1.2"');
  const hostile = cssString('a"b\\c</style>\n· é');
  expect(hostile).toBe('"a\\22 b\\5c c\\3c \\2f style\\3e \\a \\b7  \\e9 "');
});

it('embeds static print typefaces as data URIs', () => {
  const css = fontFaces();
  expect(css.match(/@font-face/g)?.length).toBeGreaterThanOrEqual(5);
  expect(css).toMatch(/font-family:"Geist";font-style:normal;font-weight:600;src:url\(data:font\/woff2;base64,/);
  expect(css).toMatch(/font-family:"Geist Mono";font-style:normal;font-weight:400;/);
  expect(css).not.toMatch(/url\((?!data:)/);
});

it('builds a light print document with a cover, numbered contents and a closed policy', async () => {
  const bundle = await testData(root, 'developer');
  bundle.title = bundle.branding.projectName + ' Developer Guide';
  bundle.branding.footerText = 'Internal "draft" </style>';
  for (const claim of bundle.claims) claim.limitations = ['Shared limit.'];
  const { view, assets } = prepare(bundle);
  const png = await readFile(join(root, 'sample.png'));
  const html = printHtml(view, new Map(assets.map((a) => [a.outputName, png])));
  expect(html).toContain("img-src data:; font-src data:; style-src 'sha256-");
  expect(html).toContain("script-src 'none'");
  expect(html).not.toMatch(/<script|color-scheme:\s*dark|light-dark\(/);
  expect(html.match(/<\/style>/g)).toHaveLength(1);
  expect(html).toContain('<section class="cover">');
  expect(html).toContain('<span>' + bundle.branding.projectName + ' </span><br>Developer Guide');
  expect(html).toContain('<a href="#section-1"><span class="n">1</span><span>Stock entry</span><span class="pg" data-page="section-1"></span></a>');
  expect(html).toContain('<article id="section-2"><h2 data-n="2"><span>Order history <span class="draft">DRAFT</span></span></h2>');
  // An inferred statement carries its source number and an asterisk, explained once up front.
  expect(html).toMatch(/<sup>\d+\*<\/sup>/);
  expect(html).toContain('An asterisk (*) marks a statement inferred');
  expect(html).toContain('<section class="notes"><h3>Sources and limitations</h3>');
  // A limitation is printed once under a letter and cited by that letter on each source number.
  const notes = /<section class="notes">[\s\S]*?<\/section>/.exec(html)?.[0] ?? '';
  expect(notes).toMatch(/<p><span class="k">a<\/span><span>[^<]+<\/span><\/p>/);
  expect(notes).toMatch(/<li><span class="k">\d+<i>a<\/i><\/span><div><span class="mono">/);
  const limitation = /<p><span class="k">a<\/span><span>([^<]+)</.exec(notes)![1]!;
  expect(notes.split(limitation)).toHaveLength(2);
  // The running header names the project and the guide apart, and never repeats on the cover.
  expect(html).toContain('@top-right{content:"Developer Guide"');
  expect(html).toContain('@page:first{@top-left{content:none}');
});

it('sets each observed capture beside the step it documents', async () => {
  const bundle = await testData(root);
  const { view, assets } = prepare(bundle);
  const png = await readFile(join(root, 'sample.png'));
  const html = printHtml(view, new Map(assets.map((a) => [a.outputName, png])));
  const steps = /<ol class="steps">([\s\S]*?)<\/ol>/.exec(html)?.[1] ?? '';
  expect(steps).toContain('Click Save changes.');
  expect(steps).toMatch(/<li><div><p>[^<]*Click Save changes\.[^<]*<\/p><figure class="shot"><img src="data:image\/png;base64,/);
  expect(html.match(/<figure class="shot">/g)).toHaveLength(1);
});

it('prints real chapter page numbers on the contents page and bookmarks every chapter', async () => {
  const bundle = await testData(root, 'developer');
  const out = join(root, 'out');
  const result = await renderPdf(bundle, out, { assetRoot: root });
  const pdf = await readFile(join(out, result.artifactPath));
  const pages = destinationPages(pdf);
  // Cover is page 1 and the contents page is 2, so chapters start at 3. A chapter that fits
  // what is left of the page follows the previous one, so the second may share page 3.
  expect(new Map(pages)).toEqual(new Map([
    ['section-1', 3],
    ['section-2', pages.get('section-2')],
  ]));
  expect(pages.get('section-2')).toBeGreaterThanOrEqual(3);
  const raw = pdf.toString('latin1');
  expect(raw).toMatch(/\/Outlines \d+ 0 R/);
  expect(raw).not.toContain('/Type3');
  const text = pdfText(pdf);
  expect(text).toContain('Contents');
  // "1 Stock entry 3" and "2 Order history N" are laid out as separate runs on the contents page.
  const contents = text.slice(text.indexOf('Contents'));
  expect(contents).toMatch(new RegExp('Order history\\s*' + pages.get('section-2')));
  expect(contents).toMatch(/Stock entry\s*3/);
});
