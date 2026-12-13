import { useNavigate } from 'react-router';
import { usePage } from '../components/Pager';
import { useState } from 'react';
import type { ScanPlan } from '@doc-kun/contracts';
import { api, ApiError, type OverviewResponse } from '../api';

export function ScanConsentPage({
  overview,
  onScanned,
  onJobStarted,
}: {
  overview: OverviewResponse;
  onScanned: (id: string) => void;
  onJobStarted: (jobId: string) => void;
}) {
  const [sourceKind, setSourceKind] = useState<'local' | 'github'>('local');
  const [localPath, setLocalPath] = useState('.');
  const [ref, setRef] = useState('');
  const [dirty, setDirty] = useState(false);
  const [githubUrl, setGithubUrl] = useState('');
  const [includePrs,setPrs]=useState(overview.config.history.includePrs);
  const [includeIssues,setIssues]=useState(overview.config.history.includeIssues);
  const [allowFetch, setAllowFetch] = useState(false);

  const [plan, setPlan] = useState<ScanPlan | null>(null);
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; hint?: string } | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const buildSourcePayload = () => {
    if (sourceKind === 'github') {
      return {
        kind: 'github' as const,
        url: githubUrl.trim(),
        ...(ref.trim() ? { ref: ref.trim() } : {}),
        allowFetch, includePrs, includeIssues,
      };
    }
    return {
      kind: 'local' as const,
      path: localPath.trim() || '.',
      ...(ref.trim() && !dirty ? { ref: ref.trim() } : {}),
      dirty,
    };
  };

  const handlePlanScan = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setStatusMessage(null);
    setPlan(null);
    try {
      const res = await api.planScan(buildSourcePayload());
      setPlan(res.plan);
      setStatusMessage(`Scan plan prepared (${res.plan.includedFiles.length} files, hash ${res.plan.planHash.slice(0, 12)}).`);
    } catch (err) {
      if (err instanceof ApiError) {
        setError({
          message: err.structured.message,
          ...(err.structured.hint !== undefined ? { hint: err.structured.hint } : {}),
        });
      } else {
        setError({ message: String(err) });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleExecuteScan = async () => {
    if (!plan) return;
    setBusy(true);
    setError(null);
    setStatusMessage(null);
    try {
      const res = await api.executeScan({ planHash: plan.planHash });
      setStatusMessage(`Local scan job queued (${res.job.id}).`);
      onJobStarted(res.job.id);
      for (;;) {
        const state = await api.fetchJobStatus(res.job.id);
        if (state.job.stage === 'completed' && state.snapshotId) {
          onScanned(state.snapshotId);
          navigate('/generate');
          break;
        }
        if (['failed','cancelled','partial','completed'].includes(state.job.stage)) {
          throw new Error(state.job.error?.message ?? 'Scan stopped. Review Jobs.');
        }
        await new Promise(resolve => setTimeout(resolve, 750));
      }
    } catch (err) {
      setError(
        err instanceof ApiError
          ? {
              message: err.structured.message,
              ...(err.structured.hint !== undefined ? { hint: err.structured.hint } : {}),
            }
          : { message: String(err) },
      );
    } finally {
      setBusy(false);
    }
  };

  const listing = usePage(plan?.includedFiles ?? [], 'files pages', plan?.planHash);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Scan a project</h1>
          <p className="lead">
            Plan the scan locally first. You see the included files, exclusions, secret findings and a token estimate
            before a snapshot is created or any sanitized scope is sent to {overview.config.ai.provider} (
            {overview.config.ai.model}).
          </p>
        </div>
      </div>

      <form onChange={() => setPlan(null)} onSubmit={(e) => void handlePlanScan(e)} className="section stack">
        <h2 className="sr-only">Source</h2>
        <div className="cluster source-kind">
          <label className="check">
            <input
              type="radio"
              name="sourceKind"
              checked={sourceKind === 'local'}
              onChange={() => setSourceKind('local')}
            />
            Local workspace path
          </label>
          <label className="check">
            <input
              type="radio"
              name="sourceKind"
              checked={sourceKind === 'github'}
              onChange={() => setSourceKind('github')}
            />
            Public GitHub HTTPS URL
          </label>
        </div>

        <div className="form-grid">
          {sourceKind === 'local' ? (
            <label className="field">
              Relative path inside workspace
              <input
                type="text"
                value={localPath}
                onChange={(e) => setLocalPath(e.target.value)}
                className="input mono"
                placeholder="."
              />
            </label>
          ) : (
            <label className="field">
              GitHub repository URL
              <input
                type="url"
                value={githubUrl}
                onChange={(e) => setGithubUrl(e.target.value)}
                className="input mono"
                placeholder="https://github.com/owner/repo"
                required
              />
            </label>
          )}

          <label className="field">
            Git ref, tag or SHA (optional)
            <input
              type="text"
              value={ref}
              disabled={sourceKind === 'local' && dirty}
              onChange={(e) => setRef(e.target.value)}
              className="input mono"
              placeholder="HEAD or v1.0.0"
            />
          </label>
        </div>

        {sourceKind === 'local' ? (
          <label className="check">
            <input type="checkbox" checked={dirty} onChange={(e) => setDirty(e.target.checked)} />
            Preview dirty working tree (uncommitted changes)
          </label>
        ) : (
          <>
            <label className="check">
              <input type="checkbox" checked={allowFetch} onChange={(e) => setAllowFetch(e.target.checked)} />
              Allow a network fetch from GitHub
            </label>
            <label className="check">
              <input type="checkbox" checked={includePrs} onChange={(e) => setPrs(e.target.checked)} />
              Include closed pull requests
            </label>
            <label className="check">
              <input type="checkbox" checked={includeIssues} onChange={(e) => setIssues(e.target.checked)} />
              Include issues
            </label>
            {(includePrs || includeIssues) && (
              <p className="callout">
                Also fetch releases. Up to 200 records per type, including descriptions. These may be sent to SubQ if
                you approve analysis later.
              </p>
            )}
          </>
        )}

        <button type="submit" disabled={busy} className="btn primary">
          {busy ? 'Working…' : 'Plan Scan (Local Dry-Run)'}
        </button>
      </form>

      <div className="notices">
        {error && (
          <div role="alert" className="callout bad">
            <strong>{error.message}</strong>
            {error.hint && <p>Next step: {error.hint}</p>}
          </div>
        )}
        {statusMessage && (
          <div role="status" className="callout ok">
            {statusMessage}
          </div>
        )}
      </div>

      {plan && (
        <section className="section">
          <div className="section-head">
            <h2>Reviewed Scan Plan</h2>
            <button type="button" disabled={busy} onClick={() => void handleExecuteScan()} className="btn primary">
              Scan and choose guides
            </button>
          </div>
          <p className="meta mono">
            {plan.sourceLabel} · ref {plan.ref ?? 'HEAD'} · commit {plan.commitSha?.slice(0, 12) ?? 'working tree'} · plan{' '}
            {plan.planHash.slice(0, 12)}
            {plan.source === 'github' && (
              <span>
                {' '}
                · closed PRs {plan.history.includePrs ? 'included' : 'excluded'} · issues{' '}
                {plan.history.includeIssues ? 'included' : 'excluded'}
              </span>
            )}
          </p>

          <dl className="figures">
            <div>
              <dt>Included Files</dt>
              <dd>{plan.includedFiles.length.toLocaleString()}</dd>
            </div>
            <div>
              <dt>Estimated Input Tokens (Heuristic)</dt>
              <dd>
                {plan.estimatedInputTokens.toLocaleString()}
                <small>{plan.tokenEstimateMethod}</small>
              </dd>
            </div>
            <div>
              <dt>Remote Model Scope</dt>
              <dd>
                {plan.remoteProcessing.provider} / {plan.remoteProcessing.model}
                <small>Secret findings: {plan.secretFindings.length}</small>
              </dd>
            </div>
          </dl>

          {plan.secretFindings.length > 0 && (
            <div className="callout warn plan-secrets">
              <strong>Potential secrets detected. They are redacted before any remote transmission.</strong>
              <ul className="mono">
                {plan.secretFindings.map((s, i) => (
                  <li key={i}>
                    {s.path}:{s.line} ({s.rule})
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="split">
            <div>
              <h3 className="sub">Exclusions ({plan.excluded.length})</h3>
              {plan.excluded.length === 0 ? (
                <p className="quiet">Nothing was excluded from this plan.</p>
              ) : (
                <ul className="rows compact">
                  {plan.excluded.map((ex, i) => (
                    <li key={i} className="row">
                      <span className="row-main mono">{ex.pathOrCategory}</span>
                      <span className="quiet">
                        {ex.count} · {ex.reason}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <h3 className="sub">Included Files ({plan.includedFiles.length})</h3>
              <ul className="rows compact">
                {listing.items.map((f) => (
                  <li key={f.path} className="row">
                    <span className="row-main mono">{f.path}</span>
                    <span className="quiet num">{f.bytes.toLocaleString()} B</span>
                  </li>
                ))}
              </ul>
              {listing.controls}
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
