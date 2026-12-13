import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setupInventoryFixture } from './fixture-setup.ts';
import { serveFixture } from '../fixtures/inventory-app/serve.ts';
import { createServer } from '../apps/server/dist/index.js';
import {
  SubqProvider, analyzeWithModel, buildChangelog, captureJourney, executeScan, exportDocs, openWorkspace, planScan,
  planUpdate, saveConfig, writeChangelog,
} from '../packages/core/dist/index.js';

// Explicit opt-in to the bundled, disposable inventory fixture only.
if (!process.argv.includes('--approve-fixture')) {
  console.log('Review packages/visual/journeys/stock-entry.journey.json, then run pnpm demo --approve-fixture.');
  console.log('Creates a local demo repository, submits stock entries in Chromium and writes guides for two releases.');
  process.exit(0);
}
const root = resolve(import.meta.dirname, '..');
const parent = join(root, 'fixtures/inventory-app/.work');
mkdirSync(parent, { recursive: true });
const dir = mkdtempSync(join(parent, 'demo-'));
const fixture = setupInventoryFixture({ dir: join(dir, 'inventory') });
const workspace = openWorkspace(fixture.repoPath, { projectName: 'Inventory · Demo fixture' });
saveConfig(workspace.root, workspace.config, { overwrite: false });
const journey: unknown = JSON.parse(readFileSync(join(root, 'packages/visual/journeys/stock-entry.journey.json'), 'utf8'));
let previous: string | undefined;
try {
  for (const ref of ['v1.0.0', 'v1.1.0']) {
    console.log('Scanning inventory fixture', ref);
    const plan = await planScan(workspace, { kind: 'local', path: fixture.repoPath, ref });
    const { snapshot } = await executeScan(workspace, plan);
    if (ref === 'v1.1.0' && process.argv.includes('--consent-remote')) {
      const provider = new SubqProvider();
      if (!(await provider.checkAvailability()).available) throw new Error('SubQ Savant unavailable');
      console.log('Analyzing synthetic inventory v1.1.0 with SubQ Savant', fixture.repoPath);
      const result = await analyzeWithModel(workspace, snapshot.id, {provider, remoteConsent:true, reasoningEffort:'low'});
      console.log(result.providerRun.id, result.providerRun.usage, result.statusCounts);
    }
    const app = await serveFixture({ ref, repo: fixture.repoPath, port: 0 });
    try {
      const capture = await captureJourney(workspace, snapshot.id, journey, {
        baseUrl: app.url, expectedRevision: app.commitSha, approveExecution: true, allowMutation: true,
      });
      if (capture.run.status !== 'passed') throw new Error('Fixture capture failed for ' + ref);
      console.log(ref, capture.assets.length, 'captured images');
    } finally {
      await app.close();
    }
    const result = await exportDocs(workspace, snapshot.id);
    for (const artifact of result.artifacts) console.log(join(result.outputRoot, artifact.record.artifactPath));
    if (result.withheld.length) throw new Error(result.withheld.map(item => item.reason).join('\n'));
    if (previous) {
      planUpdate(workspace, previous, snapshot.id);
      console.log(writeChangelog(workspace, buildChangelog(workspace, previous, snapshot.id), {
        outDir: join(result.outputRoot, 'changelogs'),
      }));
    }
    previous = snapshot.id;
  }
} finally {
  workspace.close();
}
if (!process.argv.includes('--generate-only')) {
  const studio = createServer({ workspaceRoot: fixture.repoPath });
  const { url } = await studio.listen({ host: '127.0.0.1', port: 0 });
  console.log('Inventory fixture · Open ' + url + '/docs');
  const stop = () => void studio.close();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
