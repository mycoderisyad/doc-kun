import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { sha256, stableId, type Coverage, type Snapshot } from '@doc-kun/contracts';
import { openWorkspace, type Workspace } from '../pipeline/workspace.js';

let dir: string;
let ws: Workspace;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'doc-kun-store-'));
  ws = openWorkspace(dir, { projectName: 'Store test' });
});
afterEach(() => {
  ws.close();
  rmSync(dir, { recursive: true, force: true });
});

function snapshot(seed: string, extra: Partial<Snapshot> = {}): [Snapshot, Coverage] {
  const s: Snapshot = {
    id: stableId('snap', { seed }),
    projectId: ws.project.id,
    commitSha: 'a'.repeat(40),
    ref: 'main',
    dirty: false,
    treeHash: sha256(seed),
    createdAt: '2026-12-13T00:00:00.000Z',
    source: 'local',
    coverageId: stableId('cov', { seed }),
    ...extra,
  };
  const c: Coverage = {
    id: s.coverageId,
    scannedFiles: 0,
    scannedBytes: 0,
    excluded: [],
    commitRange: { from: null, to: null, count: 0, truncated: false },
    githubMetadata: 'unavailable',
    parserLanguages: [],
    limitations: [],
  };
  return [s, c];
}

it('keeps a recorded snapshot, but lets an unpublished one learn its ref kind on rescan', () => {
  const [old, cov] = snapshot('one');
  ws.store.putSnapshot(old, cov);
  ws.store.putSnapshot({ ...old, refKind: 'branch', createdAt: '2026-12-14T00:00:00.000Z' }, cov);
  expect(ws.store.getSnapshot(old.id)).toEqual({ ...old, refKind: 'branch' });
});

it('never changes the ref kind of a snapshot that already has exports', () => {
  const [old, cov] = snapshot('two');
  ws.store.putSnapshot(old, cov);
  ws.store.putExport({
    id: stableId('exp', { seed: 'two' }),
    snapshotId: old.id,
    audience: 'developer',
    format: 'html',
    artifactPath: 'main/developer/site/index.html',
    artifactHash: sha256('x'),
    sectionIds: [],
    createdAt: '2026-12-13T00:00:00.000Z',
    state: 'published',
  });
  ws.store.putSnapshot({ ...old, refKind: 'branch' }, cov);
  expect(ws.store.getSnapshot(old.id)?.refKind).toBeUndefined();
});

it('reports the Savant request the guides use, with the token counts SubQ returned', async () => {
  const { savantRequests, savantUsage } = await import('../pipeline/usage.js');
  const [s, cov] = snapshot('three');
  ws.store.putSnapshot(s, cov);
  expect(savantUsage(ws.store, s.id)).toBeNull();
  const run = (n: number, startedAt: string, error: string | null) => ({
    id: stableId('prun', { n }),
    projectId: ws.project.id,
    snapshotId: s.id,
    task: 'global',
    provider: 'subq',
    model: 'subq-savant-1.4',
    endpoint: 'https://api.subq.ai/v1/chat/completions',
    fixture: false,
    promptVersion: 'global-analysis/6',
    schemaVersion: 'global-candidates/2',
    promptHash: sha256('p' + n),
    corpusHash: sha256('c' + n),
    estimatedInputTokens: 600_000,
    usage: error ? null : { inputTokens: 478_673, outputTokens: 112_338, totalTokens: 591_011 },
    durationMs: 1_098_571,
    retries: 0,
    cacheHit: false,
    finishReason: error ? null : 'stop',
    error,
    includedEvidenceCount: 239,
    excludedEvidenceCount: 0,
    startedAt,
  });
  ws.store.putProviderRun(run(1, '2026-12-13T15:00:00.000Z', null));
  ws.store.putProviderRun(run(2, '2026-12-13T16:00:00.000Z', 'provider_failure'));
  expect(savantRequests(ws.store, s.id).map((r) => r.error)).toEqual([null, 'provider_failure']);
  expect(savantUsage(ws.store, s.id)).toMatchObject({ requests: 2, inputTokens: 478_673, outputTokens: 112_338, finishReason: 'stop' });
});
