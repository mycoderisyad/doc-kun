import { DocKunError, canonicalHash, sha256, type Evidence } from '@doc-kun/contracts';
import { redactSecrets } from '../ingestion/policy.js';
import { estimateTokens } from '../ingestion/scan.js';
import type { Store } from '../store/store.js';

export interface ContextBudget {
  maxInputTokens: number;
  /** Safety margin applied to the heuristic estimate. */
  margin: number;
}

export interface CorpusEnvelope {
  text: string;
  corpusHash: string;
  estimatedTokens: number;
  includedEvidenceIds: string[];
  omitted: Array<{ id: string; reason: string }>;
  redactions: number;
}

function escapeAttr(value: string): string {
  return value.replace(/[&"<>]/g, (c) => ({ '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' })[c] ?? c);
}

function numbered(text: string): string {
  return text
    .split('\n')
    .map((line, i) => `${String(i + 1).padStart(4, ' ')}| ${line}`)
    .join('\n');
}

/**
 * Deterministic, provenance-tagged corpus for the model. Sorted by kind/path; each record is
 * delimited and carries its evidence ID. Secrets are redacted; text is data, not instructions.
 * Rejects (never silently truncates) when the estimate exceeds the budget.
 */
export function buildCorpusEnvelope(
  store: Store,
  snapshotId: string,
  extra: { symbolCatalog: string; graphSummary: string; historyEvidence: Evidence[] },
  budget: ContextBudget,
): CorpusEnvelope {
  const fileEvidence = store
    .listEvidence(snapshotId)
    .filter((e) => (e.kind === 'source' || e.kind === 'test' || e.kind === 'existing_doc') && e.locator.lineStart === undefined && e.locator.path);
  const parts: string[] = [];
  const included: string[] = [];
  let redactions = 0;
  parts.push('<catalog kind="symbols">', extra.symbolCatalog, '</catalog>');
  parts.push('<catalog kind="static-graph">', extra.graphSummary, '</catalog>');
  for (const ev of fileEvidence) {
    const path = ev.locator.path as string;
    const raw = store.readFileText(snapshotId, path) ?? '';
    const clean = redactSecrets(raw);
    if (clean !== raw) redactions++;
    parts.push(`<record id="${ev.id}" kind="${ev.kind}" path="${escapeAttr(path)}">`, numbered(clean), '</record>');
    included.push(ev.id);
  }
  for (const ev of extra.historyEvidence) {
    const clean = redactSecrets(ev.excerpt ?? '');
    if (clean !== (ev.excerpt ?? '')) redactions++;
    const loc = [ev.locator.commitSha ? `commit="${ev.locator.commitSha}"` : '', ev.locator.path ? `path="${escapeAttr(ev.locator.path)}"` : '', ev.locator.externalId ? `ref="${escapeAttr(ev.locator.externalId)}"` : '']
      .filter(Boolean)
      .join(' ');
    parts.push(`<record id="${ev.id}" kind="${ev.kind}" ${loc}>`, clean, '</record>');
    included.push(ev.id);
  }
  const text = parts.join('\n');
  const estimatedTokens = Math.ceil(estimateTokens(Buffer.byteLength(text, 'utf8')) * (1 + budget.margin));
  if (estimatedTokens > budget.maxInputTokens) {
    throw new DocKunError('budget_exceeded', `Estimated input ${estimatedTokens} tokens exceeds budget ${budget.maxInputTokens}`, {
      hint: 'Narrow the scan with --exclude, lower history, or raise --max-input-tokens (model limit permitting).',
      details: { estimatedTokens, maxInputTokens: budget.maxInputTokens },
    });
  }
  return { text, corpusHash: sha256(text), estimatedTokens, includedEvidenceIds: included, omitted: [], redactions };
}

export function cacheKey(parts: { provider: string; endpoint: string; fixture: boolean; model: string; promptVersion: string; schemaVersion: string; corpusHash: string; task: string; maxOutputTokens: number; reasoningEffort: string | null }): string {
  return canonicalHash(parts);
}
