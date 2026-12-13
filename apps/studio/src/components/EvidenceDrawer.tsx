import { useEffect, useState } from 'react';
import { api, ApiError, type ClaimDetailResponse } from '../api';
import { ClaimStatusBadge, StateBadge } from './StatusBadge';

export function EvidenceDrawer({ claimId, snapshotId, onClose }: { snapshotId:string|null; claimId: string | null; onClose: () => void }) {
  const [data, setData] = useState<ClaimDetailResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!claimId || !snapshotId) {
      setData(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .fetchClaimDetail(claimId, snapshotId)
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof ApiError ? err.structured.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [claimId,snapshotId]);

  useEffect(() => {
    if (!claimId) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [claimId, onClose]);

  if (!claimId) return null;

  return (
    <aside aria-label="Claim evidence drawer" className="drawer over">
      <div className="drawer-head">
        <div>
          <h2>Claim Evidence</h2>
          <p className="mono">{claimId}</p>
        </div>
        <button type="button" onClick={onClose} className="btn sm">
          Close
        </button>
      </div>

      <div className="drawer-body">
        {loading && (
          <p role="status" className="quiet">
            Loading verification checks and evidence…
          </p>
        )}
        {error && (
          <div role="alert" className="callout bad">
            {error}
          </div>
        )}
        {data && (
          <>
            <section>
              <div className="claim-head">
                <ClaimStatusBadge status={data.claim.status} />
                <span className="tag">{data.claim.category}</span>
                <span className="mono">{data.claim.subjectId}</span>
              </div>
              <p className="claim-statement">{data.claim.statement}</p>
              <dl className="facts">
                <dt>Snapshot</dt>
                <dd className="mono">{data.claim.scopeSnapshotId}</dd>
                <dt>Audiences</dt>
                <dd>{data.claim.audience.join(', ')}</dd>
                <dt>Run</dt>
                <dd className="mono">{data.claim.generatedByRunId}</dd>
              </dl>
              {data.claim.limitations.length > 0 && (
                <div className="callout warn">
                  <strong>Limitations</strong>
                  <ul>
                    {data.claim.limitations.map((lim, i) => (
                      <li key={i}>{lim}</li>
                    ))}
                  </ul>
                </div>
              )}
            </section>

            <section>
              <h3>Verification checks ({data.verifications.length})</h3>
              <ul>
                {data.verifications.map((v) => (
                  <li key={v.id} className="item">
                    <div className="item-head">
                      <span>{v.check}</span>
                      <StateBadge state={v.result === 'pass' ? 'verified' : v.result === 'fail' ? 'rejected' : 'draft'} />
                    </div>
                    <p>{v.detail}</p>
                    <div className="item-foot">Method: {v.method}</div>
                  </li>
                ))}
              </ul>
            </section>

            <section>
              <h3>Evidence ({data.evidence.length})</h3>
              <ul>
                {data.evidence.map((ev) => {
                  const where = [
                    ev.locator.path
                      ? ev.locator.path + (ev.locator.lineStart ? `:${ev.locator.lineStart}-${ev.locator.lineEnd}` : '')
                      : '',
                    ev.locator.commitSha ? '@' + ev.locator.commitSha.slice(0, 10) : '',
                    ev.locator.externalId ?? '',
                  ]
                    .filter(Boolean)
                    .join(' ');
                  return (
                    <li key={ev.id} className="item">
                      <div className="item-head">
                        <span>{ev.kind}</span>
                        <span className="tag">{ev.visibility}</span>
                      </div>
                      {ev.excerpt ? (
                        <div className="code">
                          {where && <div className="code-head">{where}</div>}
                          <pre>{ev.excerpt}</pre>
                        </div>
                      ) : (
                        where && <p className="mono">{where}</p>
                      )}
                      <div className="item-foot mono">
                        {ev.id} · sha256:{ev.contentHash.slice(0, 12)}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          </>
        )}
      </div>
    </aside>
  );
}
