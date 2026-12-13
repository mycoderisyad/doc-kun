import { Link } from 'react-router';
import { useEffect, useState } from 'react';
import { api, ApiError, type VisualsResponse } from '../api';
import { StateBadge } from '../components/StatusBadge';

export function VisualsPage({ snapshotId }: { snapshotId: string | null }) {
  const [data, setData] = useState<VisualsResponse | null>(null);
  const [showRaw, setShowRaw] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!snapshotId) {
      setData(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .fetchVisuals(snapshotId)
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
  }, [snapshotId]);

  if (!snapshotId) {
    return (
      <div className="page">
        <div className="empty">
          <h1>No snapshot selected</h1>
          <p>Screenshots belong to a scanned snapshot. Scan a repository, then capture an approved journey.</p>
          <Link className="btn primary" to="/scan">
            Plan scan
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="page wide">
      <div className="page-head">
        <div>
          <h1>Visual guides</h1>
          <p className="lead">
            Real screenshots captured by Playwright, annotated from DOM geometry. No vision model is involved.
          </p>
        </div>
        <label className="check">
          <input type="checkbox" checked={showRaw} onChange={(e) => setShowRaw(e.target.checked)} />
          Show unannotated raw captures
        </label>
      </div>

      <div className="notices">
        {error && (
          <div role="alert" className="callout bad">
            {error}
          </div>
        )}
      </div>
      {loading && (
        <p role="status" className="loading">
          Loading captured runs and assets…
        </p>
      )}

      {!loading && data && data.runs.length === 0 && (
        <div className="empty">
          <h2>No walkthroughs captured for this snapshot</h2>
          <p>
            A walkthrough runs approved steps in a local browser and saves a screenshot per step. Snapshot{' '}
            <span className="mono">{snapshotId}</span> has none yet.
          </p>
          <Link className="btn primary" to="/generate">
            Set up a client walkthrough
          </Link>
        </div>
      )}

      {!loading &&
        data &&
        data.runs.map((run) => {
          const journey = data.journeys.find((j) => j.id === run.journeyId);
          const runAssets = data.assets.filter((a) => a.journeyRunId === run.id);
          return (
            <section key={run.id} className="section">
              <div className="run-head">
                <div>
                  <h2>{journey?.title ?? run.journeyId}</h2>
                  <p className="meta mono">
                    Run {run.id} · {run.browserVersion} · provider calls: {run.providerCalls}
                  </p>
                </div>
                <StateBadge state={run.status === 'passed' ? 'verified' : 'rejected'} />
              </div>

              <ol className="shots">
                {run.steps.map((step) => {
                  const def = journey?.steps.find((s) => s.id === step.stepId);
                  const stepAssets = runAssets.filter((a) => a.stepId === step.stepId);
                  return (
                    <li key={step.stepId} className="shot">
                      <div className="shot-head">
                        <span className="mono">{step.stepId}</span>
                        <StateBadge state={step.status === 'passed' ? 'verified' : 'rejected'} />
                      </div>
                      {def?.instructionDraft && <p>{def.instructionDraft}</p>}
                      <div className="meta">Observed label: {step.observedLabel ?? 'none'}</div>
                      {stepAssets.map((asset) => (
                        <figure key={asset.id}>
                          <img
                            src={showRaw ? asset.rawUrl : asset.url}
                            alt={`${journey?.title ?? 'Journey'} ${step.stepId} (${asset.capturePhase})`}
                            loading="lazy"
                          />
                          <figcaption>
                            {asset.capturePhase} · {asset.viewport.width}×{asset.viewport.height} · {asset.boxes.length}{' '}
                            {asset.boxes.length === 1 ? 'box' : 'boxes'}
                          </figcaption>
                        </figure>
                      ))}
                    </li>
                  );
                })}
              </ol>
            </section>
          );
        })}
    </div>
  );
}
