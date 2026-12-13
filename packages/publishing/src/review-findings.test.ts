import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ID_PREFIXES } from '@doc-kun/contracts';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { testData } from '../test/TEST-DATA.js';
import { renderDocx, renderHtmlSite, renderMarkdown, renderPdf } from './index.js';
import { checkContent } from './leakage.js';

let root: string;
let out: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'doc-kun-review-pub-'));
  out = join(root, 'out');
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it.each([true, false])('requires capture provenance even when a step links the image (%s)', async (linked) => {
  const bundle = await testData(root);
  delete bundle.assets[0]!.capture;
  if (!linked) bundle.journeyRuns[0]!.steps[0]!.assetIds = [];
  const result = await renderMarkdown(bundle, out, { assetRoot: root });
  const md = await readFile(join(out, result.artifactPath), 'utf8');
  expect(md).not.toContain('Observed UI');
  expect(md).toContain('Click Save changes.');
  expect(result.files).not.toContain('user/markdown/assets/entry.png');
});

it.each([
  { status: 'withheld' as const },
  { id: 'asset_000000' },
  { snapshotId: 'snap_000000' },
  { locale: 'id-ID' },
  { journeyRunId: 'jrun_000000' },
  { stepId: 'missing' },
])('withholds a capture with mismatched provenance %j', async (changes) => {
  const bundle = await testData(root);
  Object.assign(bundle.assets[0]!.capture!, changes);
  const result = await renderMarkdown(bundle, out, { assetRoot: root });
  expect(result.files).not.toContain('user/markdown/assets/entry.png');
  expect(await readFile(join(out, result.artifactPath), 'utf8')).not.toContain('Observed UI');
});

it('withholds the export when the capture bytes have changed', async () => {
  const bundle = await testData(root);
  await writeFile(bundle.assets[0]!.sourceFile, 'changed');
  await expect(renderMarkdown(bundle, out, { assetRoot: root })).rejects.toMatchObject({
    code: 'verification_failed',
    message: 'Capture hash mismatch.',
  });
});

it('rejects a logo that would replace the verified screenshot at the same output path', async () => {
  const bundle = await testData(root);
  const logo = { ...bundle.assets[0]!, id: 'brand', label: 'code_diagram' as const };
  delete logo.capture;
  bundle.assets.unshift(logo);
  bundle.branding.logoPath = logo.outputName;
  await expect(renderMarkdown(bundle, out, { assetRoot: root })).rejects.toMatchObject({
    code: 'invalid_input',
    message: 'Duplicate asset output name.',
  });
});

it('does not publish journey steps that recorded no assertions', async () => {
  const bundle = await testData(root);
  bundle.journeyRuns[0]!.steps[0]!.assertions = [];
  const result = await renderMarkdown(bundle, out, { assetRoot: root });
  const md = await readFile(join(out, result.artifactPath), 'utf8');
  expect(md).not.toContain('Click Save changes');
  expect(md).not.toContain('Observed UI');
  expect(result.files).not.toContain('user/markdown/assets/entry.png');
});

it('does not publish unverified graph edges in a client manual', async () => {
  const bundle = await testData(root);
  const result = await renderMarkdown(bundle, out, { assetRoot: root });
  const md = await readFile(join(out, result.artifactPath), 'utf8');
  expect(md).not.toContain('unverified');
  expect(md).toContain('calls · observed');
});

it('does not publish inferred claims in a client manual', async () => {
  const bundle = await testData(root);
  const result = await renderMarkdown(bundle, out, { assetRoot: root });
  const md = await readFile(join(out, result.artifactPath), 'utf8');
  expect(md).not.toContain('Paragraph inferred');
});

it('keeps the observed control label when the draft only contains it as a substring', async () => {
  const bundle = await testData(root);
  const target = bundle.journeys[0]!.targets[0]!;
  target.locator = { by: 'role', role: 'button', name: 'Save', exact: true };
  target.description = 'Go';
  bundle.journeys[0]!.steps[0]!.instructionDraft = 'Click "Save changes" to store the row.';
  const image = bundle.sections[0]!.blocks.find((block) => block.kind === 'asset')!;
  image.caption = bundle.journeys[0]!.steps[0]!.instructionDraft;
  image.alt = 'Entry: ' + image.caption + ' (before)';
  bundle.journeyRuns[0]!.steps[0]!.observedLabel = 'Save';
  const result = await renderMarkdown(bundle, out, { assetRoot: root });
  const md = await readFile(join(out, result.artifactPath), 'utf8');
  expect(md).not.toContain('Save changes');
  expect(md).toMatch(/1\. Click ["“]Save["”] to store the row\./);
  expect(md).toMatch(/Entry: Click ["“]Save["”]/);
});

it.each(['{control}', '{{control}}'])('substitutes %s with the complete literal label', async (placeholder) => {
  const bundle = await testData(root);
  bundle.journeys[0]!.steps[0]!.instructionDraft = 'Click ' + placeholder + ' to submit.';
  bundle.journeyRuns[0]!.steps[0]!.observedLabel = 'Save $&';
  const result = await renderMarkdown(bundle, out, { assetRoot: root });
  expect(await readFile(join(out, result.artifactPath), 'utf8')).toContain('Click Save $&amp; to submit.');
});

it('drops version links that leave the export directory', async () => {
  const bundle = await testData(root);
  const sibling = '../../../v1.0_rc-2/user/site/index.html';
  const unsafe = [
    '../secret.html',
    'dir/../secret.html',
    '/secret.html',
    '//host/secret.html',
    'file:secret.html',
    'https://host/secret.html',
    '..\\secret.html',
    '../../../v1/user/other.html',
    '../../../../user/site/index.html',
    '../../.././user/site/index.html',
    '../../../v1/developer/site/index.html',
    '../../../v1/user/site/index.html#fragment',
    '../../../' + 'v'.repeat(65) + '/user/site/index.html',
  ];
  bundle.versions.push({ label: 'v1.0_rc-2', href: sibling }, ...unsafe.map((href) => ({ label: 'Elsewhere', href })));
  const result = await renderHtmlSite(bundle, out, { assetRoot: root });
  const html = await readFile(join(out, result.artifactPath), 'utf8');
  expect(html).not.toContain('Elsewhere');
  expect(html).toContain('value="index.html" selected');
  expect(html).toContain('value="' + sibling + '"');
});

it('rejects client text that contains an internal ui id', async () => {
  const bundle = await testData(root);
  bundle.sections[0]!.title = 'See ui_abcdef for the control';
  await expect(renderMarkdown(bundle, out, { assetRoot: root })).rejects.toMatchObject({ code: 'verification_failed' });
});

it('rejects client text that contains a relative source path', async () => {
  const bundle = await testData(root);
  bundle.sections[0]!.title = 'Implemented in packages/visual/src/runner.ts';
  await expect(renderMarkdown(bundle, out, { assetRoot: root })).rejects.toMatchObject({ code: 'verification_failed' });
});

it('applies the full ID and source path checks to client content only', async () => {
  const bundle = await testData(root);
  for (const text of [
    ...ID_PREFIXES.map((prefix) => prefix + '_abcdef'),
    ...['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'go', 'rs', 'java', 'cs', 'rb', 'php'].map(
      (ext) => 'lib/main.' + ext + ':12',
    ),
    'src\\client\\App.TSX',
  ]) {
    expect(() => checkContent(bundle, text), text).toThrow(/leakage/);
    expect(() => checkContent({ ...bundle, audience: 'developer' }, text)).not.toThrow();
  }
});

it('rejects machine paths in developer content but not a root directory name inside a longer path', async () => {
  const developer = { ...(await testData(root)), audience: 'developer' as const };
  // Path literals and routes that occur in source excerpts and are not paths on a machine.
  for (const text of ['const JAR: &str = "/data/local/tmp/server.jar";', 'top("/api/users/:id", 300)', 'cache at build/tmp/out.bin', '"-/var/log"']) {
    expect(() => checkContent(developer, text), text).not.toThrow();
  }
  for (const text of ['C:\\Users\\dev\\repo\\notes.txt', 'c:/work/repo', 'see /home/dev/.ssh/config', 'open("/etc/passwd")', 'file:///srv/app', '\\\\fileserver\\share\\x', 'key sk-live-123']) {
    expect(() => checkContent(developer, text), text).toThrow(/secret or absolute path/);
  }
});

it.each([renderMarkdown, renderHtmlSite, renderPdf, renderDocx])(
  'requires an explicit asset root for %s',
  async (render) => {
    const bundle = await testData(root);
    await expect(render(bundle, out)).rejects.toMatchObject({ code: 'invalid_input' });
  },
);

it('allows a text-only bundle without an asset root', async () => {
  const bundle = await testData(root);
  bundle.assets = [];
  await expect(renderMarkdown(bundle, out)).resolves.toMatchObject({ format: 'md' });
});

it('rejects files outside the asset root even via a directory link or a shared name prefix', async () => {
  const assetRoot = join(root, 'assets');
  const outside = join(root, 'assets-other');
  await mkdir(assetRoot);
  await mkdir(outside);
  const bundle = await testData(outside);
  await expect(renderMarkdown(bundle, out, { assetRoot })).rejects.toMatchObject({ code: 'invalid_input' });
  const link = join(assetRoot, 'linked');
  await symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
  bundle.assets[0]!.sourceFile = join(link, 'sample.png');
  await expect(renderMarkdown(bundle, out, { assetRoot })).rejects.toMatchObject({ code: 'invalid_input' });
});
