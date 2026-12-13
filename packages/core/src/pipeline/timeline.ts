import { Timeline } from '@doc-kun/contracts';
import type { Store } from '../store/store.js';
import { sanitizeForExport } from './sanitize.js';

const clean = (v: string) => sanitizeForExport(v).text.slice(0, 220);

// Only expose titles. Bodies may contain private issue discussions.
export function timeline(store: Store, snapshotId: string): Timeline {
  const tags = store.listEvidence(snapshotId, 'release');
  const tagMap = new Map<string, string[]>();
  for (const tag of tags) {
    const { commitSha, externalId } = tag.locator;
    if (!commitSha || !externalId) continue;
    const names = tagMap.get(commitSha) ?? [];
    names.push(externalId);
    tagMap.set(commitSha, names);
  }
  const commits = store
    .listEvidence(snapshotId, 'commit')
    .flatMap((e) => {
      const sha = e.locator.commitSha;
      if (!sha || !e.revision) return [];
      const { parents, date, position, branches } = e.revision;
      const labels = tagMap.get(sha) ?? [];
      return [
        {
          sha,
          parents,
          date,
          position,
          labels: [...branches, ...labels].map(clean),
          title: clean(e.excerpt?.split('\n')[0] ?? ''),
        },
      ];
    })
    .sort((a, b) => a.position - b.position);
  const activity = (['pr', 'issue'] as const).flatMap((kind) =>
    store.listEvidence(snapshotId, kind).map((e) => {
      const [title = '', merged = '', hash = ''] = e.excerpt?.split('\n') ?? [];
      const href = e.locator.externalUrl;
      const merge =
        kind === 'pr' && /^merged_at: \d{4}-/.test(merged)
          ? (/^merge_commit_sha: ([a-f0-9]{40})$/.exec(hash)?.[1] ?? null)
          : null;
      return {
        kind,
        title: clean(title),
        state:
          kind === 'pr'
            ? merged === 'merged_at: not merged'
              ? 'Closed without merge'
              : /^merged_at: \d{4}-/.test(merged)
                ? 'Merged'
                : 'Unknown'
            : title.endsWith('[open]')
              ? 'Open'
              : title.endsWith('[closed]')
                ? 'Closed'
                : 'Unknown',
        at: e.capturedAt,
        merge,
        url: href && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(pull|issues)\/\d+$/.test(href) ? href : null,
      };
    }),
  );
  return Timeline.parse({ commits, activity });
}
