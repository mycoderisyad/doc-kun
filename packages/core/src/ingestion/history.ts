import { sha256, stableId, type Evidence, type Snapshot } from '@doc-kun/contracts';
import type { CommitInfo, FileChange, Git } from './git.js';

export interface HistoryRecord {
  commits: CommitInfo[];
  tags: Array<{ name: string; commitSha: string; date: string | null }>;
  truncated: boolean;
  totalReachable: number;
  evidence: Evidence[];
  limitations: string[];
}

/**
 * Collect reachable commit metadata (bounded) and tags for a committed snapshot.
 * Commit messages are stored as observed text; motives are never inferred here.
 */
export async function collectHistory(git: Git, snapshot: Snapshot, maxCommits: number, now: string): Promise<HistoryRecord> {
  if (!snapshot.commitSha) {
    return { commits: [], tags: [], truncated: false, totalReachable: 0, evidence: [], limitations: ['History unavailable (no commit).'] };
  }
  const totalReachable = await git.countCommits(snapshot.commitSha);
  const commits = await git.log(snapshot.commitSha, { limit: maxCommits });
  const allTags = await git.tags();
  const reachable = new Set(commits.map((c) => c.sha));
  const tags = allTags.filter((t) => reachable.has(t.commitSha)).sort((a, b) => a.name.localeCompare(b.name));
  const truncated = totalReachable > commits.length;
  const limitations: string[] = [];
  if (truncated) limitations.push(`History limited to ${commits.length} of ${totalReachable} reachable commits (maxCommits=${maxCommits}).`);
  const merges = commits.filter((c) => c.parents.length > 1).length;
  if (merges > 0) {
    limitations.push(
      `${merges} merge commit(s): commits are in topological order; merge time is not authored time; squash/rebase may hide original ancestry.`,
    );
  }
  const evidence: Evidence[] = [];
  const tips = await git.branchTips();
  for (const [position,commit] of commits.entries()) {
    const excerpt = `${commit.subject}\n\n${commit.body}`.trim();
    const contentHash = sha256(`${commit.sha}\n${commit.parents.join(' ')}\n${commit.author}\n${commit.authoredAt}\n${excerpt}`);
    const locator = { commitSha: commit.sha };
    evidence.push({
      id: stableId('ev', { snapshotId: snapshot.id, kind: 'commit', locator, contentHash }),
      snapshotId: snapshot.id,
      kind: 'commit',
      revision:{ parents:commit.parents,position,date:commit.committedAt,branches:tips.get(commit.sha) ?? [] },
      locator,
      contentHash,
      excerpt,
      capturedAt: now,
      visibility: 'internal',
    });
  }
  for (const tag of tags) {
    const locator = { commitSha: tag.commitSha, externalId: `tag:${tag.name}` };
    const contentHash = sha256(`${tag.name}\n${tag.commitSha}\n${tag.date ?? ''}`);
    evidence.push({
      id: stableId('ev', { snapshotId: snapshot.id, kind: 'release', locator, contentHash }),
      snapshotId: snapshot.id,
      kind: 'release',
      locator,
      contentHash,
      excerpt: `Tag ${tag.name} -> ${tag.commitSha}${tag.date ? ` (${tag.date})` : ''}`,
      capturedAt: now,
      visibility: 'internal',
    });
  }
  return { commits, tags, truncated, totalReachable, evidence, limitations };
}

export interface SnapshotDiff {
  fromCommit: string;
  toCommit: string;
  changes: FileChange[];
  commitsInRange: CommitInfo[];
  patches: Map<string, string>;
  evidence: Evidence[];
}

/** Exact Git diff between two committed snapshots; patches become `git_diff` evidence in the target snapshot. */
export async function diffCommits(
  git: Git,
  from: Snapshot,
  to: Snapshot,
  now: string,
  opts: { maxPatchBytes?: number } = {},
): Promise<SnapshotDiff> {
  if (!from.commitSha || !to.commitSha) throw new Error('diffCommits requires committed snapshots');
  const changes = await git.diffNameStatus(from.commitSha, to.commitSha);
  const commitsInRange = await git.log(to.commitSha, { from: from.commitSha, limit: 10_000 });
  const patches = new Map<string, string>();
  const evidence: Evidence[] = [];
  const max = opts.maxPatchBytes ?? 200_000;
  for (const change of changes) {
    let patch = await git.diffPatch(from.commitSha, to.commitSha, change.path, change.oldPath);
    if (patch.length > max) patch = `${patch.slice(0, max)}\n[patch truncated at ${max} bytes]`;
    patches.set(change.path, patch);
    const locator = { path: change.path, commitSha: to.commitSha, externalId: `diff:${from.commitSha.slice(0, 12)}..${to.commitSha.slice(0, 12)}` };
    const contentHash = sha256(patch);
    evidence.push({
      id: stableId('ev', { snapshotId: to.id, kind: 'git_diff', locator, contentHash }),
      snapshotId: to.id,
      kind: 'git_diff',
      locator,
      contentHash,
      excerpt: patch,
      capturedAt: now,
      visibility: 'internal',
    });
  }
  return { fromCommit: from.commitSha, toCommit: to.commitSha, changes, commitsInRange, patches, evidence };
}
