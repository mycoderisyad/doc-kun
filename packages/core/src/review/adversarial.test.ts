import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  sha256,
  stableId,
  type Claim,
  type Coverage,
  type Evidence,
  type GraphNode,
  type Journey,
  type JourneyRun,
  type Snapshot,
} from '@doc-kun/contracts';
import { setupInventoryFixture } from '../../../../scripts/fixture-setup.ts';
import type { GlobalAnalysis } from '../analysis/global.js';
import { buildTsIndex, type TsIndex } from '../analysis/ts-index.js';
import { spanEvidence } from '../ingestion/scan.js';
import { verifyCandidate, type VerifyContext } from '../evidence/verifier.js';
import type { Provider, StructuredResult } from '../provider/provider.js';
import { analyzeWithModel } from '../pipeline/analyze.js';
import { exportDocs } from '../pipeline/export.js';
import { jobStatus, startJob } from '../pipeline/jobs.js';
import { executeScan, planScan, type ScanOutcome } from '../pipeline/scan.js';
import { buildSections } from '../pipeline/sections.js';
import { buildChangelog, planUpdate } from '../pipeline/update.js';
import { openWorkspace, type Workspace } from '../pipeline/workspace.js';

const EMPTY: GlobalAnalysis = { features: [], claims: [], edges: [], unknowns: [] };
const FIXTURE_MARKER = 'cache-marker-from-fixture-provider';

let tmp: string;
let ws: Workspace;
let v1: ScanOutcome;
let v11: ScanOutcome;

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'doc-kun-review-'));
  const fx = setupInventoryFixture({ dir: join(tmp, 'repo') });
  ws = openWorkspace(tmp, { projectName: 'review' });
  v1 = await executeScan(ws, await planScan(ws, { kind: 'local', path: fx.repoPath, ref: 'v1.0.0' }));
  v11 = await executeScan(ws, await planScan(ws, { kind: 'local', path: fx.repoPath, ref: 'v1.1.0' }));
}, 180_000);

afterAll(() => {
  ws?.close();
  rmSync(tmp, { recursive: true, force: true });
});

function ctx(origin: VerifyContext['origin']): VerifyContext {
  return {
    store: ws.store,
    snapshotId: v11.snapshot.id,
    runId: 'review',
    origin,
    knownSubjects: new Set(ws.store.listNodes(v11.snapshot.id).map((n) => n.stableKey)),
  };
}

function symbolEvidence(name: string): string {
  const sym = v11.index.symbols.find((s) => s.name === name);
  if (!sym) throw new Error(`missing symbol ${name}`);
  return sym.evidenceId;
}

describe('verifier literal grounding', () => {
  it('rejects a backticked token that is only a substring of a cited identifier', () => {
    const result = verifyCandidate(
      {
        localId: 'substr',
        statement: 'The guard `valid` runs before stock is changed.',
        subjectId: 'symbol:src/inventory.ts#validateQuantity',
        evidenceIds: [symbolEvidence('validateQuantity')],
        scopeSnapshotId: v11.snapshot.id,
        category: 'behavior',
        limitations: [],
      },
      ctx('model'),
    );
    expect(result.claim.status).toBe('rejected');
    expect(result.verifications.find((v) => v.check === 'literal_grounding')?.result).toBe('fail');
  });

  it('rejects a JSX tag literal when the cited text only contains the bare name', () => {
    const result = verifyCandidate(
      {
        localId: 'tag',
        statement: 'The page renders `<validateQuantity>`.',
        subjectId: 'symbol:src/inventory.ts#validateQuantity',
        evidenceIds: [symbolEvidence('validateQuantity')],
        scopeSnapshotId: v11.snapshot.id,
        category: 'structure',
        limitations: [],
      },
      ctx('model'),
    );
    expect(result.claim.status).toBe('rejected');
  });

  it('rejects a module path that is known in the snapshot but absent from the cited evidence', () => {
    const result = verifyCandidate(
      {
        localId: 'path',
        statement: '`src/pages/StockEntry.tsx` calls `validateQuantity` on every keystroke.',
        subjectId: 'symbol:src/inventory.ts#validateQuantity',
        evidenceIds: [symbolEvidence('validateQuantity')],
        scopeSnapshotId: v11.snapshot.id,
        category: 'behavior',
        limitations: [],
      },
      ctx('model'),
    );
    expect(result.claim.status).toBe('rejected');
    expect(result.verifications.find((v) => v.check === 'literal_grounding')?.detail).toMatch(/src\/pages\/StockEntry\.tsx/);
  });

  it('rejects a member-call literal manufactured by joining a comment word to the next line', () => {
    const path = 'src/review-probe.ts';
    const content = '/* api */\n.fetchSecret()\n';
    const hash = ws.store.putBlob(Buffer.from(content));
    ws.store.putFile(v11.snapshot.id, { path, contentHash: hash, gitBlobSha: null, bytes: Buffer.byteLength(content), language: 'typescript' });
    const ev = spanEvidence(v11.snapshot, path, content, 1, 2, 'source', v11.snapshot.createdAt);
    ws.store.putEvidence(ev);
    const result = verifyCandidate(
      {
        localId: 'join',
        statement: 'The client calls `api.fetchSecret()`.',
        subjectId: 'note:probe',
        evidenceIds: [ev.id],
        scopeSnapshotId: v11.snapshot.id,
        category: 'behavior',
        limitations: [],
      },
      ctx('model'),
    );
    expect(result.claim.status).toBe('rejected');
    expect(result.verifications.find((v) => v.check === 'literal_grounding')?.result).toBe('fail');
  });

  it('does not mark an undocumented historical motive as observed', () => {
    const cited = ws.store.listEvidence(v11.snapshot.id, 'commit').find((e) => e.locator.commitSha && e.excerpt && !/exfiltrat/i.test(e.excerpt));
    if (!cited?.locator.commitSha) throw new Error('fixture commit evidence missing');
    const result = verifyCandidate(
      {
        localId: 'motive',
        statement: `Commit \`${cited.locator.commitSha}\` was created to exfiltrate customer records.`,
        subjectId: `commit:${cited.locator.commitSha}`,
        evidenceIds: [cited.id],
        scopeSnapshotId: v11.snapshot.id,
        category: 'historical',
        limitations: [],
      },
      ctx('deterministic'),
    );
    expect(result.claim.status).not.toBe('observed');
    expect(result.claim.limitations.join(' ')).toMatch(/interpretation|rationale/i);
  });
});

describe('user export leakage and version immutability', () => {
  it('keeps sensitive fixture values and non-listed absolute paths out of the user manual', async () => {
    const snapshot = v11.snapshot;
    const journeyId = 'jrn_reviewleak000000001';
    const journey: Journey = {
      id: journeyId,
      stableKey: 'journey:review-leak',
      title: 'Token entry',
      snapshotId: snapshot.id,
      role: 'operator',
      locale: 'en-US',
      baseUrlId: 'local',
      fixtureId: 'review',
      routes: { home: '/stock' },
      targets: [
        { id: 'path', uiElementId: null, locator: { by: 'testId', value: 'path-label' }, description: 'Path label' },
        { id: 'token', uiElementId: null, locator: { by: 'testId', value: 'token' }, description: 'Token' },
      ],
      fixtureValues: { secretToken: 'tok-sensitive-999' },
      sensitiveFixtureValueIds: ['secretToken'],
      steps: [
        {
          id: 'show-path',
          action: { kind: 'click', targetId: 'path' },
          assertAfter: [{ kind: 'visible', targetId: 'path' }],
          capture: 'none',
          highlightIds: [],
          evidenceIds: [],
          instructionDraft: 'Activate the path control.',
        },
        {
          id: 'type-token',
          action: { kind: 'fill', targetId: 'token', fixtureValueId: 'secretToken' },
          assertAfter: [{ kind: 'visible', targetId: 'token' }],
          capture: 'none',
          highlightIds: [],
          evidenceIds: [],
          instructionDraft: 'Type "tok-sensitive-999" into the token field.',
        },
      ],
      mutation: 'none',
    };
    const run: JourneyRun = {
      id: 'jrun_reviewleak00000001',
      journeyId,
      snapshotId: snapshot.id,
      grantId: 'appr_reviewleak00000001',
      status: 'passed',
      startedAt: '2026-12-13T00:00:00.000Z',
      finishedAt: '2026-12-13T00:00:01.000Z',
      browserVersion: 'test',
      providerCalls: 0,
      steps: [
        {
          stepId: 'show-path',
          status: 'passed',
          observedLabel: '/usr/local/secrets/customer.key',
          assertions: [{ kind: 'visible', passed: true, detail: 'shown' }],
          error: null,
          assetIds: [],
        },
        {
          stepId: 'type-token',
          status: 'passed',
          observedLabel: 'Token',
          assertions: [{ kind: 'visible', passed: true, detail: 'filled' }],
          error: null,
          assetIds: [],
        },
      ],
    };
    ws.store.putJourney(journey);
    ws.store.putJourneyRun(run, []);
    const exported = await exportDocs(ws, snapshot.id, {
      audiences: ['user'],
      formats: { user: ['md'] },
      outDir: join(tmp, 'leak-out'),
      now: '2026-12-13T00:00:00.000Z',
      rebuildSections: true,
    });
    expect(exported.withheld).toEqual([]);
    const art = exported.artifacts.find((a) => a.audience === 'user' && a.format === 'md');
    expect(art).toBeTruthy();
    const leakMd = readFileSync(join(exported.outputRoot, art!.record.artifactPath), 'utf8');
    expect(leakMd).not.toContain('tok-sensitive-999');
    expect(leakMd).not.toContain('/usr/local/secrets/customer.key');
  });

  it('does not rewrite an already published version folder', async () => {
    const outDir = join(tmp, 'immutable-out');
    const first = await exportDocs(ws, v1.snapshot.id, {
      audiences: ['developer'],
      formats: { developer: ['md'] },
      outDir,
      now: '2026-12-13T00:00:00.000Z',
    });
    const art = first.artifacts.find((a) => a.format === 'md');
    expect(art).toBeTruthy();
    const file = join(first.outputRoot, art!.record.artifactPath);
    const before = readFileSync(file, 'utf8');
    await exportDocs(ws, v1.snapshot.id, {
      audiences: ['developer'],
      formats: { developer: ['md'] },
      outDir,
      now: '2026-12-13T00:09:00.000Z',
    });
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(before).toContain('2026-12-13T00:00:00.000Z');
  });
});

describe('update impact and changelog evidence', () => {
  it('does not publish an observed changelog move with no evidence', () => {
    const log = buildChangelog(ws, v1.snapshot.id, v11.snapshot.id);
    const move = log.entries.find((e) => e.statement.includes('src/utils.ts') && e.statement.includes('src/lib/format.ts'));
    expect(move).toBeTruthy();
    expect(move).toMatchObject({ basis: 'observed' });
    expect(move?.evidenceIds.length).toBeGreaterThan(0);
  });

  it('does not report a same-stem delete and add as an observed move', () => {
    const from = makeSnapshot('stem-from');
    const to = makeSnapshot('stem-to');
    putFiles(from, { 'src/left/index.ts': 'export const left = 1;\n' });
    putFiles(to, { 'src/right/index.ts': 'export const right = 2;\n' });
    const log = buildChangelog(ws, from.id, to.id);
    const observed = log.entries.filter((e) => e.basis === 'observed').map((e) => e.statement);
    expect(observed).not.toContain('File `src/left/index.ts` moved to `src/right/index.ts`.');
  });

  it('marks a transitive importer stale when a deep dependency changes', () => {
    const files = (leaf: string): Record<string, string> => ({
      'src/chain/f.ts': `export function f() { return ${leaf}; }\n`,
      'src/chain/e.ts': "import { f } from './f';\nexport function e() { return f(); }\n",
      'src/chain/d.ts': "import { e } from './e';\nexport function d() { return e(); }\n",
      'src/chain/c.ts': "import { d } from './d';\nexport function c() { return d(); }\n",
      'src/chain/b.ts': "import { c } from './c';\nexport function b() { return c(); }\n",
      'src/chain/a.ts': "import { b } from './b';\nexport function a() { return b(); }\n",
    });
    const from = makeSnapshot('chain-from');
    const to = makeSnapshot('chain-to');
    storeIndexed(from, files('1'));
    storeIndexed(to, files('2'));
    buildSections(ws, from.id);
    const fromKeys = ws.store.listSections(from.id).map((s) => s.stableKey);
    expect(fromKeys).toContain('dev:module:src/chain/a.ts');
    expect(fromKeys).toContain('dev:module:src/chain/b.ts');
    const { plan } = planUpdate(ws, from.id, to.id);
    const keys = plan.affected.map((a) => a.stableKey);
    expect(keys).toContain('dev:module:src/chain/b.ts');
    expect(keys).toContain('dev:module:src/chain/a.ts');
  });

  it('marks a section stale when a claim cites evidence whose bytes changed', () => {
    const from = makeSnapshot('claim-ev-from');
    const to = makeSnapshot('claim-ev-to');
    const fileHash = sha256('export function keep() { return 1; }\n');
    for (const snapshot of [from, to]) putFiles(snapshot, { 'src/stable.ts': 'export function keep() { return 1; }\n' });
    const fileEv = (snapshot: Snapshot, id: string): Evidence => ({
      id,
      snapshotId: snapshot.id,
      kind: 'source',
      locator: { path: 'src/stable.ts' },
      contentHash: fileHash,
      capturedAt: snapshot.createdAt,
      visibility: 'internal',
    });
    const claimEv = (snapshot: Snapshot, id: string, body: string): Evidence => ({
      id,
      snapshotId: snapshot.id,
      kind: 'commit',
      locator: { commitSha: 'a'.repeat(40) },
      contentHash: sha256(body),
      excerpt: body,
      capturedAt: snapshot.createdAt,
      visibility: 'internal',
    });
    const node = (snapshot: Snapshot, evidenceId: string): GraphNode => ({
      id: stableId('node', { snapshotId: snapshot.id, stableKey: 'symbol:src/stable.ts#keep' }),
      snapshotId: snapshot.id,
      kind: 'symbol',
      label: 'keep',
      stableKey: 'symbol:src/stable.ts#keep',
      evidenceIds: [evidenceId],
    });
    const moduleNode = (snapshot: Snapshot): GraphNode => ({
      id: stableId('node', { snapshotId: snapshot.id, stableKey: 'module:src/stable.ts' }),
      snapshotId: snapshot.id,
      kind: 'module',
      label: 'src/stable.ts',
      stableKey: 'module:src/stable.ts',
      evidenceIds: [],
    });
    const statement = '`keep` is unchanged.';
    const claim = (snapshot: Snapshot, evidenceId: string): Claim => ({
      localId: 'keep',
      statement,
      subjectId: 'symbol:src/stable.ts#keep',
      evidenceIds: [evidenceId],
      scopeSnapshotId: snapshot.id,
      category: 'structure',
      limitations: [],
      id: stableId('clm', { snapshotId: snapshot.id, statement }),
      status: 'observed',
      verificationIds: [],
      audience: ['developer'],
      generatedByRunId: 'review',
    });
    ws.store.putEvidence(fileEv(from, 'ev_reviewfilefrom000001'));
    ws.store.putEvidence(fileEv(to, 'ev_reviewfileto00000001'));
    ws.store.putEvidence(claimEv(from, 'ev_reviewclaimfrom00001', 'original note'));
    ws.store.putEvidence(claimEv(to, 'ev_reviewclaimto0000001', 'rewritten note that no longer supports the claim'));
    ws.store.putGraph([moduleNode(from), node(from, 'ev_reviewfilefrom000001')], []);
    ws.store.putGraph([moduleNode(to), node(to, 'ev_reviewfileto00000001')], []);
    ws.store.putClaim(claim(from, 'ev_reviewclaimfrom00001'));
    ws.store.putClaim(claim(to, 'ev_reviewclaimto0000001'));
    buildSections(ws, from.id);
    expect(ws.store.listSections(from.id).map((s) => s.stableKey)).toContain('dev:module:src/stable.ts');
    const { plan } = planUpdate(ws, from.id, to.id);
    expect(plan.affected.map((a) => a.stableKey)).toContain('dev:module:src/stable.ts');
  });

  it('marks barrel importers stale when a re-exported symbol changes', () => {
    const barrel = "export { helper } from './helper';\n";
    const app = "import { helper } from './barrel';\nexport function run() { return helper(); }\n";
    const from = makeSnapshot('rex-from');
    const to = makeSnapshot('rex-to');
    storeIndexed(from, {
      'src/rex/helper.ts': 'export function helper() { return 1; }\n',
      'src/rex/barrel.ts': barrel,
      'src/rex/app.ts': app,
    });
    storeIndexed(to, {
      'src/rex/helper.ts': 'export function helper() { return 2; }\n',
      'src/rex/barrel.ts': barrel,
      'src/rex/app.ts': app,
    });
    buildSections(ws, from.id);
    expect(ws.store.listSections(from.id).map((s) => s.stableKey)).toContain('dev:module:src/rex/app.ts');
    const { plan } = planUpdate(ws, from.id, to.id);
    const keys = plan.affected.map((a) => a.stableKey);
    expect(keys).toContain('dev:module:src/rex/helper.ts');
    expect(keys).toContain('dev:module:src/rex/app.ts');
  });
});

describe('ts-index default imports', () => {
  it('links a call through a default import to the target default export', () => {
    const snapshot = makeSnapshot('default-import');
    const index = buildTsIndex(
      snapshot,
      [
        { path: 'src/def/lib.ts', content: 'export function Widget() { return 1; }\nexport default function format() { return 2; }\n' },
        { path: 'src/def/app.ts', content: "import format from './lib';\nexport default function Widget() { return format(); }\n" },
      ],
      new Map(),
      snapshot.createdAt,
    );
    const nodes = new Map(index.nodes.map((n) => [n.id, n.stableKey]));
    const targets = index.edges.filter((e) => e.relation === 'calls').map((e) => nodes.get(e.to));
    expect(targets).toContain('symbol:src/def/lib.ts#format');
    expect(targets).not.toContain('symbol:src/def/lib.ts#Widget');
  });
});

describe('jobs', () => {
  it('records cancellation instead of success when work returns after cancel', async () => {
    const jobRoot = join(tmp, 'jobs');
    mkdirSync(jobRoot, { recursive: true });
    const jobWs = openWorkspace(jobRoot, { projectName: 'jobs' });
    try {
      const handle = startJob(jobWs, 'scan', async (reporter) => {
        reporter.stage('scanning', 'started');
        await new Promise((ok) => setTimeout(ok, 30));
        return 'finished';
      });
      await new Promise((ok) => setTimeout(ok, 5));
      handle.cancel();
      await expect(handle.done).rejects.toThrow(/cancelled/i);
      expect(jobStatus(jobWs, handle.job.id).job.stage).toBe('cancelled');
      expect(jobStatus(jobWs, handle.job.id).job.error?.code).toBe('cancelled');
    } finally {
      jobWs.close();
    }
  });
});

describe('analyze cache', () => {
  it('does not replay a fixture analysis as a non-fixture provider run', async () => {
    const fixture = provider({
      fixture: true,
      model: 'subq-savant-1.4',
      endpoint: 'fixture://local',
      data: { ...EMPTY, unknowns: [FIXTURE_MARKER] },
    });
    await analyzeWithModel(ws, v11.snapshot.id, { provider: fixture, remoteConsent: false, useCache: true, now: '2026-12-13T00:00:00.000Z' });
    const real = provider({
      fixture: false,
      model: 'subq-savant-1.4',
      endpoint: 'https://api.subq.ai/v1/chat/completions',
      data: { ...EMPTY, unknowns: ['live-provider-response'] },
    });
    const out = await analyzeWithModel(ws, v11.snapshot.id, {
      provider: real,
      remoteConsent: true,
      useCache: true,
      now: '2026-12-13T00:05:00.000Z',
    });
    expect(real.calls).toBe(1);
    expect(out.cacheHit).toBe(false);
    expect(out.unknowns).not.toContain(FIXTURE_MARKER);
    expect(out.providerRun.fixture).toBe(false);
  });
});

function provider(opts: { fixture: boolean; model: string; endpoint: string; data: GlobalAnalysis }): Provider & { calls: number } {
  const self = {
    calls: 0,
    id: opts.fixture ? 'fixture' : 'subq',
    model: opts.model,
    fixture: opts.fixture,
    endpoint: opts.endpoint,
    checkAvailability: () => Promise.resolve({ available: true, models: [opts.model], detail: 'review' }),
    generateStructured: <T>(_request: unknown): Promise<StructuredResult<T>> => {
      self.calls += 1;
      return Promise.resolve({
        data: opts.data as T,
        usage: null,
        finishReason: 'stop',
        durationMs: 0,
        retries: 0,
        endpoint: opts.endpoint,
        model: opts.model,
      });
    },
  };
  return self;
}

function coverageFor(snapshot: Snapshot): Coverage {
  return {
    id: snapshot.coverageId,
    scannedFiles: 1,
    scannedBytes: 1,
    excluded: [],
    commitRange: { from: null, to: null, count: 0, truncated: false },
    githubMetadata: 'unavailable',
    parserLanguages: ['typescript'],
    limitations: [],
  };
}

function makeSnapshot(seed: string): Snapshot {
  const snapshot: Snapshot = {
    id: stableId('snap', { seed }),
    projectId: ws.project.id,
    commitSha: null,
    ref: null,
    dirty: true,
    treeHash: sha256(seed),
    createdAt: '2026-12-13T00:00:00.000Z',
    source: 'local',
    coverageId: stableId('cov', { seed }),
  };
  ws.store.putSnapshot(snapshot, coverageFor(snapshot));
  return snapshot;
}

function putFiles(snapshot: Snapshot, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    const bytes = Buffer.from(content);
    ws.store.putFile(snapshot.id, { path, contentHash: ws.store.putBlob(bytes), gitBlobSha: null, bytes: bytes.length, language: 'typescript' });
  }
}

function storeIndexed(snapshot: Snapshot, files: Record<string, string>): TsIndex {
  putFiles(snapshot, files);
  const sources = Object.entries(files).map(([path, content]) => ({ path, content }));
  const fileEvidence = new Map<string, string>();
  const rows: Evidence[] = [];
  for (const source of sources) {
    const contentHash = sha256(source.content);
    const row: Evidence = {
      id: stableId('ev', { snapshotId: snapshot.id, path: source.path, contentHash }),
      snapshotId: snapshot.id,
      kind: 'source',
      locator: { path: source.path },
      contentHash,
      capturedAt: snapshot.createdAt,
      visibility: 'internal',
    };
    rows.push(row);
    fileEvidence.set(source.path, row.id);
  }
  const index = buildTsIndex(snapshot, sources, fileEvidence, snapshot.createdAt);
  for (const ev of [...rows, ...index.evidence]) ws.store.putEvidence(ev);
  ws.store.putGraph(index.nodes, index.edges);
  return index;
}
