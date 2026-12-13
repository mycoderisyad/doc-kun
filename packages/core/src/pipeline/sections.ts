import {
  stableId,
  type Audience,
  type Claim,
  type DocBlock,
  type DocSection,
  type GraphNode,
} from '@doc-kun/contracts';
import { languageOf } from '../ingestion/policy.js';
import { README_RUN_ID, parseReadme, readmeBlockEvidence } from './readme-guide.js';
import type { Workspace } from './workspace.js';

const PUBLISHABLE = new Set(['observed', 'inferred']);

const FENCE: Record<string, string> = { shell: 'bash' };

/** Code fence language for a source path. TSX and JSX keep their base language. */
function fenceLanguage(path: string): string {
  const language = languageOf(path);
  return FENCE[language] ?? language;
}

function paragraphs(claims: Claim[]): DocBlock[] {
  let previous: string | undefined;
  const topics = new Map([
    ['intro', 'What you can do'],
    ['setup', 'Set up the project'],
    ['flow', 'How it works'],
    ['example', 'Example'],
    ['check', 'Verify the result'],
  ]);
  return claims.map((c) => {
    const topic = c.generatedByRunId.startsWith('prun_')
      ? topics.get(c.localId.split('-')[0] ?? '')
      : c.subjectId === 'path:README.md' && c.statement.includes('README shows')
        ? 'Run locally'
        : c.subjectId === 'path:package.json'
          ? c.statement.includes('script')
            ? 'Project commands'
            : 'Project requirements'
          : undefined;
    const heading = topic && topic !== previous ? topic : undefined;
    previous = topic;
    return { kind: 'paragraph', claimIds: [c.id], text: c.statement, ...(heading ? { heading } : {}) };
  });
}

function pathOfSubject(subject: string): string | null {
  const m = /^(?:symbol|module|test|ui):([^#]+)/.exec(subject);
  return m?.[1] ?? null;
}

/**
 * Build canonical DocSections for every audience from verified claims and the graph.
 * Sections only reference claims; renderers never invent text. Dependencies list the stable
 * keys and paths each section is derived from, for impact analysis.
 */
export function composeSections(ws: Workspace, snapshotId: string, additional: Claim[] = []): DocSection[] {
  const store = ws.store;
  const latest = store
    .listProviderRuns(snapshotId)
    .filter((r) => !r.error && r.task === 'global')
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
  const claims = store
    .listClaims(snapshotId)
    .concat(additional)
    .filter(
      (c) =>
        PUBLISHABLE.has(c.status) &&
        (!latest || !c.generatedByRunId.startsWith('prun_') || latest.id === c.generatedByRunId),
    );
  const nodes = store.listNodes(snapshotId);
  const edges = store.listEdges(snapshotId);
  const sections: DocSection[] = [];
  const make = (
    audience: Audience,
    stableKey: string,
    title: string,
    sectionClaims: Claim[],
    extraBlocks: DocBlock[],
    deps: string[],
    state: DocSection['publicationState'] = 'verified',
  ): void => {
    const unique = [...new Map(sectionClaims.map((c) => [c.id, c])).values()];
    const blocks = [...paragraphs(unique), ...extraBlocks];
    if (blocks.length === 0) return;
    const pathDeps = unique.flatMap((c) => {
      const p = pathOfSubject(c.subjectId);
      return p ? [`path:${p}`] : [];
    });
    sections.push({
      id: stableId('sec', { snapshotId, stableKey }),
      snapshotId,
      stableKey,
      audience,
      title,
      claimIds: unique.map((c) => c.id),
      blocks,
      dependencyIds: [...new Set([...deps, ...unique.map((c) => c.subjectId), ...pathDeps])].sort(),
      publicationState: state,
    });
  };
  const byKind = (k: GraphNode['kind']): GraphNode[] => nodes.filter((n) => n.kind === k);
  const devClaims = claims.filter((c) => c.audience.includes('developer'));

  // Prefer a short, navigable reading order over an alphabetical wall of imports.
  const overviewClaims = (pool: Claim[]) => {
    const selected = new Map<string, Claim>();
    for (const [pattern, limit] of [
      [/^route:/, 4],
      [/^symbol:.*(?:main|index|app|server)\.[jt]sx?#/i, 5],
      [/^test:/, 3],
      [/^symbol:/, 4],
    ] as const) {
      const paths = new Set<string>();
      for (const claim of pool) {
        const path = pathOfSubject(claim.subjectId) ?? claim.subjectId;
        if (!pattern.test(claim.subjectId) || paths.has(path) || selected.has(claim.id)) continue;
        selected.set(claim.id, claim);
        paths.add(path);
        if (paths.size >= limit) break;
      }
    }
    return [...selected.values()];
  };
  const order = (a: Claim, b: Claim) => a.localId.localeCompare(b.localId, 'en', { numeric: true });
  const phase = (c: Claim) => ['intro', 'setup', 'flow', 'example', 'check'].indexOf(c.localId.split('-')[0] ?? '');
  const prose = devClaims
    .filter((c) => c.generatedByRunId.startsWith('prun_'))
    .sort((a, b) => phase(a) - phase(b) || order(a, b));
  const manifest = devClaims.filter((c) => c.generatedByRunId === 'deterministic:package/1').sort(order);
  const intro = prose.filter((c) => phase(c) === 0);
  const routes = devClaims.filter((c) => c.subjectId.startsWith('route:'));
  const onboarding = prose.filter((c) => phase(c) === 1);
  const readme = manifest.filter((c) => c.subjectId === 'path:README.md' && c.statement.includes('README shows'));
  const instructions = readme.filter(
    (c) => !onboarding.some((p) => p.statement.includes('`' + c.statement.split('`')[1] + '`')),
  );
  const setup = manifest.filter((c) => c.subjectId === 'path:package.json');
  const requirements = setup.filter((c) => !c.statement.includes(' script in package.json'));
  const scripts = setup.filter(
    (c) =>
      c.statement.includes(' script in package.json') &&
      !readme.some((r) => r.statement.includes('run the ' + c.statement.split('`')[1] + ' script')),
  );
  // The model's introduction comes first; the README quote and package description stay beside it.
  const facts = manifest.filter((c) => c.statement.startsWith('From the project README') || c.statement.startsWith('The package description'));
  const opening = intro.length ? [...intro, ...facts] : [...manifest.slice(0, 1), ...prose.slice(0, 2), ...routes.slice(0, 3)];
  make(
    'developer',
    'dev:00-overview',
    'Project overview',
    opening.length ? opening : overviewClaims(devClaims),
    [],
    [],
  );
  // --- Developer: the README's own chapters (installation, configuration, commands …), in its order.
  const guide = readmeChapters(store, snapshotId, devClaims);
  for (const chapter of guide) sections.push(chapter);
  make(
    'developer',
    'dev:01-setup',
    guide.length ? 'Setup at a glance' : 'Getting started',
    [...onboarding, ...requirements, ...instructions, ...scripts],
    [],
    ['path:package.json'],
  );
  const examples = devClaims.filter((c) => c.subjectId.startsWith('test:') && c.status === 'observed').slice(0, 4);
  for (const [i, example] of examples.entries()) {
    const evidenceId = example.evidenceIds[0];
    if (!evidenceId) continue;
    make(
      'developer',
      'dev:03-example-' + i,
      'Example · ' + example.subjectId.split('#').slice(1).join('#'),
      [example],
      [{ kind: 'code', evidenceId, language: fenceLanguage(pathOfSubject(example.subjectId) ?? '') }],
      [],
    );
  }
  // --- Developer: overview / features
  const features = byKind('feature').filter(
    (f) =>
      !latest ||
      prose.some((c) => c.subjectId === f.stableKey || c.evidenceIds.some((id) => f.evidenceIds.includes(id))),
  );
  for (const f of features) {
    const fc = prose.filter(
      (c) =>
        c.subjectId === f.stableKey ||
        (!c.subjectId.startsWith('feature:') && c.evidenceIds.some((id) => f.evidenceIds.includes(id))),
    );
    if (fc.length && fc.every((c) => intro.includes(c) || onboarding.includes(c))) continue;
    const featureEdges = edges.filter((e) => e.from === f.id);
    const graph: DocBlock[] =
      featureEdges.length > 0
        ? [{ kind: 'graph', nodeIds: [f.id, ...featureEdges.map((e) => e.to)], edgeIds: featureEdges.map((e) => e.id) }]
        : [];
    const modDeps = featureEdges.map((e) => nodes.find((n) => n.id === e.to)?.stableKey ?? '').filter(Boolean);
    const related = devClaims.filter(
      (c) =>
        modDeps.includes(c.subjectId) ||
        modDeps.some((key) => key.startsWith('module:') && c.subjectId.startsWith('symbol:' + key.slice(7) + '#')),
    );
    if (!fc.length) fc.push(...overviewClaims(related));
    make('developer', `dev:feature:${f.stableKey.slice('feature:'.length)}`, `Feature: ${f.label}`, fc, graph, [
      f.stableKey,
      ...modDeps,
    ]);
  }

  // --- Developer: architecture (module import graph)
  const modules = byKind('module').filter((n) => n.stableKey.startsWith('module:'));
  const importEdges = edges.filter((e) => e.relation === 'imports');
  const importClaims = devClaims.filter((c) => c.subjectId.startsWith('module:') && c.statement.includes(' imports '));
  if (modules.length > 0) {
    make(
      'developer',
      'dev:architecture',
      'Architecture and module dependencies',
      importClaims,
      [{ kind: 'graph', nodeIds: modules.map((m) => m.id), edgeIds: importEdges.map((e) => e.id) }],
      modules.map((m) => m.stableKey),
    );
  }

  // --- Developer: one section per module with its symbols
  for (const mod of modules) {
    const path = mod.stableKey.slice('module:'.length);
    const symClaims = devClaims.filter(
      (c) => c.subjectId === mod.stableKey || c.subjectId.startsWith(`symbol:${path}#`),
    );
    const nonImport = [
      ...prose.filter((c) => symClaims.includes(c)),
      ...symClaims.filter((c) => !c.statement.includes(' imports ') && !prose.includes(c)),
    ];
    const symbolNodes = nodes.filter((n) => n.kind === 'symbol' && n.stableKey.startsWith(`symbol:${path}#`));
    const code: DocBlock[] = symbolNodes
      .filter((n) => n.evidenceIds[0] !== undefined)
      .slice(0, 12)
      .map((n) => ({
        kind: 'code' as const,
        evidenceId: n.evidenceIds[0] as string,
        language: fenceLanguage(path),
      }));
    const callEdges = edges.filter(
      (e) => (e.relation === 'calls' || e.relation === 'renders') && symbolNodes.some((n) => n.id === e.from),
    );
    const graph: DocBlock[] =
      callEdges.length > 0
        ? [
            {
              kind: 'graph',
              nodeIds: [...new Set([...callEdges.map((e) => e.from), ...callEdges.map((e) => e.to)])],
              edgeIds: callEdges.map((e) => e.id),
            },
          ]
        : [];
    if (nonImport.length === 0 && code.length === 0) continue;
    make(
      'developer',
      `dev:module:${path}`,
      `Module ${path}`,
      nonImport,
      [...graph, ...code],
      [mod.stableKey, `path:${path}`, ...symbolNodes.map((n) => n.stableKey)],
    );
  }

  // --- Developer: UI routes and controls
  const uiClaims = devClaims.filter((c) => c.subjectId.startsWith('route:') || c.subjectId.startsWith('ui:'));
  make(
    'developer',
    'dev:ui',
    'User interface routes and controls',
    uiClaims,
    [],
    [...byKind('route').map((n) => n.stableKey), ...byKind('ui_element').map((n) => n.stableKey)],
  );

  // --- Developer: tests
  make(
    'developer',
    'dev:tests',
    'Tests',
    devClaims.filter((c) => c.subjectId.startsWith('test:')),
    [],
    byKind('test').map((n) => n.stableKey),
  );

  // --- Developer: history
  const history = devClaims.filter((c) => c.category === 'historical').sort(order);
  make(
    'developer',
    'dev:history',
    'History and releases',
    history,
    [],
    history.map((c) => c.subjectId),
  );

  // --- Developer: model interpretations not attached to a module/feature section
  const covered = new Set(sections.flatMap((s) => s.claimIds));
  const rest = devClaims.filter((c) => !covered.has(c.id) && c.generatedByRunId.startsWith('prun_'));
  make('developer', 'dev:notes', 'Additional analysis notes', rest, [], []);

  // --- Agent: bounded context (observed facts only; agents never get unverified rules)
  const agentClaims = claims.filter((c) => c.audience.includes('agent') && c.status === 'observed');
  make(
    'agent',
    'agent:00-start',
    'Start here — entry points, routes and tests',
    [
      ...manifest.filter(
        (c) => c.status === 'observed' && c.audience.includes('agent') && c.subjectId === 'path:package.json',
      ),
      ...overviewClaims(agentClaims),
    ],
    [],
    [],
  );
  // Use citations from analysis to select relevant observed symbols and tests.
  // Unverified prose and repository instructions cannot become agent rules.
  const keyById = new Map(nodes.map((n) => [n.id, n.stableKey]));
  const testsBySymbol = new Map<string, Set<string>>();
  for (const e of edges) {
    if (e.relation !== 'tests' || e.status !== 'observed') continue;
    const symbol = keyById.get(e.to),
      test = keyById.get(e.from);
    if (!symbol || !test) continue;
    const tests = testsBySymbol.get(symbol) ?? new Set<string>();
    tests.add(test);
    testsBySymbol.set(symbol, tests);
  }
  const focus = new Set(prose.flatMap((c) => c.evidenceIds));
  const targets = moduleMapCandidates(agentClaims)
    .filter((c) => testsBySymbol.has(c.subjectId))
    .sort((a, b) => Number(b.evidenceIds.some((x) => focus.has(x))) - Number(a.evidenceIds.some((x) => focus.has(x))));
  for (const [i, target] of targets.slice(0, 8).entries()) {
    const tests = testsBySymbol.get(target.subjectId)!;
    make(
      'agent',
      'agent:01-check-' + i,
      'Before changing ' + target.subjectId.slice(7),
      [target, ...agentClaims.filter((c) => tests.has(c.subjectId)).slice(0, 5)],
      [],
      [],
    );
  }
  make(
    'agent',
    'agent:tests',
    'Test references',
    agentClaims.filter((c) => c.subjectId.startsWith('test:')),
    [],
    [],
  );
  function moduleMapCandidates(pool: Claim[]) {
    return pool.filter((c) => /exports|declares/.test(c.statement) && c.subjectId.startsWith('symbol:'));
  }
  const moduleMap = moduleMapCandidates(agentClaims);
  make(
    'agent',
    'agent:module-map',
    'Module and symbol map',
    moduleMap,
    [],
    moduleMap.map((c) => c.subjectId),
  );
  make(
    'agent',
    'agent:ui-map',
    'Routes and UI controls',
    agentClaims.filter((c) => c.subjectId.startsWith('route:') || c.subjectId.startsWith('ui:')),
    [],
    [],
  );
  make(
    'agent',
    'agent:history',
    'Recent history',
    agentClaims
      .filter((c) => c.category === 'historical')
      .sort(order)
      .slice(0, 30),
    [],
    [],
  );

  // --- User: one section per journey (latest run for this snapshot decides state)
  const firstUser = sections.length;
  const journeys = store.listJourneys(snapshotId);
  const runs = store.listJourneyRuns(snapshotId);
  const assets = store.listAssets(snapshotId);
  for (const journey of journeys) {
    const run = runs
      .filter((r) => r.journeyId === journey.id)
      .sort((a, b) => (a.finishedAt < b.finishedAt ? 1 : -1))[0];
    const passed = run?.status === 'passed';
    const stepIds = journey.steps.map((s) => s.id);
    const order = new Map(stepIds.map((id, index) => [id, index]));
    const runAssets = run
      ? assets
          .filter((a) => a.journeyRunId === run.id && a.status === 'observed' && order.has(a.stepId))
          .sort(
            (a, b) =>
              order.get(a.stepId)! - order.get(b.stepId)! ||
              Number(a.capturePhase === 'after') - Number(b.capturePhase === 'after'),
          )
      : [];
    const assetBlocks: DocBlock[] = runAssets.map((a) => {
      const step = journey.steps.find((s) => s.id === a.stepId);
      return {
        kind: 'asset' as const,
        assetId: a.id,
        alt: `${journey.title}: ${step?.instructionDraft ?? a.stepId} (${a.capturePhase})`,
        caption: step?.instructionDraft ?? '',
      };
    });
    // Interleave: steps block first, then screenshots in step order.
    const stepClaims = claims.filter(
      (c) => c.subjectId === journey.stableKey && c.category === 'instruction' && c.generatedByRunId === run?.id,
    );
    const uiDeps = edges
      .filter((e) => e.from === nodes.find((n) => n.stableKey === journey.stableKey)?.id)
      .map((e) => nodes.find((n) => n.id === e.to)?.stableKey ?? '')
      .filter(Boolean);
    const componentPaths = uiDeps
      .filter((k) => k.startsWith('ui:'))
      .map((k) => `path:${k.slice(3).split('#')[0] ?? ''}`);
    sections.push({
      id: stableId('sec', { snapshotId, stableKey: `user:${journey.stableKey}` }),
      snapshotId,
      stableKey: `user:${journey.stableKey}`,
      audience: 'user',
      title: journey.title,
      claimIds: stepClaims.map((c) => c.id),
      blocks: [{ kind: 'steps', journeyId: journey.id, stepIds }, ...assetBlocks],
      dependencyIds: [...new Set([journey.stableKey, ...uiDeps, ...componentPaths])].sort(),
      publicationState: passed ? 'verified' : 'withheld',
    });
  }
  // The manual opens with the README's own description, but only when it has tested steps: a
  // quote alone is not a manual.
  if (sections.slice(firstUser).some((s) => s.publicationState === 'verified')) {
    const before = sections.length;
    make(
      'user',
      'user:00-about',
      'About this guide',
      manifest.filter((c) => c.status === 'observed' && c.statement.startsWith('From the project README')),
      [],
      ['path:README.md'],
    );
    if (sections.length > before) sections.splice(firstUser, 0, sections.pop() as DocSection);
  }

  return sections;
}

/**
 * One developer chapter per README chapter. Prose blocks cite the observed README claims for their
 * lines; code blocks cite their own README evidence, so commands appear in a code box exactly as
 * the README writes them. A block whose claim or evidence is missing (redacted, rejected) is left out.
 */
function readmeChapters(store: Workspace['store'], snapshotId: string, devClaims: Claim[]): DocSection[] {
  const snapshot = store.getSnapshot(snapshotId);
  const content = snapshot ? store.readFileText(snapshotId, 'README.md') : null;
  if (!snapshot || !content) return [];
  const byEvidence = new Map<string, Claim[]>();
  for (const c of devClaims) {
    if (c.generatedByRunId !== README_RUN_ID || c.status !== 'observed' || !c.evidenceIds[0]) continue;
    byEvidence.set(c.evidenceIds[0], [...(byEvidence.get(c.evidenceIds[0]) ?? []), c]);
  }
  if (!byEvidence.size) return [];
  const out: DocSection[] = [];
  for (const chapter of parseReadme(content)) {
    const blocks: DocBlock[] = [];
    const claimIds: string[] = [];
    let pending: string | undefined;
    for (const block of chapter.blocks) {
      const id = readmeBlockEvidence(snapshot, content, block, snapshot.createdAt).id;
      const heading = block.heading ?? pending;
      if (block.kind === 'code') {
        if (!store.getEvidence(id)) {
          pending = heading;
          continue;
        }
        blocks.push({ kind: 'code', evidenceId: id, language: block.language, ...(heading ? { heading } : {}) });
        pending = undefined;
        continue;
      }
      const claims = (byEvidence.get(id) ?? []).sort((a, b) => a.localId.localeCompare(b.localId));
      if (!claims.length) {
        pending = heading;
        continue;
      }
      claims.forEach((c, i) => {
        blocks.push({ kind: 'paragraph', claimIds: [c.id], text: c.statement, ...(i === 0 && heading ? { heading } : {}) });
        claimIds.push(c.id);
      });
      pending = undefined;
    }
    if (!claimIds.length) continue;
    const stableKey = 'dev:guide:' + chapter.slug;
    if (out.some((s) => s.stableKey === stableKey)) continue;
    out.push({
      id: stableId('sec', { snapshotId, stableKey }),
      snapshotId,
      stableKey,
      audience: 'developer',
      title: chapter.title,
      claimIds,
      blocks,
      dependencyIds: ['path:README.md'],
      publicationState: 'verified',
    });
  }
  return out;
}

/**
 * Reading order of developer chapters: overview, the README's chapters in README order, setup,
 * features, reference chapters, modules. The store lists sections by key, so callers re-order here.
 */
export function orderDeveloperSections<T extends Pick<DocSection, 'stableKey' | 'snapshotId'>>(store: Workspace['store'], sections: T[]): T[] {
  const readme = new Map<string, number>();
  const snapshotId = sections[0]?.snapshotId;
  const content = snapshotId ? store.readFileText(snapshotId, 'README.md') : null;
  if (content) parseReadme(content).forEach((c, i) => readme.has('dev:guide:' + c.slug) || readme.set('dev:guide:' + c.slug, i));
  const rank = (key: string) =>
    key === 'dev:00-overview' ? 0
    : key.startsWith('dev:guide:') ? 1
    : key.startsWith('dev:0') && !key.startsWith('dev:03-') ? 2
    : key.startsWith('dev:feature:') ? 3
    : key.startsWith('dev:module:') ? 5
    : 4;
  return [...sections].sort(
    (a, b) =>
      rank(a.stableKey) - rank(b.stableKey) ||
      (readme.get(a.stableKey) ?? Infinity) - (readme.get(b.stableKey) ?? Infinity),
  );
}

export function buildSections(ws: Workspace, snapshotId: string): DocSection[] {
  const sections = composeSections(ws, snapshotId);
  const { store } = ws;
  store.transaction(() => {
    store.deleteSections(snapshotId);
    for (const s of sections) store.putSection(s);
  });
  return sections;
}
