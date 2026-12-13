import { z } from 'zod';
import { EvidenceId, SnapshotId } from './domain.js';
import { IsoTimestamp, RepoPath, Sha256Hex, idSchema } from './primitives.js';

export const RouteRecord = z.strictObject({
  id: idSchema('route'),
  snapshotId: SnapshotId,
  /** URL path pattern as declared in source, e.g. "/stock". Must start with "/". */
  path: z.string().regex(/^\/[A-Za-z0-9_\-/:.]*$/),
  componentName: z.string().min(1).nullable(),
  evidenceIds: z.array(EvidenceId).min(1),
});
export type RouteRecord = z.infer<typeof RouteRecord>;

export const UIElement = z.strictObject({
  id: idSchema('ui'),
  snapshotId: SnapshotId,
  routeId: idSchema('route').nullable(),
  componentId: z.string().min(1),
  evidenceIds: z.array(EvidenceId).min(1),
  tag: z.string().min(1).max(64),
  role: z.string().max(64).optional(),
  /** Accessible name / visible text when statically determinable. */
  name: z.string().max(500).optional(),
  testId: z.string().max(200).optional(),
  label: z.string().max(500).optional(),
  fieldName: z.string().max(200).optional(),
  handlerSymbolId: z.string().max(512).optional(),
  navigatesTo: z.string().max(512).optional(),
  conditional: z.boolean(),
  uncertainty: z.array(z.string().max(300)),
});
export type UIElement = z.infer<typeof UIElement>;

export const LocatorSpec = z.discriminatedUnion('by', [
  z.strictObject({ by: z.literal('testId'), value: z.string().min(1) }),
  z.strictObject({ by: z.literal('role'), role: z.string().min(1), name: z.string().min(1), exact: z.literal(true) }),
  z.strictObject({ by: z.literal('label'), value: z.string().min(1), exact: z.literal(true) }),
  z.strictObject({ by: z.literal('text'), value: z.string().min(1), exact: z.literal(true) }),
]);
export type LocatorSpec = z.infer<typeof LocatorSpec>;

/** A journey target binds a step's targetId to an inventory element and a strict locator. */
export const JourneyTarget = z.strictObject({
  id: z.string().min(1).max(100),
  uiElementId: idSchema('ui').nullable(),
  locator: LocatorSpec,
  description: z.string().max(300),
});
export type JourneyTarget = z.infer<typeof JourneyTarget>;

export const StepAction = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('navigate'), routeId: z.string().min(1) }),
  z.strictObject({ kind: z.literal('click'), targetId: z.string().min(1) }),
  z.strictObject({ kind: z.literal('fill'), targetId: z.string().min(1), fixtureValueId: z.string().min(1) }),
  z.strictObject({ kind: z.literal('select'), targetId: z.string().min(1), fixtureValueId: z.string().min(1) }),
]);
export type StepAction = z.infer<typeof StepAction>;

export const StepAssert = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('visible'), targetId: z.string().min(1) }),
  z.strictObject({ kind: z.literal('text'), targetId: z.string().min(1), expected: z.string() }),
  z.strictObject({ kind: z.literal('url'), routeId: z.string().min(1) }),
]);
export type StepAssert = z.infer<typeof StepAssert>;

export const JourneyStep = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  action: StepAction,
  assertAfter: z.array(StepAssert).max(10),
  capture: z.enum(['before', 'after', 'both', 'none']),
  highlightIds: z.array(z.string().min(1)).max(10),
  evidenceIds: z.array(EvidenceId),
  instructionDraft: z.string().max(500),
});
export type JourneyStep = z.infer<typeof JourneyStep>;

export const Journey = z.strictObject({
  id: idSchema('jrn'),
  /** Stable human key, e.g. "journey:stock-entry". */
  stableKey: z.string().min(1).max(200),
  title: z.string().min(1).max(200),
  snapshotId: SnapshotId,
  role: z.string().min(1).max(64),
  locale: z.string().min(2).max(35),
  baseUrlId: z.string().min(1),
  fixtureId: z.string().min(1),
  /** routeId -> URL path (relative, must start with "/"). */
  routes: z.record(z.string(), z.string().regex(/^\/[^\s]*$/)),
  targets: z.array(JourneyTarget).max(100),
  /** fixtureValueId -> literal value typed/selected by the runner. */
  fixtureValues: z.record(z.string(), z.string().max(1000)),
  /** Optional list of fixtureValueIds whose values are sensitive and must be masked in screenshots and omitted from logs/assertions. */
  sensitiveFixtureValueIds: z.array(z.string().min(1)).optional(),
  steps: z.array(JourneyStep).min(1).max(50),
  mutation: z.enum(['none', 'approved_fixture_only']),
});
export type Journey = z.infer<typeof Journey>;

/** Explicit, user-approved permission to execute a journey against a running app. */
export const ExecutionGrant = z.strictObject({
  id: idSchema('appr'),
  baseUrl: z.url().refine((u) => {
    const host = new URL(u).hostname;
    return host === '127.0.0.1' || host === 'localhost' || host === '[::1]';
  }, 'execution base URL must be loopback'),
  allowedRouteIds: z.array(z.string()).min(1),
  /** Approved routeId -> URL path mapping bound into the grant at approval time. */
  allowedRoutes: z.record(z.string(), z.string().regex(/^\/[^\s]*$/)),
  allowMutation: z.boolean(),
  timeoutMs: z.int().min(1000).max(600_000),
  approvedBy: z.string().min(1),
  approvedAt: IsoTimestamp,
  expiresAt: IsoTimestamp,
});
export type ExecutionGrant = z.infer<typeof ExecutionGrant>;

export const BoxGeometry = z.strictObject({
  elementId: z.string().min(1),
  x: z.number(),
  y: z.number(),
  width: z.number().positive(),
  height: z.number().positive(),
  number: z.int().min(1),
});
export type BoxGeometry = z.infer<typeof BoxGeometry>;

export const CaptureAsset = z.strictObject({
  id: idSchema('asset'),
  journeyRunId: idSchema('jrun'),
  stepId: z.string().min(1),
  snapshotId: SnapshotId,
  rawHash: Sha256Hex,
  annotatedHash: Sha256Hex,
  /** Paths relative to the .doc-kun asset store. */
  rawPath: RepoPath,
  annotatedPath: RepoPath,
  viewport: z.strictObject({ width: z.int().positive(), height: z.int().positive(), deviceScaleFactor: z.number().positive() }),
  urlPath: z.string(),
  locale: z.string(),
  role: z.string(),
  browserVersion: z.string(),
  fixtureHash: Sha256Hex,
  capturedAt: IsoTimestamp,
  capturePhase: z.enum(['before', 'after']),
  boxes: z.array(BoxGeometry),
  maskApplied: z.boolean(),
  status: z.enum(['observed', 'withheld']),
});
export type CaptureAsset = z.infer<typeof CaptureAsset>;

export const StepResult = z.strictObject({
  stepId: z.string(),
  status: z.enum(['passed', 'failed', 'skipped']),
  /** Actual accessible name / text of the acted-on target as observed in the DOM. */
  observedLabel: z.string().nullable(),
  assertions: z.array(z.strictObject({ kind: z.string(), passed: z.boolean(), detail: z.string() })),
  error: z.string().nullable(),
  assetIds: z.array(idSchema('asset')),
});
export type StepResult = z.infer<typeof StepResult>;

export const JourneyRun = z.strictObject({
  id: idSchema('jrun'),
  journeyId: idSchema('jrn'),
  snapshotId: SnapshotId,
  grantId: idSchema('appr'),
  status: z.enum(['passed', 'failed', 'aborted']),
  startedAt: IsoTimestamp,
  finishedAt: IsoTimestamp,
  browserVersion: z.string(),
  steps: z.array(StepResult),
  /** Must be 0: capture and annotation never call a model. */
  providerCalls: z.literal(0),
});
export type JourneyRun = z.infer<typeof JourneyRun>;
