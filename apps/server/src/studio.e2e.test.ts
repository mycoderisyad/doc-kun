import { z } from 'zod';
import { Job } from '@doc-kun/contracts';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildSections,
  executeScan,
  exportDocs,
  openWorkspace,
  planScan,
  type ScanOutcome,
  type Workspace,
} from '@doc-kun/core';
import { serveFixture } from '../../../fixtures/inventory-app/serve.js';
import { setupInventoryFixture } from '../../../scripts/fixture-setup.ts';
import { createServer, type ServerInstance } from './server.js';

const here = fileURLToPath(new URL('.', import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const studioDir = resolve(repoRoot, 'apps', 'studio');
const studioDistDir = join(studioDir, 'dist');

let tmp: string;
let ws: Workspace;
let v10: ScanOutcome;
let v11: ScanOutcome;
let server: ServerInstance;
let serverUrl: string;
let browser: Browser;

beforeAll(async () => {
  if (!existsSync(join(studioDistDir, 'index.html'))) {
    execFileSync(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', ['--filter', '@doc-kun/studio', 'build'], {
      cwd: repoRoot,
      stdio: 'pipe',
      shell: process.platform === 'win32',
    });
  }

  tmp = mkdtempSync(join(tmpdir(), 'doc-kun-studio-e2e-'));
  const fixture = setupInventoryFixture({ dir: join(tmp, 'repo') });
  ws = openWorkspace(fixture.repoPath, { projectName: 'Inventory App' });
  v10 = await executeScan(ws, await planScan(ws, { kind: 'local', path: fixture.repoPath, ref: 'v1.0.0' }));
  v11 = await executeScan(ws, await planScan(ws, { kind: 'local', path: fixture.repoPath, ref: 'v1.1.0' }));
  buildSections(ws, v10.snapshot.id);
  buildSections(ws, v11.snapshot.id);
  await exportDocs(ws, v10.snapshot.id, {
    audiences: ['developer', 'agent'],
    formats: { developer: ['md', 'html'], agent: ['md'] },
  });

  server = createServer({ workspace: ws, studioDistDir });
  const bound = await server.listen({ host: '127.0.0.1', port: 0 });
  serverUrl = `http://127.0.0.1:${bound.port}`;
  browser = await chromium.launch({ headless: true });
}, 180_000);

afterAll(async () => {
  await browser?.close();
  await server?.close();
  ws?.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe('Studio + local server E2E', () => {
  it('renders real overview, docs + evidence drawer, graph explorer, scan consent, and update plan flows', async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    // 1. Overview page
    await page.goto(serverUrl, { waitUntil: 'networkidle' });
    await page.getByRole('heading', { name: /^Inventory App$/i }).waitFor();
    expect(await page.textContent('body')).toContain(v11.snapshot.id);
    expect(await page.textContent('body')).toContain(v10.snapshot.id);
    expect(await page.textContent('body')).toContain('Coverage & Exclusions');
    await page.getByRole('link', { name: /Review observed claims/ }).click();
    expect(await page.getByLabel('Filter by claim status').inputValue()).toBe('observed');
    await page.getByRole('button', { name: 'Inspect evidence' }).first().waitFor({ timeout: 5000 });

    // 2. Docs & Claims page + Evidence drawer
    await page.getByRole('link', { name: 'Documentation', exact: true }).click();
    await page.getByRole('heading', { name: /^Documentation$/i }).waitFor();
    await page.getByRole('heading', { name: 'Project overview' }).waitFor();
    await page.getByRole('button', { name: /Module src\/inventory\.ts/i }).click();
    expect(await page.textContent('article')).toContain('validateQuantity');
    await page.getByLabel('Compare chapter').selectOption(v10.snapshot.id);
    await page
      .locator('.compare')
      .getByText(/Current only/)
      .first()
      .waitFor();
    expect(await page.locator('.compare').innerText()).toContain('validateQuantity');
    await page.locator('button[aria-label^="Inspect evidence for claim "]').first().click();
    await page.getByRole('complementary', { name: 'Claim evidence drawer' }).waitFor();
    await page.getByText(/Verification checks/).waitFor();
    await page
      .getByRole('complementary', { name: 'Claim evidence drawer' })
      .getByRole('button', { name: 'Close' })
      .click();

    await page.getByRole('link',{name:'History',exact:true}).click();
    await page.locator('.revision').first().waitFor();
    await page.getByRole('button',{name:'Toggle dark mode'}).click();
    await page.reload();
    expect(await page.getByRole('button',{name:'Toggle dark mode'}).getAttribute('aria-pressed')).toBe('true');

    // 3. Interactive Graph Explorer (@xyflow/react)
    await page.getByRole('link', { name: 'Graph Explorer' }).click();
    await page.getByRole('heading', { name: /^Graph explorer$/i }).waitFor();
    await page.locator('.react-flow__node').first().waitFor();
    await page.getByLabel('Graph depth').selectOption('3');
    await page.getByLabel('Node limit').selectOption('4');
    const pages = page.getByRole('navigation', { name: 'Graph pages' });
    await pages.getByText('Next').click({ timeout: 5000 });
    await pages.getByText(/^5–/).waitFor({ timeout: 5000 });
    await page.locator('.react-flow__edge').first().waitFor({ timeout: 5000 });
    expect(await page.locator('.react-flow__node').count()).toBeLessThanOrEqual(13);
    await page.getByLabel('Node limit').selectOption('16');
    const listButtons = page.getByRole('region', { name: 'Accessible graph node list' }).getByRole('button');
    await listButtons.first().waitFor();
    expect(await listButtons.count()).toBeGreaterThan(0);
    await listButtons.first().click();
    await page.getByRole('heading', { name: /Selected node/i }).waitFor();
    await page.getByLabel('Search nodes').fill('validateQuantity');
    const symbol = listButtons.filter({ hasText: /symbol.*validateQuantity/i }).first();
    await symbol.press('Enter');
    await page.getByText('symbol:src/inventory.ts#validateQuantity', { exact: true }).waitFor();
    await page.getByRole('link', { name: 'Read documentation' }).click();
    await page.getByRole('heading', { name: 'Module src/inventory.ts' }).waitFor();
    await page.getByRole('button', { name: 'Agent context' }).click();
    await page.getByRole('button', { name: 'Copy chapter' }).waitFor();
    await page.getByRole('button', { name: 'Client manual' }).click();
    await page.getByRole('heading', { name: /No verified walkthroughs/ }).waitFor();
    expect(await page.locator('article').textContent()).not.toContain('src/');

    // 4. Scan & Consent screen
    await page.getByRole('link', { name: 'Scan & Consent' }).click();
    await page.getByRole('button', { name: /Plan Scan \(Local Dry-Run\)/i }).click();
    await page.getByRole('heading', { name: 'Reviewed Scan Plan' }).waitFor();
    expect(await page.textContent('main')).toContain('Estimated Input Tokens');
    await page.getByRole('link', { name: 'Generate guides' }).click();
    expect(await page.getByRole('checkbox', { name: /approve sending/ }).isChecked()).toBe(false);

    // 5. Exports & Updates screen
    await page.getByRole('link', { name: 'Exports & Updates' }).click();
    await page.getByRole('heading', { name: /Exports & Temporal Updates/i }).waitFor();
    await page.getByRole('button', { name: /Compute Impact Plan/i }).click();
    await page.getByText(/Affected Artifacts/i).waitFor();
    expect(await page.textContent('main')).toContain('src/lib/format.ts');
    const applyBtn = page.getByRole('button', { name: /Apply Approved Update Plan/i });
    expect(await applyBtn.isDisabled()).toBe(true);

    // 6. Responsive mobile layout check (390x844)
    await page.setViewportSize({ width: 390, height: 844 });
    const menuBtn = page.getByRole('button', { name: 'Toggle navigation menu' });
    await menuBtn.waitFor({ state: 'visible' });
    await menuBtn.click();
    await page.getByRole('link', { name: 'Overview' }).waitFor({ state: 'visible' });

    await page.getByRole('link', { name: 'Graph Explorer' }).click();
    await page.locator('.star').first().waitFor();
    expect(await page.locator('body').evaluate((el) => el.scrollWidth)).toBeLessThanOrEqual(390);
    await page.getByLabel('Filter relationship').selectOption('calls');
    await page
      .getByText(/Outgoing · calls|Incoming · calls/)
      .first()
      .waitFor();
    await page.getByRole('link', { name: 'Read documentation' }).click();
    await page.getByLabel('Choose chapter').waitFor();
    expect(await page.locator('body').evaluate((el) => el.scrollWidth)).toBeLessThanOrEqual(390);
    expect(pageErrors).toEqual([]);
    await context.close();
  }, 120_000);
  it('generates only a client manual after a reviewed capture and reads the annotated steps', async () => {
    const fixtureApp = await serveFixture({ repo: ws.root, ref: 'v1.1.0', port: 0 });
    const page = await browser.newPage();
    try {
      await page.goto(serverUrl + '/generate?audience=user');
      await page.getByLabel('Active snapshot').selectOption(v11.snapshot.id);
      expect(await page.getByRole('button', { name: 'Developer guide md' }).getAttribute('aria-pressed')).toBe('false');
      await page
        .locator('input[type=file]')
        .setInputFiles(join(repoRoot, 'packages/visual/journeys/stock-entry.journey.json'));
      await page.getByLabel('Running app').fill(fixtureApp.url);
      const generate = page.getByRole('button', { name: 'Generate documentation' });
      expect(await generate.isDisabled()).toBe(true);
      await page.getByLabel(/Allow changes to disposable/).check();
      await page.getByLabel(/Run these steps/).check();
      const started = page.waitForResponse((r) => r.url().endsWith('/api/generate'));
      await generate.click();
      const response = await started;
      expect(response.status(), await response.text()).toBe(202);
      const { job } = z.object({ job: Job }).parse(await response.json());
      await expect
        .poll(() => ws.store.getJob(job.id)?.stage, { timeout: 60000 })
        .toMatch(/failed|completed|partial|cancelled/);
      const warnings = ws.store.listJobEvents(job.id).filter(event => event.level === 'warn');
      expect(ws.store.getJob(job.id)?.stage, ws.store.getJob(job.id)?.error?.message ?? JSON.stringify(warnings)).toBe('completed');
      expect(
        ws.store
          .listExports(v11.snapshot.id)
          .map((e) => e.audience + '/' + e.format)
          .sort(),
      ).toEqual(['user/docx', 'user/pdf']);
      await page.waitForURL(/\/docs\?audience=user/);
      expect(await page.getByRole('button', { name: 'Close', exact: true }).count()).toBe(0);
      await page.locator('.manual img').first().waitFor();
      await page
        .locator('.manual img')
        .first()
        .evaluate((img) => (img as HTMLImageElement).decode());
      expect(await page.locator('article').innerText()).toContain('Record stock');
      expect(await page.locator('article').innerText()).toContain('Desk Lamp now has 8 units.');
      expect(await page.locator('article').innerText()).not.toMatch(/src\/|journey:|clm_/);
    } finally {
      await page.close();
      await fixtureApp.close();
    }
  }, 120000);
  it('opens the developer guide on the selected version after a successful generation',async()=>{
    const page=await browser.newPage();
    try {
      await page.goto(serverUrl+'/generate?snapshot='+v11.snapshot.id);
      await page.getByRole('button',{name:'Developer guide md'}).waitFor();
      for(const format of ['pdf','docx','md','html']){
        const control=page.getByRole('button',{name:'Client manual '+format,exact:true});
        if(await control.getAttribute('aria-pressed')==='true')await control.click();
      }
      await page.getByRole('button',{name:'Generate documentation'}).click();
      await page.waitForURL('**/docs?audience=developer&snapshot='+v11.snapshot.id);
      await page.getByRole('heading',{name:'Project overview'}).waitFor();
      await page.getByRole('button',{name:'Getting started',exact:true}).click();
      expect(await page.locator('article').innerText()).toContain('pnpm install');
    } finally {await page.close();}
  },90000);
});
