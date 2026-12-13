#!/usr/bin/env node
/**
 * Live dogfood: run the SubQ global analysis on doc-kun's own repository and write an honest
 * run record (no key, no prompt text, no model output beyond claim statements).
 *
 * Usage: node benchmarks/dogfood-live.mjs --commit <sha-prefix> --consent-remote
 * Requires: `pnpm build`, SUBQ_API_KEY, and a stored snapshot from `doc-kun scan --ref <ref>`
 * in this repository's own .doc-kun workspace. Review `doc-kun scan --dry-run` first: this
 * sends the listed scope (after exclusions and secret redaction) to SubQ.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const core = await import(pathToFileURL(join(root, 'packages/core/dist/index.js')).href);
const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const commit = arg('--commit');
if (!commit || !/^[0-9a-f]{7,40}$/.test(commit)) throw new Error('--commit <sha-prefix> is required');
if (!args.includes('--consent-remote')) throw new Error('Refusing to send repository content without --consent-remote');
if (!process.env.SUBQ_API_KEY) throw new Error('SUBQ_API_KEY is not set');

const ws = core.openWorkspace(root);
try {
  const snapshot = ws.store.listSnapshots(ws.project.id).find((s) => s.commitSha?.startsWith(commit) && !s.dirty);
  if (!snapshot) throw new Error(`No clean stored snapshot for commit ${commit}; run doc-kun scan first`);
  const provider = new core.SubqProvider();
  const availability = await provider.checkAvailability();
  if (!availability.available) throw new Error(`SubQ model unavailable: ${JSON.stringify(availability)}`);
  const startedAt = new Date().toISOString();
  const out = await core.analyzeWithModel(ws, snapshot.id, { provider, remoteConsent: true, useCache: false });
  const claims = ws.store.listClaims(snapshot.id).filter((c) => c.generatedByRunId === out.providerRun.id);
  const record = {
    kind: 'live-analysis',
    target: 'dogfood:doc-kun (own repository)',
    consentBasis: 'Repository owner instructed running doc-kun on its own repository with real SubQ; scope reviewed via scan --dry-run (benchmarks/results excluded; env files excluded; secrets redacted).',
    commitSha: snapshot.commitSha,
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
    error: out.providerRun.error,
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
  };
  const dir = join(root, 'benchmarks', 'results');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `live-analysis-dogfood-${startedAt.replace(/[:.]/g, '-')}.json`);
  writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
  console.log(JSON.stringify({ file, proposed: out.proposed, statusCounts: out.statusCounts, usage: out.providerRun.usage, durationMs: out.providerRun.durationMs, error: out.providerRun.error }));
} finally {
  ws.close();
}
