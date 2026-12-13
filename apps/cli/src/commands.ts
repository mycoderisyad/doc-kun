import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { Approval, ClaimId, DocKunError, ExitCode, stableId, type Job } from '@doc-kun/contracts';
import {
  applyUpdate,
  buildChangelog,
  loadConfig,
  openWorkspace,
  planUpdate,
  redactSecrets,
  renderChangelogMarkdown,
  savantRequests,
  savantUsage,
  startJob,
  writeChangelog,
  type JobReporter,
  type Workspace,
} from '@doc-kun/core';
import {
  approvalScope,
  checkWrite,
  outputRoot,
  planFor,
  projectPath,
  snapshotFor,
  workspaceRoot,
} from '@doc-kun/mcp/access';
import { configFor, init, resolveSnapshot, type Options } from './options.js';
import { analyze, capture, prepare, publication, publish, scan } from './pipeline.js';

function status(ws: Workspace) {
  const snapshots = ws.store.listSnapshots(ws.project.id);
  const exports = snapshots
    .flatMap((s) => ws.store.listExports(s.id))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return {
    projectId: ws.project.id,
    snapshots,
    latestExport: exports[0] ?? null,
    savant: snapshots.flatMap((s) => {
      const usage = savantUsage(ws.store, s.id);
      return usage ? [{ ref: s.ref, commitSha: s.commitSha, ...usage }] : [];
    }),
    staleExports: exports.filter((e) => e.state === 'stale'),
    jobs: ws.store.listJobs(ws.project.id),
  };
}

function verify(ws: Workspace, id: string) {
  const claim = ws.store.getClaim(ClaimId.parse(id));
  if (!claim) throw new DocKunError('not_found', 'Unknown claim');
  snapshotFor(ws, claim.scopeSnapshotId);
  const verifications = ws.store.listVerifications(claim.id);
  if (claim.status === 'rejected' || claim.status === 'unverified' || verifications.some((v) => v.result === 'fail'))
    process.exitCode = ExitCode.verificationFailure;
  return { claim, verifications };
}

function approve(ws: Workspace, id: string) {
  const plan = planFor(ws, id);
  checkWrite(ws, plan.toSnapshotId);
  const now = Date.now();
  const approval = Approval.parse({
    id: stableId('appr', randomUUID()),
    action: 'apply_update',
    projectId: ws.project.id,
    snapshotId: plan.toSnapshotId,
    scopeHash: approvalScope(ws, plan),
    grantedBy: 'cli_flag',
    grantedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 15 * 60_000).toISOString(),
  });
  ws.store.putApproval(approval);
  return { approval, planId: id };
}

function changelog(ws: Workspace, from: string, to: string) {
  checkWrite(ws, to);
  const log = buildChangelog(ws, from, to);
  const markdown = renderChangelogMarkdown(log);
  if (redactSecrets(markdown) !== markdown)
    throw new DocKunError('verification_failed', 'A possible secret was detected. Changelog withheld.');
  // A version directory is manifest-owned. Adding files there would block the next export.
  const outDir = 'changelogs';
  const root = projectPath(outputRoot(ws), outDir);
  const path = projectPath(root, 'CHANGELOG-' + log.from.label + '..' + log.to.label + '.md');
  if (existsSync(path)) {
    if (readFileSync(path, 'utf8') !== markdown)
      throw new DocKunError('conflict', 'Changelog already exists with different content');
    return { file: path, markdown };
  }
  const file = writeChangelog(ws, log, { outDir: root });
  return { file, markdown };
}

export async function execute(name: string, o: Options, signal: AbortSignal) {
  const root = workspaceRoot(o.root);
  if (name === 'init') return init(root, o);
  const config = configFor(root, loadConfig(root), o);
  const ws = openWorkspace(root, { config });
  async function job<T extends object>(kind: Job['kind'], work: (r: JobReporter) => Promise<T>) {
    const handle = startJob(ws, kind, work, { signal });
    console.error(kind + ' job ' + handle.job.id);
    return { jobId: handle.job.id, ...(await handle.done) };
  }
  try {
    switch (name) {
      case 'scan': {
        if (!o.dryRun) return await job('scan', (r) => scan(ws, o, r, false));
        const { plan } = await prepare(ws, o, signal);
        return {
          dryRun: true,
          plan,
          fileCount: plan.includedFiles.length,
          bytes: plan.includedFiles.reduce((n, f) => n + f.bytes, 0),
          secretFindingsCount: plan.secretFindings.length,
        };
      }
      case 'generate':
        return await job('generate', (r) => scan(ws, o, r, true));
      case 'analyze':
        return await job('generate', (r) => analyze(ws, o, r));
      case 'capture':
        return await job('capture', (r) => capture(ws, o, r));
      case 'export':
        return await job('export', (r) => publish(ws, r, resolveSnapshot(ws, o.snapshot ?? o.ref)));
      case 'diff':
      case 'update':
      case 'changelog': {
        const from = resolveSnapshot(ws, o.from).id;
        const to = resolveSnapshot(ws, o.to).id;
        if (from === to) throw new DocKunError('invalid_input', 'Choose two different snapshots');
        if (name === 'changelog') return changelog(ws, from, to);
        const review = planUpdate(ws, from, to);
        if (!o.apply) return { dryRun: true, ...review };
        checkWrite(ws, to);
        return await job('update', async (r) => {
          r.stage('publishing', 'Applying selected update');
          const applied = await applyUpdate(ws, review.plan.id);
          publication(applied.export);
          return { dryRun: false, ...applied };
        });
      }
      case 'approve':
        return approve(ws, o.plan!);
      case 'verify':
        if (o.claim) return verify(ws, o.claim);
        {
          const snapshot = resolveSnapshot(ws, o.snapshot ?? o.ref);
          const claims = ws.store.listClaims(snapshot.id);
          const counts = { observed: 0, inferred: 0, unverified: 0, rejected: 0 };
          for (const claim of claims) counts[claim.status]++;
          const failed = claims.filter(c => ws.store.listVerifications(c.id).some(v => v.result === 'fail'));
          if (!claims.length || counts.unverified || counts.rejected || failed.length)
            process.exitCode = ExitCode.verificationFailure;
          return { snapshotId: snapshot.id, counts, failedClaimIds: failed.map(c => c.id) };
        }
      case 'status':
        return status(ws);
      case 'usage': {
        const snapshot = resolveSnapshot(ws, o.snapshot ?? o.ref);
        const requests = savantRequests(ws.store, snapshot.id);
        const sum = (key: 'inputTokens' | 'outputTokens' | 'totalTokens') =>
          requests.reduce((n, r) => n + (r[key] ?? 0), 0);
        return {
          snapshotId: snapshot.id,
          ref: snapshot.ref,
          commitSha: snapshot.commitSha,
          used: savantUsage(ws.store, snapshot.id),
          requests,
          totals: { requests: requests.length, inputTokens: sum('inputTokens'), outputTokens: sum('outputTokens'), totalTokens: sum('totalTokens') },
        };
      }
      case 'serve': {
        const { serve } = await import('./serve.js');
        await serve(ws, o.port, signal, o.json);
        return;
      }
      case 'mcp': {
        const { serveMcp } = await import('@doc-kun/mcp');
        await serveMcp(ws, signal);
        return;
      }
      default:
        throw new DocKunError('invalid_input', 'Unknown command');
    }
  } finally {
    ws.close();
  }
}
