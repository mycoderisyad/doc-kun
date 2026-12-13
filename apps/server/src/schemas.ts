import { z } from 'zod';
import { Audience, ClaimStatus, Format, GraphRelation, GraphNodeKind, SnapshotId } from '@doc-kun/contracts';

export const SnapshotParams = z.strictObject({
  snapshotId: SnapshotId,
});

export const ClaimParams = z.strictObject({
  claimId: z.string().regex(/^clm_[0-9a-z]{6,64}$/, 'expected clm_ id'),
});

export const AssetParams = z.strictObject({
  assetId: z.string().regex(/^asset_[0-9a-z]{6,64}$/, 'expected asset_ id'),
});

export const AssetQuery = z.strictObject({
  variant: z.enum(['annotated', 'raw']).default('annotated'),
});

export const JobParams = z.strictObject({
  jobId: z.uuid(),
});

export const PlanParams = z.strictObject({
  planId: z.string().regex(/^plan_[0-9a-z]{6,64}$/, 'expected plan_ id'),
});

export const SectionsQuery = z.strictObject({
  audience: Audience.optional(),
});

export const ClaimsQuery = z.strictObject({
  status: ClaimStatus.optional(),
  subjectId: z.string().min(1).max(512).optional(),
});

export const GraphQuery = z.strictObject({
  focus: z.literal('auto').optional(),
  pageSize: z.coerce.number().int().min(1).max(60).optional(),
  offset: z.coerce.number().int().min(0).default(0),
  q: z.string().trim().max(200).optional(),
  centerNodeId: z.string().regex(/^node_[0-9a-z]{6,64}$/).optional(),
  depth: z.coerce.number().int().min(0).max(3).default(2),
  limit: z.coerce.number().int().min(1).max(200).default(80),
  kind: GraphNodeKind.optional(),
  relation: GraphRelation.optional(),
  status: ClaimStatus.optional(),
});

export const ExportParams = z.strictObject({
  exportId: z.string().regex(/^exp_[0-9a-z]{6,64}$/, 'expected exp_ id'),
});

export const ExportsQuery = z.strictObject({
  snapshotId: SnapshotId.optional(),
});

export const JobEventsQuery = z.strictObject({
  afterSeq: z.coerce.number().int().min(-1).default(-1),
  stream: z.enum(['true', 'false', '1', '0']).optional(),
});

export const ScanSourceInput = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('local'),
    path: z.string().min(1).max(1024).default('.'),
    ref: z.string().min(1).max(256).nullable().optional(),
    dirty: z.boolean().optional(),
  }),
  z.strictObject({
    kind: z.literal('github'),
    url: z.string().min(1).max(512),
    ref: z.string().min(1).max(256).nullable().optional(),
    allowFetch: z.boolean().default(false),
    includePrs:z.boolean().optional(),
    includeIssues:z.boolean().optional(),
  }),
]);

export const ScanPlanBody = z.strictObject({
  source: ScanSourceInput.optional(),
});

export const ScanExecuteBody = z.strictObject({
  planHash: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  source: ScanSourceInput.optional(),
});

export const AnalyzeBody = z.strictObject({
  snapshotId: SnapshotId,
  consentRemote: z.boolean().default(false),
  maxInputTokens: z.number().int().positive().max(4_000_000).optional(),
  maxOutputTokens: z.number().int().positive().max(128_000).optional(),
  reasoningEffort: z.enum(['low', 'high', 'max']).optional(),
});

export const CaptureBody = z.strictObject({
  snapshotId: SnapshotId,
  baseUrl: z.string().min(1).max(512),
  approveExecution: z.boolean().default(false),
  allowMutation: z.boolean().default(false),
  expectedRevision: z.string().min(1).max(128).optional(),
  annotationStyle: z.enum(['box', 'arrow', 'number', 'combined']).optional(),
  accent: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  journey: z.unknown(),
});

export const ExportBody = z.strictObject({
  snapshotId: SnapshotId,
  audiences: z.array(Audience).min(1).optional(),
  formats: z
    .strictObject({
      developer: z.array(Format).optional(),
      user: z.array(Format).optional(),
      agent: z.array(z.literal('md')).optional(),
    })
    .optional(),
  permalinkBase: z.string().regex(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/).nullable().optional(),
});

export const GenerateBody = ExportBody.extend({
  consentRemote: z.boolean().default(false),
  audiences: z.array(Audience).min(1).max(3),
  capture: CaptureBody.omit({ snapshotId: true }).optional(),
});

export const PlanUpdateBody = z.strictObject({
  fromSnapshotId: SnapshotId,
  toSnapshotId: SnapshotId,
});

export const ApplyUpdateBody = z.strictObject({
  approve: z.boolean().default(false),
  permalinkBase: z.string().regex(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/).nullable().optional(),
});
