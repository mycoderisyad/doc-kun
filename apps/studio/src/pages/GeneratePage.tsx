import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import type { Journey, Audience, Format, JobEvent } from '@doc-kun/contracts';
import { api, type OverviewResponse, type SnapshotOverview } from '../api';
import { Icon } from '../components/Icon';

const guides = [
  {
    id: 'developer',
    title: 'Developer guide',
    summary: 'Architecture, features, source references and tests',
    formats: ['md', 'html', 'pdf', 'docx'],
  },
  {
    id: 'user',
    title: 'Client manual',
    summary: 'Verified tasks and annotated screenshots',
    formats: ['md', 'html', 'pdf', 'docx'],
  },
  { id: 'agent', title: 'Agent context', summary: 'Entry points, symbol map, routes and history', formats: ['md'] },
] as const;

export function GeneratePage({
  overview,
  current,
  onJobStarted,
  onRead,
}: {
  overview: OverviewResponse;
  current: SnapshotOverview | null;
  onJobStarted: (id: string) => void;
  onRead: () => void;
}) {
  const { config } = overview;
  const [params] = useSearchParams();
  const manualOnly = params.get('audience') === 'user';
  const [formats, setFormats] = useState<Partial<Record<Audience, Format[]>>>(() =>
    manualOnly
      ? { user: ['pdf', 'docx'] }
      : Object.fromEntries(
          guides.map((g) => [
            g.id,
            config.audiences.includes(g.id) && (g.id !== 'user' || current?.counts.runs) ? config.formats[g.id] : [],
          ]),
        ),
  );
  const [remote, setRemote] = useState(false);
  const [tours, setTours] = useState<Journey[]>([]);
  const [journey, setJourney] = useState<Journey | null>(null);
  const [url, setUrl] = useState('');
  const [grant, setGrant] = useState(false);
  const [mutation, setMutation] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [events, setEvents] = useState<JobEvent[]>([]);
  const snapshotId = current?.snapshot.id;
  useEffect(() => {
    if (!snapshotId) return;
    let live = true;
    void api
      .fetchTours(snapshotId)
      .then((res) => {
        if (live) setTours(res.tours);
      })
      .catch((err) => {
        if (live) setError(String(err));
      });
    return () => {
      live = false;
    };
  }, [snapshotId]);
  if (!current || !snapshotId)
    return (
      <div className="page">
        <div className="empty">
          <h1>Generate documentation</h1>
          <p>Guides are written from a scanned snapshot. Create one to choose your guides and formats.</p>
          <Link className="btn primary" to="/scan">
            Review scan scope
          </Link>
        </div>
      </div>
    );
  const { coverage, snapshot } = current;
  const audiences = guides.map((g) => g.id).filter((id) => formats[id]?.length);
  const client = audiences.includes('user');
  const needsMutation = journey?.mutation === 'approved_fixture_only';
  const choose = (value: Journey | null) => {
    setGrant(false);
    setMutation(false);
    setJourney(value);
    setError('');
  };
  async function upload(file?: File) {
    choose(null);
    if (!file || !snapshotId) return;
    try {
      if (file.size > 512000) throw new Error();
      choose((await api.reviewJourney(snapshotId, await file.text())).journey);
    } catch {
      setError('Choose a valid journey under 500 KB with targets that match this snapshot.');
    }
  }
  async function generate() {
    if (!snapshotId) return;
    setBusy(true);
    setError('');
    setEvents([]);
    try {
      const { job } = await api.generate({
        snapshotId,
        audiences,
        formats,
        consentRemote: remote && audiences.some(a=>a!=='user'),
        ...(client && journey
          ? { capture: { journey, baseUrl: url, approveExecution: grant, allowMutation: mutation } }
          : {}),
      });
      setGrant(false);
      setRemote(false);
      setMutation(false);
      onJobStarted(job.id);
      for (;;) {
        const status = await api.fetchJobStatus(job.id);
        if (!mounted.current) return;
        setEvents(status.events);
        if (status.job.stage === 'completed' && audiences[0]) {
          onRead();
          navigate('/docs?audience=' + audiences[0] + '&snapshot=' + snapshotId);
          window.scrollTo(0, 0);
          return;
        }
        if (['completed', 'partial', 'failed', 'cancelled'].includes(status.job.stage)) break;
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="page generator">
      <div className="page-head">
        <div>
          <h1>Generate documentation</h1>
          <p className="lead">
            Select one or more formats per guide. The first selected guide opens when generation finishes. Files are
            saved in <code>{config.outputDir}</code>.
          </p>
          <p className="meta source-band">
            <strong>{overview.project.name}</strong> ·{' '}
            <span className="mono">
              {snapshot.ref} · {snapshot.commitSha?.slice(0, 10) ?? snapshot.id}
              {snapshot.dirty && ' · working tree'}
            </span>{' '}
            · {coverage?.scannedFiles} files · {coverage?.commitRange.count} commits ·{' '}
            <Link className="link" to="/scan">
              Scan another version
            </Link>
          </p>
        </div>
      </div>
      <fieldset disabled={busy}>
        <section className="section">
          <h2>Guides and formats</h2>
          <p className="note">
            Written from {remote ? config.ai.model : 'local evidence'}: {current.counts.nodes.toLocaleString()} nodes
            and {current.counts.edges.toLocaleString()} links in this snapshot.
          </p>
          <div className="rows">
            {guides.map((g) => {
              const chosen = formats[g.id] ?? [];
              return (
                <div key={g.id} data-guide={g.id} className="row guide-row">
                  <div className="row-main">
                    <h3 className="row-title">{g.title}</h3>
                    <p className="row-note">{g.summary}</p>
                  </div>
                  <div className="chips">
                    {g.formats.map((format) => (
                      <button
                        key={format}
                        type="button"
                        className="chip"
                        aria-label={g.title + ' ' + format}
                        aria-pressed={chosen.includes(format)}
                        onClick={() =>
                          setFormats({
                            ...formats,
                            [g.id]: chosen.includes(format) ? chosen.filter((f) => f !== format) : [...chosen, format],
                          })
                        }
                      >
                        {chosen.includes(format) && <Icon name="check" />}
                        {format.toUpperCase()}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
        {client && (
          <section className="section stack">
            <h2>Client walkthrough</h2>
            <p className="note">
              Use a passed run from this snapshot or capture a new walkthrough in a running local app. Only verified
              journeys can appear in the manual.
            </p>
            <div className="walk-inputs">
              <label className="field">
                Walkthrough
                <select
                  aria-label="Walkthrough"
                  className="select"
                  value={journey ? String(tours.indexOf(journey)) : ''}
                  onChange={(e) => choose(e.target.value === '' ? null : (tours[Number(e.target.value)] ?? null))}
                >
                  <option value="">Use existing verified runs</option>
                  {journey && !tours.includes(journey) && <option value="-1">{journey.title}</option>}
                  {tours.map((t, i) => (
                    <option key={i} value={i}>
                      {t.routes.page} · {t.title}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                Import journey JSON
                <input
                  type="file"
                  className="input"
                  accept=".json"
                  onChange={(e) => void upload(e.target.files?.[0])}
                />
              </label>
            </div>
            {!journey && !current.counts.runs && (
              <p className="callout warn">
                No captures yet. Select a suggested tour or import a journey. Without one, the client manual will be
                skipped.
              </p>
            )}
            {journey && (
              <>
                <h3 className="sub">
                  {journey.title} · {journey.role} · {journey.locale}
                </h3>
                <ol className="steps">
                  {journey.steps.map((s) => (
                    <li key={s.id}>
                      {s.instructionDraft}{' '}
                      <code>
                        {s.action.kind} · {s.capture}
                      </code>
                    </li>
                  ))}
                </ol>
                <details>
                  <summary>Review routes, targets and assertions</summary>
                  <pre className="code">
                    {JSON.stringify(
                      { routes: journey.routes, targets: journey.targets, steps: journey.steps },
                      null,
                      2,
                    )}
                  </pre>
                </details>
                <label className="field">
                  Running app
                  <input
                    type="url"
                    className="input mono"
                    value={url}
                    placeholder="http://127.0.0.1:5200"
                    onChange={(e) => {
                      setUrl(e.target.value);
                      setGrant(false);
                    }}
                  />
                  {snapshot.commitSha && (
                    <small>
                      The app must report commit {snapshot.commitSha.slice(0, 10)} in its doc-kun-revision meta tag.
                    </small>
                  )}
                </label>
                {needsMutation && (
                  <label className="check consent">
                    <input type="checkbox" checked={mutation} onChange={(e) => setMutation(e.target.checked)} />
                    <span>Allow changes to disposable fixture data.</span>
                  </label>
                )}
                <label className="check consent">
                  <input type="checkbox" checked={grant} onChange={(e) => setGrant(e.target.checked)} />
                  <span>Run these steps in Chromium and save screenshots of this app.</span>
                </label>
              </>
            )}
          </section>
        )}
        <section className="section stack">
          <h2>Write explanations with SubQ Savant</h2>
          <p className="note">
            SubQ writes developer walkthroughs and helps prioritize code for agents. Client instructions use approved
            browser steps. Leave this unchecked to reuse local evidence and prior analysis.
          </p>
          {coverage && (
            <details>
              <summary>
                Review scope · {coverage.scannedBytes.toLocaleString()} bytes · {coverage.excluded.length} exclusions
              </summary>
              <div className="callout scope">
                <p className="mono">
                  {snapshot.id} · {coverage.commitRange.count} commits · input budget{' '}
                  {config.ai.maxInputTokens.toLocaleString()} tokens
                </p>
                <ul>
                  {coverage.excluded.map((ex, i) => (
                    <li key={'ex' + i}>
                      <span className="mono">{ex.pathOrCategory}</span> · {ex.reason}
                    </li>
                  ))}
                  {coverage.limitations.map((line, i) => (
                    <li key={'lim' + i}>{line}</li>
                  ))}
                </ul>
              </div>
            </details>
          )}
          <label className="check consent">
            <input
              type="checkbox"
              disabled={!coverage || !audiences.some((a) => a !== 'user')}
              checked={remote}
              onChange={(e) => setRemote(e.target.checked)}
            />
            <span>
              I reviewed this snapshot and approve sending sanitized source, graph and history to {config.ai.model}.
            </span>
          </label>
        </section>
        <div className="section">
          <button
            type="button"
            className="btn primary lg"
            disabled={!audiences.length || !!(client && journey && (!url || !grant || (needsMutation && !mutation)))}
            onClick={() => void generate()}
          >
            {busy ? 'Generating…' : 'Generate documentation'}
          </button>
          {!audiences.length && <p className="meta">Select at least one format to generate.</p>}
        </div>
      </fieldset>
      <div className="notices">
        {error && (
          <p role="alert" className="callout bad">
            {error}
          </p>
        )}
      </div>
      {!!events.length && (
        <section className="section" aria-live="polite">
          <h2>Generation report</h2>
          <div className="report">
            {events.map((event) => (
              <p key={event.seq} className={event.level === 'info' ? '' : 'warned'}>
                {event.message}
              </p>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
