import type { ProviderRun } from '@doc-kun/contracts';
import type { Store } from '../store/store.js';

/** What one SubQ Savant request cost, as the provider reported it. */
export interface SavantRequest {
  id: string;
  snapshotId: string;
  model: string;
  fixture: boolean;
  startedAt: string;
  durationMs: number;
  estimatedInputTokens: number;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  finishReason: string | null;
  cacheHit: boolean;
  retries: number;
  error: string | null;
}

function request(r: ProviderRun): SavantRequest {
  return {
    id: r.id,
    snapshotId: r.snapshotId,
    model: r.model,
    fixture: r.fixture,
    startedAt: r.startedAt,
    durationMs: r.durationMs,
    estimatedInputTokens: r.estimatedInputTokens,
    inputTokens: r.usage?.inputTokens ?? null,
    outputTokens: r.usage?.outputTokens ?? null,
    totalTokens: r.usage?.totalTokens ?? null,
    finishReason: r.finishReason,
    cacheHit: r.cacheHit,
    retries: r.retries,
    error: r.error,
  };
}

/** Every Savant analysis request recorded for a snapshot (or all snapshots), oldest first. */
export function savantRequests(store: Store, snapshotId?: string): SavantRequest[] {
  return store
    .listProviderRuns(snapshotId)
    .filter((r) => r.task === 'global')
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
    .map(request);
}

/**
 * The request whose claims the snapshot's guides use: the latest one that finished without an
 * error. Its input tokens are the context SubQ read in that single request.
 */
export function savantUsage(store: Store, snapshotId: string): (SavantRequest & { requests: number }) | null {
  const all = savantRequests(store, snapshotId);
  const latest = all.filter((r) => !r.error).at(-1);
  return latest ? { ...latest, requests: all.length } : null;
}
