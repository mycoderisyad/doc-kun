import { usePage } from '../components/Pager';
import { useEffect, useState } from 'react';
import type { Job, JobEvent } from '@doc-kun/contracts';
import { api, ApiError } from '../api';
import { StateBadge } from './StatusBadge';

const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'partial']);

export function JobsPanel({
  initialId,
  open,
  onClose,
  onJobSettled,
  refreshKey,
}: {
  initialId: string | null;
  open: boolean;
  onClose: () => void;
  onJobSettled: () => void;
  refreshKey: number;
}) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(initialId);
  const [events, setEvents] = useState<JobEvent[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    api
      .fetchJobs()
      .then((res) => {
        if (!active) return;
        setJobs(res.jobs);
        if (res.jobs[0] && (!selectedJobId || !res.jobs.some((j) => j.id === selectedJobId))) {
          setSelectedJobId(res.jobs[0].id);
        }
      })
      .catch((err) => {
        if (active) setError(err instanceof ApiError ? err.structured.message : String(err));
      });
    return () => {
      active = false;
    };
  }, [open, refreshKey, selectedJobId]);

  useEffect(() => {
    if (!selectedJobId) {
      setEvents([]);
      return;
    }
    let closed = false;
    let sawLiveUpdate = false;
    setEvents([]);
    const es = new EventSource(`/api/jobs/${encodeURIComponent(selectedJobId)}/events?stream=1`);

    es.addEventListener('job_event', (ev) => {
      if (closed) return;
      sawLiveUpdate = true;
      const data = JSON.parse((ev as MessageEvent<string>).data) as JobEvent;
      setEvents((prev) => (prev.some((p) => p.seq === data.seq) ? prev : [...prev, data]));
    });

    es.addEventListener('job_status', (ev) => {
      if (closed) return;
      const job = JSON.parse((ev as MessageEvent<string>).data) as Job;
      setJobs((prev) => prev.map((j) => (j.id === job.id ? job : j)));
      if (TERMINAL.has(job.stage)) {
        es.close();
        if (sawLiveUpdate) onJobSettled();
      }
    });

    es.onerror = () => {
      es.close();
      // Fallback single poll if SSE stream closed unexpectedly
      if (!closed) {
        void api
          .fetchJobStatus(selectedJobId)
          .then((res) => {
            if (closed) return;
            setEvents(res.events);
            setJobs((prev) => prev.map((j) => (j.id === res.job.id ? res.job : j)));
          })
          .catch(() => undefined);
      }
    };

    return () => {
      closed = true;
      es.close();
    };
  }, [selectedJobId, onJobSettled]);

  const listing = usePage(jobs, 'jobs pages');

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const selectedJob = jobs.find((j) => j.id === selectedJobId) ?? null;

  const handleCancel = async (jobId: string) => {
    setError(null);
    try {
      await api.cancelJob(jobId);
      const res = await api.fetchJobs();
      setJobs(res.jobs);
    } catch (err) {
      setError(err instanceof ApiError ? err.structured.message : String(err));
    }
  };

  return (
    <aside aria-label="Jobs monitor panel" className="drawer">
      <div className="drawer-head">
        <h2>Jobs &amp; Live Events</h2>
        <button type="button" onClick={onClose} className="btn sm">
          Close
        </button>
      </div>

      <div className="drawer-body">
        {error && (
          <div role="alert" className="callout bad">
            {error}
          </div>
        )}

        {jobs.length === 0 ? (
          <div className="empty">
            <h3>No jobs yet</h3>
            <p>Scans, generation runs and exports appear here with their live events.</p>
          </div>
        ) : (
          <section>
            <ul>
              {listing.items.map((job) => (
                <li key={job.id} className="item">
                  <button
                    type="button"
                    onClick={() => setSelectedJobId(job.id)}
                    aria-pressed={job.id === selectedJobId}
                    className="job"
                  >
                    <span>
                      <span className="job-kind">{job.kind}</span>
                      <span className="job-when num">
                        {job.id.slice(0, 8)} · {new Date(job.createdAt).toLocaleTimeString()}
                      </span>
                    </span>
                    <StateBadge state={job.stage} />
                  </button>
                </li>
              ))}
            </ul>
            {listing.controls}
          </section>
        )}

        {selectedJob && (
          <section>
            <div className="item-head">
              <h3>Events for {selectedJob.kind}</h3>
              {!TERMINAL.has(selectedJob.stage) && (
                <button type="button" onClick={() => void handleCancel(selectedJob.id)} className="btn sm danger">
                  Cancel job
                </button>
              )}
            </div>
            {selectedJob.error && (
              <div className="callout bad">
                <strong className="mono">{selectedJob.error.code}</strong>
                <p>{selectedJob.error.message}</p>
                {selectedJob.error.hint && <p>Next step: {selectedJob.error.hint}</p>}
              </div>
            )}
            <ol>
              {events.map((ev) => (
                <li key={ev.seq} className="item">
                  <div className="item-head">
                    <span className="num">
                      {ev.seq}. {ev.stage}
                    </span>
                    {ev.total !== undefined && ev.completed !== undefined && (
                      <span className="quiet num">
                        {ev.completed}/{ev.total}
                      </span>
                    )}
                  </div>
                  <p>{ev.message}</p>
                </li>
              ))}
            </ol>
          </section>
        )}
      </div>
    </aside>
  );
}
