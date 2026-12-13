import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupInventoryFixture } from '../../../../scripts/fixture-setup.ts';
import type { GlobalAnalysis } from '../analysis/global.js';
import { FixtureProvider } from '../provider/fixture.js';
import { SubqProvider } from '../provider/subq.js';
import { analyzeWithModel } from './analyze.js';
import { executeScan, planScan, type ScanOutcome } from './scan.js';
import { openWorkspace, type Workspace } from './workspace.js';

// LABELED FIXTURE RESPONSE (not model output): exercises the verifier on known-good and known-bad candidates.
const RESPONSE: GlobalAnalysis = {
  features: [{ key: 'stock-entry', title: 'Stock entry', moduleStableKeys: ['module:src/inventory.ts', 'module:src/pages/StockEntry.tsx'], claimLocalIds: ['c1', 'c2'] }],
  claims: [
    { localId: 'c1', statement: '`addStock` rejects quantities that `validateQuantity` reports as invalid.', subjectId: 'symbol:src/inventory.ts#addStock', category: 'behavior', citations: [{ path: 'src/inventory.ts', lineStart: 12, lineEnd: 16 }], evidenceIds: [], limitations: [] },
    { localId: 'c2', statement: 'Quantities must be "at least 1".', subjectId: 'symbol:src/inventory.ts#validateQuantity', category: 'behavior', citations: [{ path: 'src/inventory.ts', lineStart: 3, lineEnd: 9 }], evidenceIds: [], limitations: [] },
    { localId: 'c3', statement: '`addStock` writes to `localStorage`.', subjectId: 'symbol:src/inventory.ts#addStock', category: 'behavior', citations: [{ path: 'src/inventory.ts', lineStart: 12, lineEnd: 22 }], evidenceIds: [], limitations: [] },
    { localId: 'c4', statement: 'Cites a line that does not exist.', subjectId: 'symbol:src/inventory.ts#addStock', category: 'behavior', citations: [{ path: 'src/inventory.ts', lineStart: 400, lineEnd: 401 }], evidenceIds: [], limitations: [] },
    { localId: 'c5', statement: 'Cites a file outside the snapshot.', subjectId: 'symbol:src/inventory.ts#addStock', category: 'behavior', citations: [{ path: '.env', lineStart: 1, lineEnd: 1 }], evidenceIds: [], limitations: [] },
  ],
  edges: [
    { fromStableKey: 'symbol:src/inventory.ts#totalUnits', toStableKey: 'symbol:src/inventory.ts#validateQuantity', relation: 'calls', citations: [{ path: 'src/inventory.ts', lineStart: 24, lineEnd: 26 }] },
  ],
  unknowns: ['Persistence layer is not visible in this snapshot.'],
};

let tmp: string;
let ws: Workspace;
let scan: ScanOutcome;

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'doc-kun-analyze-'));
  const fx = setupInventoryFixture({ dir: join(tmp, 'repo') });
  ws = openWorkspace(tmp, { projectName: 'analyze' });
  scan = await executeScan(ws, await planScan(ws, { kind: 'local', path: fx.repoPath, ref: 'v1.1.0' }));
}, 120_000);
afterAll(() => {
  ws?.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe('analyzeWithModel', () => {
  it('refuses to send content to a real provider without explicit remote consent', async () => {
    const provider = new SubqProvider({ apiKey: 'not-a-real-key-not-used' });
    await expect(analyzeWithModel(ws, scan.snapshot.id, { provider, remoteConsent: false })).rejects.toMatchObject({ code: 'approval_required' });
  });

  it('verifies model candidates: grounded → inferred, ungrounded/invalid → not published', async () => {
    const provider = new FixtureProvider(() => RESPONSE, 'I_UNDERSTAND_THIS_IS_A_FIXTURE');
    const out = await analyzeWithModel(ws, scan.snapshot.id, { provider, remoteConsent: false, now: '2026-12-13T00:00:00.000Z' });
    expect(out.providerRun.fixture).toBe(true);
    expect(out.cacheHit).toBe(false);
    const claims = ws.store.listClaims(scan.snapshot.id).filter((c) => c.generatedByRunId === out.providerRun.id);
    const byText = (t: string) => claims.find((c) => c.statement.includes(t));
    expect(byText('rejects quantities')?.status).toBe('inferred');
    expect(byText('at least 1')?.status).toBe('inferred');
    expect(byText('localStorage')?.status).not.toMatch(/observed|inferred/);
    expect(claims.every((c) => c.status !== 'observed')).toBe(true);
    expect(out.invalidCitations.map((i) => i.localId).sort()).toEqual(['c4', 'c5']);
    expect(out.edges.accepted).toBe(0);
    expect(out.features).toHaveLength(1);
    expect(out.unknowns).toEqual(RESPONSE.unknowns);
  });

  it('serves an identical request from cache without calling the provider again', async () => {
    const provider = new FixtureProvider(() => RESPONSE, 'I_UNDERSTAND_THIS_IS_A_FIXTURE');
    const out = await analyzeWithModel(ws, scan.snapshot.id, { provider, remoteConsent: false });
    expect(out.cacheHit).toBe(true);
    expect(provider.calls).toBe(0);
  });
});
