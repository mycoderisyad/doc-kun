import { DocKunError, canonicalHash, stableId, type GraphEdge, type GraphNode, type ProviderRun } from '@doc-kun/contracts';
import {
  GLOBAL_JSON_SCHEMA,
  GLOBAL_PROMPT_VERSION,
  GLOBAL_SCHEMA_VERSION,
  GLOBAL_TASK,
  GlobalAnalysis,
  SYSTEM_BASELINE,
  mintCandidates,
} from '../analysis/global.js';
import { storeVerified, verifyCandidate } from '../evidence/verifier.js';
import { buildCorpusEnvelope, cacheKey, summarizeGraph, type CorpusEnvelope } from '../provider/context.js';
import { estimateTokens } from '../ingestion/scan.js';
import type { Provider } from '../provider/provider.js';
import type { Workspace } from './workspace.js';

export interface AnalyzeOptions {
  provider: Provider;
  /** Explicit consent to transmit the scanned scope to the remote provider. */
  remoteConsent: boolean;
  maxInputTokens?: number;
  maxOutputTokens?: number;
  reasoningEffort?: 'low' | 'high' | 'max';
  useCache?: boolean;
  signal?: AbortSignal;
  now?: string;
}

export interface AnalyzeOutcome {
  providerRun: ProviderRun;
  cacheHit: boolean;
  proposed: number;
  invalidCitations: Array<{ localId: string; statement: string; reason: string }>;
  statusCounts: { observed: number; inferred: number; unverified: number; rejected: number };
  features: Array<{ key: string; title: string; nodeId: string; claimIds: string[] }>;
  /** alreadyObserved: proposals identical to a statically observed edge (kept as observed). */
  edges: { proposed: number; accepted: number; unresolved: number; alreadyObserved: number };
  unknowns: string[];
}

/** The corpus the model would receive for a snapshot, built exactly as the analysis builds it. */
export function analysisEnvelope(store: Workspace['store'], snapshotId: string, maxInputTokens: number): CorpusEnvelope {
  const { symbolCatalog, graphSummary } = summarizeGraph(store.listNodes(snapshotId), store.listEdges(snapshotId));
  const historyEvidence = store.listEvidence(snapshotId).filter((e) => e.kind === 'commit' || e.kind === 'release' || e.kind === 'pr' || e.kind === 'issue');
  return buildCorpusEnvelope(store, snapshotId, { symbolCatalog, graphSummary, historyEvidence }, { maxInputTokens, margin: 0.15 });
}

/** Estimated request size in tokens (same heuristic and margin as the budget check), nothing is sent. */
export function estimateAnalysisRequest(store: Workspace['store'], snapshotId: string): number {
  return analysisEnvelope(store, snapshotId, Number.POSITIVE_INFINITY).estimatedTokens + Math.ceil(estimateTokens(Buffer.byteLength(GLOBAL_TASK + SYSTEM_BASELINE, 'utf8')) * 1.15);
}

/**
 * Global Savant pass over the whole sanitized corpus. The model proposes
 * candidates; the deterministic verifier decides what is stored and how it is labeled.
 */
export async function analyzeWithModel(ws: Workspace, snapshotId: string, opts: AnalyzeOptions): Promise<AnalyzeOutcome> {
  const store = ws.store;
  const snapshot = store.getSnapshot(snapshotId);
  if (!snapshot) throw new DocKunError('not_found', `Unknown snapshot ${snapshotId}`);
  if (!opts.provider.fixture && !opts.remoteConsent) {
    throw new DocKunError('approval_required', 'Sending repository content to SubQ requires explicit consent', {
      hint: 'Review `doc-kun scan --dry-run` output, then re-run with --consent-remote.',
    });
  }
  const now = opts.now ?? new Date().toISOString();
  const nodes = store.listNodes(snapshotId);
  const edges = store.listEdges(snapshotId);
  const envelope = analysisEnvelope(store, snapshotId, opts.maxInputTokens ?? ws.config.ai.maxInputTokens);
  const maxOutputTokens = opts.maxOutputTokens ?? ws.config.ai.maxOutputTokens;
  const reasoningEffort = opts.reasoningEffort ?? ws.config.ai.reasoningEffort ?? null;
  const user = `Snapshot: ${snapshotId} (commit ${snapshot.commitSha ?? 'none'}, ref ${snapshot.ref ?? 'none'}, dirty=${snapshot.dirty})\n\n${GLOBAL_TASK}\n\n<corpus>\n${envelope.text}\n</corpus>`;
  // Provider identity is part of the key: a fixture response must never replay as a real run.
  const key = cacheKey({ provider: opts.provider.id, endpoint: opts.provider.endpoint, fixture: opts.provider.fixture, model: opts.provider.model, promptVersion: GLOBAL_PROMPT_VERSION, schemaVersion: GLOBAL_SCHEMA_VERSION, corpusHash: envelope.corpusHash, task: 'global', maxOutputTokens, reasoningEffort });
  const promptHash = canonicalHash({ system: SYSTEM_BASELINE, task: GLOBAL_TASK, schema: GLOBAL_JSON_SCHEMA });
  const runId = stableId('prun', { key, provider: opts.provider.id, at: now });

  let analysis: GlobalAnalysis;
  let cacheHit = false;
  let usage: ProviderRun['usage'] = null;
  let durationMs = 0;
  let retries = 0;
  let finishReason: string | null = null;
  let error: string | null = null;
  let endpoint = opts.provider.endpoint;
  let model = opts.provider.model;
  const cached = opts.useCache !== false ? store.getCached(key) : null;
  const started = Date.now();
  try {
    if (cached) {
      analysis = GlobalAnalysis.parse(JSON.parse(cached.json));
      cacheHit = true;
    } else {
      const result = await opts.provider.generateStructured(
        {
          task: 'global',
          system: SYSTEM_BASELINE,
          user,
          schemaName: 'doc_kun_global_candidates',
          jsonSchema: GLOBAL_JSON_SCHEMA,
          validator: GlobalAnalysis,
          maxOutputTokens,
          ...(reasoningEffort ? { reasoningEffort } : {}),
        },
        opts.signal,
      );
      analysis = result.data;
      usage = result.usage;
      durationMs = result.durationMs;
      retries = result.retries;
      finishReason = result.finishReason;
      endpoint = result.endpoint;
      model = result.model;
    }
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
    durationMs = Date.now() - started;
    store.putProviderRun(makeRun());
    throw e;
  }

  function makeRun(): ProviderRun {
    return {
      id: runId,
      projectId: ws.project.id,
      snapshotId,
      task: 'global',
      provider: opts.provider.id,
      model,
      endpoint,
      fixture: opts.provider.fixture,
      promptVersion: GLOBAL_PROMPT_VERSION,
      schemaVersion: GLOBAL_SCHEMA_VERSION,
      promptHash,
      corpusHash: envelope.corpusHash,
      estimatedInputTokens: envelope.estimatedTokens,
      usage,
      durationMs,
      retries,
      cacheHit,
      finishReason,
      error,
      includedEvidenceCount: envelope.includedEvidenceIds.length,
      excludedEvidenceCount: envelope.omitted.length,
      startedAt: now,
    };
  }
  const providerRun = makeRun();
  store.putProviderRun(providerRun);
  if (!cacheHit) store.putCached(key, runId, JSON.stringify(analysis));

  // Mint evidence from citations, verify, store.
  const minted = mintCandidates(store, snapshot, analysis, now);
  store.transaction(() => {
    for (const ev of minted.minted) store.putEvidence(ev);
  });
  const knownSubjects = new Set(nodes.map((n) => n.stableKey));
  for (const f of analysis.features) knownSubjects.add(`feature:${f.key}`);
  // A file without a module node (README, manifests, CI or config) is cited as path:<file>.
  for (const path of envelope.includedPaths) knownSubjects.add(`path:${path}`);
  const verified = minted.candidates.map((c) => verifyCandidate(c, { store, snapshotId, runId, origin: 'model', knownSubjects }));
  storeVerified(store, verified);
  const statusCounts = { observed: 0, inferred: 0, unverified: 0, rejected: minted.invalid.length };
  for (const v of verified) statusCounts[v.claim.status]++;
  const claimIdByLocal = new Map(verified.map((v) => [v.claim.localId, v.claim]));

  // Features become graph nodes; edges to modules are 'documents' links (inferred grouping).
  const nodeByKey = new Map(nodes.map((n) => [n.stableKey, n]));
  const newNodes: GraphNode[] = [];
  const newEdges: GraphEdge[] = [];
  const features: AnalyzeOutcome['features'] = [];
  for (const f of analysis.features) {
    const stableKey = `feature:${f.key}`;
    const claims = f.claimLocalIds.map((id) => claimIdByLocal.get(id)).filter((c) => c !== undefined && c.status !== 'rejected');
    const evidenceIds = [...new Set(claims.flatMap((c) => c?.evidenceIds ?? []))];
    const id = stableId('node', { snapshotId, stableKey });
    newNodes.push({ id, snapshotId, kind: 'feature', label: f.title, stableKey, evidenceIds });
    for (const modKey of f.moduleStableKeys) {
      const mod = nodeByKey.get(modKey);
      if (!mod) continue;
      newEdges.push({ id: stableId('edge', { snapshotId, from: id, to: mod.id, relation: 'depends_on' }), snapshotId, from: id, to: mod.id, relation: 'depends_on', status: 'inferred', evidenceIds: mod.evidenceIds });
    }
    features.push({ key: f.key, title: f.title, nodeId: id, claimIds: claims.map((c) => c?.id ?? '').filter(Boolean) });
  }

  // Model-proposed edges: never 'observed'. Accept as inferred only if both ends exist, the
  // citations are valid, and the target's name literally occurs in the cited lines.
  let accepted = 0;
  let unresolved = 0;
  let alreadyObserved = 0;
  const existing = new Set(edges.map((e) => `${e.from}|${e.to}|${e.relation}`));
  for (const proposal of analysis.edges) {
    const from = nodeByKey.get(proposal.fromStableKey);
    const to = nodeByKey.get(proposal.toStableKey);
    if (!from || !to) {
      unresolved++;
      continue;
    }
    if (existing.has(`${from.id}|${to.id}|${proposal.relation}`)) {
      alreadyObserved++; // already observed statically
      continue;
    }
    const name = proposal.toStableKey.split('#').pop()?.split('/').pop()?.replace(/\.[a-z]+$/, '') ?? '';
    const cited = proposal.citations.map((c) => {
      const text = store.readFileText(snapshotId, c.path);
      if (text === null) return null;
      const lines = text.split('\n');
      if (c.lineStart < 1 || c.lineEnd < c.lineStart || c.lineEnd > lines.length) return null;
      return lines.slice(c.lineStart - 1, c.lineEnd).join('\n');
    });
    if (cited.length === 0 || cited.some((t) => t === null) || !cited.some((t) => t !== null && name !== '' && t.includes(name))) {
      unresolved++;
      continue;
    }
    accepted++;
    newEdges.push({
      id: stableId('edge', { snapshotId, from: from.id, to: to.id, relation: proposal.relation }),
      snapshotId,
      from: from.id,
      to: to.id,
      relation: proposal.relation,
      status: 'inferred',
      evidenceIds: [],
    });
  }
  store.putGraph(newNodes, newEdges);
  return {
    providerRun,
    cacheHit,
    proposed: analysis.claims.length,
    invalidCitations: minted.invalid,
    statusCounts,
    features,
    edges: { proposed: analysis.edges.length, accepted, unresolved, alreadyObserved },
    unknowns: analysis.unknowns,
  };
}
