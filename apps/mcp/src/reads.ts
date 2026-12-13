import { DocKunError, type GraphEdge, type GraphNode, type UpdatePlan } from '@doc-kun/contracts';
import { jobStatus, type Workspace } from '@doc-kun/core';
import { snapshotFor } from './access.js';

type Page = { cursor?: string | undefined; limit?: number | undefined };
function page<T>(items: T[], opts: Page) {
  const start = Number(opts.cursor ?? 0);
  const end = start + (opts.limit ?? 15);
  return { items: items.slice(start, end), nextCursor: end < items.length ? String(end) : null, total: items.length };
}

const brief = (node: GraphNode) => ({
  id: node.id,
  kind: node.kind,
  label: node.label,
  stableKey: node.stableKey,
  evidenceIds: node.evidenceIds.slice(0, 8),
  evidenceCount: node.evidenceIds.length,
});

export function modules(ws: Workspace, id: string, opts: Page) {
  snapshotFor(ws, id);
  const { items, ...meta } = page(ws.store.listNodes(id, 'module'), opts);
  return { modules: items.map(brief), ...meta };
}

export function overview(
  ws: Workspace,
  opts: Page & { projectId?: string | undefined; snapshotId?: string | undefined },
) {
  if (opts.projectId && opts.projectId !== ws.project.id) throw new DocKunError('not_found', 'Unknown project');
  const snapshots = ws.store.listSnapshots(ws.project.id);
  const snapshot = opts.snapshotId ? snapshotFor(ws, opts.snapshotId) : snapshots.at(-1);
  const project = { projectId: ws.project.id, name: ws.project.name, snapshotCount: snapshots.length };
  if (!snapshot) return { ...project, snapshot: null, coverage: null, modules: [], nextCursor: null, total: 0 };
  const cov = ws.store.getCoverage(snapshot.coverageId);
  const coverage = cov && {
    ...cov,
    excluded: cov.excluded.slice(0, 25),
    excludedCategories: cov.excluded.length,
    limitations: cov.limitations.slice(0, 15),
  };
  const exports = ws.store.listExports(snapshot.id);
  const latest = exports.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  return {
    ...project,
    snapshot,
    recentSnapshots: snapshots.slice(-10).map(({ id, ref, commitSha, dirty }) => ({ id, ref, commitSha, dirty })),
    coverage,
    latestExport: latest ? { id: latest.id, state: latest.state, createdAt: latest.createdAt } : null,
    staleExports: exports.filter((e) => e.state === 'stale').length,
    ...modules(ws, snapshot.id, opts),
  };
}

export function verification(ws: Workspace, claimId: string, opts: Page) {
  const claim = ws.store.getClaim(claimId);
  if (!claim) throw new DocKunError('not_found', 'Unknown claim');
  snapshotFor(ws, claim.scopeSnapshotId);
  const { items, ...meta } = page(ws.store.listVerifications(claimId), opts);
  return { claim, verifications: items, ...meta };
}

export function context(ws: Workspace, opts: Page & { moduleId: string; snapshotId: string }) {
  const { moduleId, snapshotId } = opts;
  snapshotFor(ws, snapshotId);
  const node = ws.store.getNode(moduleId);
  if (!node || node.snapshotId !== snapshotId || node.kind !== 'module')
    throw new DocKunError('not_found', 'Unknown snapshot module');
  const refs = node.evidenceIds.flatMap((id) => {
    const ev = ws.store.getEvidence(id);
    if (!ev || ev.snapshotId !== snapshotId) return [];
    const { path, lineStart, lineEnd, commitSha } = ev.locator;
    return [{ type: 'source', id, path, lineStart, lineEnd, commitSha }];
  });
  const claims = ws.store
    .listClaims(snapshotId)
    .filter((c) => c.subjectId === node.stableKey)
    .map((c) => ({
      type: 'claim',
      id: c.id,
      status: c.status,
      statement: c.statement,
      evidenceIds: c.evidenceIds.slice(0, 8),
    }));
  const edges = [...ws.store.edgesFrom(moduleId), ...ws.store.edgesTo(moduleId)];
  const related = edges.flatMap((e) => {
    const n = ws.store.getNode(e.from === moduleId ? e.to : e.from);
    return n?.kind === 'module' && n.snapshotId === snapshotId
      ? [{ type: 'related', node: brief(n), relation: e.relation, status: e.status }]
      : [];
  });
  return { module: brief(node), snapshotId, ...page([...refs, ...claims, ...related], opts) };
}

export function graph(ws: Workspace, opts: Page & { nodeId: string; depth?: number | undefined }) {
  const root = ws.store.getNode(opts.nodeId);
  if (!root) throw new DocKunError('not_found', 'Unknown graph node');
  snapshotFor(ws, root.snapshotId);
  const nodes = new Map([[root.id, root]]);
  const edges = new Map<string, GraphEdge>();
  let frontier = [root.id];
  let truncated = false;
  traversal: for (let depth = 0; depth < (opts.depth ?? 1); depth++) {
    const next: string[] = [];
    for (const id of frontier) {
      for (const e of [...ws.store.edgesFrom(id), ...ws.store.edgesTo(id)]) {
        if (e.snapshotId !== root.snapshotId || edges.has(e.id)) continue;
        if (edges.size >= 500) {
          truncated = true;
          break traversal;
        }
        const other = e.from === id ? e.to : e.from;
        if (!nodes.has(other)) {
          const n = ws.store.getNode(other);
          if (!n || n.snapshotId !== root.snapshotId) continue;
          nodes.set(other, n);
          next.push(other);
        }
        edges.set(e.id, e);
      }
    }
    frontier = next;
  }
  const { items, ...meta } = page([...edges.values()], opts);
  const ids = new Set([root.id, ...items.flatMap((e) => [e.from, e.to])]);
  return {
    snapshotId: root.snapshotId,
    nodes: [...nodes.values()].filter((n) => ids.has(n.id)).map(brief),
    edges: items.map((e) => ({ ...e, evidenceIds: e.evidenceIds.slice(0, 8) })),
    truncated,
    ...meta,
  };
}

export function history(
  ws: Workspace,
  opts: Page & { stableKey: string; from?: string | undefined; to?: string | undefined },
) {
  const snapshots = ws.store.listSnapshots(ws.project.id);
  const start = opts.from ? snapshots.findIndex((s) => s.id === opts.from) : 0;
  const end = opts.to ? snapshots.findIndex((s) => s.id === opts.to) : snapshots.length - 1;
  if (start < 0 || end < start) throw new DocKunError('invalid_input', 'Expected a snapshot range in scan order');
  const { items, ...meta } = page(snapshots.slice(start, end + 1), opts);
  return {
    stableKey: opts.stableKey,
    order: 'scan',
    versions: items.map((s) => {
      const n = ws.store.listNodes(s.id).find((n) => n.stableKey === opts.stableKey);
      return {
        snapshotId: s.id,
        ref: s.ref,
        commitSha: s.commitSha,
        nodeId: n?.id ?? null,
        evidence:
          n?.evidenceIds.slice(0, 10).flatMap((id) => {
            const ev = ws.store.getEvidence(id);
            return ev?.snapshotId === s.id ? [{ id, contentHash: ev.contentHash }] : [];
          }) ?? [],
      };
    }),
    ...meta,
  };
}

export function impact(plan: UpdatePlan, opts: Page) {
  const { items, ...meta } = page(plan.affected, opts);
  return {
    planId: plan.id,
    fromSnapshotId: plan.fromSnapshotId,
    toSnapshotId: plan.toSnapshotId,
    graphComplete: plan.graphComplete,
    limitations: plan.limitations.slice(0, 10),
    changedPathCount: plan.changedPaths.length,
    affected: items.map((a) => ({ ...a, reasons: a.reasons.slice(0, 3), reasonCount: a.reasons.length })),
    ...meta,
  };
}

// The core JobEvent contract stores messages only. Keep artifact paths in the persisted job log.
export const publishedPrefix = 'Published ';

export function status(ws: Workspace, opts: Page & { jobId: string }) {
  const { job, events } = jobStatus(ws, opts.jobId);
  const { items, ...meta } = page(events, opts);
  return {
    job: { ...job, error: job.error && { code: job.error.code } },
    artifacts: items.flatMap((e) =>
      e.stage === 'publishing' && e.level === 'info' && e.message.startsWith(publishedPrefix)
        ? [e.message.slice(publishedPrefix.length)]
        : [],
    ),
    events: items.map((e) => (e.level === 'error' ? { ...e, message: 'Job failed. Review the error locally.' } : e)),
    ...meta,
  };
}
