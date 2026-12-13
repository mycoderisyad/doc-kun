// DocKunBench (fixture slice). Usage: pnpm build:ts && node benchmarks/run.mjs [--live-record <file.json>]
// Runs the real pipeline on the synthetic inventory fixture (no model calls) and scores it against
// hand-written gold labels in benchmarks/gold/inventory-fixture.gold.json. Optionally scores the model
// claims stored in a live-analysis record produced by packages/core/src/pipeline/analyze.integration.test.ts.
// Every number written is computed here from real runs; nothing is estimated or copied.
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const imp = (p) => import(pathToFileURL(join(root, p)).href);
const core = await imp('packages/core/dist/index.js');
const { scanClientLeakage } = await imp('packages/publishing/dist/index.js');
const { setupInventoryFixture } = await imp('scripts/fixture-setup.ts');
const { serveFixture } = await imp('fixtures/inventory-app/serve.ts');

const args = process.argv.slice(2);
const liveRecordPath = args.includes('--live-record') ? args[args.indexOf('--live-record') + 1] : null;
const gold = JSON.parse(readFileSync(join(here, 'gold', 'inventory-fixture.gold.json'), 'utf8'));
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const ratio = (n, d) => (d === 0 ? null : Number((n / d).toFixed(4)));
const ms = async (fn) => {
  const t = performance.now();
  const value = await fn();
  return [value, Math.round(performance.now() - t)];
};
const freePort = () =>
  new Promise((ok, fail) => {
    const s = createServer();
    s.on('error', fail);
    s.listen(0, '127.0.0.1', () => {
      const a = s.address();
      s.close(() => ok(typeof a === 'object' && a ? a.port : 0));
    });
  });

const tmp = mkdtempSync(join(tmpdir(), 'doc-kun-bench-'));
const startedAt = new Date().toISOString();
const timings = {};
const servers = [];
let ws;
try {
  const fixture = setupInventoryFixture({ dir: join(tmp, 'repo') });
  ws = core.openWorkspace(tmp, { projectName: 'Inventory App' });
  const scans = {};
  for (const ref of ['v1.0.0', 'v1.1.0']) {
    const [scan, t] = await ms(async () => core.executeScan(ws, await core.planScan(ws, { kind: 'local', path: fixture.repoPath, ref })));
    scans[ref] = scan;
    timings[`scan_${ref}_ms`] = t;
  }

  // Visual: every gold journey on both releases, approved for this disposable fixture only.
  const runs = [];
  for (const ref of ['v1.0.0', 'v1.1.0']) {
    const served = await serveFixture({ ref, port: await freePort(), repo: fixture.repoPath });
    servers.push(served);
    for (const name of gold.journeys) {
      const def = JSON.parse(readFileSync(join(root, 'packages', 'visual', 'journeys', name), 'utf8'));
      const [out, t] = await ms(() =>
        core.captureJourney(ws, scans[ref].snapshot.id, def, { baseUrl: served.url, approveExecution: true, allowMutation: true, expectedRevision: served.commitSha }),
      );
      runs.push({ ref, journey: name, status: out.run.status, providerCalls: out.run.providerCalls, assets: out.assets.filter((a) => a.status === 'observed').length, ms: t, labels: out.run.steps.map((s) => s.observedLabel).filter(Boolean) });
    }
  }

  const exports = {};
  for (const ref of ['v1.0.0', 'v1.1.0']) {
    const [exp, t] = await ms(() => core.exportDocs(ws, scans[ref].snapshot.id, { now: startedAt }));
    exports[ref] = exp;
    timings[`export_${ref}_ms`] = t;
  }
  const oldSections = ws.store.listSections(scans['v1.0.0'].snapshot.id);
  const [planned, planMs] = await ms(async () => core.planUpdate(ws, scans['v1.0.0'].snapshot.id, scans['v1.1.0'].snapshot.id));
  timings.plan_update_ms = planMs;

  // ---- Edge precision / recall (deterministic graph, v1.1.0, project symbols under src/)
  const snap11 = scans['v1.1.0'].snapshot.id;
  const nodes = new Map(ws.store.listNodes(snap11).map((n) => [n.id, n.stableKey]));
  const inScope = (k) => /^(symbol|module):src\//.test(k);
  const proposed = ws.store
    .listEdges(snap11)
    .filter((e) => (e.relation === 'calls' || e.relation === 'renders') && e.status !== 'rejected')
    .map((e) => [nodes.get(e.from), e.relation, nodes.get(e.to)])
    .filter(([f, , t]) => f && t && inScope(f) && inScope(t));
  const key = (e) => e.join(' ');
  const required = new Set(gold.edges.required.map(key));
  const acceptable = new Set([...required, ...gold.edges.acceptable.map(key)]);
  const proposedKeys = [...new Set(proposed.map(key))];
  const edgeCorrect = proposedKeys.filter((k) => acceptable.has(k));
  const edgeFound = [...required].filter((k) => proposedKeys.includes(k));

  // ---- Fact recall (lexical proxy) over published claims
  const matches = (statement, fact) => fact.all.every((group) => group.some((tok) => statement.toLowerCase().includes(tok.toLowerCase())));
  const published = ws.store.listClaims(snap11).filter((c) => c.status === 'observed' || c.status === 'inferred');
  const factHits = (statements) => gold.facts.map((f) => ({ id: f.id, hit: statements.some((s) => matches(s, f)) }));
  const deterministicFacts = factHits(published.map((c) => c.statement));

  // ---- Reference validity: recompute every cited span/file hash of published claims from stored bytes
  let refsChecked = 0;
  let refsValid = 0;
  for (const c of published) {
    for (const id of c.evidenceIds) {
      const ev = ws.store.getEvidence(id);
      if (!ev?.locator.path) continue;
      refsChecked++;
      const text = ws.store.readFileText(snap11, ev.locator.path);
      if (text === null) continue;
      const { lineStart, lineEnd } = ev.locator;
      const bytes = lineStart && lineEnd ? text.split('\n').slice(lineStart - 1, lineEnd).join('\n') : text;
      if (sha256(bytes) === ev.contentHash) refsValid++;
    }
  }

  // ---- Impact: oracle = content difference after deterministic regeneration (independent of traversal)
  const newSections = ws.store.listSections(snap11);
  const evidenceText = (id) => ws.store.getEvidence(id)?.excerpt ?? '';
  const labelsFor = (snapshotId, journeyId) => {
    const run = ws.store.listJourneyRuns(snapshotId).filter((r) => r.journeyId === journeyId && r.status === 'passed').sort((a, b) => (a.finishedAt < b.finishedAt ? 1 : -1))[0];
    return run ? run.steps.map((s) => `${s.stepId}=${s.observedLabel ?? ''}|${s.assertions.map((a) => a.detail).join(',')}`) : ['no-run'];
  };
  const signature = (s) =>
    JSON.stringify(
      s.blocks.map((b) => {
        if (b.kind === 'paragraph') return b.text;
        if (b.kind === 'code') return evidenceText(b.evidenceId);
        if (b.kind === 'steps') {
          const j = ws.store.listJourneys(s.snapshotId).find((x) => x.id === b.journeyId);
          return [j?.steps.map((st) => st.instructionDraft), labelsFor(s.snapshotId, b.journeyId)];
        }
        if (b.kind === 'asset') return `asset:${b.caption}`;
        return `graph:${b.nodeIds.map((id) => ws.store.getNode(id)?.stableKey).sort().join(',')}`;
      }),
    );
  const newByKey = new Map(newSections.map((s) => [s.stableKey, s]));
  const goldStale = oldSections.filter((s) => !newByKey.has(s.stableKey) || signature(newByKey.get(s.stableKey)) !== signature(s)).map((s) => s.stableKey);
  const predicted = [...new Set(planned.plan.affected.filter((a) => ['doc_section', 'agent_context', 'journey'].includes(a.targetKind)).map((a) => a.stableKey))].filter((k) =>
    oldSections.some((s) => s.stableKey === k),
  );
  const impactTP = predicted.filter((k) => goldStale.includes(k));

  // ---- Client leakage on the real user exports
  const leak = {};
  for (const ref of ['v1.0.0', 'v1.1.0']) {
    const files = exports[ref].artifacts.filter((a) => a.audience === 'user').map((a) => join(exports[ref].outputRoot, a.record.artifactPath));
    const bundle = core.buildRenderBundle(ws, scans[ref].snapshot.id, 'user');
    leak[ref] = files.length ? (await scanClientLeakage(files, bundle)).findings : ['no user export'];
  }

  // ---- Optional: model claims from a live record
  let model = null;
  if (liveRecordPath) {
    const rec = JSON.parse(readFileSync(resolve(liveRecordPath), 'utf8'));
    const inferred = rec.claims.filter((c) => c.status === 'inferred');
    const modelFacts = factHits(inferred.map((c) => c.statement));
    const union = factHits([...published.map((c) => c.statement), ...inferred.map((c) => c.statement)]);
    model = {
      record: liveRecordPath.replace(/\\/g, '/').split('/').slice(-1)[0],
      model: rec.model,
      usage: rec.usage,
      durationMs: rec.durationMs,
      proposedClaims: rec.proposedClaims,
      statusCounts: rec.statusCounts,
      publishableRate: ratio(rec.statusCounts.inferred + rec.statusCounts.observed, rec.proposedClaims),
      factRecallModelOnly: { hits: modelFacts.filter((f) => f.hit).length, of: gold.facts.length, value: ratio(modelFacts.filter((f) => f.hit).length, gold.facts.length), missed: modelFacts.filter((f) => !f.hit).map((f) => f.id) },
      factRecallDeterministicPlusModel: { hits: union.filter((f) => f.hit).length, of: gold.facts.length, value: ratio(union.filter((f) => f.hit).length, gold.facts.length) },
      note: 'Model claim precision needs human semantic review; publishableRate only counts claims that passed deterministic verification.',
    };
  }

  const result = {
    kind: 'dockunbench-fixture',
    startedAt,
    corpus: { name: 'synthetic inventory fixture', commits: { 'v1.0.0': fixture.tags['v1.0.0'], 'v1.1.0': fixture.tags['v1.1.0'] }, files: { 'v1.0.0': scans['v1.0.0'].coverage.scannedFiles, 'v1.1.0': scans['v1.1.0'].coverage.scannedFiles } },
    metrics: {
      workflowEdges: { proposedInScope: proposedKeys.length, correct: edgeCorrect.length, precision: ratio(edgeCorrect.length, proposedKeys.length), goldRequired: required.size, found: edgeFound.length, recall: ratio(edgeFound.length, required.size), missing: [...required].filter((k) => !proposedKeys.includes(k)), incorrect: proposedKeys.filter((k) => !acceptable.has(k)) },
      factRecallDeterministic: { hits: deterministicFacts.filter((f) => f.hit).length, of: gold.facts.length, value: ratio(deterministicFacts.filter((f) => f.hit).length, gold.facts.length), missed: deterministicFacts.filter((f) => !f.hit).map((f) => f.id), method: 'lexical proxy' },
      referenceValidity: { checked: refsChecked, valid: refsValid, value: ratio(refsValid, refsChecked), note: 'hash recomputed from stored snapshot bytes; says nothing about semantic entailment' },
      impact: { goldStale: goldStale.length, predicted: predicted.length, truePositives: impactTP.length, precision: ratio(impactTP.length, predicted.length), recall: ratio(impactTP.length, goldStale.length), falsePositives: predicted.filter((k) => !goldStale.includes(k)), falseNegatives: goldStale.filter((k) => !predicted.includes(k)), oracle: 'section content differs after deterministic regeneration of both releases' },
      visual: { attempted: runs.length, passed: runs.filter((r) => r.status === 'passed').length, successRate: ratio(runs.filter((r) => r.status === 'passed').length, runs.length), visionProviderCalls: runs.reduce((n, r) => n + r.providerCalls, 0), runs },
      clientLeakageFindings: leak,
      publishedClaims: { observed: published.filter((c) => c.status === 'observed').length, inferred: published.filter((c) => c.status === 'inferred').length },
      timings,
    },
    model,
    limitations: [
      'Single run on a small synthetic fixture; variance unknown.',
      'Gold labels written by the implementer after earlier model runs were seen (not blind).',
      'Fact recall uses token matching, not semantic review.',
      'Full-context vs retrieval comparison (spec 11 A/B/C) not run here; see model section and IMPLEMENTATION_STATUS.md.',
    ],
  };
  const outDir = join(root, 'benchmarks', 'results');
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, `bench-fixture-${startedAt.replace(/[:.]/g, '-')}.json`);
  writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`);
  const m = result.metrics;
  console.log(`edges P=${m.workflowEdges.precision} R=${m.workflowEdges.recall} | facts(det) ${m.factRecallDeterministic.hits}/${m.factRecallDeterministic.of} | refs ${m.referenceValidity.valid}/${m.referenceValidity.checked} | impact P=${m.impact.precision} R=${m.impact.recall} | visual ${m.visual.passed}/${m.visual.attempted} vision calls=${m.visual.visionProviderCalls}`);
  if (model) console.log(`model: publishable ${model.publishableRate}, facts(model) ${model.factRecallModelOnly.hits}/${model.factRecallModelOnly.of}, facts(det+model) ${model.factRecallDeterministicPlusModel.hits}/${model.factRecallDeterministicPlusModel.of}`);
  console.log(`wrote ${file}`);
} finally {
  await Promise.allSettled(servers.map((s) => s.close()));
  ws?.close();
  rmSync(tmp, { recursive: true, force: true });
}
