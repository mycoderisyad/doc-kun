import { packageFacts } from './package-info.js';
import { README_RUN_ID, readmeFacts } from './readme-guide.js';
import { join } from 'node:path';
import {
  DocKunError,
  stableId, canonicalHash,
  type ClaimCandidate,
  type Coverage,
  type Evidence,
  type GraphEdge,
  type GraphNode,
  type ScanPlan,
  type Snapshot,
} from '@doc-kun/contracts';
import { extractUiInventory, type UiInventory } from '@doc-kun/visual';
import { mergeIndexes, type CodeIndex } from '../analysis/code-index.js';
import { buildLanguageIndex } from '../analysis/lang/index.js';
import { buildTsIndex, isAnalyzable, type TsIndex } from '../analysis/ts-index.js';
import { verifyCandidate, storeVerified, type VerifiedClaim } from '../evidence/verifier.js';
import { Git } from '../ingestion/git.js';
import { collectHistory } from '../ingestion/history.js';
import { cloneGitHub, fetchGitHubMetadata, parseGitHubUrl } from '../ingestion/github.js';
import { materializeSnapshot, prepareScan, spanEvidence, type PreparedScan } from '../ingestion/scan.js';
import type { Workspace } from './workspace.js';

export const DETERMINISTIC_RUN_ID = 'deterministic:ts-index/1';

export type SourceSpec =
  | { kind: 'local'; path: string; ref?: string | null; dirty?: boolean }
  | { kind: 'github'; url: string; includePrs?:boolean; includeIssues?:boolean; ref?: string | null };

export interface PlanResult {
  plan: ScanPlan;
  prepared: PreparedScan;
  githubUrl: string | null;
}

/** Step 1: resolve the source and build a scan plan. Nothing is sent to any model. */
export async function planScan(
  ws: Workspace,
  source: SourceSpec,
  opts: { allowFetch?: boolean; signal?: AbortSignal } = {},
): Promise<PlanResult> {
  const cfg = ws.config;
  const policy = { include: cfg.scan.include, exclude: cfg.scan.exclude, excludeDirs: [cfg.outputDir.replace(/^\.\//, '')] };
  const limits = { maxFileBytes: cfg.scan.maxFileBytes, maxTotalBytes: cfg.scan.maxTotalBytes, maxFiles: cfg.scan.maxFiles };
  const common = { projectId: ws.project.id, policy, limits, maxCommits: cfg.history.maxCommits, provider: cfg.ai.provider, model: cfg.ai.model };
  if (source.kind === 'github') {
    const target = parseGitHubUrl(source.url, source.ref ?? null);
    const dir = await cloneGitHub(target, join(ws.stateDir, 'sources'), { allowNetwork: opts.allowFetch === true, ...(opts.signal ? { signal: opts.signal } : {}) });
    const prepared = await prepareScan({ root: dir, ref: target.ref, source: 'github', sourceLabel: target.htmlUrl }, common);
    const body={...prepared.plan,planHash:undefined};
    const history={...body.history,includePrs:source.includePrs??cfg.history.includePrs,includeIssues:source.includeIssues??cfg.history.includeIssues};
    const plan={...body,history,planHash:canonicalHash({...body,history})};
    return { plan, prepared:{...prepared,plan}, githubUrl: target.htmlUrl };
  }
  const root = source.path;
  const prepared = await prepareScan({ root, ref: source.ref ?? null, dirty: source.dirty === true, source: 'local' }, common);
  return { plan: prepared.plan, prepared, githubUrl: null };
}

export interface ScanOutcome {
  snapshot: Snapshot;
  coverage: Coverage;
  /** Declarations, imports, calls and tests for every indexed language. */
  index: CodeIndex;
  inventory: UiInventory;
  claims: { observed: number; inferred: number; unverified: number; rejected: number };
  rejected: VerifiedClaim[];
}

/**
 * Step 2: materialize the immutable snapshot, file/span/history evidence, static graph,
 * UI inventory, and deterministic claims (all verified before storage). Local only.
 */
export async function executeScan(ws: Workspace, planned: PlanResult, opts: { now?: string; signal?: AbortSignal } = {}): Promise<ScanOutcome> {
  const now = opts.now ?? new Date().toISOString();
  const { prepared } = planned;
  const git = prepared.isGit ? new Git(prepared.root) : null;

  // History is collected before the snapshot record so coverage includes it.
  let history: Awaited<ReturnType<typeof collectHistory>> | null = null;
  const pre = materializeSnapshot(prepared, { now, source: planned.githubUrl ? 'github' : 'local' });
  if (git && prepared.commitSha && !prepared.plan.dirty) {
    history = await collectHistory(git, pre.snapshot, ws.config.history.maxCommits, now);
  }
  // The static index runs on the preliminary snapshot (same ID and file evidence) so that what it
  // could not cover is part of the stored coverage record.
  const sources = prepared.files.map((f) => ({ path: f.path, content: f.content.toString('utf8') }));
  const fileEvidenceByPath = new Map(pre.fileEvidence.map((e) => [e.locator.path as string, e.id]));
  const tsIndex = buildTsIndex(pre.snapshot, sources.filter((s) => isAnalyzable(s.path)), fileEvidenceByPath, now);
  const langIndex = await buildLanguageIndex(pre.snapshot, sources.filter((s) => !isAnalyzable(s.path)), fileEvidenceByPath, now);
  const index = mergeIndexes([tsIndex, langIndex]);

  let githubStatus: Coverage['githubMetadata'] = 'unavailable';
  const extraLimitations: string[] = [...(history?.limitations ?? []), ...langIndex.limitations];
  let githubEvidence: Evidence[] = [];
  const {includePrs=false,includeIssues=false}=planned.plan.history;
  if (planned.githubUrl && (includePrs || includeIssues)) {
    const meta = await fetchGitHubMetadata(parseGitHubUrl(planned.githubUrl), pre.snapshot, {
      includePrs, includeIssues,
      maxItems: 200,
      now,
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    githubStatus = meta.status;
    githubEvidence = meta.evidence;
    extraLimitations.push(...meta.limitations);
  } else if (planned.githubUrl) {
    extraLimitations.push('GitHub PR/issue metadata not requested (history.includePrs/includeIssues are false).');
  }

  const { snapshot, coverage, fileEvidence } = materializeSnapshot(prepared, {
    now,
    source: planned.githubUrl ? 'github' : 'local',
    history: history
      ? { from: history.commits[history.commits.length - 1]?.sha ?? null, to: prepared.commitSha, count: history.commits.length, truncated: history.truncated }
      : { from: null, to: prepared.commitSha, count: 0, truncated: false },
    githubMetadata: githubStatus,
    extraLimitations,
  });
  // Snapshot ID depends only on content, so history evidence minted with `pre` stays valid.
  if (snapshot.id !== pre.snapshot.id) throw new DocKunError('internal', 'snapshot identity changed during scan');

  const store = ws.store;

  // UI inventory (visual package) with span evidence minted here.
  const textByPath = new Map(sources.map((s) => [s.path, s.content]));
  const uiEvidence = new Map<string, Evidence>();
  const inventory = extractUiInventory(
    sources.filter((s) => /\.(tsx|jsx)$/.test(s.path)),
    {
      snapshotId: snapshot.id,
      evidenceIdFor: (span) => {
        const ev = spanEvidence(snapshot, span.path, textByPath.get(span.path) ?? '', span.lineStart, span.lineEnd, 'source', now);
        uiEvidence.set(ev.id, ev);
        return ev.id;
      },
    },
  );
  const ui = inventoryGraph(snapshot, inventory, tsIndex);

  store.transaction(() => {
    store.putSnapshot(snapshot, coverage);
    for (const file of prepared.files) {
      const contentHash = store.putBlob(file.content);
      store.putFile(snapshot.id, { path: file.path, contentHash, gitBlobSha: file.blobSha, bytes: file.bytes, language: file.language });
    }
    for (const ev of [...fileEvidence, ...index.evidence, ...uiEvidence.values(), ...(history?.evidence ?? []), ...githubEvidence]) store.putEvidence(ev);
    store.putGraph([...index.nodes, ...ui.nodes], [...index.edges, ...ui.edges]);
  });

  const knownSubjects = new Set(store.listNodes(snapshot.id).map((n) => n.stableKey));
  const candidates: ClaimCandidate[] = [...index.candidates, ...ui.candidates, ...historyCandidates(snapshot, history)];
  const verified = candidates.map((c) => verifyCandidate(c, { store, snapshotId: snapshot.id, runId: DETERMINISTIC_RUN_ID, origin: 'deterministic', knownSubjects }));
  // Re-indexing a snapshot replaces its deterministic claims (analyzer output may change between versions).
  store.deleteClaimsByRun(snapshot.id, DETERMINISTIC_RUN_ID);
  store.deleteClaimsByRun(snapshot.id, 'deterministic:package/1');
  store.deleteClaimsByRun(snapshot.id, README_RUN_ID);
  verified.push(...packageFacts(store,snapshot.id));
  verified.push(...readmeFacts(store, snapshot, now));
  storeVerified(store, verified);
  const counts = { observed: 0, inferred: 0, unverified: 0, rejected: 0 };
  for (const v of verified) counts[v.claim.status]++;
  return { snapshot, coverage, index, inventory, claims: counts, rejected: verified.filter((v) => v.claim.status === 'rejected') };
}

function inventoryGraph(snapshot: Snapshot, inventory: UiInventory, index: TsIndex): { nodes: GraphNode[]; edges: GraphEdge[]; candidates: ClaimCandidate[] } {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const candidates: ClaimCandidate[] = [];
  const nodeId = (stableKey: string): string => stableId('node', { snapshotId: snapshot.id, stableKey });
  const components = index.symbols.filter((s) => s.kind === 'component');
  const symbolByName = new Map(components.map((s) => [s.name, s]));
  const symbolByComponentId = new Map(components.map((s) => [stableId('cmp', { path: s.path, componentName: s.name }), s]));
  let n = 0;
  for (const route of inventory.routes) {
    const key = `route:${route.path}`;
    nodes.push({ id: nodeId(key), snapshotId: snapshot.id, kind: 'route', label: route.path, stableKey: key, evidenceIds: route.evidenceIds });
    const comp = route.componentName ? symbolByName.get(route.componentName) : undefined;
    if (comp) {
      edges.push({ id: stableId('edge', { snapshotId: snapshot.id, from: nodeId(key), to: comp.nodeId, relation: 'renders' }), snapshotId: snapshot.id, from: nodeId(key), to: comp.nodeId, relation: 'renders', status: 'observed', evidenceIds: route.evidenceIds });
      candidates.push({ localId: `ui-${++n}`, statement: `Route \`${route.path}\` renders \`${route.componentName}\`.`, subjectId: key, evidenceIds: route.evidenceIds, scopeSnapshotId: snapshot.id, category: 'structure', limitations: [] });
    }
  }
  const routeById = new Map(inventory.routes.map((r) => [r.id, r]));
  for (const el of inventory.elements) {
    const comp = symbolByComponentId.get(el.componentId);
    const owner = comp ? `${comp.path}#${comp.name}` : el.componentId;
    const key = `ui:${owner}#${el.testId ?? el.name ?? el.id}`;
    const label = el.name ?? el.label ?? el.testId ?? el.tag;
    if (nodes.some((x) => x.stableKey === key)) continue;
    nodes.push({ id: nodeId(key), snapshotId: snapshot.id, kind: 'ui_element', label: `${el.tag}: ${label}`, stableKey: key, evidenceIds: el.evidenceIds });
    if (comp) {
      edges.push({ id: stableId('edge', { snapshotId: snapshot.id, from: comp.nodeId, to: nodeId(key), relation: 'renders' }), snapshotId: snapshot.id, from: comp.nodeId, to: nodeId(key), relation: 'renders', status: el.conditional ? 'inferred' : 'observed', evidenceIds: el.evidenceIds });
    }
    if (el.uncertainty.length > 0 || !el.name) continue;
    const route = el.routeId ? routeById.get(el.routeId) : undefined;
    const where = route ? ` on route \`${route.path}\`` : '';
    const role = el.role ?? el.tag;
    candidates.push({
      localId: `ui-${++n}`,
      statement: `The source declares a ${role} labeled \`${el.name}\`${where}${el.testId ? ` (test id \`${el.testId}\`)` : ''}${el.conditional ? ', rendered conditionally' : ''}.`,
      subjectId: key,
      evidenceIds: [...new Set([...el.evidenceIds, ...(route ? route.evidenceIds : [])])],
      scopeSnapshotId: snapshot.id,
      category: 'structure',
      limitations: ['Static source text; the label shown at runtime is only confirmed by a journey capture.'],
    });
  }
  return { nodes, edges, candidates };
}

function historyCandidates(snapshot: Snapshot, history: Awaited<ReturnType<typeof collectHistory>> | null): ClaimCandidate[] {
  if (!history) return [];
  const out: ClaimCandidate[] = [];
  const byCommit = new Map(history.evidence.filter((e) => e.kind === 'commit').map((e) => [e.locator.commitSha, e]));
  history.commits.forEach((commit, i) => {
    const ev = byCommit.get(commit.sha);
    if (!ev) return;
    out.push({
      localId: `hist-${i}`,
      statement: `Commit ${commit.sha.slice(0, 12)} by ${commit.author} (authored ${commit.authoredAt}) is titled "${commit.subject}"${commit.parents.length > 1 ? ' and is a merge commit' : ''}.`,
      subjectId: `commit:${commit.sha}`,
      evidenceIds: [ev.id],
      scopeSnapshotId: snapshot.id,
      category: 'historical',
      limitations: commit.parents.length > 1 ? ['Merge commit time is not the authored time of merged changes.'] : [],
    });
  });
  for (const ev of history.evidence.filter((e) => e.kind === 'release')) {
    const tag = (ev.locator.externalId ?? '').replace(/^tag:/, '');
    out.push({
      localId: `tag-${tag}`,
      statement: `Tag "${tag}" points to commit ${(ev.locator.commitSha ?? '').slice(0, 12)}.`,
      subjectId: `release:${tag}`,
      evidenceIds: [ev.id],
      scopeSnapshotId: snapshot.id,
      category: 'historical',
      limitations: [],
    });
  }
  return out;
}
