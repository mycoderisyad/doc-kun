import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createHttpServer, type Server } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  Journey,
  defaultViewport,
  sha256,
  type ExecutionGrant,
} from '@doc-kun/contracts';
import { serveFixture, type ServedFixture } from '../../../fixtures/inventory-app/serve.js';
import { decodePngRgba, readPngInfo, runJourney } from './index.js';

const here = fileURLToPath(new URL('.', import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const journeysDir = resolve(here, '..', 'journeys');

function loadJourney(filename: string): Journey {
  return Journey.parse(JSON.parse(readFileSync(resolve(journeysDir, filename), 'utf8')));
}

async function getFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const srv = createNetServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (addr && typeof addr === 'object') {
        const port = addr.port;
        srv.close((err) => (err ? reject(err) : resolvePort(port)));
      } else {
        srv.close(() => reject(new Error('Failed to allocate free port')));
      }
    });
  });
}

function makeGrant(
  baseUrl: string,
  allowMutation: boolean = true,
  allowedRoutes: Record<string, string> = { home: '/', stock: '/stock' },
): ExecutionGrant {
  return {
    id: 'appr_0123456789abcdef0123',
    baseUrl,
    allowedRouteIds: Object.keys(allowedRoutes),
    allowedRoutes,
    allowMutation,
    timeoutMs: 60_000,
    approvedBy: 'e2e-test',
    approvedAt: '2026-12-13T00:00:00.000Z',
    expiresAt: '2099-01-01T00:00:00.000Z',
  };
}

describe('visual E2E journey runner', () => {
  let v100: ServedFixture;
  let v110: ServedFixture;
  let assetDir: string;
  const extraServers: Server[] = [];

  beforeAll(async () => {
    execFileSync(
      process.execPath,
      ['--experimental-strip-types', join(repoRoot, 'scripts', 'fixture-setup.ts'), '--force'],
      { cwd: repoRoot, stdio: 'pipe' },
    );

    const port100 = await getFreePort();
    const port110 = await getFreePort();
    v100 = await serveFixture({ ref: 'v1.0.0', port: port100 });
    v110 = await serveFixture({ ref: 'v1.1.0', port: port110 });
    assetDir = mkdtempSync(join(tmpdir(), 'doc-kun-visual-e2e-'));
  });

  afterAll(async () => {
    await Promise.allSettled([
      v100?.close(),
      v110?.close(),
      ...extraServers.map(
        (srv) =>
          new Promise<void>((res) => {
            srv.close(() => res());
          }),
      ),
    ]);
    if (assetDir && existsSync(assetDir)) {
      rmSync(assetDir, { recursive: true, force: true });
    }
  });

  it('runs stock-entry journey on v1.0.0 and captures observedLabel "Save" and valid PNGs at the default viewport', async () => {
    const journey = loadJourney('stock-entry.journey.json');
    const result = await runJourney({
      journey,
      grant: makeGrant(v100.url),
      snapshotId: journey.snapshotId,
      expectedRevision: v100.commitSha,
      assetDir,
    });

    expect(result.run.status).toBe('passed');
    expect(result.run.providerCalls).toBe(0);
    expect(result.limitations).toEqual([]);

    const submitStep = result.run.steps.find((s) => s.stepId === 'submit-stock');
    expect(submitStep?.status).toBe('passed');
    expect(submitStep?.observedLabel).toBe('Save');
    for (const step of result.run.steps) {
      expect(step.assertions.length).toBeGreaterThanOrEqual(1);
      expect(step.assertions.every((a) => a.passed)).toBe(true);
    }

    expect(result.assets.length).toBeGreaterThanOrEqual(4);
    for (const asset of result.assets) {
      expect(asset.status).toBe('observed');
      expect(asset.viewport).toEqual({ ...defaultViewport, deviceScaleFactor: 1 });
      const rawFile = join(assetDir, ...asset.rawPath.split('/'));
      const annFile = join(assetDir, ...asset.annotatedPath.split('/'));
      expect(existsSync(rawFile)).toBe(true);
      expect(existsSync(annFile)).toBe(true);

      const rawBuf = readFileSync(rawFile);
      const annBuf = readFileSync(annFile);
      expect(sha256(rawBuf)).toBe(asset.rawHash);
      expect(sha256(annBuf)).toBe(asset.annotatedHash);
      expect(readPngInfo(rawBuf)).toMatchObject(defaultViewport);
      expect(readPngInfo(annBuf)).toMatchObject(defaultViewport);

      // Verify annotated box stroke pixels exist within 2px of the padded DOM bounding box
      if (asset.boxes.length > 0) {
        const box = asset.boxes[0]!;
        const rawDec = decodePngRgba(rawBuf);
        const annDec = decodePngRgba(annBuf);
        const targetY = Math.max(0, Math.min(899, Math.round(box.y - 6)));
        const startX = Math.max(0, Math.round(box.x - 6));
        const endX = Math.min(1439, Math.round(box.x + box.width + 6));
        let foundOverlayPixel = false;
        for (let y = Math.max(0, targetY - 2); y <= Math.min(899, targetY + 2) && !foundOverlayPixel; y++) {
          for (let x = startX; x <= endX; x++) {
            const idx = (y * defaultViewport.width + x) * 4;
            if (
              annDec.rgba[idx] !== rawDec.rgba[idx] ||
              annDec.rgba[idx + 1] !== rawDec.rgba[idx + 1] ||
              annDec.rgba[idx + 2] !== rawDec.rgba[idx + 2]
            ) {
              foundOverlayPixel = true;
              break;
            }
          }
        }
        expect(foundOverlayPixel).toBe(true);
      }
    }
  });

  it('runs stock-entry journey on v1.1.0 and captures updated observedLabel "Record stock"', async () => {
    const journey = loadJourney('stock-entry.journey.json');
    const result = await runJourney({
      journey,
      grant: makeGrant(v110.url),
      snapshotId: journey.snapshotId,
      expectedRevision: v110.commitSha,
      assetDir,
    });

    expect(result.run.status).toBe('passed');
    expect(result.run.providerCalls).toBe(0);
    const submitStep = result.run.steps.find((s) => s.stepId === 'submit-stock');
    expect(submitStep?.observedLabel).toBe('Record stock');
    expect(result.assets.every((a) => a.status === 'observed')).toBe(true);
  });

  it('runs stock-entry-invalid journey on v1.1.0 and verifies validation error alert', async () => {
    const journey = loadJourney('stock-entry-invalid.journey.json');
    const result = await runJourney({
      journey,
      grant: makeGrant(v110.url),
      snapshotId: journey.snapshotId,
      expectedRevision: v110.commitSha,
      assetDir,
    });

    expect(result.run.status).toBe('passed');
    const submitStep = result.run.steps.find((s) => s.stepId === 'submit-invalid-stock');
    expect(submitStep?.status).toBe('passed');
    expect(submitStep?.observedLabel).toBe('Record stock');
    expect(submitStep?.assertions.every((a) => a.passed)).toBe(true);
  });

  it('fails when expectedRevision does not match served doc-kun-revision meta tag', async () => {
    const journey = loadJourney('stock-entry.journey.json');
    const result = await runJourney({
      journey,
      grant: makeGrant(v110.url),
      snapshotId: journey.snapshotId,
      expectedRevision: '0'.repeat(40),
      assetDir,
    });

    expect(result.run.status).toBe('failed');
    expect(result.run.steps[0]?.status).toBe('failed');
    expect(result.run.steps[0]?.error).toMatch(/revision mismatch/i);
    expect(result.assets.every((a) => a.status === 'withheld')).toBe(true);
  });

  it('records runtime version unverified limitation when expectedRevision is omitted', async () => {
    const base = loadJourney('stock-entry.journey.json');
    const singleStep: Journey = {
      ...base,
      steps: [base.steps[0]!],
      mutation: 'none',
    };
    const result = await runJourney({
      journey: singleStep,
      grant: makeGrant(v110.url, false),
      snapshotId: singleStep.snapshotId,
      assetDir,
    });

    expect(result.run.status).toBe('passed');
    expect(result.limitations.some((l) => l.includes('runtime version unverified'))).toBe(true);
  });

  it('fails on ambiguous locator without any capture marked observed', async () => {
    const base = loadJourney('stock-entry.journey.json');
    const ambiguousJourney: Journey = {
      ...base,
      targets: [
        ...base.targets,
        {
          id: 'ambiguous-record-stock',
          uiElementId: null,
          // On v1.1.0 /stock, both the nav <Link> and submit <button> have exact text "Record stock"
          locator: { by: 'text', value: 'Record stock', exact: true },
          description: 'Ambiguous text match',
        },
      ],
      steps: [
        base.steps[0]!,
        {
          id: 'click-ambiguous',
          action: { kind: 'click', targetId: 'ambiguous-record-stock' },
          assertAfter: [],
          capture: 'before',
          highlightIds: [],
          evidenceIds: [],
          instructionDraft: 'Should fail on ambiguous match.',
        },
      ],
      mutation: 'none',
    };

    const result = await runJourney({
      journey: ambiguousJourney,
      grant: makeGrant(v110.url, false),
      snapshotId: ambiguousJourney.snapshotId,
      expectedRevision: v110.commitSha,
      assetDir,
    });

    expect(result.run.status).toBe('failed');
    expect(result.run.steps[1]?.status).toBe('failed');
    expect(result.run.steps[1]?.error).toMatch(/expected 1 match, found 2/i);
    expect(result.assets.some((a) => a.status === 'observed')).toBe(false);
  });

  it('aborts requests to non-allowed origins and records blocked count', async () => {
    let blockedHits = 0;
    const blockedServer = createHttpServer((_req, res) => {
      blockedHits++;
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('should-be-blocked');
    });
    const blockedPort = await getFreePort();
    await new Promise<void>((res) => blockedServer.listen(blockedPort, '127.0.0.1', () => res()));
    extraServers.push(blockedServer);

    const appPort = await getFreePort();
    const appServer = createHttpServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html>
  <head><meta name="doc-kun-revision" content="rev-origin-test" /></head>
  <body>
    <button data-testid="ok-btn">Continue</button>
    <img src="http://127.0.0.1:${blockedPort}/external.png" alt="blocked" />
  </body>
</html>`);
    });
    await new Promise<void>((res) => appServer.listen(appPort, '127.0.0.1', () => res()));
    extraServers.push(appServer);

    const journey: Journey = {
      id: 'jrn_origintest0000000001',
      stableKey: 'journey:origin-block-test',
      title: 'Origin block test',
      snapshotId: 'snap_0123456789abcdef0123',
      role: 'user',
      locale: 'en-US',
      baseUrlId: 'local',
      fixtureId: 'origin-test',
      routes: { home: '/' },
      targets: [
        {
          id: 'ok-btn',
          uiElementId: null,
          locator: { by: 'testId', value: 'ok-btn' },
          description: 'Continue button',
        },
      ],
      fixtureValues: {},
      steps: [
        {
          id: 'open-home',
          action: { kind: 'navigate', routeId: 'home' },
          assertAfter: [{ kind: 'visible', targetId: 'ok-btn' }],
          capture: 'none',
          highlightIds: [],
          evidenceIds: [],
          instructionDraft: 'Open page',
        },
      ],
      mutation: 'none',
    };

    const result = await runJourney({
      journey,
      grant: makeGrant(`http://127.0.0.1:${appPort}`, false, { home: '/' }),
      snapshotId: journey.snapshotId,
      expectedRevision: 'rev-origin-test',
      assetDir,
    });

    expect(result.run.status).toBe('failed');
    expect(result.blockedRequests).toBeGreaterThanOrEqual(1);
    expect(blockedHits).toBe(0);
  });

  it('waits for a control that renders after load before resolving it strictly', async () => {
    const appPort = await getFreePort();
    const appServer = createHttpServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html>
  <head><meta name="doc-kun-revision" content="rev-late-test" /></head>
  <body>
    <main id="app"></main>
    <script>
      setTimeout(() => {
        const b = document.createElement('button');
        b.textContent = 'Load plan';
        b.onclick = () => { setTimeout(() => { const h = document.createElement('h2'); h.textContent = 'Plan ready'; document.body.append(h); }, 400); };
        document.getElementById('app').append(b);
      }, 600);
    </script>
  </body>
</html>`);
    });
    await new Promise<void>((res) => appServer.listen(appPort, '127.0.0.1', () => res()));
    extraServers.push(appServer);

    const journey: Journey = {
      id: 'jrn_latetest00000000001',
      stableKey: 'journey:late-render-test',
      title: 'Late render test',
      snapshotId: 'snap_0123456789abcdef0123',
      role: 'user',
      locale: 'en-US',
      baseUrlId: 'local',
      fixtureId: 'late-test',
      routes: { home: '/' },
      targets: [
        { id: 'load', uiElementId: null, locator: { by: 'role', role: 'button', name: 'Load plan', exact: true }, description: 'Load button' },
        { id: 'ready', uiElementId: null, locator: { by: 'role', role: 'heading', name: 'Plan ready', exact: true }, description: 'Ready heading' },
      ],
      fixtureValues: {},
      steps: [
        { id: 'open', action: { kind: 'navigate', routeId: 'home' }, assertAfter: [], capture: 'none', highlightIds: [], evidenceIds: [], instructionDraft: 'Open page' },
        {
          id: 'load',
          action: { kind: 'click', targetId: 'load' },
          assertAfter: [{ kind: 'visible', targetId: 'ready' }],
          capture: 'none',
          highlightIds: [],
          evidenceIds: [],
          instructionDraft: 'Load the plan',
        },
      ],
      mutation: 'none',
    };

    const result = await runJourney({
      journey,
      grant: makeGrant(`http://127.0.0.1:${appPort}`, false, { home: '/' }),
      snapshotId: journey.snapshotId,
      expectedRevision: 'rev-late-test',
      assetDir,
    });

    expect(result.run.steps.map((s) => [s.stepId, s.status, s.error])).toEqual([
      ['open', 'passed', null],
      ['load', 'passed', null],
    ]);
    expect(result.run.status).toBe('passed');
  });

  it('withholds all captured assets when an assertion fails', async () => {
    // Running stock-entry-invalid against v1.0.0 (which lacks quantity-error) fails the post-click assertion.
    const journey = loadJourney('stock-entry-invalid.journey.json');
    const result = await runJourney({
      journey,
      grant: makeGrant(v100.url),
      snapshotId: journey.snapshotId,
      expectedRevision: v100.commitSha,
      assetDir,
    });

    expect(result.run.status).toBe('failed');
    const failedStep = result.run.steps.find((s) => s.stepId === 'submit-invalid-stock');
    expect(failedStep?.status).toBe('failed');
    expect(result.assets.length).toBeGreaterThanOrEqual(2);
    expect(result.assets.every((a) => a.status === 'withheld')).toBe(true);
  });
});
