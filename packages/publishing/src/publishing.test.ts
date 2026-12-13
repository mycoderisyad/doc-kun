import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sha256 } from '@doc-kun/contracts';
import { chromium } from 'playwright';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { testData } from '../test/TEST-DATA.js';
import { unzipDocx } from './leakage.js';
import { deflateSync } from 'node:zlib';
import { pdfText } from './pdf-text.js';
import {
  publishAtomically,
  renderDocx,
  renderHtmlSite,
  renderMarkdown,
  renderPdf,
  scanClientLeakage,
} from './index.js';

let root: string;
it('keeps a compressed stream ending in CR before the PDF line feed', () => {
  const binary = deflateSync(Buffer.from([12]));
  expect(binary.at(-1)).toBe(13);
  const pdf = Buffer.from([
    '%PDF-1.7',
    '1 0 obj << /F1 2 0 R >> endobj',
    '2 0 obj << /ToUnicode 3 0 R >> endobj',
    '3 0 obj stream\n<0001> <0041>\nendstream endobj',
    '4 0 obj stream\nBT /F1 12 Tf <0001> Tj ET\nendstream endobj',
    '5 0 obj << /Length ' + binary.length + ' /Filter /FlateDecode >> stream\n' +
      binary.toString('latin1') + '\nendstream endobj',
  ].join('\n'), 'latin1');
  expect(pdfText(pdf)).toMatch(/^A/);
});
let out: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'doc-kun-publishing-'));
  out = join(root, 'out');
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it('splits a long chapter only between blocks and keeps the page chain intact', async () => {
  const bundle = await testData(root, 'developer');
  const chapter = bundle.sections[0]!;
  bundle.sections = [chapter];
  chapter.blocks = Array.from({ length: 60 }, () => chapter.blocks).flat();
  const result = await renderMarkdown(bundle, out, { assetRoot: root });
  const pages = result.files.filter(name => name.includes('/sections/'));
  expect(pages.length).toBeGreaterThan(1);
  let diagrams = 0;
  for (const [i, name] of pages.entries()) {
    const text = await readFile(join(out, name), 'utf8');
    expect((text.match(/^`{3,}/gm)?.length ?? 0) % 2).toBe(0);
    diagrams += text.match(/^`{3}mermaid/gm)?.length ?? 0;
    if (i) expect(text).toContain('[Previous](' + pages[i - 1]!.split('/').pop() + ')');
    if (i + 1 < pages.length) expect(text).toContain('[Next](' + pages[i + 1]!.split('/').pop() + ')');
  }
  expect(diagrams).toBe(60);
});

it('links separate chapters with safe paths, relative assets and content-sensitive hashes', async () => {
  const bundle = await testData(root, 'developer');
  const second = bundle.sections[1]!;
  second.title = '../../Stock entry';
  second.blocks = [...bundle.sections[0]!.blocks];
  const first = await renderMarkdown(bundle, out, { assetRoot: root });
  const index = await readFile(join(out, first.artifactPath), 'utf8');
  const pages = first.files.filter(name => name.startsWith('developer/markdown/sections/'));
  expect(pages).toHaveLength(2);
  expect(index).not.toContain('mermaid');
  for (const name of pages) {
    expect(name).toMatch(/^developer\/markdown\/sections\/[a-z0-9-]+\.md$/);
    expect(index).toContain('(' + name.slice('developer/markdown/'.length) + ')');
    const text = await readFile(join(out, name), 'utf8');
    expect(text).toContain('(../index.md)');
    expect(text).toContain('(../assets/entry.png)');
    expect(text).toContain('src/private.ts');
  }
  second.blocks.pop();
  const changed = await renderMarkdown(bundle, out, { assetRoot: root });
  expect(changed.artifactHash).not.toBe(first.artifactHash);
});

it('writes only standalone Markdown and its relative assets, with developer evidence and vetted content', async () => {
  const bundle = await testData(root, 'developer');
  bundle.evidence[0]!.permalink =
    'https://example.org/project/blob/' + bundle.snapshot.commitSha + '/src/private.ts#L5-L9';
  const result = await renderMarkdown(bundle, out, { assetRoot: root });
  expect(result.artifactPath).toBe('developer/markdown/index.md');
  const md = await readFile(join(out, result.artifactPath), 'utf8');
  expect(result.artifactHash).toEqual(sha256(md));
  expect(await readdir(join(out, 'developer'))).toEqual(['markdown']);
  for (const fragment of [
    '(assets/entry.png)',
    'mermaid',
    'src/private.ts',
    'Click Save changes.',
    'Inferred',
    'DRAFT',
    'Observed UI, version v1',
  ])
    expect(md).toContain(fragment);
  expect(md).toContain(bundle.evidence[0]!.permalink);
  expect(md).not.toMatch(/Paragraph (unverified|rejected)|Wrong step|Withheld section/);
  expect(result.warnings.join(' ')).toMatch(/unverified/);
  expect(await readFile(join(out, 'developer/markdown/assets/entry.png'))).toEqual(
    await readFile(join(root, 'sample.png')),
  );
  expect(await readFile(join(out, 'manifest.public.json'), 'utf8')).toContain(result.artifactHash);
});

it('opens offline over file, searches, navigates graph links and displays developer evidence safely', async () => {
  const bundle = await testData(root, 'developer');
  bundle.evidence[0]!.permalink = 'https://example.org/src/private.ts';
  bundle.sections[0]!.title = 'Stock entry </script><script>alert(1)</script>';
  bundle.title = '<img src=x onerror="alert(1)">';
  bundle.versions.push({ label: 'Bad', href: 'javascript:alert(1)' });
  const result = await renderHtmlSite(bundle, out, { assetRoot: root });
  const file = join(out, result.artifactPath);
  const html = await readFile(file, 'utf8');
  // Studio's stylesheet draws icons as SVG data URIs; their XML namespace is not a fetched URL.
  expect(html.replaceAll("xmlns='http://www.w3.org/2000/svg'", '')).not.toMatch(/https?:\/\/|javascript:|<img src=x/);
  expect(html).toContain('class="sidebar"');
  expect(html).toContain('class="reading"');
  expect(html).toContain('Content-Security-Policy');
  // Without a project logo the site carries doc-kun's mark as an inline favicon.
  expect(html).toMatch(/<link rel="icon" type="image\/svg\+xml" href="data:image\/svg\+xml,[^"]+">/);
  expect(html).not.toContain('</script><script>alert(1)');
  for (const status of ['observed', 'inferred', 'unverified']) expect(html).toContain('class="edge ' + status + '"');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ offline: true });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(pathToFileURL(file).href);
    expect(await page.locator('h1').innerText()).toBe(bundle.title);
    await page.getByRole('button',{name:'Switch theme'}).click();
    expect(await page.locator('html').getAttribute('data-theme')).toBe('dark');
    expect(
      await page
        .locator('img')
        .evaluateAll((images) => images.every((img) => img instanceof HTMLImageElement && img.naturalWidth > 0)),
    ).toBe(true);
    // The favicon decodes under the site's own CSP (img-src data:).
    expect(
      await page.evaluate(async () => {
        const href = document.querySelector('link[rel="icon"]')?.getAttribute('href') ?? '';
        const img = new Image();
        img.src = href;
        await img.decode();
        return img.naturalWidth;
      }),
    ).toBeGreaterThan(0);
    expect(await page.locator('option').count()).toBe(1);
    const node = page.locator('.nodes').getByRole('link', { name: 'Orders', exact: true });
    expect(await node.count()).toBe(1);
    const anchor = await node.getAttribute('href');
    await node.click();
    expect(new URL(page.url()).hash).toBe(anchor);
    expect(await page.locator(String(anchor)).innerText()).toContain('Order history');
    expect(await page.locator('#evidence').innerText()).toContain('src/private.ts');
    await page.getByRole('searchbox').fill('Paragraph observed');
    expect(await page.locator(String(anchor)).isVisible()).toBe(false);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

it('publishes only the selected manuals, with embedded media, native Word structures and consistent checksums', async () => {
  const bundle = await testData(root);
  const pdf = await renderPdf(bundle, out, { assetRoot: root });
  const docx = await renderDocx(bundle, out, { assetRoot: root });
  expect((await readdir(join(out, 'user'))).sort()).toEqual(['User-Manual-en-US.docx', 'User-Manual-en-US.pdf']);
  const bytes = (await readFile(join(out, pdf.artifactPath))).toString('latin1');
  expect(bytes.startsWith('%PDF')).toBe(true);
  expect(bytes.match(/\/Type\s*\/Page\b/g)?.length).toBeGreaterThanOrEqual(2);
  expect(bytes).toMatch(/\/Subtype\s*\/Image/);
  const parts = unzipDocx(await readFile(join(out, docx.artifactPath)));
  expect(Object.keys(parts).some((k) => k.startsWith('word/media/') && k.endsWith('.png'))).toBe(true);
  const xml = Buffer.from(parts['word/document.xml']!).toString();
  for (const text of [
    'Stock entry',
    'DRAFT',
    'Paragraph observed',
    'Click Save changes.',
    'TOC',
    'w:tbl',
    'w:numPr',
    'Entry screen',
    'Save button',
  ])
    expect(xml).toContain(text);
  expect(xml).not.toMatch(/private.ts|internalValue|Wrong step|Inferred|Paragraph (inferred|unverified|rejected)/);
  expect(docx.warnings.join(' ')).toMatch(/refresh/i);
  const manifest = await readFile(join(out, 'manifest.public.json'), 'utf8');
  for (const value of ['One release only', pdf.artifactHash, docx.artifactHash]) expect(manifest).toContain(value);
  expect((await scanClientLeakage(out, bundle)).ok).toBe(true);
});

it.each([
  'src/private.ts',
  'ev_123456',
  'FAKE-FIXTURE-SECRET',
  'C:\\dev\\repo',
  '/home/test',
  'const internalValue = 42;',
  'AKIA1234567890ABCDEF',
])('rejects %s before publication', async (text) => {
  const bundle = await testData(root);
  bundle.sections[0]!.title = text;
  await expect(renderMarkdown(bundle, out, { assetRoot: root })).rejects.toMatchObject({ code: 'verification_failed' });
  await expect(readdir(out)).rejects.toMatchObject({ code: 'ENOENT' });
});
it.each([renderHtmlSite, renderDocx, renderPdf])('gates client output before encoding (%s)', async (render) => {
  const bundle = await testData(root);
  bundle.branding.footerText = 'clm_123456';
  await expect(render(bundle, out, { assetRoot: root })).rejects.toMatchObject({ code: 'verification_failed' });
});
it('scans supplied files independently and withholds failed runs and mixed paragraphs', async () => {
  const bundle = await testData(root);
  bundle.journeyRuns[0]!.status = 'failed';
  bundle.sections[0]!.blocks.push({
    kind: 'paragraph',
    text: 'Mixed status',
    claimIds: ['clm_abcdef0', 'clm_abcdef2'],
  });
  const result = await renderMarkdown(bundle, out, { assetRoot: root });
  const file = join(out, result.artifactPath);
  expect(await readFile(file, 'utf8')).not.toMatch(
    /Mixed status|Save changes|Observed UI|private.ts|internalValue|node_|snap_|ev_/,
  );
  await writeFile(file, 'sk-test-secret');
  expect((await scanClientLeakage([file], bundle)).ok).toBe(false);
});

it('preserves unmanaged files and refuses edits to a managed release', async () => {
  const stage = join(root, 'stage');
  await mkdir(stage);
  await mkdir(out);
  await writeFile(join(stage, 'index.md'), 'new');
  await writeFile(join(out, 'notes.md'), 'mine');
  await expect(publishAtomically(stage, out)).rejects.toMatchObject({ code: 'conflict' });
  expect(await readFile(join(out, 'notes.md'), 'utf8')).toBe('mine');
  const final = join(root, 'final');
  await publishAtomically(stage, final);
  await mkdir(stage);
  await writeFile(join(stage, 'index.md'), 'second');
  await publishAtomically(stage, final);
  expect(await readFile(join(final, 'index.md'), 'utf8')).toBe('second');
  await writeFile(join(final, 'index.md'), 'edited');
  await mkdir(stage);
  await expect(publishAtomically(stage, final)).rejects.toMatchObject({ code: 'conflict' });
  expect(await readFile(join(final, 'index.md'), 'utf8')).toBe('edited');
});

it('detects private text inside generated PDF and DOCX files independently of the input gate', async () => {
  const developer = await testData(root, 'developer');
  const user = await testData(root);
  for (const render of [renderPdf, renderDocx]) {
    const result = await render(developer, out, { assetRoot: root });
    const report = await scanClientLeakage([join(out, result.artifactPath)], user);
    expect(report.findings).toContain('private evidence');
  }
});
it('does not change a release on validation failure, leakage, snapshot changes or manual edits', async () => {
  const bundle = await testData(root);
  const result = await renderHtmlSite(bundle, out, { assetRoot: root });
  const page = join(out, result.artifactPath);
  const html = await readFile(page, 'utf8');
  expect(html).not.toMatch(/private\.ts|internalValue|node_|snap_|ev_|id="evidence"/);
  await expect(renderDocx({ ...bundle, locale: '../../x' }, out, { assetRoot: root })).rejects.toMatchObject({
    code: 'invalid_input',
  });
  await expect(
    renderMarkdown({ ...bundle, snapshot: { ...bundle.snapshot, ref: 'v2' } }, out, { assetRoot: root }),
  ).rejects.toMatchObject({
    code: 'conflict',
  });
  bundle.coverage.limitations.push('/Users/test/notes');
  await expect(renderDocx(bundle, out, { assetRoot: root })).rejects.toMatchObject({ code: 'verification_failed' });
  bundle.coverage.limitations.pop();
  await writeFile(join(out, 'new.txt'), 'user content');
  await expect(renderMarkdown(bundle, out, { assetRoot: root })).rejects.toMatchObject({ code: 'conflict' });
  expect(await readFile(page, 'utf8')).toBe(html);
  expect(await readFile(join(out, 'new.txt'), 'utf8')).toBe('user content');
  expect(await readdir(root)).toEqual(['out', 'sample.png']);
});

it('rejects an unsafe asset before publishing and renders static SVG diagrams with the correct label', async () => {
  const bundle = await testData(root);
  const sourceFile = join(root, 'diagram.svg');
  const asset = bundle.assets[0]!;
  delete asset.capture;
  bundle.journeyRuns[0]!.steps[0]!.assetIds = [];
  Object.assign(asset, {
    sourceFile,
    outputName: 'assets/diagram.svg',
    mediaType: 'image/svg+xml',
    label: 'code_diagram',
    width: 200,
    height: 100,
  });
  await writeFile(sourceFile, '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  await expect(renderHtmlSite(bundle, out, { assetRoot: root })).rejects.toMatchObject({ code: 'verification_failed' });
  await writeFile(
    sourceFile,
    '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="120" height="70" fill="navy"/></svg>',
  );
  const result = await renderDocx(bundle, out, { assetRoot: root });
  const parts = unzipDocx(await readFile(join(out, result.artifactPath)));
  const xml = Buffer.from(parts['word/document.xml']!).toString();
  expect(xml).toContain('Code-derived diagram — runtime unverified');
  expect(xml).toContain('cx="1905000" cy="952500"');
});

it('ignores mismatched sections, failed assertions and unknown claims, and checks the schema before writing', async () => {
  const bundle = await testData(root);
  bundle.sections[1]!.snapshotId = 'snap_000000';
  bundle.sections[0]!.blocks.push({ kind: 'paragraph', claimIds: ['clm_unknown'], text: 'Unattributed text' });
  bundle.journeyRuns[0]!.steps[0]!.assertions.push({ kind: 'visible', passed: false, detail: 'not visible' });
  bundle.draft = true;
  await expect(
    renderMarkdown({ ...bundle, sections: [{ ...bundle.sections[0]!, id: 'invalid' }] }, out, { assetRoot: root }),
  ).rejects.toThrow();
  const result = await renderMarkdown(bundle, out, { assetRoot: root });
  const md = await readFile(join(out, result.artifactPath), 'utf8');
  expect(md).toContain('DRAFT');
  expect(md).not.toMatch(/Order history|Click Save changes|Unattributed text|Observed UI/);
});
it('rejects forged markers without removing user files', async () => {
  await mkdir(out);
  await writeFile(join(out, '.doc-kun-export.json'), '{}');
  await writeFile(join(out, 'notes'), 'keep');
  const stage = join(root, 'staging');
  await mkdir(stage);
  await expect(publishAtomically(stage, out)).rejects.toMatchObject({ code: 'conflict' });
  expect(await readFile(join(out, 'notes'), 'utf8')).toBe('keep');
});
