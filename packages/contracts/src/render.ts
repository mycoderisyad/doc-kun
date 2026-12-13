import { z } from 'zod';
import { Audience, ClaimStatus, Coverage, DocSection, Format, GraphEdge, GraphNode } from './domain.js';
import { CaptureAsset, Journey, JourneyRun } from './visual.js';
import { CommitSha, IsoTimestamp, RepoPath, SchemaVersion } from './primitives.js';

/**
 * Branding is owner-supplied. Templates must never invent contact data or names.
 */
export const Branding = z.strictObject({
  projectName: z.string().min(1).max(200),
  clientName: z.string().max(200).optional(),
  accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  /** Path relative to project root of a PNG/SVG logo, copied into output. */
  logoPath: RepoPath.optional(),
  supportContact: z.string().max(300).optional(),
  footerText: z.string().max(300).optional(),
});
export type Branding = z.infer<typeof Branding>;

/** Minimal claim view a renderer may display. */
export const RenderClaim = z.strictObject({
  id: z.string(),
  statement: z.string(),
  status: ClaimStatus,
  limitations: z.array(z.string()),
  evidenceIds: z.array(z.string()),
});
export type RenderClaim = z.infer<typeof RenderClaim>;

/** Minimal evidence view. `excerpt` and `path` are internal-only and stripped for client audiences. */
export const RenderEvidence = z.strictObject({
  id: z.string(),
  kind: z.string(),
  path: RepoPath.optional(),
  lineStart: z.int().optional(),
  lineEnd: z.int().optional(),
  commitSha: CommitSha.optional(),
  permalink: z.string().optional(),
  excerpt: z.string().optional(),
  visibility: z.enum(['internal', 'client_safe']),
});
export type RenderEvidence = z.infer<typeof RenderEvidence>;

/** An image file the renderer may copy into the output (annotated capture or diagram). */
export const RenderAsset = z.strictObject({
  id: z.string(),
  /** Absolute path on disk to the file to copy (inside .doc-kun asset store). Never emitted. */
  sourceFile: z.string().min(1),
  /** Desired relative output name, e.g. "assets/step-1.png". */
  outputName: RepoPath,
  mediaType: z.enum(['image/png', 'image/svg+xml']),
  width: z.int().positive(),
  height: z.int().positive(),
  alt: z.string().min(1),
  caption: z.string(),
  label: z.enum(['observed_ui', 'component_preview', 'code_diagram']),
  capture: CaptureAsset.optional(),
});
export type RenderAsset = z.infer<typeof RenderAsset>;

/**
 * The single canonical input to every exporter. Built by core from the evidence graph;
 * exporters must not add factual content beyond what is here.
 */
export const RenderBundle = z.strictObject({
  schemaVersion: SchemaVersion,
  audience: Audience,
  locale: z.string().min(2).max(35),
  title: z.string().min(1).max(300),
  branding: Branding,
  snapshot: z.strictObject({
    id: z.string(),
    ref: z.string().nullable(),
    commitSha: CommitSha.nullable(),
    dirty: z.boolean(),
  }),
  generatedAt: IsoTimestamp,
  coverage: Coverage,
  sections: z.array(DocSection),
  claims: z.array(RenderClaim),
  evidence: z.array(RenderEvidence),
  assets: z.array(RenderAsset),
  journeys: z.array(Journey),
  journeyRuns: z.array(JourneyRun),
  graph: z.strictObject({ nodes: z.array(GraphNode), edges: z.array(GraphEdge) }),
  /** True when any included section is draft; renderers must watermark as DRAFT. */
  draft: z.boolean(),
  /** Version list for the HTML version selector (relative hrefs). */
  versions: z.array(z.strictObject({ label: z.string(), href: z.string() })),
});
export type RenderBundle = z.infer<typeof RenderBundle>;

export const RenderedArtifact = z.strictObject({
  format: Format,
  /** Output-root-relative path of the primary artifact (file or index.html). */
  artifactPath: RepoPath,
  /** Every file written (output-root-relative). */
  files: z.array(RepoPath),
  artifactHash: z.string(),
  warnings: z.array(z.string()),
});
export type RenderedArtifact = z.infer<typeof RenderedArtifact>;

/** Audience-safe Studio projection. Images reference only validated annotated captures. */
export const ManualPreview = z.strictObject({
  title: z.string(), locale: z.string(), version: z.string(), draft: z.boolean(),
  clientName: z.string().optional(),
  chapters: z.array(z.strictObject({
    title: z.string(),
    steps: z.array(z.strictObject({
      text: z.string(),
      images: z.array(z.strictObject({
        assetId: z.string().regex(/^asset_[a-z0-9]{6,64}$/),
        alt: z.string(), phase: z.enum(['before','after']),
      })),
    })),
  })),
});
export type ManualPreview = z.infer<typeof ManualPreview>;
