import {
  ExecutionGrant,
  Journey,
  type JourneyStep,
  type JourneyTarget,
  type UIElement,
} from '@doc-kun/contracts';
import type { UiInventory } from './inventory.js';

export interface ValidationIssue {
  path: string;
  code: string;
  message: string;
}

export interface ValidationResult {
  valid: boolean;
  issues: ValidationIssue[];
  runtimeOnlyTargetIds: string[];
}

const SUBMIT_KEYWORD_RE = /\b(submit|save|record|create|update|delete|confirm|remove)\b/i;
const SUBMIT_ID_RE = /(submit|save)/i;

function isClickSubmitStep(
  step: JourneyStep,
  target: JourneyTarget | undefined,
  uiElement: UIElement | undefined,
): boolean {
  if (step.action.kind !== 'click') return false;
  if (uiElement) {
    if (uiElement.handlerSymbolId && /submit/i.test(uiElement.handlerSymbolId)) {
      return true;
    }
    if (uiElement.tag === 'button' && uiElement.navigatesTo === undefined) {
      if (SUBMIT_KEYWORD_RE.test(uiElement.name ?? '') || SUBMIT_ID_RE.test(uiElement.testId ?? '')) {
        return true;
      }
    }
  }
  if (target) {
    if (SUBMIT_ID_RE.test(target.id) || SUBMIT_KEYWORD_RE.test(target.description)) {
      return true;
    }
    if (target.locator.by === 'role' && target.locator.role === 'button' && SUBMIT_KEYWORD_RE.test(target.locator.name)) {
      return true;
    }
  }
  return false;
}

function hasOwnKey(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/**
 * Validates a Journey against the Zod contract, strict LocatorSpec/action allowlists,
 * step/target/route/fixture references, mutation consistency, and (when provided) a UiInventory.
 */
export function validateJourney(journey: unknown, inventory?: UiInventory): ValidationResult {
  const parsed = Journey.safeParse(journey);
  if (!parsed.success) {
    return {
      valid: false,
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        code: 'schema_invalid',
        message: issue.message,
      })),
      runtimeOnlyTargetIds: [],
    };
  }

  const data = parsed.data;
  const issues: ValidationIssue[] = [];
  const runtimeOnlyTargetIds: string[] = [];

  const elementMap = new Map<string, UIElement>();
  if (inventory) {
    for (const el of inventory.elements) {
      elementMap.set(el.id, el);
    }
  }

  const targetMap = new Map<string, JourneyTarget>();
  for (let i = 0; i < data.targets.length; i++) {
    const target = data.targets[i]!;
    if (targetMap.has(target.id)) {
      issues.push({
        path: `targets.${i}.id`,
        code: 'duplicate_target',
        message: `Duplicate target id "${target.id}"`,
      });
      continue;
    }
    targetMap.set(target.id, target);

    if (target.uiElementId === null) {
      runtimeOnlyTargetIds.push(target.id);
    } else if (inventory && !elementMap.has(target.uiElementId)) {
      issues.push({
        path: `targets.${i}.uiElementId`,
        code: 'unknown_ui_element',
        message: `Target "${target.id}" references missing inventory element "${target.uiElementId}"`,
      });
    }
  }

  const seenSteps = new Set<string>();
  for (let i = 0; i < data.steps.length; i++) {
    const step = data.steps[i]!;
    if (seenSteps.has(step.id)) {
      issues.push({
        path: `steps.${i}.id`,
        code: 'duplicate_step',
        message: `Duplicate step id "${step.id}"`,
      });
    }
    seenSteps.add(step.id);

    const action = step.action;
    if (action.kind === 'navigate') {
      if (!hasOwnKey(data.routes, action.routeId)) {
        issues.push({
          path: `steps.${i}.action.routeId`,
          code: 'unknown_route',
          message: `Unknown routeId "${action.routeId}"`,
        });
      }
    } else {
      if (!targetMap.has(action.targetId)) {
        issues.push({
          path: `steps.${i}.action.targetId`,
          code: 'unknown_target',
          message: `Unknown targetId "${action.targetId}"`,
        });
      }
      if ((action.kind === 'fill' || action.kind === 'select') && !hasOwnKey(data.fixtureValues, action.fixtureValueId)) {
        issues.push({
          path: `steps.${i}.action.fixtureValueId`,
          code: 'missing_fixture_value',
          message: `Missing fixtureValueId "${action.fixtureValueId}"`,
        });
      }
    }

    for (let j = 0; j < step.assertAfter.length; j++) {
      const assertion = step.assertAfter[j]!;
      if (assertion.kind === 'url') {
        if (!hasOwnKey(data.routes, assertion.routeId)) {
          issues.push({
            path: `steps.${i}.assertAfter.${j}.routeId`,
            code: 'unknown_route',
            message: `Assertion references unknown routeId "${assertion.routeId}"`,
          });
        }
      } else if (!targetMap.has(assertion.targetId)) {
        issues.push({
          path: `steps.${i}.assertAfter.${j}.targetId`,
          code: 'unknown_target',
          message: `Assertion references unknown targetId "${assertion.targetId}"`,
        });
      }
    }

    for (let j = 0; j < step.highlightIds.length; j++) {
      const hid = step.highlightIds[j]!;
      if (!targetMap.has(hid)) {
        issues.push({
          path: `steps.${i}.highlightIds.${j}`,
          code: 'unknown_target',
          message: `highlightIds references unknown targetId "${hid}"`,
        });
      }
    }

    if (data.mutation === 'none') {
      if (action.kind === 'fill' || action.kind === 'select') {
        issues.push({
          path: `steps.${i}.action`,
          code: 'mutation_mismatch',
          message: `Step "${step.id}" uses mutating action "${action.kind}" while journey.mutation is "none"`,
        });
      } else if (action.kind === 'click') {
        const target = targetMap.get(action.targetId);
        const uiEl = target?.uiElementId ? elementMap.get(target.uiElementId) : undefined;
        if (isClickSubmitStep(step, target, uiEl)) {
          issues.push({
            path: `steps.${i}.action`,
            code: 'mutation_mismatch',
            message: `Step "${step.id}" clicks a submit target while journey.mutation is "none"`,
          });
        }
      }
    }
  }

  if (data.sensitiveFixtureValueIds) {
    for (let i = 0; i < data.sensitiveFixtureValueIds.length; i++) {
      const fid = data.sensitiveFixtureValueIds[i]!;
      if (!hasOwnKey(data.fixtureValues, fid)) {
        issues.push({
          path: `sensitiveFixtureValueIds.${i}`,
          code: 'missing_fixture_value',
          message: `Missing sensitive fixtureValueId "${fid}"`,
        });
      }
    }
  }

  return {
    valid: issues.length === 0,
    issues,
    runtimeOnlyTargetIds,
  };
}

/**
 * Validates an ExecutionGrant (loopback host, expiry) and, if a Journey is given,
 * verifies route permissions and mutation permissions.
 */
export function validateGrant(
  grant: unknown,
  journey?: Journey,
  now: Date = new Date(),
): ValidationResult {
  const parsed = ExecutionGrant.safeParse(grant);
  if (!parsed.success) {
    return {
      valid: false,
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        code: 'grant_invalid',
        message: issue.message,
      })),
      runtimeOnlyTargetIds: [],
    };
  }

  const data = parsed.data;
  const issues: ValidationIssue[] = [];

  const expiresMs = Date.parse(data.expiresAt);
  if (Number.isNaN(expiresMs) || expiresMs <= now.getTime()) {
    issues.push({
      path: 'expiresAt',
      code: 'grant_expired',
      message: `Execution grant expired at ${data.expiresAt}`,
    });
  }

  const allowed = new Set(data.allowedRouteIds);
  for (let i = 0; i < data.allowedRouteIds.length; i++) {
    const routeId = data.allowedRouteIds[i]!;
    if (!hasOwnKey(data.allowedRoutes, routeId)) {
      issues.push({
        path: `allowedRouteIds.${i}`,
        code: 'grant_invalid',
        message: `allowedRouteIds entry "${routeId}" is missing a path mapping in grant.allowedRoutes`,
      });
    }
  }

  if (journey) {
    if (journey.mutation !== 'none' && !data.allowMutation) {
      issues.push({
        path: 'allowMutation',
        code: 'mutation_not_permitted',
        message: 'Journey requires mutation but grant.allowMutation is false',
      });
    }

    for (const [routeId, routePath] of Object.entries(journey.routes)) {
      if (hasOwnKey(data.allowedRoutes, routeId) && data.allowedRoutes[routeId] !== routePath) {
        issues.push({
          path: `routes.${routeId}`,
          code: 'route_not_allowed',
          message: `Journey route "${routeId}" path "${routePath}" does not match grant.allowedRoutes["${routeId}"] ("${data.allowedRoutes[routeId]}")`,
        });
      }
    }

    for (let i = 0; i < journey.steps.length; i++) {
      const step = journey.steps[i]!;
      if (step.action.kind === 'navigate' && !allowed.has(step.action.routeId)) {
        issues.push({
          path: `steps.${i}.action.routeId`,
          code: 'route_not_allowed',
          message: `Route "${step.action.routeId}" is not in grant.allowedRouteIds`,
        });
      }
      for (let j = 0; j < step.assertAfter.length; j++) {
        const assertion = step.assertAfter[j]!;
        if (assertion.kind === 'url' && !allowed.has(assertion.routeId)) {
          issues.push({
            path: `steps.${i}.assertAfter.${j}.routeId`,
            code: 'route_not_allowed',
            message: `Asserted route "${assertion.routeId}" is not in grant.allowedRouteIds`,
          });
        }
      }
    }
  }

  return {
    valid: issues.length === 0,
    issues,
    runtimeOnlyTargetIds: [],
  };
}
