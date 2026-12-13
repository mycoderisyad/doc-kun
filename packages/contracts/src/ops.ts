import { z } from 'zod';
import { Audience, Format, SnapshotId } from './domain.js';
import { IsoTimestamp, RepoPath, Sha256Hex, Uuid, idSchema } from './primitives.js';

/** CLI exit codes (spec 09). */
export const ExitCode = {
  ok: 0,
  invalidInput: 2,
  approvalRequired: 3,
  providerFailure: 4,
  verificationFailure: 5,
  partial: 6,
} as const;

export const ErrorCode = z.enum([
  'invalid_input', 'invalid_config', 'approval_required', 'not_found', 'provider_unavailable',
  'provider_missing_key', 'provider_failure', 'budget_exceeded', 'verification_failed', 'execution_failed',
  'cancelled', 'conflict', 'unsupported', 'internal',
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

export const StructuredError = z.strictObject({
  code: ErrorCode,
  message: z.string(),
  /** Actionable next step for the user. Must not contain secrets or stack traces. */
  hint: z.string().optional(),
  details: z.record(z.string(), z.unknown()).optional(),
});
export type StructuredError = z.infer<typeof StructuredError>;

export class DocKunError extends Error {
  readonly code: ErrorCode;
  readonly hint: string | undefined;
  readonly details: Record<string, unknown> | undefined;
  constructor(code: ErrorCode, message: string, opts: { hint?: string; details?: Record<string, unknown>; cause?: unknown } = {}) {
    super(message, opts.cause === undefined ? undefined : { cause: opts.cause });
    this.name = 'DocKunError';
    this.code = code;
    this.hint = opts.hint;
    this.details = opts.details;
  }
  toJSON(): StructuredError {
    return {
      code: this.code,
      message: this.message,
      ...(this.hint === undefined ? {} : { hint: this.hint }),
      ...(this.details === undefined ? {} : { details: this.details }),
    };
  }
}

export function exitCodeFor(code: ErrorCode): number {
  switch (code) {
    case 'invalid_input':
    case 'invalid_config':
    case 'not_found':
    case 'unsupported':
      return ExitCode.invalidInput;
    case 'approval_required':
      return ExitCode.approvalRequired;
    case 'provider_unavailable':
    case 'provider_missing_key':
    case 'provider_failure':
    case 'budget_exceeded':
    case 'execution_failed':
      return ExitCode.providerFailure;
    case 'verification_failed':
      return ExitCode.verificationFailure;
    case 'conflict':
      // Replacing existing user-owned state needs an explicit --force / approval.
      return ExitCode.approvalRequired;
    case 'cancelled':
    case 'internal':
      return ExitCode.providerFailure;
  }
}

export const ApprovalAction = z.enum(['remote_model', 'execution', 'write', 'publish', 'apply_update']);
export const Approval = z.strictObject({
  id: idSchema('appr'),
  projectId: Uuid,
  action: ApprovalAction,
  /** What exactly was approved (e.g. scan-plan hash, update-plan id). */
  scopeHash: Sha256Hex,
  snapshotId: SnapshotId.nullable(),
  grantedBy: z.enum(['cli_flag', 'interactive', 'config', 'studio']),
  grantedAt: IsoTimestamp,
  expiresAt: IsoTimestamp,
});
export type Approval = z.infer<typeof Approval>;

export const JobStage = z.enum([
  'queued', 'scanning', 'analyzing', 'verifying', 'capturing', 'rendering', 'awaiting_approval',
  'publishing', 'completed', 'failed', 'cancelled', 'partial',
]);
export type JobStage = z.infer<typeof JobStage>;

export const JobEvent = z.strictObject({
  jobId: Uuid,
  seq: z.int().min(0),
  at: IsoTimestamp,
  stage: JobStage,
  message: z.string(),
  completed: z.int().min(0).optional(),
  total: z.int().min(0).optional(),
  level: z.enum(['info', 'warn', 'error']),
});
export type JobEvent = z.infer<typeof JobEvent>;

export const Job = z.strictObject({
  id: Uuid,
  projectId: Uuid,
  kind: z.enum(['scan', 'generate', 'capture', 'export', 'update']),
  stage: JobStage,
  createdAt: IsoTimestamp,
  updatedAt: IsoTimestamp,
  error: StructuredError.nullable(),
});
export type Job = z.infer<typeof Job>;

export const ScanPlan = z.strictObject({
  projectId: Uuid,
  source: z.enum(['local', 'github']),
  /** Display string of the source (local root name or GitHub URL); absolute paths stay internal. */
  sourceLabel: z.string(),
  ref: z.string().nullable(),
  commitSha: z.string().nullable(),
  dirty: z.boolean(),
  includedFiles: z.array(z.strictObject({ path: RepoPath, bytes: z.int().min(0), blobSha: z.string().nullable() })),
  excluded: z.array(z.strictObject({ pathOrCategory: z.string(), reason: z.string(), count: z.int().min(0) })),
  estimatedInputTokens: z.int().min(0),
  tokenEstimateMethod: z.string(),
  history: z.strictObject({ includePrs:z.boolean().optional(), includeIssues:z.boolean().optional(), maxCommits: z.int().min(0), available: z.boolean() }),
  remoteProcessing: z.strictObject({ required: z.boolean(), provider: z.string(), model: z.string() }),
  secretFindings: z.array(z.strictObject({ path: RepoPath, rule: z.string(), line: z.int().min(1) })),
  planHash: Sha256Hex,
});
export type ScanPlan = z.infer<typeof ScanPlan>;

export const ProviderRun = z.strictObject({
  id: idSchema('prun'),
  projectId: Uuid,
  snapshotId: SnapshotId,
  task: z.string(),
  provider: z.string(),
  model: z.string(),
  endpoint: z.string(),
  /** Explicitly true when a labeled fixture provider was used (never in real mode). */
  fixture: z.boolean(),
  promptVersion: z.string(),
  schemaVersion: z.string(),
  promptHash: Sha256Hex,
  corpusHash: Sha256Hex,
  estimatedInputTokens: z.int().min(0),
  usage: z
    .strictObject({ inputTokens: z.int().min(0).nullable(), outputTokens: z.int().min(0).nullable(), totalTokens: z.int().min(0).nullable() })
    .nullable(),
  durationMs: z.int().min(0),
  retries: z.int().min(0),
  cacheHit: z.boolean(),
  finishReason: z.string().nullable(),
  error: z.string().nullable(),
  includedEvidenceCount: z.int().min(0),
  excludedEvidenceCount: z.int().min(0),
  startedAt: IsoTimestamp,
});
export type ProviderRun = z.infer<typeof ProviderRun>;

export const ImpactReason = z.strictObject({
  kind: z.enum(['changed', 'direct', 'indirect', 'unknown']),
  path: z.array(z.string()),
  detail: z.string(),
});

export const UpdatePlan = z.strictObject({
  id: idSchema('plan'),
  projectId: Uuid,
  fromSnapshotId: SnapshotId,
  toSnapshotId: SnapshotId,
  createdAt: IsoTimestamp,
  changedPaths: z.array(z.strictObject({ path: RepoPath, change: z.enum(['added', 'modified', 'deleted', 'renamed']), oldPath: RepoPath.optional() })),
  changedStableKeys: z.array(z.string()),
  affected: z.array(
    z.strictObject({
      targetKind: z.enum(['doc_section', 'journey', 'asset', 'export', 'agent_context']),
      stableKey: z.string(),
      audience: Audience.nullable(),
      format: Format.nullable(),
      reasons: z.array(ImpactReason).min(1),
    }),
  ),
  graphComplete: z.boolean(),
  limitations: z.array(z.string()),
});
export type UpdatePlan = z.infer<typeof UpdatePlan>;
