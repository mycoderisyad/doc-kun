import { createHash } from 'node:crypto';
import { readdirSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scanClientLeakage } from '@doc-kun/publishing';
import { serveFixture, type ServedFixture } from '../../../../fixtures/inventory-app/serve.js';
import { setupInventoryFixture, type FixtureRepo } from '../../../../scripts/fixture-setup.ts';
import { captureJourney, type CaptureOutcome } from './capture.js';
import { previewManual, buildRenderBundle, exportDocs, type ExportOutcome } from './export.js';
import { executeScan, planScan, type ScanOutcome } from './scan.js';
import { buildSections } from './sections.js';
import { applyUpdate, buildChangelog, planUpdate, renderChangelogMarkdown, writeChangelog } from './update.js';
import { openWorkspace, type Workspace } from './workspace.js';

const here = fileURLToPath(new URL('.', import.meta.url));
const journeysDir = resolve(here, '..', '..', '..', 'visual', 'journeys');
const journey = (name: string): unknown => JSON.parse(readFileSync(join(journeysDir, name), 'utf8'));

async function freePort(): Promise<number> {
  return new Promise((ok, fail) => {
    const srv = createNetServer();
    srv.on('error', fail);
    srv.listen(0, '127.0.0.1', () => {
      const a = srv.address();
      const port = typeof a === 'object' && a ? a.port : 0;
      srv.close(() => ok(port));
    });
  });
}

let tmp: string;
let fixture: FixtureRepo;
let ws: Workspace;
let v10: ScanOutcome;
let v11: ScanOutcome;
let served10: ServedFixture;
let served11: ServedFixture;
let cap10: CaptureOutcome;
let cap11: CaptureOutcome;
let invalid11: CaptureOutcome;
let exp10: ExportOutcome;
let exp11: ExportOutcome;
let v10Hashes: Map<string, string>;

const hashFile = (p: string): string => createHash('sha256').update(readFileSync(p)).digest('hex');

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'doc-kun-pipeline-'));
  fixture = setupInventoryFixture({ force: true });
  ws = openWorkspace(tmp, { projectName: 'Inventory App' });
  // Not the default, so the test shows that capture uses the project's configured viewport.
  ws.config.visual.viewport = { width: 960, height: 600 };
  v10 = await executeScan(ws, await planScan(ws, { kind: 'local', path: fixture.repoPath, ref: 'v1.0.0' }));
  v11 = await executeScan(ws, await planScan(ws, { kind: 'local', path: fixture.repoPath, ref: 'v1.1.0' }));
  served10 = await serveFixture({ ref: 'v1.0.0', port: await freePort() });
  served11 = await serveFixture({ ref: 'v1.1.0', port: await freePort() });
  const common = { approveExecution: true, allowMutation: true } as const;
  cap10 = await captureJourney(ws, v10.snapshot.id, journey('stock-entry.journey.json'), { ...common, baseUrl: served10.url, expectedRevision: served10.commitSha });
  cap11 = await captureJourney(ws, v11.snapshot.id, journey('stock-entry.journey.json'), { ...common, baseUrl: served11.url, expectedRevision: served11.commitSha });
  invalid11 = await captureJourney(ws, v11.snapshot.id, journey('stock-entry-invalid.journey.json'), { ...common, baseUrl: served11.url, expectedRevision: served11.commitSha });
  exp10 = await exportDocs(ws, v10.snapshot.id, { now: '2026-12-13T00:00:00.000Z' });
  v10Hashes = new Map(exp10.artifacts.map((a) => [a.record.artifactPath, hashFile(join(exp10.outputRoot, a.record.artifactPath))]));
  exp11 = await exportDocs(ws, v11.snapshot.id, { now: '2026-12-13T00:05:00.000Z', permalinkBase: 'https://github.com/example/inventory-app' });
}, 600_000);

afterAll(async () => {
  await Promise.allSettled([served10?.close(), served11?.close()]);
  ws?.close();
  rmSync(tmp, { recursive: true, force: true });
});

function readGuide(root: string, version: string, audience: string) {
  const dir = join(root, version, audience, 'markdown');
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter(file => file.endsWith('.md'))
    .map(file => readFileSync(join(dir, file), 'utf8'))
    .join('\n');
}

describe('scan → capture → sections → export on the inventory fixture', () => {
  it('captures passing journeys with zero model calls and observed instruction claims', () => {
    for (const c of [cap10, cap11, invalid11]) {
      expect(c.run.status, JSON.stringify(c.run.steps.filter((s) => s.status !== 'passed'))).toBe('passed');
      expect(c.run.providerCalls).toBe(0);
      expect(c.assets.filter((a) => a.status === 'observed').length).toBeGreaterThan(0);
      for (const a of c.assets) expect(a.viewport).toEqual({ width: 960, height: 600, deviceScaleFactor: 1 });
      expect(c.claimStatus.rejected ?? 0).toBe(0);
      expect(c.claimStatus.observed ?? 0).toBeGreaterThan(0);
    }
  });

  it('observes the version-specific button label from the DOM', () => {
    const labels10 = cap10.run.steps.map((s) => s.observedLabel);
    const labels11 = cap11.run.steps.map((s) => s.observedLabel);
    expect(labels10).toContain('Save');
    expect(labels11).toContain('Record stock');
    expect(labels11).not.toContain('Save');
  });

  it('builds verified user sections for passed journeys and developer sections with evidence', () => {
    const sections = buildSections(ws, v11.snapshot.id);
    const userAll = sections.filter((s) => s.audience === 'user');
    // A manual with tested steps opens with the README's own description.
    expect(userAll[0]).toMatchObject({ stableKey: 'user:00-about', publicationState: 'verified' });
    const user = userAll.slice(1);
    expect(user.length).toBe(2);
    expect(user.every((s) => s.publicationState === 'verified')).toBe(true);
    expect(user.every((s) => s.blocks.some((b) => b.kind === 'asset'))).toBe(true);
    expect(user.every((s) => s.dependencyIds.some((d) => d.startsWith('path:src/pages/StockEntry.tsx')))).toBe(true);
    const dev = sections.filter((s) => s.audience === 'developer');
    expect(dev.map((s) => s.stableKey)).toEqual(expect.arrayContaining(['dev:architecture', 'dev:ui', 'dev:tests', 'dev:history', 'dev:module:src/inventory.ts', 'dev:module:src/lib/format.ts']));
    expect(sections.some((s) => s.audience === 'agent')).toBe(true);
    // The README's own chapter: its command block as code, then its prose, each with README evidence.
    const guide = dev.find((s) => s.stableKey === 'dev:guide:getting-started');
    expect(guide?.title).toBe('Getting started');
    expect(guide?.blocks[0]?.kind).toBe('code');
    expect(guide?.blocks.slice(1).every((b) => b.kind === 'paragraph')).toBe(true);
    const code = guide?.blocks[0];
    expect(code?.kind === 'code' && ws.store.getEvidence(code.evidenceId)?.excerpt).toBe('pnpm install\npnpm dev');
    const prose = guide?.blocks.find((b) => b.kind === 'paragraph' && b.text.includes('pnpm test:e2e'));
    const claim = prose?.kind === 'paragraph' ? ws.store.getClaim(prose.claimIds[0]!) : null;
    expect(claim).toMatchObject({ status: 'observed', subjectId: 'path:README.md', generatedByRunId: 'deterministic:readme/1' });
    expect(claim?.statement).toContain('`pnpm test:e2e`');
    expect(ws.store.getEvidence(claim!.evidenceIds[0]!)?.locator).toMatchObject({ path: 'README.md', lineStart: expect.any(Number) });
    expect(dev.findIndex((s) => s.stableKey === 'dev:guide:getting-started')).toBe(1);
  });

  it('keeps user bundles free of internal evidence and source paths', () => {
    const bundle = buildRenderBundle(ws, v11.snapshot.id, 'user');
    expect(bundle.evidence.every((e) => e.path === undefined && e.excerpt === undefined)).toBe(true);
    expect(bundle.graph.nodes).toHaveLength(0);
    expect(bundle.assets.length).toBeGreaterThan(0);
    expect(bundle.assets.every((a) => a.label === 'observed_ui' && a.capture?.snapshotId === v11.snapshot.id)).toBe(true);
  });

  it('previews published steps with observed labels, checked captures and no source data', async () => {
    const manual = await previewManual(ws, v11.snapshot.id);
    expect(manual.chapters).toHaveLength(2);
    expect(manual.chapters.flatMap(ch => ch.steps.map(step => step.text)).join(' ')).toContain('Record stock');
    expect(manual.chapters.flatMap(ch => ch.steps.flatMap(step => step.images)).length).toBeGreaterThan(0);
    expect(JSON.stringify(manual)).not.toMatch(/sourceFile|evidenceIds|journeyRunId|src\/|FAKE-FIXTURE-SECRET/);
  });

  it('renders every configured audience/format into a versioned folder', () => {
    const got = exp11.artifacts.map((a) => `${a.audience}:${a.format}`).sort();
    expect(got).toEqual(['agent:md', 'developer:html', 'developer:md', 'user:docx', 'user:html', 'user:md', 'user:pdf']);
    expect(exp11.withheld).toEqual([]);
    for (const a of exp11.artifacts) expect(existsSync(join(exp11.outputRoot, a.record.artifactPath))).toBe(true);
    expect(exp11.versionLabel).toBe('v1.1.0');
    const latest = JSON.parse(readFileSync(join(exp11.outputRoot, 'latest.json'), 'utf8')) as { version: string; commitSha: string };
    expect(latest.version).toBe('v1.1.0');
    expect(latest.commitSha).toBe(fixture.tags['v1.1.0']);
  });

  it('user manual uses the observed label and passes the client leakage scan', async () => {
    const md = readGuide(exp11.outputRoot, 'v1.1.0', 'user');
    expect(md).toContain('Record stock');
    expect(md).not.toContain('FAKE-FIXTURE-SECRET');
    expect(md).not.toMatch(/[A-Za-z]:\\|\/Users\/|\/home\//);
    expect(md).not.toContain('src/pages');
    expect(md).not.toMatch(/merge commit|symbol parsing|first-parent/i);
    expect(md).toMatch(/Step 2[\s\S]*Step 3[\s\S]*Step 4[\s\S]*Result of step 4/);
    const md10 = readGuide(exp10.outputRoot, 'v1.0.0', 'user');
    expect(md10).toContain('Save');
    expect(md10).not.toContain('Record stock');
    const bundle = buildRenderBundle(ws, v11.snapshot.id, 'user');
    const userFiles = exp11.artifacts.filter((a) => a.audience === 'user').map((a) => join(exp11.outputRoot, a.record.artifactPath));
    const report = await scanClientLeakage(userFiles, bundle);
    expect(report.findings).toEqual([]);
  });

  it('developer guide cites commit-pinned permalinks', () => {
    const md = readGuide(exp11.outputRoot, 'v1.1.0', 'developer');
    expect(md).toContain(`https://github.com/example/inventory-app/blob/${fixture.tags['v1.1.0']}/`);
    expect(md).toContain('validateQuantity');
  });

  it('leaves the earlier version export byte-identical (immutable versions)', () => {
    for (const [path, hash] of v10Hashes) expect(hashFile(join(exp10.outputRoot, path))).toBe(hash);
  });
});

describe('temporal update between v1.0.0 and v1.1.0', () => {
  it('plans impact from real file and graph changes', () => {
    const { plan, renamedPaths, addedKeys } = planUpdate(ws, v10.snapshot.id, v11.snapshot.id);
    expect(renamedPaths).toEqual([{ from: 'src/utils.ts', to: 'src/lib/format.ts' }]);
    const changed = plan.changedPaths.map((c) => `${c.change}:${c.path}`);
    expect(changed).toEqual(expect.arrayContaining(['modified:src/pages/StockEntry.tsx', 'modified:src/inventory.ts', 'renamed:src/lib/format.ts']));
    expect(addedKeys).toContain('symbol:src/inventory.ts#validateQuantity');
    const journey = plan.affected.find((a) => a.stableKey === 'user:journey:stock-entry');
    expect(journey?.reasons.some((r) => r.kind === 'direct' && r.path[0] === 'path:src/pages/StockEntry.tsx')).toBe(true);
    const staleExports = plan.affected.filter((a) => a.targetKind === 'export').map((a) => a.stableKey);
    expect(staleExports.some((p) => p.startsWith('v1.0.0/user/'))).toBe(true);
    expect(staleExports.some((p) => p.startsWith('v1.0.0/developer/'))).toBe(true);
    expect(plan.affected.some((a) => a.targetKind === 'agent_context')).toBe(true);
    expect(plan.affected.some((a) => a.targetKind === 'asset')).toBe(true);
  });

  it('applies the plan: marks the baseline stale, keeps its files, regenerates affected audiences', async () => {
    const { plan } = planUpdate(ws, v10.snapshot.id, v11.snapshot.id);
    const res = await applyUpdate(ws, plan.id, { now: '2026-12-13T00:10:00.000Z' });
    expect(res.staleExports).toBeGreaterThan(0);
    expect(res.regeneratedAudiences.sort()).toEqual(['agent', 'developer', 'user']);
    expect(ws.store.listExports(v10.snapshot.id).every((e) => e.state === 'stale')).toBe(true);
    expect(ws.store.listExports(v11.snapshot.id).some((e) => e.state === 'published')).toBe(true);
    for (const [path, hash] of v10Hashes) expect(hashFile(join(exp10.outputRoot, path))).toBe(hash);
  });

  it('builds an evidence-backed changelog with the observed UI label change', () => {
    const log = buildChangelog(ws, v10.snapshot.id, v11.snapshot.id);
    const md = renderChangelogMarkdown(log);
    const ui = log.entries.find((e) => e.category === 'ui' && e.statement.includes('Record stock'));
    expect(ui?.statement).toContain('Save');
    expect(ui?.evidenceIds.length).toBeGreaterThan(0);
    expect(log.entries.some((e) => e.category === 'addition' && e.statement.includes('validateQuantity'))).toBe(true);
    expect(log.entries.some((e) => e.category === 'commit' && e.statement.includes('Release 1.1.0'))).toBe(true);
    expect(log.entries.filter((e) => e.basis === 'inferred').every((e) => e.category !== 'commit')).toBe(true);
    expect(md).toContain('# Changelog v1.0.0 → v1.1.0');
    const file = writeChangelog(ws, log);
    expect(readFileSync(file, 'utf8')).toBe(md);
  });
});
