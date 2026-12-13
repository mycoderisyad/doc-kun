import { useEffect, useState } from 'react';
import type { Timeline } from '@doc-kun/contracts';
import { api, type SnapshotOverview } from '../api';
import { usePage } from '../components/Pager';

export function lanes(commits: Timeline['commits']) {
  const open: string[] = [];
  const known = new Set(commits.map((c) => c.sha));
  return commits.map((c) => {
    let lane = open.indexOf(c.sha);
    const connected = lane >= 0;
    if (lane < 0) {
      lane = open.indexOf('');
      if (lane < 0) lane = open.length;
    }
    open[lane] = '';
    const rails = open.flatMap((id, i) => (id ? [i] : []));
    const ends = c.parents
      .filter((p) => known.has(p))
      .map((p, i) => {
        let n = open.indexOf(p);
        if (n < 0) {
          n = i === 0 ? lane : open.indexOf('');
          if (n < 0) n = open.length;
          open[n] = p;
        }
        return n;
      });
    return { c, lane, connected, rails, ends };
  });
}
export function HistoryPage({ current }: { current: SnapshotOverview | null }) {
  const [data, setData] = useState<Timeline>();
  const [failed, setFailed] = useState(false);
  const [tab, setTab] = useState<'commits' | 'pr' | 'issue'>('commits');
  const id = current?.snapshot.id;
  useEffect(() => {
    if (id)
      void api
        .fetchHistory(id)
        .then(setData)
        .catch(() => setFailed(true));
  }, [id]);
  const activity = data?.activity.filter((a) => a.kind === tab) ?? [];
  const groups = tab === 'pr' ? ['Merged', 'Closed without merge', 'Unknown'] : ['Open', 'Closed', 'Unknown'];
  const totals = groups.map((group) => activity.filter((a) => a.state === group).length);
  const rows = lanes(data?.commits ?? []);
  const width = 40 + 18 * rows.reduce((m, r) => Math.max(m, r.lane), 0);
  const page = usePage(rows, 'Commit pages', id ?? '', 50);
  const items = usePage(activity, 'Activity pages', tab, 30);
  if (!id)
    return (
      <div className="page">
        <div className="empty">
          <h1>No history to show yet</h1>
          <p>Scan a committed version to see its commits, branches and merged work.</p>
        </div>
      </div>
    );
  if (!data)
    return (
      <div className="page">
        <p role="status" className={failed ? 'callout bad' : 'loading'}>
          {failed ? 'Could not load this history.' : 'Loading history…'}
        </p>
      </div>
    );
  const lane = (n: number) => 'lane-' + (n % 4);
  return (
    <section className="page history">
      <div className="page-head">
        <div>
          <h1>Repository history</h1>
        </div>
        <div className="segmented">
          {(['commits', 'pr', 'issue'] as const).map((k) => (
            <button key={k} type="button" aria-pressed={tab === k} onClick={() => setTab(k)}>
              {k === 'commits' ? 'Commits & branches' : k === 'pr' ? 'Pull requests' : 'Issues'} ·{' '}
              {k === 'commits' ? rows.length : data.activity.filter((a) => a.kind === k).length}
            </button>
          ))}
        </div>
      </div>
      {tab === 'commits' ? (
        <>
          <p className="history-note">
            Newest descendants first. Lines follow Git parents. Labels mark branch tips and tags seen at scan time.
            {current?.coverage?.commitRange.truncated ? ' Only part of the history was scanned.' : ''}
          </p>
          {!rows.length && (
            <p className="callout">No ancestry recorded. Scan a clean Git commit to capture its history.</p>
          )}
          <div className="network">
            {page.items.map(({ c, lane: at, connected, rails, ends }) => (
              <div key={c.sha} className="revision">
                <svg width={width} height="56" aria-hidden="true">
                  {rails.map((n) => (
                    <path key={n} className={lane(n)} d={'M' + (18 + n * 18) + ' 0v56'} />
                  ))}
                  {ends.map((n) => (
                    <path
                      key={n}
                      className={lane(n)}
                      d={'M' + (18 + at * 18) + ' 28 Q' + (18 + n * 18) + ' 28 ' + (18 + n * 18) + ' 56'}
                    />
                  ))}
                  {connected && <path className={lane(at)} d={'M' + (18 + at * 18) + ' 0v28'} />}
                  <circle className={lane(at)} cx={18 + at * 18} cy="28" r="5" />
                </svg>
                <div>
                  <strong title={c.title}>{c.title}</strong>
                  <small>
                    <span>{c.date.slice(0, 10)}</span>
                    <span className="mono">{c.sha.slice(0, 9)}</span>
                    {c.labels.map((label) => (
                      <span key={label} className="tag">
                        {label}
                      </span>
                    ))}
                    {data.activity
                      .filter((a) => a.merge === c.sha)
                      .map((a, n) => (
                        <span key={n}>{a.title}</span>
                      ))}
                  </small>
                </div>
              </div>
            ))}
          </div>
          {page.controls}
        </>
      ) : (
        <>
          <p className="history-note">
            GitHub metadata at retrieval time · {current?.coverage?.githubMetadata}. Titles may have changed since this
            commit.
          </p>
          {activity.length > 0 && (
            <div className="activity-chart">
              {groups.map((label, i) => {
                const count = totals[i] ?? 0;
                return (
                  count > 0 && (
                    <label key={label}>
                      {label} · {count}
                      <progress value={count} max={activity.length} />
                    </label>
                  )
                );
              })}
            </div>
          )}
          {!items.items.length && (
            <p className="callout">
              No records captured. Use a GitHub source with the corresponding history option enabled.
            </p>
          )}
          <div className="rows">
            {items.items.map((a, i) => (
              <div className="row activity" key={i}>
                <span className="row-main">
                  {a.url ? (
                    <a className="link" href={a.url} target="_blank" rel="noreferrer">
                      {a.title}
                    </a>
                  ) : (
                    <span className="row-title">{a.title}</span>
                  )}
                </span>
                <small className="quiet num">
                  {a.merge ? 'Merged · ' + a.merge.slice(0, 9) : 'Retrieved ' + a.at.slice(0, 10)}
                </small>
              </div>
            ))}
          </div>
          {items.controls}
        </>
      )}
    </section>
  );
}
