import { lstatSync, realpathSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { canonicalHash, DocKunError, RepoPath, SnapshotId, type UpdatePlan } from '@doc-kun/contracts';
import { STATE_DIR, planUpdate, versionLabelFor, type Workspace } from '@doc-kun/core';

export function snapshotFor(ws: Workspace, id: string) {
  const snapshot = ws.store.getSnapshot(id);
  if (!snapshot || snapshot.projectId !== ws.project.id) throw new DocKunError('not_found', 'Unknown project snapshot');
  return snapshot;
}

export function planFor(ws: Workspace, id: string) {
  const plan = ws.store.getUpdatePlan(id);
  if (!plan || plan.projectId !== ws.project.id) throw new DocKunError('not_found', 'Unknown project plan');
  snapshotFor(ws, plan.fromSnapshotId);
  snapshotFor(ws, plan.toSnapshotId);
  return plan;
}

// Only follow existing directories inside the selected workspace. Reject junctions too.
export function projectPath(root: string, path: string) {
  const parts = relative(root, resolve(root, path)).split(sep);
  if (!RepoPath.safeParse(parts.join('/')).success || parts.some((p) => p.includes(':') || /[. ]$/.test(p)))
    throw new DocKunError('invalid_config', 'Expected a path inside the project');
  let current = root;
  for (const part of parts) {
    current = join(current, part);
    if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink())
      throw new DocKunError('invalid_config', 'Linked workspace paths are disabled');
  }
  return current;
}

export function workspaceRoot(input: string) {
  const root = realpathSync(input);
  for (const file of ['config.yaml', 'doc-kun.sqlite', 'doc-kun.sqlite-wal', 'doc-kun.sqlite-shm', 'assets'])
    projectPath(root, join(STATE_DIR, file));
  return root;
}

export function outputRoot(ws: Workspace) {
  const root = projectPath(ws.root, ws.config.outputDir);
  if (
    relative(ws.root, root)
      .split(sep)
      .some((p) => ['.git', STATE_DIR].includes(p.toLowerCase()))
  )
    throw new DocKunError('invalid_config', 'Choose a separate documentation output directory');
  return root;
}

export function checkWrite(ws: Workspace, snapshotId: string) {
  if (ws.config.permissions.writes === 'deny' || ws.config.permissions.publish === 'deny')
    throw new DocKunError('approval_required', 'Publishing is disabled in project permissions');
  const root = outputRoot(ws);
  const version = versionLabelFor(snapshotFor(ws, snapshotId));
  projectPath(root, version);
  const latest = projectPath(root, 'latest.json');
  if (lstatSync(latest, { throwIfNoEntry: false })) {
    try {
      const pointer = z
        .object({ snapshotId: SnapshotId, version: z.string() })
        .parse(JSON.parse(readFileSync(latest, 'utf8')));
      if (versionLabelFor(snapshotFor(ws, pointer.snapshotId)) !== pointer.version) throw new Error();
    } catch {
      throw new DocKunError('conflict', 'The output directory already contains an unrelated latest.json');
    }
  }
}

// A stable plan ID alone doesn't cover subsequently rebuilt sections or changed output settings.
export function approvalScope(ws: Workspace, plan: UpdatePlan) {
  return canonicalHash({ plan, config: ws.config, sections: ws.store.listSections(plan.toSnapshotId) });
}

export function consumeApproval(ws: Workspace, planId: string, id: string) {
  return ws.store.transaction(() => {
    const plan = planFor(ws, planId);
    const grant = ws.store.getApproval(id);
    const now = Date.now();
    if (
      !grant ||
      grant.action !== 'apply_update' ||
      grant.grantedBy !== 'cli_flag' ||
      grant.projectId !== ws.project.id ||
      grant.snapshotId !== plan.toSnapshotId ||
      Date.parse(grant.grantedAt) > now ||
      Date.parse(grant.expiresAt) <= now ||
      grant.scopeHash !== approvalScope(ws, plan)
    ) {
      throw new DocKunError(
        'approval_required',
        'Obtain an unexpired CLI approval for this exact plan and configuration',
      );
    }
    checkWrite(ws, plan.toSnapshotId);
    // A later scan, analysis or capture may have invalidated the reviewed impact.
    // Roll back the refresh along with the grant if it no longer matches.
    const current = planUpdate(ws, plan.fromSnapshotId, plan.toSnapshotId, { now: plan.createdAt });
    if (approvalScope(ws, current.plan) !== grant.scopeHash)
      throw new DocKunError('approval_required', 'The impact changed. Review and approve a new plan.');
    ws.store.putApproval({ ...grant, expiresAt: new Date(now).toISOString() });
    return plan;
  });
}
