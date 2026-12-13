import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import {
  DocKunError,
  ScanPlan,
  canonicalHash,
  sha256,
  stableId,
  type Coverage,
  type Evidence,
  type EvidenceKind,
  type Snapshot,
} from '@doc-kun/contracts';
import { Git } from './git.js';
import { PARSED_LANGUAGES, classifyPath, isProbablyBinary, languageOf, scanSecrets, type PolicyOptions } from './policy.js';

export interface ScanLimits {
  maxFileBytes: number;
  maxTotalBytes: number;
  maxFiles: number;
}

export const DEFAULT_LIMITS: ScanLimits = { maxFileBytes: 1_000_000, maxTotalBytes: 200_000_000, maxFiles: 50_000 };

export interface LocalSourceInput {
  /** Canonical absolute project root. */
  root: string;
  /** Git ref to snapshot (tag/branch/sha). Default: HEAD. Ignored when `dirty` is true. */
  ref?: string | null;
  /** Opt-in working-tree preview (uncommitted changes). */
  dirty?: boolean;
  source?: 'local' | 'github';
  sourceLabel?: string;
}

export interface PlannedFile {
  path: string;
  bytes: number;
  blobSha: string | null;
  content: Buffer;
  language: string;
  secretFindings: Array<{ rule: string; line: number }>;
}

/** Internal scan plan: public `plan` plus the in-memory material it was computed from. */
export interface PreparedScan {
  plan: ScanPlan;
  root: string;
  isGit: boolean;
  commitSha: string | null;
  ref: string | null;
  refKind: 'tag' | 'branch' | 'commit' | null;
  files: PlannedFile[];
  limitations: string[];
}

const TOKEN_METHOD = 'heuristic: ceil(utf8 bytes / 3) — conservative estimate, not a tokenizer count';

export function estimateTokens(bytes: number): number {
  return Math.ceil(bytes / 3);
}

/**
 * Builds a scan plan from a local folder or Git repository without sending anything anywhere.
 * Reads committed Git objects (not the working tree) unless `dirty` is requested.
 */
export async function prepareScan(
  input: LocalSourceInput,
  opts: { projectId: string; policy?: PolicyOptions; limits?: ScanLimits; maxCommits?: number; provider?: string; model?: string },
): Promise<PreparedScan> {
  const root = await realpath(input.root);
  const limits = opts.limits ?? DEFAULT_LIMITS;
  const policy = opts.policy ?? {};
  const git = new Git(root);
  const isGit = await git.isRepository();
  if(input.source==='github' && !isGit)
    throw new DocKunError('invalid_input','GitHub clone is unreadable. Refusing to scan Git storage as source files.');
  const excludedCounts = new Map<string, { reason: string; count: number }>();
  const exclude = (category: string, reason: string): void => {
    const current = excludedCounts.get(category);
    if (current) current.count++;
    else excludedCounts.set(category, { reason, count: 1 });
  };
  const limitations: string[] = [];
  const candidates: Array<{ path: string; bytes: number; blobSha: string | null; load: () => Promise<Buffer> }> = [];
  let commitSha: string | null = null;
  let ref: string | null = null;
  let refKind: 'tag' | 'branch' | 'commit' | null = null;
  const dirty = input.dirty === true;

  if (isGit) {
    if (dirty) {
      if (input.ref) throw new DocKunError('invalid_input', 'A dirty preview always uses the working tree; do not combine --dirty with --ref');
      commitSha = await git.resolveCommit('HEAD').catch(() => null);
      ref = null;
      limitations.push('Dirty working-tree preview: content is uncommitted and does not represent a release.');
      for (const path of await git.workingTreeFiles()) {
        const abs = join(root, ...path.split('/'));
        let st;
        try {
          st = await lstat(abs);
        } catch {
          continue; // deleted in working tree
        }
        if (st.isSymbolicLink()) {
          exclude('symlink', 'symbolic links are never followed');
          continue;
        }
        if (!st.isFile()) continue;
        candidates.push({ path, bytes: st.size, blobSha: null, load: () => readFile(abs) });
      }
    } else {
      const wanted = input.ref ?? 'HEAD';
      commitSha = await git.resolveCommit(wanted);
      ref = input.ref ?? (await git.headRef());
      if (ref) refKind = await git.refKind(ref);
      const entries = await git.lsTree(commitSha);
      for (const entry of entries) {
        if (entry.mode === '120000') {
          exclude('symlink', 'symbolic links are never followed');
          continue;
        }
        if (entry.mode === '160000' || entry.type === 'commit') {
          exclude('submodule', 'submodules are not initialized');
          continue;
        }
        if (entry.type !== 'blob') continue;
        candidates.push({ path: entry.path, bytes: entry.size, blobSha: entry.sha, load: () => Promise.reject(new Error('batched')) });
      }
      if (await git.isShallow()) limitations.push('Repository is a shallow clone; history before the shallow boundary is unavailable.');
    }
  } else {
    if (input.ref) throw new DocKunError('invalid_input', 'Not a Git repository: --ref is not applicable');
    limitations.push('Not a Git repository: history, tags and diffs are not applicable.');
    for await (const file of walk(root, root, exclude)) candidates.push(file);
  }

  candidates.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  // Pass 1: policy and caps using declared sizes (excluded content is never read).
  const selected: typeof candidates = [];
  let declaredTotal = 0;
  for (const candidate of candidates) {
    const decision = classifyPath(candidate.path, policy);
    if (decision.excluded) {
      exclude(decision.category ?? 'excluded', decision.reason ?? 'excluded by policy');
      continue;
    }
    if (candidate.bytes > limits.maxFileBytes) {
      exclude('too-large', `file larger than ${limits.maxFileBytes} bytes`);
      continue;
    }
    if (selected.length >= limits.maxFiles) {
      exclude('file-cap', `file count cap ${limits.maxFiles} reached`);
      continue;
    }
    if (declaredTotal + candidate.bytes > limits.maxTotalBytes) {
      exclude('byte-cap', `total byte cap ${limits.maxTotalBytes} reached`);
      continue;
    }
    declaredTotal += candidate.bytes;
    selected.push(candidate);
  }
  // Pass 2: load content (batched for Git objects), drop binaries, scan for secrets.
  const blobs = isGit && !dirty ? await git.readBlobs(selected.flatMap((c) => (c.blobSha ? [c.blobSha] : []))) : new Map<string, Buffer>();
  const files: PlannedFile[] = [];
  let total = 0;
  for (const candidate of selected) {
    const content = candidate.blobSha ? blobs.get(candidate.blobSha) : await candidate.load();
    if (!content) throw new DocKunError('internal', `Could not read ${candidate.path}`);
    if (isProbablyBinary(content)) {
      exclude('binary', 'binary content detected');
      continue;
    }
    total += content.length;
    files.push({
      path: candidate.path,
      bytes: content.length,
      blobSha: candidate.blobSha,
      content,
      language: languageOf(candidate.path),
      secretFindings: scanSecrets(content.toString('utf8')),
    });
  }
  if (excludedCounts.has('file-cap') || excludedCounts.has('byte-cap')) {
    limitations.push('Scan caps were reached; coverage is partial (see excluded counts).');
  }

  const excluded = [...excludedCounts.entries()]
    .map(([pathOrCategory, v]) => ({ pathOrCategory, reason: v.reason, count: v.count }))
    .sort((a, b) => a.pathOrCategory.localeCompare(b.pathOrCategory));
  const secretFindings = files.flatMap((f) => f.secretFindings.map((s) => ({ path: f.path, rule: s.rule, line: s.line })));
  const planBody = {
    projectId: opts.projectId,
    source: input.source ?? 'local',
    sourceLabel: input.sourceLabel ?? root.split(sep).pop() ?? 'project',
    ref,
    commitSha,
    dirty,
    includedFiles: files.map((f) => ({ path: f.path, bytes: f.bytes, blobSha: f.blobSha })),
    excluded,
    estimatedInputTokens: estimateTokens(total),
    tokenEstimateMethod: TOKEN_METHOD,
    history: { maxCommits: isGit ? (opts.maxCommits ?? 500) : 0, available: isGit && !dirty ? true : isGit },
    remoteProcessing: { required: true, provider: opts.provider ?? 'subq', model: opts.model ?? 'subq-savant-1.4' },
    secretFindings,
  };
  const plan = ScanPlan.parse({ ...planBody, planHash: canonicalHash(planBody) });
  return { plan, root, isGit, commitSha, ref, refKind, files, limitations };
}

async function* walk(
  root: string,
  dir: string,
  exclude: (category: string, reason: string) => void,
): AsyncGenerator<{ path: string; bytes: number; blobSha: null; load: () => Promise<Buffer> }> {
  const entries = await readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => (a.name < b.name ? -1 : 1));
  for (const entry of entries) {
    const abs = join(dir, entry.name);
    const rel = relative(root, abs).split(sep).join('/');
    if (entry.isSymbolicLink()) {
      exclude('symlink', 'symbolic links are never followed');
      continue;
    }
    if (entry.isDirectory()) {
      const decision = classifyPath(`${rel}/x`);
      if (decision.excluded && decision.category?.startsWith('dir:')) {
        exclude(decision.category, decision.reason ?? 'excluded directory');
        continue;
      }
      yield* walk(root, abs, exclude);
    } else if (entry.isFile()) {
      const st = await lstat(abs);
      yield { path: rel, bytes: st.size, blobSha: null, load: () => readFile(abs) };
    }
  }
}

export function evidenceKindForPath(path: string): EvidenceKind {
  if (/(^|\/)(__tests__|tests?|e2e|spec)\//.test(path) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(path)) return 'test';
  if (/\.(md|mdx|rst|txt)$/i.test(path)) return 'existing_doc';
  return 'source';
}

export interface MaterializedSnapshot {
  snapshot: Snapshot;
  coverage: Coverage;
  fileEvidence: Evidence[];
}

/** Turn a prepared scan into immutable snapshot, coverage and file-level evidence records. */
export function materializeSnapshot(
  prepared: PreparedScan,
  opts: { now: string; source: 'local' | 'github'; history?: { from: string | null; to: string | null; count: number; truncated: boolean }; githubMetadata?: Coverage['githubMetadata']; extraLimitations?: string[] },
): MaterializedSnapshot {
  const fileHashes = prepared.files.map((f) => [f.path, sha256(f.content)] as const);
  const treeHash = canonicalHash(fileHashes);
  const parserLanguages = [...new Set(prepared.files.map((f) => f.language).filter((l) => PARSED_LANGUAGES.has(l)))].sort();
  const otherLanguages = [...new Set(prepared.files.map((f) => f.language).filter((l) => !PARSED_LANGUAGES.has(l) && l !== 'text'))].sort();
  const limitations = [...prepared.limitations, ...(opts.extraLimitations ?? [])];
  if (otherLanguages.length > 0) {
    limitations.push(`Text-only (no symbol parsing) for: ${otherLanguages.join(', ')}.`);
  }
  const coverageBody = {
    scannedFiles: prepared.files.length,
    scannedBytes: prepared.files.reduce((s, f) => s + f.bytes, 0),
    excluded: prepared.plan.excluded,
    commitRange: opts.history ?? { from: null, to: prepared.commitSha, count: 0, truncated: false },
    githubMetadata: opts.githubMetadata ?? 'unavailable',
    parserLanguages,
    limitations,
  };
  const coverage: Coverage = { id: stableId('cov', { treeHash, coverageBody }), ...coverageBody };
  const snapshotId = stableId('snap', { projectId: prepared.plan.projectId, commitSha: prepared.commitSha, dirty: prepared.plan.dirty, treeHash });
  const snapshot: Snapshot = {
    id: snapshotId,
    projectId: prepared.plan.projectId,
    commitSha: prepared.commitSha,
    ref: prepared.ref,
    ...(prepared.refKind ? { refKind: prepared.refKind } : {}),
    dirty: prepared.plan.dirty,
    treeHash,
    createdAt: opts.now,
    source: opts.source,
    coverageId: coverage.id,
  };
  const fileEvidence = prepared.files.map((file): Evidence => {
    const contentHash = sha256(file.content);
    const kind = evidenceKindForPath(file.path);
    const locator = prepared.commitSha && !prepared.plan.dirty ? { path: file.path, commitSha: prepared.commitSha } : { path: file.path };
    return {
      id: stableId('ev', { snapshotId, kind, locator, contentHash }),
      snapshotId,
      kind,
      locator,
      contentHash,
      capturedAt: opts.now,
      visibility: 'internal',
    };
  });
  return { snapshot, coverage, fileEvidence };
}

/** Line-span evidence for a file in a snapshot. Excerpt is the exact text of the span. */
export function spanEvidence(
  snapshot: Pick<Snapshot, 'id' | 'commitSha' | 'dirty'>,
  path: string,
  text: string,
  lineStart: number,
  lineEnd: number,
  kind: EvidenceKind,
  capturedAt: string,
): Evidence {
  const lines = text.split('\n');
  if (lineStart < 1 || lineEnd < lineStart || lineEnd > lines.length) {
    throw new DocKunError('invalid_input', `Invalid line span ${lineStart}-${lineEnd} for ${path} (${lines.length} lines)`);
  }
  const excerpt = lines.slice(lineStart - 1, lineEnd).join('\n');
  const contentHash = sha256(excerpt);
  const locator =
    snapshot.commitSha && !snapshot.dirty ? { path, lineStart, lineEnd, commitSha: snapshot.commitSha } : { path, lineStart, lineEnd };
  return {
    id: stableId('ev', { snapshotId: snapshot.id, kind, locator, contentHash }),
    snapshotId: snapshot.id,
    kind,
    locator,
    contentHash,
    excerpt,
    capturedAt,
    visibility: 'internal',
  };
}
