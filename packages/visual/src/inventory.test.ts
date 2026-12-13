import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { stableId, toRepoPath } from '@doc-kun/contracts';
import { extractUiInventory, type SourceFileInput } from './index.js';

const here = fileURLToPath(new URL('.', import.meta.url));
const stagesDir = resolve(here, '..', '..', '..', 'fixtures', 'inventory-app', 'stages');
const SNAPSHOT_ID = 'snap_0123456789abcdef0123';

function readDirRecursive(rootDir: string, baseDir: string = rootDir): Map<string, string> {
  const out = new Map<string, string>();
  for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
    const full = join(rootDir, entry.name);
    if (entry.isDirectory()) {
      for (const [k, v] of readDirRecursive(full, baseDir)) {
        out.set(k, v);
      }
    } else if (entry.isFile()) {
      out.set(toRepoPath(relative(baseDir, full)), readFileSync(full, 'utf8'));
    }
  }
  return out;
}

function loadStageFiles(includeValidationOverlay: boolean): SourceFileInput[] {
  const files = readDirRecursive(join(stagesDir, '01-base'));
  if (includeValidationOverlay) {
    // Mirror scripts/fixture-setup.ts C2 rename + C3 overlay
    const utils = files.get('src/utils.ts');
    if (utils !== undefined) {
      files.delete('src/utils.ts');
      files.set('src/lib/format.ts', utils);
    }
    for (const [k, v] of readDirRecursive(join(stagesDir, '03-validation'))) {
      files.set(k, v);
    }
  }
  return [...files.entries()].map(([path, content]) => ({ path, content }));
}

function makeEvidenceIdFor(snapshotId: string) {
  return (span: { path: string; lineStart: number; lineEnd: number }): string =>
    stableId('ev', { snapshotId, ...span });
}

describe('extractUiInventory', () => {
  it('extracts routes, elements, labels, handlers, conditional UI, and uncertainty for 01-base', () => {
    const files = loadStageFiles(false);
    const inv = extractUiInventory(files, {
      snapshotId: SNAPSHOT_ID,
      evidenceIdFor: makeEvidenceIdFor(SNAPSHOT_ID),
    });

    expect(inv.routes.map((r) => ({ path: r.path, componentName: r.componentName }))).toEqual([
      { path: '/', componentName: 'InventoryList' },
      { path: '/stock', componentName: 'StockEntry' },
    ]);

    const stockRoute = inv.routes.find((r) => r.path === '/stock')!;
    const homeRoute = inv.routes.find((r) => r.path === '/')!;

    const saveBtn = inv.elements.find((e) => e.testId === 'save-stock');
    expect(saveBtn).toBeDefined();
    expect(saveBtn!.tag).toBe('button');
    expect(saveBtn!.role).toBe('button');
    expect(saveBtn!.name).toBe('Save');
    expect(saveBtn!.routeId).toBe(stockRoute.id);
    expect(saveBtn!.conditional).toBe(false);

    const form = inv.elements.find((e) => e.tag === 'form');
    expect(form).toBeDefined();
    expect(form!.name).toBe('Stock entry');
    expect(form!.handlerSymbolId).toBe('symbol:src/pages/StockEntry.tsx#onSubmit');
    expect(form!.routeId).toBe(stockRoute.id);

    const productSelect = inv.elements.find((e) => e.testId === 'product-select');
    expect(productSelect).toBeDefined();
    expect(productSelect!.label).toBe('Product');
    expect(productSelect!.fieldName).toBe('product');
    expect(productSelect!.routeId).toBe(stockRoute.id);

    const quantityInput = inv.elements.find((e) => e.testId === 'quantity-input');
    expect(quantityInput).toBeDefined();
    expect(quantityInput!.label).toBe('Quantity');
    expect(quantityInput!.fieldName).toBe('quantity');
    expect(quantityInput!.role).toBe('spinbutton');

    const banner = inv.elements.find((e) => e.testId === 'success-banner');
    expect(banner).toBeDefined();
    expect(banner!.conditional).toBe(true);
    expect(banner!.role).toBe('status');
    expect(banner!.name).toBeUndefined();
    expect(banner!.uncertainty.length).toBeGreaterThan(0);

    const totalUnits = inv.elements.find((e) => e.testId === 'total-units');
    expect(totalUnits).toBeDefined();
    expect(totalUnits!.routeId).toBe(homeRoute.id);
    expect(totalUnits!.name).toBeUndefined();
    expect(totalUnits!.uncertainty.some((u) => u.includes('dynamic text'))).toBe(true);

    const dynamicRow = inv.elements.find((e) => e.tag === 'tr' && e.routeId === homeRoute.id);
    expect(dynamicRow).toBeDefined();
    expect(dynamicRow!.testId).toBeUndefined();
    expect(dynamicRow!.uncertainty.some((u) => u.includes('data-testid'))).toBe(true);

    const navLinks = inv.elements.filter((e) => e.tag === 'Link');
    expect(navLinks).toHaveLength(2);
    expect(navLinks.every((l) => l.routeId === null)).toBe(true);
    expect(navLinks.map((l) => l.navigatesTo)).toEqual(['/', '/stock']);
  });

  it('detects updated button label "Record stock" and conditional quantity-error in 03-validation', () => {
    const files = loadStageFiles(true);
    const inv = extractUiInventory(files, {
      snapshotId: SNAPSHOT_ID,
      evidenceIdFor: makeEvidenceIdFor(SNAPSHOT_ID),
    });

    const saveBtn = inv.elements.find((e) => e.testId === 'save-stock');
    expect(saveBtn).toBeDefined();
    expect(saveBtn!.name).toBe('Record stock');

    const errAlert = inv.elements.find((e) => e.testId === 'quantity-error');
    expect(errAlert).toBeDefined();
    expect(errAlert!.role).toBe('alert');
    expect(errAlert!.conditional).toBe(true);
    expect(errAlert!.name).toBeUndefined();
    expect(errAlert!.uncertainty.some((u) => u.includes('dynamic text'))).toBe(true);
  });

  it('produces deterministic IDs and normalizes Windows-style paths', () => {
    const files = loadStageFiles(false);
    const winFiles = files.map((f) => ({ path: f.path.replace(/\//g, '\\'), content: f.content }));

    const inv1 = extractUiInventory(files, {
      snapshotId: SNAPSHOT_ID,
      evidenceIdFor: makeEvidenceIdFor(SNAPSHOT_ID),
    });
    const inv2 = extractUiInventory(winFiles, {
      snapshotId: SNAPSHOT_ID,
      evidenceIdFor: makeEvidenceIdFor(SNAPSHOT_ID),
    });

    expect(inv2).toEqual(inv1);
  });
});
