import { createHash } from 'node:crypto';
import { z } from 'zod';

/** Current persisted-record schema version. Bump on breaking contract changes. */
export const SCHEMA_VERSION = 1 as const;
export const SchemaVersion = z.literal(SCHEMA_VERSION);

export const Sha256Hex = z.string().regex(/^[0-9a-f]{64}$/, 'expected lowercase sha256 hex');
export const CommitSha = z.string().regex(/^[0-9a-f]{40}$/, 'expected full 40-char commit SHA');
export const IsoTimestamp = z.iso.datetime({ offset: false });
export const Uuid = z.uuid();

/**
 * Repo-relative POSIX path. Rejects absolute paths, drive letters, backslashes,
 * traversal segments, empty segments and NUL bytes.
 */
export const RepoPath = z
  .string()
  .min(1)
  .max(4096)
  .superRefine((value, ctx) => {
    const problem = repoPathProblem(value);
    if (problem !== null) ctx.addIssue({ code: 'custom', message: problem });
  });
export type RepoPath = z.infer<typeof RepoPath>;

export function repoPathProblem(value: string): string | null {
  if (value.includes('\0')) return 'path contains NUL byte';
  if (value.includes('\\')) return 'path must use POSIX separators';
  if (value.startsWith('/')) return 'path must be repo-relative, not absolute';
  if (/^[A-Za-z]:/.test(value)) return 'path must not contain a drive letter';
  const segments = value.split('/');
  for (const segment of segments) {
    if (segment === '') return 'path has an empty segment';
    if (segment === '.' || segment === '..') return 'path must not contain "." or ".." segments';
  }
  return null;
}

/** Normalize a platform path fragment (may contain backslashes) into a RepoPath or throw. */
export function toRepoPath(input: string): RepoPath {
  const normalized = input.replace(/\\/g, '/').replace(/^\.\//, '');
  const problem = repoPathProblem(normalized);
  if (problem !== null) throw new Error(`invalid repo path "${input}": ${problem}`);
  return normalized;
}

/** 1-based inclusive line span. */
export const LineSpan = z
  .object({ lineStart: z.int().min(1), lineEnd: z.int().min(1) })
  .refine((s) => s.lineEnd >= s.lineStart, 'lineEnd must be >= lineStart');

/** Deterministic canonical JSON: sorted keys, no whitespace, undefined dropped. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = sortValue(v);
    }
    return out;
  }
  return value;
}

export function sha256(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

export function canonicalHash(value: unknown): string {
  return sha256(canonicalJson(value));
}

/** Stable content-derived identifier: `<prefix>_<first 20 hex of sha256(canonical)>`. */
export function stableId(prefix: IdPrefix, value: unknown): string {
  return `${prefix}_${canonicalHash(value).slice(0, 20)}`;
}

export const ID_PREFIXES = [
  'snap', 'cov', 'ev', 'clm', 'ver', 'node', 'edge', 'sec', 'exp', 'jrn', 'jrun', 'asset',
  'plan', 'appr', 'prun', 'ui', 'route', 'cmp', 'step', 'fx',
] as const;
export type IdPrefix = (typeof ID_PREFIXES)[number];

export function idSchema(prefix: IdPrefix) {
  return z.string().regex(new RegExp(`^${prefix}_[0-9a-z]{6,64}$`), `expected ${prefix}_ id`);
}
