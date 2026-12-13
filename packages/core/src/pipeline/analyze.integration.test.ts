/**
 * LIVE SubQ Savant integration (opt-in): runs only when SUBQ_API_KEY is set.
 * Remote-processing consent basis: the corpus is the synthetic inventory fixture created by
 * scripts/fixture-setup.ts (no user data); the fake .env secret is excluded by policy before sending.
 * Writes an honest run record to benchmarks/results/ (no key, no prompt text).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { setupInventoryFixture } from '../../../../scripts/fixture-setup.ts';
import { SubqProvider } from '../provider/subq.js';
import { analyzeWithModel } from './analyze.js';
import { exportDocs } from './export.js';
import { executeScan, planScan } from './scan.js';
import { openWorkspace } from './workspace.js';

const live = Boolean(process.env['SUBQ_API_KEY']);
const resultsDir = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..', '..', 'benchmarks', 'results');
const tmp = mkdtempSync(join(tmpdir(), 'doc-kun-live-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe.skipIf(!live)('live SubQ analysis of the inventory fixture', () => {
  it('produces verified, evidence-cited candidates and an honest run record', { timeout: 1_500_000 }, async () => {
    const fx = setupInventoryFixture({ dir: join(tmp, 'repo') });
    const ws = openWorkspace(tmp, { projectName: 'Inventory App' });
    try {
      const planned = await planScan(ws, { kind: 'local', path: fx.repoPath, ref: 'v1.1.0' });
      const scan = await executeScan(ws, planned);
      const provider = new SubqProvider();
      const availability = await provider.checkAvailability();
      expect(availability.available).toBe(true);
      const startedAt = new Date().toISOString();
      const out = await analyzeWithModel(ws, scan.snapshot.id, { provider, remoteConsent: true, useCache: false });
      const claims = ws.store.listClaims(scan.snapshot.id).filter((c) => c.generatedByRunId === out.providerRun.id);
      const exported = await exportDocs(ws, scan.snapshot.id, { audiences: ['developer'], formats: { developer: ['md'] } });
      const record = {
        kind: 'live-analysis',
        target: 'fixture:inventory-app@v1.1.0 (synthetic)',
        commitSha: scan.snapshot.commitSha,
        startedAt,
        model: out.providerRun.model,
        reasoningEffort: ws.config.ai.reasoningEffort ?? 'provider default (high)',
        promptVersion: out.providerRun.promptVersion,
        endpoint: out.providerRun.endpoint,
        fixtureProvider: out.providerRun.fixture,
        estimatedInputTokens: out.providerRun.estimatedInputTokens,
        usage: out.providerRun.usage,
        durationMs: out.providerRun.durationMs,
        retries: out.providerRun.retries,
        finishReason: out.providerRun.finishReason,
        includedEvidence: out.providerRun.includedEvidenceCount,
        proposedClaims: out.proposed,
        statusCounts: out.statusCounts,
        invalidCitations: out.invalidCitations,
        features: out.features.map((f) => ({ key: f.key, title: f.title, claims: f.claimIds.length })),
        edges: out.edges,
        unknowns: out.unknowns,
        claims: claims.map((c) => ({
          status: c.status,
          category: c.category,
          subject: c.subjectId,
          statement: c.statement,
          evidence: c.evidenceIds.length,
          failedChecks: ws.store.listVerifications(c.id).filter((v) => v.result === 'fail').map((v) => `${v.check}: ${v.detail}`),
        })),
        exportedDeveloperMarkdown: exported.artifacts.map((a) => a.record.artifactPath),
      };
      mkdirSync(resultsDir, { recursive: true });
      writeFileSync(join(resultsDir, `live-analysis-fixture-${startedAt.replace(/[:.]/g, '-')}.json`), `${JSON.stringify(record, null, 2)}\n`);
      expect(out.providerRun.fixture).toBe(false);
      expect(out.providerRun.error).toBeNull();
      expect(out.proposed).toBeGreaterThan(0);
      expect(claims.every((c) => c.status !== 'observed')).toBe(true);
      expect(claims.filter((c) => c.status === 'inferred').every((c) => c.evidenceIds.length > 0)).toBe(true);
    } finally {
      ws.close();
    }
  });
});
