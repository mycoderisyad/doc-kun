import { usePage } from '../components/Pager';
import { useEffect, useState } from 'react';
import type { Audience, ExportRecord, UpdatePlan } from '@doc-kun/contracts';
import { api, ApiError, type OverviewResponse, type PlanUpdateResponse } from '../api';
import { StateBadge } from '../components/StatusBadge';

export function ExportsUpdatesPage({
  overview,
  selectedSnapshotId,
  refreshKey,
  onJobStarted,
}: {
  overview: OverviewResponse;
  selectedSnapshotId: string | null;
  refreshKey: number;
  onJobStarted: (jobId: string) => void;
}) {
  const [exportsList, setExportsList] = useState<ExportRecord[]>([]);
  const [plans, setPlans] = useState<UpdatePlan[]>([]);
  const [selectedAudiences, setSelectedAudiences] = useState<Audience[]>(overview.config.audiences);

  const [fromSnapshotId, setFromSnapshotId] = useState<string>(overview.snapshots[1]?.snapshot.id ?? '');
  const [toSnapshotId, setToSnapshotId] = useState<string>(overview.snapshots[0]?.snapshot.id ?? '');
  const [activePlan, setActivePlan] = useState<UpdatePlan | null>(null);
  const [approveApply, setApproveApply] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; hint?: string } | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([api.fetchExports(), api.fetchUpdatePlans()])
      .then(([expRes, planRes]) => {
        setExportsList(expRes.exports);
        setPlans(planRes.plans);
        setActivePlan((prev) => prev ?? planRes.plans[0] ?? null);
      })
      .catch((err) => {
        setError({ message: err instanceof ApiError ? err.structured.message : String(err) });
      });
  }, [refreshKey]);

  useEffect(() => {
    if (!fromSnapshotId && overview.snapshots.length >= 2) {
      setFromSnapshotId(overview.snapshots[1]?.snapshot.id ?? '');
    }
    if (!toSnapshotId && overview.snapshots[0]) {
      setToSnapshotId(overview.snapshots[0].snapshot.id);
    }
  }, [overview.snapshots, fromSnapshotId, toSnapshotId]);

  const toggleAudience = (aud: Audience) => {
    setSelectedAudiences((prev) => (prev.includes(aud) ? prev.filter((a) => a !== aud) : [...prev, aud]));
  };

  const handleExport = async () => {
    if (!selectedSnapshotId || selectedAudiences.length === 0) return;
    setBusy(true);
    setError(null);
    setStatusMessage(null);
    try {
      const res = await api.exportDocs({ snapshotId: selectedSnapshotId, audiences: selectedAudiences });
      setStatusMessage(`Export job queued (${res.job.id}).`);
      onJobStarted(res.job.id);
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

  const handlePlanUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fromSnapshotId || !toSnapshotId) return;
    setBusy(true);
    setError(null);
    setStatusMessage(null);
    setApproveApply(false);
    try {
      const res: PlanUpdateResponse = await api.planUpdate(fromSnapshotId, toSnapshotId);
      setActivePlan(res.plan);
      setPlans((prev) => [res.plan, ...prev.filter((p) => p.id !== res.plan.id)]);
      setStatusMessage(`Impact plan ${res.plan.id} computed (${res.plan.affected.length} affected item(s)).`);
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

  const handleApplyUpdate = async () => {
    if (!activePlan) return;
    setBusy(true);
    setError(null);
    setStatusMessage(null);
    try {
      const res = await api.applyUpdate(activePlan.id, approveApply);
      setStatusMessage(`Update apply job queued (${res.job.id}).`);
      onJobStarted(res.job.id);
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

  const listing = usePage(exportsList, 'exports pages');

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Exports &amp; Temporal Updates</h1>
          <p className="lead">
            See which exports are published and which have gone stale, compute what a new snapshot changes, and approve
            a selective regeneration.
          </p>
        </div>
      </div>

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

      <section className="section">
        <div className="section-head">
          <h2>Published &amp; Stale Exports ({exportsList.length})</h2>
          <div className="cluster">
            {(['developer', 'user', 'agent'] as const).map((aud) => (
              <label key={aud} className="check">
                <input type="checkbox" checked={selectedAudiences.includes(aud)} onChange={() => toggleAudience(aud)} />
                {aud === 'user' ? 'Client' : aud === 'developer' ? 'Developer' : 'Agent'}
              </label>
            ))}
            <button
              type="button"
              disabled={busy || !selectedSnapshotId || selectedAudiences.length === 0}
              onClick={() => void handleExport()}
              className="btn sm primary"
            >
              Export Selected Snapshot
            </button>
          </div>
        </div>

        {exportsList.length === 0 ? (
          <p className="quiet">
            Nothing has been exported yet. Choose the audiences above and export the selected snapshot.
          </p>
        ) : (
          <>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>State</th>
                    <th>Audience</th>
                    <th>Format</th>
                    <th>Artifact path</th>
                    <th>Snapshot</th>
                    <th>Hash</th>
                    <th>File</th>
                  </tr>
                </thead>
                <tbody>
                  {listing.items.map((exp) => (
                    <tr key={exp.id}>
                      <td>
                        <StateBadge state={exp.state} />
                      </td>
                      <td>{exp.audience}</td>
                      <td>{exp.format}</td>
                      <td className="mono">{exp.artifactPath}</td>
                      <td className="mono">{exp.snapshotId}</td>
                      <td className="mono">{exp.artifactHash.slice(0, 12)}</td>
                      <td>
                        {exp.state === 'published' && (exp.format === 'pdf' || exp.format === 'docx') ? (
                          <a className="link" href={api.exportDownloadUrl(exp.id)} download>
                            Download {exp.format.toUpperCase()}
                          </a>
                        ) : (
                          <span className="quiet">Folder</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {listing.controls}
          </>
        )}
      </section>

      <section className="section">
        <h2>Impact &amp; Update Plan</h2>
        {overview.snapshots.length < 2 ? (
          <p className="quiet">
            An update plan compares two snapshots. Scan a second version (for example v1.0.0 and v1.1.0) to compute
            one.
          </p>
        ) : (
          <form onSubmit={(e) => void handlePlanUpdate(e)} className="plan-form">
            <label className="field">
              Baseline snapshot (from)
              <select value={fromSnapshotId} onChange={(e) => setFromSnapshotId(e.target.value)} className="select">
                {overview.snapshots.map((s) => (
                  <option key={s.snapshot.id} value={s.snapshot.id}>
                    {s.snapshot.ref ?? s.snapshot.id} ({s.snapshot.id.slice(0, 12)})
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Target snapshot (to)
              <select value={toSnapshotId} onChange={(e) => setToSnapshotId(e.target.value)} className="select">
                {overview.snapshots.map((s) => (
                  <option key={s.snapshot.id} value={s.snapshot.id}>
                    {s.snapshot.ref ?? s.snapshot.id} ({s.snapshot.id.slice(0, 12)})
                  </option>
                ))}
              </select>
            </label>
            <button type="submit" disabled={busy || !fromSnapshotId || !toSnapshotId} className="btn primary">
              Compute Impact Plan
            </button>
          </form>
        )}

        {plans.length > 0 && (
          <>
            <h3 className="sub">Saved plans</h3>
            <div className="chips">
              {plans.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={activePlan?.id === p.id}
                  onClick={() => {
                    setActivePlan(p);
                    setApproveApply(false);
                  }}
                  className="chip mono"
                >
                  {p.id} ({p.affected.length} affected)
                </button>
              ))}
            </div>
          </>
        )}

        {activePlan && (
          <div className="plan">
            <p className="meta mono">
              {activePlan.fromSnapshotId} to {activePlan.toSnapshotId} · graph complete: {String(activePlan.graphComplete)}
            </p>

            {activePlan.limitations.length > 0 && (
              <div className="callout warn">
                <strong>Limitations of this plan</strong>
                <ul>
                  {activePlan.limitations.map((l, i) => (
                    <li key={i}>{l}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="split">
              <div>
                <h3 className="sub">Changed Paths ({activePlan.changedPaths.length})</h3>
                <ul className="rows compact scroll">
                  {activePlan.changedPaths.map((cp, i) => (
                    <li key={i} className="row">
                      <span className="change-kind">{cp.change}</span>
                      <span className="row-main mono">
                        {cp.oldPath ? `${cp.oldPath} to ` : ''}
                        {cp.path}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>

              <div>
                <h3 className="sub">Affected Artifacts ({activePlan.affected.length})</h3>
                <ul className="rows scroll affected-list">
                  {activePlan.affected.map((aff, i) => (
                    <li key={i} className="affected">
                      <div className="item-head">
                        <span className="mono">{aff.stableKey}</span>
                        <span className="quiet">
                          {aff.targetKind}
                          {aff.audience ? ` · ${aff.audience}` : ''}
                          {aff.format ? ` · ${aff.format}` : ''}
                        </span>
                      </div>
                      <ul className="reasons">
                        {aff.reasons.map((r, j) => (
                          <li key={j}>
                            <span className="reason-kind">{r.kind}</span>
                            <span>{r.detail}</span>
                            <span className="mono quiet reason-path">{r.path.join(' > ')}</span>
                          </li>
                        ))}
                      </ul>
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            <div className="stack approve">
              <label className="check consent">
                <input type="checkbox" checked={approveApply} onChange={(e) => setApproveApply(e.target.checked)} />
                <span>
                  I reviewed the affected sections, journeys, and stale exports above and approve applying update plan{' '}
                  <span className="mono">{activePlan.id}</span> (previous version outputs remain untouched).
                </span>
              </label>
              <button
                type="button"
                disabled={busy || !approveApply}
                onClick={() => void handleApplyUpdate()}
                className="btn primary"
              >
                Apply Approved Update Plan
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
