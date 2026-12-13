import { join } from 'node:path';
import {
  DocKunError,
  Journey,
  canonicalHash,
  sha256,
  stableId,
  type CaptureAsset,
  type ClaimCandidate,
  type Evidence,
  type ExecutionGrant,
  type GraphEdge,
  type GraphNode,
  type JourneyRun,
} from '@doc-kun/contracts';
import { extractUiInventory, runJourney, validateJourney, type UiInventory } from '@doc-kun/visual';
import { spanEvidence } from '../ingestion/scan.js';
import { storeVerified, verifyCandidate } from '../evidence/verifier.js';
import type { Workspace } from './workspace.js';

export interface CaptureOptions {
  baseUrl: string;
  /** Explicit user approval to drive a browser against baseUrl. */
  approveExecution: boolean;
  /** Explicit approval for journeys that mutate (fixture-only) data. */
  allowMutation: boolean;
  /** Which surface recorded the approval (audit trail). Defaults to the CLI flag. */
  grantedBy?: 'cli_flag' | 'interactive' | 'config' | 'studio';
  expectedRevision?: string;
  timeoutMs?: number;
  annotationStyle?: 'box' | 'arrow' | 'number' | 'combined';
  accent?: string;
  signal?: AbortSignal;
  now?: string;
}

/** Propose read-only, single-page tours only for controls attributed to a static route. */
export function suggestTours(ws: Workspace, snapshotId: string): Journey[] {
  const inventory = inventoryFor(ws, snapshotId);
  const tours: Journey[] = [];
  for (const route of inventory.routes) {
    if (!/^\/(?:[\w-]+\/?)*$/.test(route.path) || !route.evidenceIds.length) continue;
    const targets: Journey['targets'] = [];
    for (const el of inventory.elements) {
      if (el.routeId !== route.id || el.conditional || !el.name || !el.evidenceIds.length ||
          el.uncertainty.length || el.name.length > 70 || !el.role) continue;
      if (inventory.elements.filter(other => other.name === el.name && other.role === el.role).length !== 1) continue;
      targets.push({ id: 'item-' + targets.length, description: el.name, uiElementId: el.id,
        locator: { by: 'role', role: el.role, name: el.name, exact: true } });
      if (targets.length === 4) break;
    }
    if (!targets.length) continue;
    const stableKey = 'journey:overview-' + canonicalHash(route.path).slice(0, 16);
    const journey = Journey.safeParse({
      id: stableId('jrn', { snapshotId, stableKey }), stableKey, snapshotId,
      title: 'Find ' + targets[0]!.description, role: 'user', locale: ws.config.locale,
      baseUrlId: 'local', fixtureId: 'reviewed-preview', routes: { page: route.path },
      targets, fixtureValues: {}, mutation: 'none',
      steps: [{ id: 'open', action: { kind: 'navigate', routeId: 'page' },
        assertAfter: [{ kind: 'url', routeId: 'page' }, ...targets.map(t => ({ kind: 'visible', targetId: t.id }))],
        capture: 'after', highlightIds: targets.map(t => t.id), evidenceIds: route.evidenceIds,
        instructionDraft: 'Open ' + route.path + ' and locate the highlighted controls: ' + targets.map(t => t.description).join(', ') + '.',
      }],
    });
    if (journey.success && validateJourney(journey.data, inventory).valid) tours.push(journey.data);
  }
  return tours;
}

export interface CaptureOutcome {
  journey: Journey;
  run: JourneyRun;
  assets: CaptureAsset[];
  blockedRequests: number;
  limitations: string[];
  claimStatus: Record<string, number>;
}

/** Re-derive the UI inventory for a stored snapshot (deterministic, local). */
export function inventoryFor(ws: Workspace, snapshotId: string): UiInventory {
  const snapshot = ws.store.getSnapshot(snapshotId);
  if (!snapshot) throw new DocKunError('not_found', `Unknown snapshot ${snapshotId}`);
  const files = ws.store
    .listFiles(snapshotId)
    .filter((f) => /\.(tsx|jsx)$/.test(f.path))
    .map((f) => ({ path: f.path, content: ws.store.readFileText(snapshotId, f.path) ?? '' }));
  const text = new Map(files.map((f) => [f.path, f.content]));
  return extractUiInventory(files, {
    snapshotId,
    evidenceIdFor: (span) => spanEvidence(snapshot, span.path, text.get(span.path) ?? '', span.lineStart, span.lineEnd, 'source', snapshot.createdAt).id,
  });
}

/** Bind a reviewed journey definition to a snapshot and its UI inventory (by test id / role+name / label / text). */
export function bindJourney(definition: unknown, snapshotId: string, inventory: UiInventory): Journey {
  const raw = Journey.safeParse(definition);
  if (!raw.success) throw new DocKunError('invalid_input', `Invalid journey definition: ${raw.error.message.slice(0, 400)}`);
  const j = raw.data;
  const targets = j.targets.map((t) => {
    const loc = t.locator;
    const match = inventory.elements.filter((el) =>
      loc.by === 'testId' ? el.testId === loc.value : loc.by === 'role' ? el.role === loc.role && el.name === loc.name : loc.by === 'label' ? el.label === loc.value : el.name === loc.value,
    );
    return { ...t, uiElementId: match.length === 1 && match[0] ? match[0].id : null };
  });
  const bound = { ...j, id: stableId('jrn', { snapshotId, stableKey: j.stableKey }), snapshotId, targets };
  const validation = validateJourney(bound, inventory);
  if (!validation.valid) {
    throw new DocKunError('invalid_input', `Journey ${j.stableKey} does not match snapshot UI inventory`, { details: { issues: validation.issues } });
  }
  return Journey.parse(bound);
}

export async function captureJourney(ws: Workspace, snapshotId: string, definition: unknown, opts: CaptureOptions): Promise<CaptureOutcome> {
  if (!opts.approveExecution) {
    throw new DocKunError('approval_required', 'Running a browser journey requires explicit execution approval', {
      hint: 'Start the app yourself on a loopback URL, review the journey file, then pass --approve-execution.',
    });
  }
  const store = ws.store;
  const snapshot = store.getSnapshot(snapshotId);
  if (!snapshot) throw new DocKunError('not_found', `Unknown snapshot ${snapshotId}`);
  const now = opts.now ?? new Date().toISOString();
  const inventory = inventoryFor(ws, snapshotId);
  const journey = bindJourney(definition, snapshotId, inventory);
  if (journey.mutation !== 'none' && !opts.allowMutation) {
    throw new DocKunError('approval_required', `Journey ${journey.stableKey} mutates fixture data`, { hint: 'Pass --allow-mutation for disposable fixture data only.' });
  }
  const approvedAt = new Date(now);
  const grant: ExecutionGrant = {
    id: stableId('appr', { journey: journey.id, baseUrl: opts.baseUrl, at: now }),
    baseUrl: opts.baseUrl,
    allowedRouteIds: Object.keys(journey.routes),
    allowedRoutes: { ...journey.routes },
    allowMutation: opts.allowMutation,
    timeoutMs: opts.timeoutMs ?? 120_000,
    approvedBy: opts.grantedBy === 'studio' ? 'studio' : 'cli',
    approvedAt: now,
    expiresAt: new Date(approvedAt.getTime() + 60 * 60_000).toISOString(),
  };
  store.putApproval({
    id: grant.id,
    projectId: ws.project.id,
    action: 'execution',
    scopeHash: canonicalHash({ journey, baseUrl: opts.baseUrl }),
    snapshotId,
    grantedBy: opts.grantedBy ?? 'cli_flag',
    grantedAt: now,
    expiresAt: grant.expiresAt,
  });
  const assetDir = join(ws.stateDir, 'assets');
  const result = await runJourney({
    journey,
    grant,
    snapshotId,
    assetDir,
    viewport: ws.config.visual.viewport,
    ...(opts.expectedRevision ? { expectedRevision: opts.expectedRevision } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
    ...(opts.annotationStyle ? { annotationStyle: opts.annotationStyle } : {}),
    ...(opts.accent ? { accent: opts.accent } : {}),
  });
  if (result.run.providerCalls !== 0) throw new DocKunError('internal', 'Capture must not call a model');

  // Runtime + screenshot evidence, graph links and instruction claims.
  const evidence: Evidence[] = [];
  const candidates: ClaimCandidate[] = [];
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const nodeId = (key: string): string => stableId('node', { snapshotId, stableKey: key });
  const graphKeys = new Set(store.listNodes(snapshotId).map((n) => n.stableKey));
  const journeyNode: GraphNode = { id: nodeId(journey.stableKey), snapshotId, kind: 'journey', label: journey.title, stableKey: journey.stableKey, evidenceIds: [] };
  nodes.push(journeyNode);
  const uiKeyById = uiKeys(store.listNodes(snapshotId, 'ui_element'), inventory);
  for (const target of journey.targets) {
    const key = target.uiElementId ? uiKeyById.get(target.uiElementId) : undefined;
    if (key && graphKeys.has(key)) {
      edges.push({ id: stableId('edge', { snapshotId, from: journeyNode.id, to: nodeId(key), relation: 'depends_on' }), snapshotId, from: journeyNode.id, to: nodeId(key), relation: 'depends_on', status: 'observed', evidenceIds: [] });
    }
  }
  for (const path of Object.values(journey.routes)) {
    const key = `route:${path}`;
    if (graphKeys.has(key)) {
      edges.push({ id: stableId('edge', { snapshotId, from: journeyNode.id, to: nodeId(key), relation: 'depends_on' }), snapshotId, from: journeyNode.id, to: nodeId(key), relation: 'depends_on', status: 'observed', evidenceIds: [] });
    }
  }
  for (const step of result.run.steps) {
    const def = journey.steps.find((s) => s.id === step.stepId);
    if (!def || step.status !== 'passed') continue;
    const excerpt = JSON.stringify({
      journey: journey.stableKey,
      run: result.run.id,
      step: step.stepId,
      action: def.action.kind,
      routePath: def.action.kind === 'navigate' ? (journey.routes[def.action.routeId] ?? null) : null,
      observedLabel: step.observedLabel,
      assertions: step.assertions,
      browser: result.run.browserVersion,
    });
    const locator = { externalId: `journey-run:${result.run.id}#${step.stepId}` };
    const ev: Evidence = { id: stableId('ev', { snapshotId, kind: 'runtime', locator, contentHash: sha256(excerpt) }), snapshotId, kind: 'runtime', locator, contentHash: sha256(excerpt), excerpt, capturedAt: now, visibility: 'client_safe' };
    evidence.push(ev);
    const assetEvidence: string[] = [];
    for (const asset of result.assets.filter((a) => a.stepId === step.stepId && a.status === 'observed')) {
      const aLoc = { externalId: `asset:${asset.id}` };
      const aExcerpt = `Screenshot (${asset.capturePhase}) of ${asset.urlPath} at ${asset.viewport.width}x${asset.viewport.height}; observed label: ${step.observedLabel ?? 'n/a'}; raw ${asset.rawHash}`;
      const aEv: Evidence = { id: stableId('ev', { snapshotId, kind: 'screenshot', locator: aLoc, contentHash: asset.rawHash }), snapshotId, kind: 'screenshot', locator: aLoc, contentHash: asset.rawHash, excerpt: aExcerpt, capturedAt: now, visibility: 'client_safe' };
      evidence.push(aEv);
      assetEvidence.push(aEv.id);
      const assetNode: GraphNode = { id: nodeId(`asset:${journey.stableKey}#${step.stepId}#${asset.capturePhase}`), snapshotId, kind: 'asset', label: `${journey.title} — ${step.stepId} (${asset.capturePhase})`, stableKey: `asset:${journey.stableKey}#${step.stepId}#${asset.capturePhase}`, evidenceIds: [aEv.id] };
      nodes.push(assetNode);
      edges.push({ id: stableId('edge', { snapshotId, from: assetNode.id, to: journeyNode.id, relation: 'captures' }), snapshotId, from: assetNode.id, to: journeyNode.id, relation: 'captures', status: 'observed', evidenceIds: [aEv.id] });
    }
    const statement = instructionStatement(def.action.kind, step.observedLabel, journey.routes, def.action);
    if (statement) {
      candidates.push({ localId: `step-${step.stepId}`, statement, subjectId: journey.stableKey, evidenceIds: [ev.id, ...assetEvidence], scopeSnapshotId: snapshotId, category: 'instruction', limitations: [`Observed in run ${result.run.id} (${result.run.browserVersion}) with fixture "${journey.fixtureId}"; proves this run only.`] });
    }
  }
  journeyNode.evidenceIds = evidence.filter((e) => e.kind === 'runtime').map((e) => e.id);

  store.transaction(() => {
    store.putJourney(journey);
    store.putJourneyRun(result.run, result.assets);
    for (const ev of evidence) store.putEvidence(ev);
    store.putGraph(nodes, edges);
  });
  const knownSubjects = new Set([...graphKeys, journey.stableKey]);
  const verified = candidates.map((c) => verifyCandidate(c, { store, snapshotId, runId: result.run.id, origin: 'runtime', knownSubjects, audience: ['user', 'developer'] }));
  storeVerified(store, verified);
  const claimStatus: Record<string, number> = {};
  for (const v of verified) claimStatus[v.claim.status] = (claimStatus[v.claim.status] ?? 0) + 1;
  return { journey, run: result.run, assets: result.assets, blockedRequests: result.blockedRequests, limitations: result.limitations, claimStatus };
}

function uiKeys(nodes: GraphNode[], inventory: UiInventory): Map<string, string> {
  // UI nodes carry the same evidence IDs as their inventory element.
  const map = new Map<string, string>();
  for (const el of inventory.elements) {
    const node = nodes.find((n) => n.evidenceIds.length > 0 && n.evidenceIds.every((e) => el.evidenceIds.includes(e)));
    if (node) map.set(el.id, node.stableKey);
  }
  return map;
}

function instructionStatement(kind: string, label: string | null, routes: Record<string, string>, action: Journey['steps'][number]['action']): string | null {
  if (kind === 'navigate' && action.kind === 'navigate') {
    const path = routes[action.routeId];
    return path ? `Open the page at \`${path}\`.` : null;
  }
  if (!label) return null;
  if (kind === 'click') return `Click \`${label}\`.`;
  if (kind === 'fill') return `Enter a value in \`${label}\`.`;
  if (kind === 'select') return `Choose an option in \`${label}\`.`;
  return null;
}
