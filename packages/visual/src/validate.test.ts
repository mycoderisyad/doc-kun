import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { Journey, stableId } from '@doc-kun/contracts';
import { extractUiInventory, validateGrant, validateJourney } from './index.js';

const here = fileURLToPath(new URL('.', import.meta.url));
const journeysDir = resolve(here, '..', 'journeys');

function loadJourney(name: string): Journey {
  const raw = readFileSync(resolve(journeysDir, name), 'utf8');
  return Journey.parse(JSON.parse(raw));
}

const baseGrant = {
  id: 'appr_0123456789abcdef0123',
  baseUrl: 'http://127.0.0.1:5174',
  allowedRouteIds: ['stock', 'home'],
  allowedRoutes: { home: '/', stock: '/stock' },
  allowMutation: true,
  timeoutMs: 30_000,
  approvedBy: 'tester',
  approvedAt: '2026-12-13T00:00:00.000Z',
  expiresAt: '2099-01-01T00:00:00.000Z',
};

describe('validateJourney & validateGrant', () => {
  it('accepts checked-in stock-entry journeys and flags runtimeOnlyTargetIds when uiElementId is null', () => {
    const valid = loadJourney('stock-entry.journey.json');
    const invalidQty = loadJourney('stock-entry-invalid.journey.json');

    const res1 = validateJourney(valid);
    expect(res1.valid).toBe(true);
    expect(res1.issues).toEqual([]);
    expect(res1.runtimeOnlyTargetIds).toEqual([
      'product-select',
      'quantity-input',
      'save-stock',
      'success-banner',
    ]);

    const res2 = validateJourney(invalidQty);
    expect(res2.valid).toBe(true);
    expect(res2.issues).toEqual([]);
  });

  it('rejects unknown uiElementId when inventory is supplied', () => {
    const journey = loadJourney('stock-entry.journey.json');
    const inventory = extractUiInventory([], {
      snapshotId: journey.snapshotId,
      evidenceIdFor: (s) => stableId('ev', s),
    });
    const modified: Journey = {
      ...journey,
      targets: journey.targets.map((t, i) => (i === 0 ? { ...t, uiElementId: 'ui_missing00000000000000' } : t)),
    };
    const res = validateJourney(modified, inventory);
    expect(res.valid).toBe(false);
    expect(res.issues.some((i) => i.code === 'unknown_ui_element')).toBe(true);
  });

  it('rejects unknown step targetId', () => {
    const journey = loadJourney('stock-entry.journey.json');
    const modified: Journey = {
      ...journey,
      steps: journey.steps.map((s) =>
        s.action.kind === 'click' ? { ...s, action: { kind: 'click', targetId: 'does-not-exist' } } : s,
      ),
    };
    const res = validateJourney(modified);
    expect(res.valid).toBe(false);
    expect(res.issues.some((i) => i.code === 'unknown_target')).toBe(true);
  });

  it('rejects non-strict locator (missing exact: true or arbitrary css selector)', () => {
    const journey = loadJourney('stock-entry.journey.json');
    const nonExact = {
      ...journey,
      targets: [
        {
          id: 'save-stock',
          uiElementId: null,
          locator: { by: 'role', role: 'button', name: 'Save', exact: false },
          description: 'Non-strict',
        },
        ...journey.targets.filter((t) => t.id !== 'save-stock'),
      ],
    };
    expect(validateJourney(nonExact).valid).toBe(false);

    const cssSelector = {
      ...journey,
      targets: [
        {
          id: 'save-stock',
          uiElementId: null,
          locator: { by: 'css', value: 'button.primary' },
          description: 'Arbitrary CSS',
        },
        ...journey.targets.filter((t) => t.id !== 'save-stock'),
      ],
    };
    expect(validateJourney(cssSelector).valid).toBe(false);
  });

  it('rejects unknown action kind', () => {
    const journey = loadJourney('stock-entry.journey.json');
    const badAction = {
      ...journey,
      steps: [
        ...journey.steps,
        {
          id: 'evil-eval',
          action: { kind: 'evaluate', script: 'window.alert(1)' },
          assertAfter: [],
          capture: 'none',
          highlightIds: [],
          evidenceIds: [],
          instructionDraft: 'Evil',
        },
      ],
    };
    const res = validateJourney(badAction);
    expect(res.valid).toBe(false);
    expect(res.issues.some((i) => i.code === 'schema_invalid')).toBe(true);
  });

  it('rejects missing fixture value', () => {
    const journey = loadJourney('stock-entry.journey.json');
    const modified: Journey = {
      ...journey,
      fixtureValues: { 'product-p300': 'p-300' }, // missing qty-5
    };
    const res = validateJourney(modified);
    expect(res.valid).toBe(false);
    expect(res.issues.some((i) => i.code === 'missing_fixture_value')).toBe(true);
  });

  it('rejects mutation: "none" with fill or click-submit steps', () => {
    const journey = loadJourney('stock-entry.journey.json');
    const modified: Journey = { ...journey, mutation: 'none' };
    const res = validateJourney(modified);
    expect(res.valid).toBe(false);
    expect(res.issues.some((i) => i.code === 'mutation_mismatch')).toBe(true);
  });

  it('rejects non-loopback grant and expired grant', () => {
    const journey = loadJourney('stock-entry.journey.json');
    expect(validateGrant(baseGrant, journey).valid).toBe(true);

    const nonLoopback = { ...baseGrant, baseUrl: 'https://example.com' };
    expect(validateGrant(nonLoopback, journey).valid).toBe(false);

    const expired = { ...baseGrant, expiresAt: '2020-01-01T00:00:00.000Z' };
    const expRes = validateGrant(expired, journey, new Date('2026-12-13T00:00:00.000Z'));
    expect(expRes.valid).toBe(false);
    expect(expRes.issues.some((i) => i.code === 'grant_expired')).toBe(true);

    const noMutation = { ...baseGrant, allowMutation: false };
    const mutRes = validateGrant(noMutation, journey);
    expect(mutRes.valid).toBe(false);
    expect(mutRes.issues.some((i) => i.code === 'mutation_not_permitted')).toBe(true);

    const mismatchedRoute = { ...baseGrant, allowedRoutes: { home: '/', stock: '/other' } };
    const routeRes = validateGrant(mismatchedRoute, journey);
    expect(routeRes.valid).toBe(false);
    expect(routeRes.issues.some((i) => i.code === 'route_not_allowed')).toBe(true);

    const missingRouteMap = { ...baseGrant, allowedRoutes: { home: '/' } };
    const mapRes = validateGrant(missingRouteMap, journey);
    expect(mapRes.valid).toBe(false);
    expect(mapRes.issues.some((i) => i.code === 'grant_invalid')).toBe(true);
  });
});
