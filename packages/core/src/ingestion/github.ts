import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Octokit } from '@octokit/rest';
import { DocKunError, sha256, stableId, type Evidence, type Snapshot } from '@doc-kun/contracts';
import { Git, assertSafeRef } from './git.js';

export interface GitHubRepoRef {
  owner: string;
  repo: string;
  ref: string | null;
  cloneUrl: string;
  htmlUrl: string;
}

const NAME = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,99})$/;

/**
 * Accept only https://github.com/<owner>/<repo>[.git][/tree/<ref>] — no other hosts, userinfo,
 * ports, query strings or local addresses.
 */
export function parseGitHubUrl(input: string, explicitRef?: string | null): GitHubRepoRef {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new DocKunError('invalid_input', `Not a URL: ${input}`);
  }
  if (url.protocol !== 'https:') throw new DocKunError('invalid_input', 'Only https:// GitHub URLs are accepted');
  if (url.hostname !== 'github.com') throw new DocKunError('invalid_input', `Only github.com is supported, got ${url.hostname}`);
  if (url.username || url.password) throw new DocKunError('invalid_input', 'URLs with credentials are rejected');
  if (url.port) throw new DocKunError('invalid_input', 'URLs with explicit ports are rejected');
  if (url.search || url.hash) throw new DocKunError('invalid_input', 'URLs with query strings or fragments are rejected');
  const parts = url.pathname.split('/').filter((p) => p !== '');
  const owner = parts[0];
  const rawRepo = parts[1];
  if (!owner || !rawRepo || !NAME.test(owner)) throw new DocKunError('invalid_input', 'Expected https://github.com/<owner>/<repo>');
  const repo = rawRepo.replace(/\.git$/, '');
  if (!NAME.test(repo) || repo === '.' || repo === '..') throw new DocKunError('invalid_input', `Invalid repository name: ${rawRepo}`);
  let ref: string | null = explicitRef ?? null;
  if (parts.length > 2) {
    if (parts[2] !== 'tree' || parts.length < 4) throw new DocKunError('invalid_input', 'Only /tree/<ref> URL suffixes are supported');
    ref = ref ?? parts.slice(3).join('/');
  }
  if (ref !== null) assertSafeRef(ref);
  return { owner, repo, ref, cloneUrl: `https://github.com/${owner}/${repo}.git`, htmlUrl: `https://github.com/${owner}/${repo}` };
}

/**
 * Clone a public repository into an isolated directory: no checkout (blobs are read from the
 * object store), no submodules, no LFS smudge, no hooks, https only. Requires explicit consent.
 */
export async function cloneGitHub(
  target: GitHubRepoRef,
  sourcesDir: string,
  opts: { allowNetwork: boolean; signal?: AbortSignal; timeoutMs?: number },
): Promise<string> {
  if (!opts.allowNetwork) {
    throw new DocKunError('approval_required', `Fetching ${target.htmlUrl} requires network consent`, {
      hint: 'Re-run with --allow-fetch after reviewing the repository URL.',
    });
  }
  mkdirSync(sourcesDir, { recursive: true });
  const dest = join(sourcesDir, `${target.owner}__${target.repo}.git`);
  const git = new Git(sourcesDir);
  const common = { timeoutMs: opts.timeoutMs ?? 600_000, ...(opts.signal ? { signal: opts.signal } : {}) };
  if (existsSync(dest)) {
    await new Git(dest).run(['-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', 'fetch', '--prune', '--tags', '--no-recurse-submodules', 'origin', '+refs/heads/*:refs/heads/*'], common);
  } else {
    await git.run(
      ['-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', 'clone', '--bare', '--no-recurse-submodules', '--', target.cloneUrl, dest],
      common,
    );
  }
  return dest;
}

export interface GitHubMetadata {
  status: 'complete_within_scope' | 'partial' | 'unavailable';
  evidence: Evidence[];
  limitations: string[];
  counts: { pulls: number; issues: number; releases: number };
}

/**
 * Public read-only metadata. PR/issue bodies are *current* observations (retrieval time recorded),
 * not historical revisions. Optional GITHUB_TOKEN only raises rate limits.
 */
export async function fetchGitHubMetadata(
  target: GitHubRepoRef,
  snapshot: Snapshot,
  opts: { includePrs: boolean; includeIssues: boolean; maxItems: number; now: string; octokit?: Octokit; signal?: AbortSignal },
): Promise<GitHubMetadata> {
  const token = process.env['GITHUB_TOKEN'];
  const octokit = opts.octokit ?? new Octokit({ ...(token ? { auth: token } : {}), userAgent: 'doc-kun/0.1', request: { timeout: 30_000 } });
  const evidence: Evidence[] = [];
  const limitations: string[] = [];
  const counts = { pulls: 0, issues: 0, releases: 0 };
  let status: GitHubMetadata['status'] = 'complete_within_scope';
  const add = (kind: 'pr' | 'issue' | 'release', id: string, url: string, text: string): void => {
    const locator = { externalUrl: url, externalId: id };
    const contentHash = sha256(text);
    evidence.push({
      id: stableId('ev', { snapshotId: snapshot.id, kind, locator, contentHash }),
      snapshotId: snapshot.id,
      kind,
      locator,
      contentHash,
      excerpt: `${text.slice(0, 20_000)}\n\n[retrieved ${opts.now}; current text, not a historical revision]`,
      capturedAt: opts.now,
      visibility: 'internal',
    });
  };
  const guard = async (label: string, fn: () => Promise<void>): Promise<void> => {
    try {
      await fn();
    } catch (error) {
      const statusCode = typeof error === 'object' && error !== null && 'status' in error ? Number((error as { status: unknown }).status) : 0;
      status = status === 'complete_within_scope' && evidence.length > 0 ? 'partial' : evidence.length > 0 ? 'partial' : 'unavailable';
      if (statusCode === 403 || statusCode === 429) limitations.push(`GitHub ${label}: rate limited or forbidden (HTTP ${statusCode}); data partial.`);
      else limitations.push(`GitHub ${label}: unavailable (${statusCode || 'network error'}).`);
    }
  };
  const base = { owner: target.owner, repo: target.repo, per_page: 100 } as const;
  await guard('releases', async () => {
    for await (const page of octokit.paginate.iterator(octokit.rest.repos.listReleases, base)) {
      for (const r of page.data) {
        if (counts.releases >= opts.maxItems) return;
        counts.releases++;
        add('release', `release:${r.tag_name}`, r.html_url, `Release ${r.name ?? r.tag_name} (${r.tag_name})\n${r.body ?? ''}`);
      }
    }
  });
  if (opts.includePrs) {
    await guard('pull requests', async () => {
      for await (const page of octokit.paginate.iterator(octokit.rest.pulls.list, { ...base, state: 'closed', sort: 'updated', direction: 'desc' })) {
        for (const pr of page.data) {
          if (counts.pulls >= opts.maxItems) {
            limitations.push(`Pull requests capped at ${opts.maxItems}.`);
            status = 'partial';
            return;
          }
          counts.pulls++;
          add('pr', `pr:${pr.number}`, pr.html_url, `PR #${pr.number}: ${pr.title.replace(/[\r\n]+/g, ' ')}\nmerged_at: ${pr.merged_at ?? 'not merged'}\nmerge_commit_sha: ${pr.merge_commit_sha ?? 'unknown'}\n${pr.body ?? ''}`);
        }
      }
    });
  }
  if (opts.includeIssues) {
    await guard('issues', async () => {
      for await (const page of octokit.paginate.iterator(octokit.rest.issues.listForRepo, { ...base, state: 'all' })) {
        for (const issue of page.data) {
          if (issue.pull_request) continue; // issues endpoint also returns PRs
          if (counts.issues >= opts.maxItems) {
            limitations.push(`Issues capped at ${opts.maxItems}.`);
            status = 'partial';
            return;
          }
          counts.issues++;
          add('issue', `issue:${issue.number}`, issue.html_url, `Issue #${issue.number}: ${issue.title.replace(/[\r\n]+/g, ' ')} [${issue.state}]\n${issue.body ?? ''}`);
        }
      }
    });
  }
  return { status, evidence, limitations, counts };
}
