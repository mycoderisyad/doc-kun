import { usePage } from '../components/Pager';
import { Link } from 'react-router';
import type { OverviewResponse, SnapshotOverview } from '../api';
import { Icon } from '../components/Icon';
import { ClaimStatusBadge } from '../components/StatusBadge';

export function OverviewPage({
  overview,
  selectedSnapshot,
  onSelectSnapshot,
}: {
  overview: OverviewResponse;
  selectedSnapshot: SnapshotOverview | null;
  onSelectSnapshot: (snapshotId: string) => void;
}) {
  const listing = usePage(overview.snapshots, 'snapshots pages');

  if (overview.snapshots.length === 0 || !selectedSnapshot) {
    return (
      <div className="page">
        <div className="page-head">
          <div>
            <h1>{overview.project.name}</h1>
            <p className="lead">
              Nothing has been scanned in this workspace yet. Start with a local dry run: it lists the files in scope,
              what is excluded and a token estimate before anything leaves this machine.
            </p>
          </div>
        </div>
        <div className="section">
          <Link to="/scan" className="btn primary lg">
            Open Scan &amp; Consent
          </Link>
        </div>
      </div>
    );
  }

  const { snapshot, coverage, counts, savant } = selectedSnapshot;

  return (
    <div className="page overview">
      <div className="page-head">
        <div>
          <h1>{overview.project.name}</h1>
          <p className="lead">
            Project overview for {snapshot.ref ? <code>{snapshot.ref}</code> : 'an untagged snapshot'}
            {snapshot.commitSha ? (
              <>
                {' '}
                at commit <code>{snapshot.commitSha.slice(0, 12)}</code>
              </>
            ) : (
              ', read from local files'
            )}
            .
          </p>
          <p className="meta cluster">
            <span>
              Active snapshot <span className="mono">{snapshot.id}</span>
            </span>
            {snapshot.dirty && <span className="tag warn">Working tree</span>}
          </p>
        </div>
        <Link to="/generate" className="btn primary">
          Generate guides
        </Link>
      </div>

      <aside className="rail snapshots" aria-label="Snapshots">
        <h2 className="rail-title">Snapshots ({overview.snapshots.length})</h2>
        <ul>
          {listing.items.map((item) => {
            const isSelected = item.snapshot.id === snapshot.id;
            const claims = item.counts.claims.observed + item.counts.claims.inferred;
            return (
              <li key={item.snapshot.id}>
                <button
                  type="button"
                  className="snap"
                  aria-current={isSelected ? 'true' : undefined}
                  onClick={() => onSelectSnapshot(item.snapshot.id)}
                >
                  <span className="snap-title">
                    {item.snapshot.ref ?? 'Untagged'}
                    {isSelected && <span className="tag">Active</span>}
                  </span>
                  <span className="mono snap-id">{item.snapshot.id}</span>
                  <span className="mono">
                    {item.snapshot.commitSha ? item.snapshot.commitSha.slice(0, 10) : 'No commit'} · {item.snapshot.source}
                  </span>
                  <span>
                    {claims} {claims === 1 ? 'claim' : 'claims'} · {item.counts.exports}{' '}
                    {item.counts.exports === 1 ? 'export' : 'exports'}
                    {item.snapshot.dirty && ' · working tree'}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        {listing.controls}
      </aside>

      <div className="overview-main">
      <section aria-label="Reading room" className="section">
        <h2>Documentation for this version</h2>
        <div className="rows">
          <Link to="/docs" className="row">
            <span className="row-main">
              <strong className="row-title">Developer guide</strong>
              <span className="row-note">Architecture, module references, tests and release history.</span>
            </span>
            <Icon name="right" />
          </Link>
          <Link to="/docs?audience=user" className="row">
            <span className="row-main">
              <strong className="row-title">Client manual</strong>
              <span className="row-note">
                {counts.runs
                  ? 'Checked walkthroughs with annotated screenshots.'
                  : 'No walkthrough has run yet. Review the capture requirements.'}
              </span>
            </span>
            <Icon name="right" />
          </Link>
          <Link to="/docs?audience=agent" className="row">
            <span className="row-main">
              <strong className="row-title">Agent context</strong>
              <span className="row-note">Observed entry points, symbols and routes, ready to copy for a coding agent.</span>
            </span>
            <Icon name="right" />
          </Link>
          <Link to="/exports" className="row">
            <span className="row-main">
              <strong className="row-title">Published files and changes</strong>
              <span className="row-note">
                {counts.exports} {counts.exports === 1 ? 'export' : 'exports'} on record. Compare versions and review
                affected documentation.
              </span>
            </span>
            <Icon name="right" />
          </Link>
        </div>
      </section>

      <section aria-label="Snapshot metrics" className="section">
        <h2>Snapshot scope</h2>
        <dl className="figures">
          <div>
            <dt>Files scanned</dt>
            <dd>
              {coverage ? coverage.scannedFiles.toLocaleString() : 'Unavailable'}
              {coverage && <small>{(coverage.scannedBytes / 1024).toFixed(1)} KB</small>}
            </dd>
          </div>
          <div>
            <dt>Evidence graph</dt>
            <dd>
              <Link to="/graph">{counts.nodes.toLocaleString()} nodes</Link>
              <small>{counts.edges.toLocaleString()} links</small>
            </dd>
          </div>
          <div>
            <dt>Saved sections</dt>
            <dd>
              {counts.sections.toLocaleString()}
              <small>
                {counts.assets} {counts.assets === 1 ? 'image' : 'images'}
              </small>
            </dd>
          </div>
          <div>
            <dt>Claims</dt>
            <dd>
              {counts.totalClaims}
              <small>
                <Link to={`/docs?view=claims&snapshot=${snapshot.id}`}>Verify claims</Link>
              </small>
            </dd>
          </div>
        </dl>
        <div className="cluster claim-links">
          {(['observed', 'inferred', 'unverified', 'rejected'] as const).map((status) => (
            <Link
              key={status}
              className="claim-link"
              aria-label={`Review ${status} claims (${counts.claims[status]})`}
              to={`/docs?view=claims&status=${status}&snapshot=${snapshot.id}`}
            >
              <ClaimStatusBadge status={status} /> <span className="num">{counts.claims[status]}</span>
            </Link>
          ))}
        </div>
        <h3 className="sub">SubQ Savant analysis</h3>
        {savant ? (
          <dl className="facts savant-usage">
            <dt>Context read</dt>
            <dd>
              <span className="num">{savant.inputTokens !== null ? savant.inputTokens.toLocaleString() : 'Not reported'}</span>{' '}
              input tokens in one request
            </dd>
            <dt>Written</dt>
            <dd>
              <span className="num">{savant.outputTokens !== null ? savant.outputTokens.toLocaleString() : 'Not reported'}</span> output tokens
              {savant.finishReason ? ` · finish ${savant.finishReason}` : ''}
            </dd>
            <dt>Duration</dt>
            <dd className="num">{(savant.durationMs / 60000).toFixed(1)} min</dd>
            <dt>Model</dt>
            <dd>
              <span className="mono">{savant.model}</span>
              {savant.requests > 1 ? ` · latest of ${savant.requests} requests` : ''}
            </dd>
          </dl>
        ) : (
          <p className="quiet">No Savant analysis for this version. Generate guides with SubQ Savant to add one.</p>
        )}
      </section>

      {coverage && (
        <>
          <section className="section">
            <h2>Coverage &amp; Exclusions</h2>
            <dl className="facts">
              <dt>Parsed languages</dt>
              <dd>{coverage.parserLanguages.join(', ') || 'None'}</dd>
              <dt>Commit range</dt>
              <dd>
                {coverage.commitRange.count} commits{coverage.commitRange.truncated ? ' (truncated)' : ''}
              </dd>
              <dt>GitHub metadata</dt>
              <dd>{coverage.githubMetadata}</dd>
            </dl>

            <h3 className="sub">Excluded categories ({coverage.excluded.length})</h3>
            {coverage.excluded.length === 0 ? (
              <p className="quiet">No files or categories were excluded.</p>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Category or path</th>
                      <th>Count</th>
                      <th>Reason</th>
                    </tr>
                  </thead>
                  <tbody>
                    {coverage.excluded.map((ex, i) => (
                      <tr key={`${ex.pathOrCategory}-${i}`}>
                        <td className="mono">{ex.pathOrCategory}</td>
                        <td className="num">{ex.count ?? 'Not counted'}</td>
                        <td>{ex.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="section">
            <h2>Explicit Limitations ({coverage.limitations.length})</h2>
            {coverage.limitations.length === 0 ? (
              <p className="quiet">No coverage limitations recorded for this snapshot.</p>
            ) : (
              <ul className="rows compact limits">
                {coverage.limitations.map((lim, i) => (
                  <li key={i} className="row">
                    {lim}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}

      </div>
    </div>
  );
}
