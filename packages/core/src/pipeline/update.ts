import { join, resolve } from 'node:path';
import {
  DocKunError,
  UpdatePlan,
  stableId,
  type Audience,
  type DocSection,
  type Evidence,
  type ExportRecord,
  type GraphEdge,
  type GraphNode,
} from '@doc-kun/contracts';
import { exportDocs, versionLabelFor, type ExportOutcome } from './export.js';
import { buildSections } from './sections.js';
import { atomicWrite, type Workspace } from './workspace.js';

type Reason = UpdatePlan['affected'][number]['reasons'][number];
type Affected = UpdatePlan['affected'][number];

/** Relations where `from` depends on `to`; a change in `to` can invalidate `from`. */
const DEPENDS = new Set<GraphEdge['relation']>(['calls', 'imports', 'renders', 'depends_on', 'tests', 'implements', 'captures', 'supports', 'documents']);

interface KeyIndex {
  nodes: Map<string, GraphNode>;
  signature: Map<string, string>;
  dependents: Map<string, string[]>;
}

function indexSnapshot(ws: Workspace, snapshotId: string): KeyIndex {
  const store = ws.store;
  const evidence = new Map<string, Evidence>(store.listEvidence(snapshotId).map((e) => [e.id, e]));
  const nodes = store.listNodes(snapshotId);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const claimsBySubject = new Map<string, string[]>();
  for (const c of store.listClaims(snapshotId)) {
    if (c.status === 'rejected') continue;
    const list = claimsBySubject.get(c.subjectId) ?? [];
    // A claim whose cited bytes changed must invalidate its subject even if the wording is the same.
    const citedHashes = c.evidenceIds.map((id) => evidence.get(id)?.contentHash ?? id).sort();
    list.push(JSON.stringify([c.statement, citedHashes]));
    claimsBySubject.set(c.subjectId, list);
  }
  const signature = new Map<string, string>();
  const keyed = new Map<string, GraphNode>();
  for (const n of nodes) {
    keyed.set(n.stableKey, n);
    const hashes = n.evidenceIds.map((id) => evidence.get(id)?.contentHash ?? id).sort();
    const statements = (claimsBySubject.get(n.stableKey) ?? []).slice().sort();
    signature.set(n.stableKey, JSON.stringify([hashes, statements]));
  }
  const dependents = new Map<string, string[]>();
  for (const e of store.listEdges(snapshotId)) {
    if (!DEPENDS.has(e.relation) || e.status === 'rejected') continue;
    const from = byId.get(e.from)?.stableKey;
    const to = byId.get(e.to)?.stableKey;
    if (!from || !to || from === to) continue;
    const list = dependents.get(to) ?? [];
    list.push(from);
    dependents.set(to, list);
  }
  return { nodes: keyed, signature, dependents };
}

/** Rewrites a stable key's path segment through a rename map, e.g. symbol:src/utils.ts#x -> symbol:src/lib/format.ts#x. */
function renameKey(key: string, renames: Map<string, string>): string {
  const m = /^(\w+):([^#]+)(#.*)?$/.exec(key);
  if (!m) return key;
  const next = renames.get(m[2] ?? '');
  return next ? `${m[1]}:${next}${m[3] ?? ''}` : key;
}

export interface PlanUpdateResult {
  plan: UpdatePlan;
  addedKeys: string[];
  removedKeys: string[];
  modifiedKeys: string[];
  renamedPaths: Array<{ from: string; to: string }>;
  journeysNeedingCapture: string[];
}

/**
 * Impact analysis between two snapshots (read-only apart from storing the plan and the target
 * snapshot's derived sections). Uses content hashes from the evidence store, so it works for
 * committed, dirty and non-Git snapshots alike.
 */
export function planUpdate(ws: Workspace, fromSnapshotId: string, toSnapshotId: string, opts: { now?: string } = {}): PlanUpdateResult {
  const store = ws.store;
  const from = store.getSnapshot(fromSnapshotId);
  const to = store.getSnapshot(toSnapshotId);
  if (!from || !to) throw new DocKunError('not_found', 'Unknown snapshot for update plan');
  if (from.projectId !== to.projectId) throw new DocKunError('invalid_input', 'Snapshots belong to different projects');
  const now = opts.now ?? new Date().toISOString();
  const limitations: string[] = [];

  // 1. File-level changes (exact rename = identical content at a new path).
  const fromFiles = new Map(store.listFiles(fromSnapshotId).map((f) => [f.path, f.contentHash]));
  const toFiles = new Map(store.listFiles(toSnapshotId).map((f) => [f.path, f.contentHash]));
  const changedPaths: UpdatePlan['changedPaths'] = [];
  const deleted = [...fromFiles.keys()].filter((p) => !toFiles.has(p));
  const added = [...toFiles.keys()].filter((p) => !fromFiles.has(p));
  const renames = new Map<string, string>();
  for (const d of deleted) {
    const hash = fromFiles.get(d);
    const target = added.find((a) => toFiles.get(a) === hash && ![...renames.values()].includes(a));
    if (target) renames.set(d, target);
  }
  for (const [oldPath, newPath] of renames) changedPaths.push({ path: newPath, change: 'renamed', oldPath });
  for (const p of deleted) if (!renames.has(p)) changedPaths.push({ path: p, change: 'deleted' });
  for (const p of added) if (![...renames.values()].includes(p)) changedPaths.push({ path: p, change: 'added' });
  for (const [p, h] of toFiles) if (fromFiles.has(p) && fromFiles.get(p) !== h) changedPaths.push({ path: p, change: 'modified' });
  changedPaths.sort((a, b) => a.path.localeCompare(b.path));
  if (deleted.length > 0 && added.length > 0) limitations.push('Renames are matched by identical content only; a move with edits appears as delete + add.');

  // 2. Stable-key changes in the evidence graph.
  const a = indexSnapshot(ws, fromSnapshotId);
  const b = indexSnapshot(ws, toSnapshotId);
  const addedKeys: string[] = [];
  const removedKeys: string[] = [];
  const modifiedKeys: string[] = [];
  const toKeysSeen = new Set<string>();
  for (const [key, sig] of a.signature) {
    const mapped = renameKey(key, renames);
    const target = b.signature.get(mapped);
    if (target === undefined) removedKeys.push(key);
    else {
      toKeysSeen.add(mapped);
      if (target !== sig || mapped !== key) modifiedKeys.push(key);
    }
  }
  for (const key of b.signature.keys()) if (!toKeysSeen.has(key) && !a.signature.has(key)) addedKeys.push(key);
  addedKeys.sort();
  removedKeys.sort();
  modifiedKeys.sort();
  const changedKeys = new Set([...addedKeys, ...removedKeys, ...modifiedKeys]);
  const changedPathKeys = new Set(changedPaths.flatMap((c) => [`path:${c.path}`, ...(c.oldPath ? [`path:${c.oldPath}`] : [])]));

  // 3. Reverse traversal: everything that (transitively) depends on a changed key, in either graph.
  const reach = new Map<string, string[]>();
  const queue: Array<{ key: string; path: string[] }> = [...changedKeys].map((k) => ({ key: k, path: [k] }));
  while (queue.length > 0) {
    const item = queue.shift();
    if (!item) continue; // full transitive walk; `reach` makes it finite
    for (const idx of [a, b]) {
      for (const dep of idx.dependents.get(item.key) ?? []) {
        if (changedKeys.has(dep) || reach.has(dep)) continue;
        const path = [...item.path, dep];
        reach.set(dep, path);
        queue.push({ key: dep, path });
      }
    }
  }

  // 4. Affected artifacts. Old sections are the published baseline; target sections are rebuilt.
  const oldSections = store.listSections(fromSnapshotId);
  const newSections = buildSections(ws, toSnapshotId);
  const newByKey = new Map(newSections.map((s) => [s.stableKey, s]));
  const oldByKey = new Map(oldSections.map((s) => [s.stableKey, s]));
  const affected: Affected[] = [];
  const affectedSectionIds = new Set<string>();
  const sectionKind = (s: DocSection): Affected['targetKind'] => (s.audience === 'agent' ? 'agent_context' : s.stableKey.startsWith('user:journey:') ? 'journey' : 'doc_section');
  const reasonsFor = (s: DocSection): Reason[] => {
    const reasons: Reason[] = [];
    for (const dep of s.dependencyIds) {
      if (changedPathKeys.has(dep)) reasons.push({ kind: 'direct', path: [dep], detail: `source file ${dep.slice(5)} changed` });
      else if (changedKeys.has(dep)) reasons.push({ kind: 'changed', path: [dep], detail: `${dep} was ${addedKeys.includes(dep) ? 'added' : removedKeys.includes(dep) ? 'removed' : 'modified'}` });
      else if (reach.has(dep)) reasons.push({ kind: 'indirect', path: reach.get(dep) ?? [dep], detail: `${dep} depends on changed ${reach.get(dep)?.[0] ?? '?'}` });
    }
    const next = newByKey.get(s.stableKey);
    if (!next) reasons.push({ kind: 'changed', path: [s.stableKey], detail: 'section no longer produced for the target snapshot' });
    else if (JSON.stringify(next.blocks.map(blockText)) !== JSON.stringify(s.blocks.map(blockText)) && reasons.length === 0) {
      reasons.push({ kind: 'changed', path: [s.stableKey], detail: 'section content differs in the target snapshot' });
    }
    return reasons;
  };
  for (const s of oldSections) {
    const reasons = reasonsFor(s);
    if (reasons.length === 0) continue;
    affectedSectionIds.add(s.id);
    affected.push({ targetKind: sectionKind(s), stableKey: s.stableKey, audience: s.audience, format: null, reasons: dedupe(reasons) });
  }
  for (const s of newSections) {
    if (oldByKey.has(s.stableKey)) continue;
    affected.push({ targetKind: sectionKind(s), stableKey: s.stableKey, audience: s.audience, format: null, reasons: [{ kind: 'changed', path: [s.stableKey], detail: 'new section in the target snapshot' }] });
  }

  // Journeys/assets: a journey captured on the old snapshot must be re-run on the new one when affected or not yet captured.
  const oldJourneys = store.listJourneys(fromSnapshotId);
  const newJourneyKeys = new Set(store.listJourneys(toSnapshotId).map((j) => j.stableKey));
  const journeysNeedingCapture: string[] = [];
  const oldAssets = store.listAssets(fromSnapshotId);
  const oldRuns = store.listJourneyRuns(fromSnapshotId);
  for (const j of oldJourneys) {
    const section = affected.find((x) => x.stableKey === `user:${j.stableKey}`);
    const notCaptured = !newJourneyKeys.has(j.stableKey);
    if (!section && !notCaptured) continue;
    const reasons: Reason[] = section ? [...section.reasons] : [];
    if (notCaptured) reasons.push({ kind: 'unknown', path: [j.stableKey], detail: 'not captured for the target snapshot; requires approved capture' });
    journeysNeedingCapture.push(j.stableKey);
    if (!section) affected.push({ targetKind: 'journey', stableKey: `user:${j.stableKey}`, audience: 'user', format: null, reasons: dedupe(reasons) });
    else section.reasons = dedupe(reasons);
    const runIds = new Set(oldRuns.filter((r) => r.journeyId === j.id).map((r) => r.id));
    for (const asset of oldAssets.filter((x) => runIds.has(x.journeyRunId))) {
      affected.push({ targetKind: 'asset', stableKey: `asset:${j.stableKey}#${asset.stepId}#${asset.capturePhase}`, audience: 'user', format: null, reasons: [{ kind: 'indirect', path: [j.stableKey, asset.id], detail: 'screenshot of an affected journey' }] });
    }
  }

  // Exports built from affected sections are stale.
  for (const exp of store.listExports(fromSnapshotId)) {
    const hits = exp.sectionIds.filter((id) => affectedSectionIds.has(id));
    if (hits.length === 0) continue;
    affected.push({ targetKind: 'export', stableKey: exp.artifactPath, audience: exp.audience, format: exp.format, reasons: [{ kind: 'indirect', path: [exp.artifactPath], detail: `${hits.length} section(s) in this export are affected` }] });
  }

  const fromCov = store.getCoverage(from.coverageId);
  const toCov = store.getCoverage(to.coverageId);
  const coverageGaps = [...(fromCov?.limitations ?? []), ...(toCov?.limitations ?? [])].filter((l) => /limited|truncat|skipped|unparsed|exceed/i.test(l));
  if (coverageGaps.length > 0) limitations.push(...new Set(coverageGaps));
  if (store.listProviderRuns(toSnapshotId).length === 0) limitations.push('No model analysis for the target snapshot; feature-level impact relies on deterministic graph only.');
  const plan: UpdatePlan = UpdatePlan.parse({
    id: stableId('plan', { fromSnapshotId, toSnapshotId, changedKeys: [...changedKeys].sort(), changedPaths }),
    projectId: to.projectId,
    fromSnapshotId,
    toSnapshotId,
    createdAt: now,
    changedPaths,
    changedStableKeys: [...changedKeys].sort(),
    affected,
    graphComplete: coverageGaps.length === 0,
    limitations,
  });
  store.putUpdatePlan(plan);
  return { plan, addedKeys, removedKeys, modifiedKeys, renamedPaths: [...renames].map(([f, t]) => ({ from: f, to: t })), journeysNeedingCapture };
}

function blockText(b: DocSection['blocks'][number]): string {
  switch (b.kind) {
    case 'paragraph':
      return b.text;
    case 'code':
      return `code`;
    case 'steps':
      return `steps:${b.stepIds.join(',')}`;
    case 'asset':
      return `asset:${b.caption}`;
    case 'graph':
      return `graph:${b.nodeIds.length}:${b.edgeIds.length}`;
  }
}

function dedupe(reasons: Reason[]): Reason[] {
  const seen = new Set<string>();
  return reasons.filter((r) => {
    const k = `${r.kind}|${r.path.join('>')}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export interface ApplyUpdateResult {
  plan: UpdatePlan;
  staleSections: number;
  staleExports: number;
  regeneratedAudiences: Audience[];
  carriedForward: Audience[];
  export: ExportOutcome | null;
  journeysNeedingCapture: string[];
}

/**
 * Apply a plan: mark the baseline's affected sections/exports stale (files are never touched),
 * then regenerate only audiences with affected content into the target version folder.
 */
export async function applyUpdate(ws: Workspace, planId: string, opts: { now?: string; permalinkBase?: string | null } = {}): Promise<ApplyUpdateResult> {
  const store = ws.store;
  const plan = store.getUpdatePlan(planId);
  if (!plan) throw new DocKunError('not_found', `Unknown update plan ${planId}`);
  const sectionKeys = new Set(plan.affected.filter((x) => x.targetKind !== 'export' && x.targetKind !== 'asset').map((x) => x.stableKey));
  const exportPaths = new Set(plan.affected.filter((x) => x.targetKind === 'export').map((x) => x.stableKey));
  let staleSections = 0;
  let staleExports = 0;
  store.transaction(() => {
    for (const s of store.listSections(plan.fromSnapshotId)) {
      if (!sectionKeys.has(s.stableKey) || s.publicationState === 'stale') continue;
      store.putSection({ ...s, publicationState: 'stale' });
      staleSections++;
    }
    for (const e of store.listExports(plan.fromSnapshotId)) {
      if (!exportPaths.has(e.artifactPath) || e.state === 'stale') continue;
      const next: ExportRecord = { ...e, state: 'stale' };
      store.putExport(next);
      staleExports++;
    }
  });
  const audiences = [...new Set(plan.affected.map((x) => x.audience).filter((x): x is Audience => x !== null))].filter((aud) => ws.config.audiences.includes(aud));
  const carriedForward = ws.config.audiences.filter((aud) => !audiences.includes(aud));
  const journeysNeedingCapture = [
    ...new Set(plan.affected.filter((x) => x.targetKind === 'journey' && x.reasons.some((r) => r.kind === 'unknown')).map((x) => x.stableKey.replace(/^user:/, ''))),
  ];
  const exported =
    audiences.length > 0
      ? await exportDocs(ws, plan.toSnapshotId, { audiences, ...(opts.now ? { now: opts.now } : {}), permalinkBase: opts.permalinkBase ?? null })
      : null;
  return { plan, staleSections, staleExports, regeneratedAudiences: audiences, carriedForward, export: exported, journeysNeedingCapture };
}

// ---------------------------------------------------------------- changelog

export interface ChangelogEntry {
  category: 'breaking' | 'addition' | 'change' | 'fix' | 'removal' | 'refactor' | 'ui' | 'commit';
  statement: string;
  /** observed = read from code/graph/metadata; inferred = classification label derived by rule. */
  basis: 'observed' | 'inferred';
  evidenceIds: string[];
}

export interface Changelog {
  from: { snapshotId: string; label: string; commitSha: string | null };
  to: { snapshotId: string; label: string; commitSha: string | null };
  entries: ChangelogEntry[];
  limitations: string[];
}

const PUBLIC_KINDS = /^(route|symbol|ui|module):/;

/** Evidence-backed changelog between two snapshots, grouped by category. Intent is never guessed. */
export function buildChangelog(ws: Workspace, fromSnapshotId: string, toSnapshotId: string): Changelog {
  const store = ws.store;
  const from = store.getSnapshot(fromSnapshotId);
  const to = store.getSnapshot(toSnapshotId);
  if (!from || !to) throw new DocKunError('not_found', 'Unknown snapshot for changelog');
  const { plan, addedKeys, removedKeys, modifiedKeys, renamedPaths } = planUpdate(ws, fromSnapshotId, toSnapshotId);
  const a = indexSnapshot(ws, fromSnapshotId);
  const b = indexSnapshot(ws, toSnapshotId);
  const entries: ChangelogEntry[] = [];
  const claimsFor = (snapshotId: string, subject: string): string[] =>
    store
      .listClaims(snapshotId)
      .filter((c) => c.subjectId === subject && c.status === 'observed')
      .map((c) => c.statement)
      .sort();
  const renames = new Map(renamedPaths.map((r) => [r.from, r.to]));

  const fileEvidence = (snapshotId: string, path: string): string[] =>
    store
      .listEvidence(snapshotId)
      .filter((e) => e.locator.path === path && e.locator.lineStart === undefined)
      .map((e) => e.id);
  for (const r of renamedPaths) {
    // Identical content hash at both paths; cite the file evidence of each side.
    const ev = [...fileEvidence(fromSnapshotId, r.from), ...fileEvidence(toSnapshotId, r.to)];
    entries.push({ category: 'refactor', statement: `File \`${r.from}\` moved to \`${r.to}\`.`, basis: ev.length > 0 ? 'observed' : 'inferred', evidenceIds: ev });
  }
  for (const key of addedKeys.filter((k) => PUBLIC_KINDS.test(k))) {
    const node = b.nodes.get(key);
    entries.push({ category: key.startsWith('ui:') ? 'ui' : 'addition', statement: `Added ${describe(key)}.`, basis: 'observed', evidenceIds: node?.evidenceIds ?? [] });
  }
  for (const key of removedKeys.filter((k) => PUBLIC_KINDS.test(k))) {
    const node = a.nodes.get(key);
    const publicApi = key.startsWith('route:') || key.startsWith('symbol:');
    entries.push({ category: 'removal', statement: `Removed ${describe(key)}.`, basis: 'observed', evidenceIds: node?.evidenceIds ?? [] });
    if (publicApi) entries.push({ category: 'breaking', statement: `Possibly breaking: ${describe(key)} no longer exists.`, basis: 'inferred', evidenceIds: node?.evidenceIds ?? [] });
  }
  for (const key of modifiedKeys.filter((k) => PUBLIC_KINDS.test(k))) {
    const mapped = renameKey(key, renames);
    const before = claimsFor(fromSnapshotId, key);
    const after = claimsFor(toSnapshotId, mapped);
    const gone = before.filter((s) => !after.includes(s));
    const fresh = after.filter((s) => !before.includes(s));
    const ev = [...(a.nodes.get(key)?.evidenceIds ?? []), ...(b.nodes.get(mapped)?.evidenceIds ?? [])];
    if (key.startsWith('ui:') && (gone.length > 0 || fresh.length > 0)) {
      entries.push({ category: 'ui', statement: `UI ${describe(mapped)} changed: ${gone.map((s) => `“${s}”`).join('; ') || '—'} → ${fresh.map((s) => `“${s}”`).join('; ') || '—'}`, basis: 'observed', evidenceIds: ev });
    } else if (mapped === key) {
      entries.push({ category: 'change', statement: `Changed ${describe(key)}.`, basis: 'observed', evidenceIds: ev });
    }
  }
  // Commits in range (present in target history, absent from baseline history).
  const baseCommits = new Set(store.listEvidence(fromSnapshotId, 'commit').map((e) => e.locator.commitSha));
  for (const ev of store.listEvidence(toSnapshotId, 'commit')) {
    if (baseCommits.has(ev.locator.commitSha)) continue;
    const subject = (ev.excerpt ?? '').split('\n')[0] ?? '';
    entries.push({ category: 'commit', statement: `${ev.locator.commitSha?.slice(0, 7) ?? '?'} ${subject}`, basis: 'observed', evidenceIds: [ev.id] });
    const label = /^(fix|bug|hotfix)\b|\bfix(es|ed)?\b/i.test(subject) ? 'fix' : /^(feat|add)\b|\badd(s|ed)?\b/i.test(subject) ? 'addition' : /^(refactor|rename|move)\b/i.test(subject) ? 'refactor' : null;
    if (label) entries.push({ category: label, statement: `Commit message suggests a ${label}: “${subject}”.`, basis: 'inferred', evidenceIds: [ev.id] });
  }
  const limitations = [...plan.limitations, 'Categories marked inferred are rule-based labels (commit message wording, removed public symbols), not verified intent.'];
  if (from.dirty || to.dirty) limitations.push('A dirty snapshot is included; commit range is approximate.');
  return {
    from: { snapshotId: fromSnapshotId, label: versionLabelFor(from), commitSha: from.commitSha },
    to: { snapshotId: toSnapshotId, label: versionLabelFor(to), commitSha: to.commitSha },
    entries,
    limitations,
  };
}

function describe(key: string): string {
  const m = /^(\w+):([^#]+)(?:#(.*))?$/.exec(key);
  if (!m) return `\`${key}\``;
  const [, kind, path, rest] = m;
  if (kind === 'route') return `route \`${path ?? ''}\``;
  if (kind === 'module') return `module \`${path ?? ''}\``;
  if (kind === 'ui') return `control \`${rest ?? ''}\` in \`${path ?? ''}\``;
  return `\`${rest ?? path ?? ''}\` in \`${path ?? ''}\``;
}

const ORDER: ChangelogEntry['category'][] = ['breaking', 'addition', 'ui', 'change', 'fix', 'removal', 'refactor', 'commit'];
const HEADINGS: Record<ChangelogEntry['category'], string> = {
  breaking: 'Possibly breaking',
  addition: 'Added',
  ui: 'User interface',
  change: 'Changed',
  fix: 'Fixes',
  removal: 'Removed',
  refactor: 'Moved / refactored',
  commit: 'Commits in range',
};

export function renderChangelogMarkdown(log: Changelog): string {
  const lines = [`# Changelog ${log.from.label} → ${log.to.label}`, '', `From \`${log.from.commitSha ?? 'working tree'}\` to \`${log.to.commitSha ?? 'working tree'}\`.`, ''];
  for (const cat of ORDER) {
    const items = log.entries.filter((e) => e.category === cat);
    if (items.length === 0) continue;
    lines.push(`## ${HEADINGS[cat]}`, '');
    for (const e of items) lines.push(`- ${e.statement}${e.basis === 'inferred' ? ' _(inferred)_' : ''}${e.evidenceIds.length ? ` <sub>${e.evidenceIds.slice(0, 3).join(', ')}</sub>` : ''}`);
    lines.push('');
  }
  lines.push('## Limitations', '', ...log.limitations.map((l) => `- ${l}`), '');
  return lines.join('\n');
}

/**
 * Write the changelog (internal/developer audience) to `<outDir>/CHANGELOG-<from>..<to>.md`.
 * Defaults to `<outputDir>/changelogs`, outside the publisher-managed version folders.
 */
export function writeChangelog(ws: Workspace, log: Changelog, opts: { outDir?: string } = {}): string {
  const dir = resolve(ws.root, opts.outDir ?? join(ws.config.outputDir, 'changelogs'));
  const file = join(dir, `CHANGELOG-${log.from.label}..${log.to.label}.md`);
  atomicWrite(file, renderChangelogMarkdown(log));
  return file;
}
