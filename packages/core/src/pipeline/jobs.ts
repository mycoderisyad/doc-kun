import { randomUUID } from 'node:crypto';
import { DocKunError, type Job, type JobEvent, type JobStage, type StructuredError } from '@doc-kun/contracts';
import type { Workspace } from './workspace.js';

export interface JobReporter {
  readonly jobId: string;
  readonly signal: AbortSignal;
  stage(stage: JobStage, message: string, progress?: { completed: number; total: number }): void;
  warn(message: string): void;
}

export interface JobHandle<T> {
  job: Job;
  /** Settles with the work result; rejects with the original error after the job is recorded failed. */
  done: Promise<T>;
  cancel(): void;
}

const queues = new WeakMap<Workspace, Promise<unknown>>();

function toStructured(err: unknown): StructuredError {
  if (err instanceof DocKunError) return err.toJSON();
  if (err instanceof Error && err.name === 'AbortError') return { code: 'cancelled', message: 'Job was cancelled' };
  return { code: 'internal', message: err instanceof Error ? err.message.slice(0, 500) : 'Unknown error' };
}

/**
 * Run work as a recorded job. Jobs on one workspace run strictly one after another
 * (single writer); every stage change is persisted as a JobEvent for CLI/MCP/Studio to read.
 */
export function startJob<T>(ws: Workspace, kind: Job['kind'], work: (r: JobReporter) => Promise<T>, opts: { signal?: AbortSignal } = {}): JobHandle<T> {
  const controller = new AbortController();
  if (opts.signal) {
    if (opts.signal.aborted) controller.abort();
    else opts.signal.addEventListener('abort', () => controller.abort(), { once: true });
  }
  const now = (): string => new Date().toISOString();
  const job: Job = { id: randomUUID(), projectId: ws.project.id, kind, stage: 'queued', createdAt: now(), updatedAt: now(), error: null };
  ws.store.putJob(job);
  let seq = 0;
  const event = (stage: JobStage, message: string, level: JobEvent['level'], progress?: { completed: number; total: number }): void => {
    ws.store.appendJobEvent({ jobId: job.id, seq: seq++, at: now(), stage, message, level, ...(progress ?? {}) });
    if (stage !== job.stage) {
      job.stage = stage;
      job.updatedAt = now();
      ws.store.putJob(job);
    }
  };
  event('queued', `${kind} job queued`, 'info');
  const reporter: JobReporter = {
    jobId: job.id,
    signal: controller.signal,
    stage: (stage, message, progress) => {
      if (controller.signal.aborted) throw new DocKunError('cancelled', 'Job was cancelled');
      event(stage, message, 'info', progress);
    },
    warn: (message) => event(job.stage, message, 'warn'),
  };
  const previous = queues.get(ws) ?? Promise.resolve();
  const done = previous.then(
    async () => {
      if (controller.signal.aborted) throw new DocKunError('cancelled', 'Job was cancelled before it started');
      return work(reporter);
    },
    async () => {
      if (controller.signal.aborted) throw new DocKunError('cancelled', 'Job was cancelled before it started');
      return work(reporter);
    },
  );
  const recorded = done.then(
    (value) => {
      if (controller.signal.aborted) {
        // Cancel arrived after the last stage boundary: report it rather than claiming success.
        const err = new DocKunError('cancelled', 'Job was cancelled; work that finished before the cancel may already be stored');
        job.error = toStructured(err);
        event('cancelled', err.message, 'error');
        throw err;
      }
      if (job.stage !== 'partial') event('completed', `${kind} job completed`, 'info');
      return value;
    },
    (err: unknown) => {
      const error = toStructured(controller.signal.aborted ? new DocKunError('cancelled', 'Job was cancelled') : err);
      job.error = error;
      event(error.code === 'cancelled' ? 'cancelled' : 'failed', error.message, 'error');
      throw err;
    },
  );
  queues.set(
    ws,
    recorded.catch(() => undefined),
  );
  return { job, done: recorded, cancel: () => controller.abort() };
}

export function jobStatus(ws: Workspace, jobId: string, afterSeq = -1): { job: Job; events: JobEvent[] } {
  const job = ws.store.getJob(jobId);
  if (!job || job.projectId !== ws.project.id) throw new DocKunError('not_found', `Unknown job ${jobId}`);
  return { job, events: ws.store.listJobEvents(jobId, afterSeq) };
}
