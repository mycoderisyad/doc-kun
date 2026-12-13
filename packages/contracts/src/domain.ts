import { z } from 'zod';
import { CommitSha, IsoTimestamp, RepoPath, Sha256Hex, Uuid, idSchema } from './primitives.js';

export const Audience = z.enum(['developer', 'user', 'agent']);
export type Audience = z.infer<typeof Audience>;
export const Format = z.enum(['md', 'html', 'pdf', 'docx']);
export type Format = z.infer<typeof Format>;
export const ClaimStatus = z.enum(['observed', 'inferred', 'unverified', 'rejected']);
export type ClaimStatus = z.infer<typeof ClaimStatus>;
export const Visibility = z.enum(['internal', 'client_safe']);
export type Visibility = z.infer<typeof Visibility>;

export const SnapshotId = idSchema('snap');
export const EvidenceId = idSchema('ev');
export const ClaimId = idSchema('clm');
export const NodeId = idSchema('node');
export const EdgeId = idSchema('edge');
export const SectionId = idSchema('sec');

export const Project = z.strictObject({
  id: Uuid,
  name: z.string().min(1).max(200),
  /** Absolute canonical root on this machine. Internal only; never exported publicly. */
  rootPath: z.string().min(1),
  createdAt: IsoTimestamp,
});
export type Project = z.infer<typeof Project>;

export const Snapshot = z
  .strictObject({
    id: SnapshotId,
    projectId: Uuid,
    commitSha: CommitSha.nullable(),
    ref: z.string().max(512).nullable(),
    /** Recorded since 2026-12-13: a branch moves, so its name alone is not a version. */
    refKind: z.enum(['tag', 'branch', 'commit']).optional(),
    dirty: z.boolean(),
    treeHash: Sha256Hex,
    createdAt: IsoTimestamp,
    source: z.enum(['local', 'github']),
    coverageId: idSchema('cov'),
  })
  .refine((s) => s.dirty || s.commitSha !== null || s.ref === null, {
    message: 'a non-dirty snapshot with a ref must have a commitSha',
  });
export type Snapshot = z.infer<typeof Snapshot>;

export const Coverage = z.strictObject({
  id: idSchema('cov'),
  scannedFiles: z.int().min(0),
  scannedBytes: z.int().min(0),
  excluded: z.array(
    z.strictObject({
      pathOrCategory: z.string().min(1),
      reason: z.string().min(1),
      count: z.int().min(0).optional(),
    }),
  ),
  commitRange: z.strictObject({
    from: CommitSha.nullable(),
    to: CommitSha.nullable(),
    count: z.int().min(0),
    truncated: z.boolean(),
  }),
  githubMetadata: z.enum(['complete_within_scope', 'partial', 'unavailable']),
  parserLanguages: z.array(z.string()),
  limitations: z.array(z.string()),
});
export type Coverage = z.infer<typeof Coverage>;

export const EvidenceKind = z.enum([
  'source', 'git_diff', 'commit', 'pr', 'issue', 'release', 'test', 'runtime', 'ui_dom',
  'screenshot', 'existing_doc',
]);
export type EvidenceKind = z.infer<typeof EvidenceKind>;

export const EvidenceLocator = z
  .strictObject({
    path: RepoPath.optional(),
    lineStart: z.int().min(1).optional(),
    lineEnd: z.int().min(1).optional(),
    commitSha: CommitSha.optional(),
    externalUrl: z.url({ protocol: /^https$/ }).optional(),
    externalId: z.string().max(256).optional(),
  })
  .refine((l) => (l.lineStart === undefined) === (l.lineEnd === undefined), {
    message: 'lineStart and lineEnd must be given together',
  })
  .refine((l) => l.lineStart === undefined || l.lineEnd === undefined || l.lineEnd >= l.lineStart, {
    message: 'lineEnd must be >= lineStart',
  })
  .refine((l) => l.lineStart === undefined || l.path !== undefined, {
    message: 'line span requires a path',
  });
export type EvidenceLocator = z.infer<typeof EvidenceLocator>;

export const Evidence = z.strictObject({
  id: EvidenceId,
  snapshotId: SnapshotId,
  kind: EvidenceKind,
  locator: EvidenceLocator,
  revision: z.strictObject({
    parents: z.array(CommitSha), position: z.int().nonnegative(), date: z.string(),
    branches: z.array(z.string()),
  }).optional(),
  /** sha256 of the exact evidence bytes (excerpt for spans, full blob otherwise). */
  contentHash: Sha256Hex,
  excerpt: z.string().max(200_000).optional(),
  capturedAt: IsoTimestamp,
  visibility: Visibility,
});
export type Evidence = z.infer<typeof Evidence>;

export const ClaimCategory = z.enum(['structure', 'behavior', 'historical', 'instruction', 'inference']);
export type ClaimCategory = z.infer<typeof ClaimCategory>;

/** What a model (or deterministic extractor) proposes. Never trusted as-is. */
export const ClaimCandidate = z.strictObject({
  localId: z.string().min(1).max(64),
  statement: z.string().min(1).max(2000),
  subjectId: z.string().min(1).max(512),
  evidenceIds: z.array(EvidenceId).min(1).max(50),
  scopeSnapshotId: SnapshotId,
  category: ClaimCategory,
  limitations: z.array(z.string().max(500)).max(20),
});
export type ClaimCandidate = z.infer<typeof ClaimCandidate>;

export const Claim = ClaimCandidate.extend({
  id: ClaimId,
  status: ClaimStatus,
  verificationIds: z.array(idSchema('ver')),
  audience: z.array(Audience).min(1),
  generatedByRunId: z.string().min(1),
});
export type Claim = z.infer<typeof Claim>;

export const Verification = z.strictObject({
  id: idSchema('ver'),
  claimId: ClaimId,
  check: z.string().min(1),
  result: z.enum(['pass', 'fail', 'unknown']),
  method: z.enum(['deterministic', 'model_review', 'human']),
  detail: z.string(),
  evidenceIds: z.array(EvidenceId),
});
export type Verification = z.infer<typeof Verification>;

export const GraphNodeKind = z.enum([
  'feature', 'module', 'symbol', 'route', 'ui_element', 'journey', 'doc_section', 'claim', 'commit',
  'pr', 'issue', 'test', 'asset',
]);
export const GraphNode = z.strictObject({
  id: NodeId,
  snapshotId: SnapshotId,
  kind: GraphNodeKind,
  label: z.string().min(1).max(500),
  stableKey: z.string().min(1).max(1024),
  evidenceIds: z.array(EvidenceId),
});
export type GraphNode = z.infer<typeof GraphNode>;

export const GraphRelation = z.enum([
  'calls', 'imports', 'implements', 'renders', 'documents', 'supports', 'changes', 'depends_on',
  'captures', 'supersedes', 'tests',
]);
export const GraphEdge = z.strictObject({
  id: EdgeId,
  snapshotId: SnapshotId,
  from: NodeId,
  to: NodeId,
  relation: GraphRelation,
  status: ClaimStatus,
  evidenceIds: z.array(EvidenceId),
});
export type GraphEdge = z.infer<typeof GraphEdge>;

export const DocBlock = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('paragraph'), heading:z.string().min(1).max(120).optional(), claimIds: z.array(ClaimId).min(1), text: z.string().min(1) }),
  z.strictObject({ kind: z.literal('code'), heading: z.string().min(1).max(120).optional(), evidenceId: EvidenceId, language: z.string().min(1).max(32) }),
  z.strictObject({ kind: z.literal('steps'), journeyId: idSchema('jrn'), stepIds: z.array(z.string().min(1)).min(1) }),
  z.strictObject({ kind: z.literal('asset'), assetId: idSchema('asset'), alt: z.string().min(1), caption: z.string() }),
  z.strictObject({ kind: z.literal('graph'), nodeIds: z.array(NodeId), edgeIds: z.array(EdgeId) }),
]);
export type DocBlock = z.infer<typeof DocBlock>;

export const PublicationState = z.enum(['draft', 'verified', 'stale', 'withheld']);
export const DocSection = z.strictObject({
  id: SectionId,
  snapshotId: SnapshotId,
  stableKey: z.string().min(1).max(512),
  audience: Audience,
  title: z.string().min(1).max(300),
  claimIds: z.array(ClaimId),
  blocks: z.array(DocBlock),
  dependencyIds: z.array(z.string().min(1)),
  publicationState: PublicationState,
});
export type DocSection = z.infer<typeof DocSection>;

export const ExportRecord = z.strictObject({
  id: idSchema('exp'),
  snapshotId: SnapshotId,
  audience: Audience,
  format: Format,
  /** Path relative to the configured output root. */
  artifactPath: RepoPath,
  artifactHash: Sha256Hex,
  sectionIds: z.array(SectionId),
  createdAt: IsoTimestamp,
  state: z.enum(['published', 'stale', 'withheld']),
});
export type ExportRecord = z.infer<typeof ExportRecord>;
