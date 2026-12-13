import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DocKunError } from '@doc-kun/contracts';
import { jobStatus, startJob } from './jobs.js';
import { openWorkspace, type Workspace } from './workspace.js';

let tmp: string;
let ws: Workspace;
beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'doc-kun-jobs-'));
  ws = openWorkspace(tmp, { projectName: 'jobs' });
});
afterAll(() => {
  ws.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe('job runner', () => {
  it('runs jobs one at a time and records stage events', async () => {
    const order: string[] = [];
    const a = startJob(ws, 'scan', async (r) => {
      r.stage('scanning', 'a start');
      order.push('a1');
      await new Promise((ok) => setTimeout(ok, 30));
      order.push('a2');
      return 1;
    });
    const b = startJob(ws, 'export', async (r) => {
      r.stage('rendering', 'b');
      order.push('b');
      return 2;
    });
    expect(await Promise.all([a.done, b.done])).toEqual([1, 2]);
    expect(order).toEqual(['a1', 'a2', 'b']);
    const status = jobStatus(ws, a.job.id);
    expect(status.job.stage).toBe('completed');
    expect(status.events.map((e) => e.stage)).toEqual(['queued', 'scanning', 'completed']);
  });

  it('records structured failures without stack traces and keeps the queue alive', async () => {
    const bad = startJob(ws, 'generate', async () => {
      throw new DocKunError('approval_required', 'needs consent', { hint: 'pass --consent' });
    });
    await expect(bad.done).rejects.toThrow('needs consent');
    const s = jobStatus(ws, bad.job.id);
    expect(s.job.stage).toBe('failed');
    expect(s.job.error).toEqual({ code: 'approval_required', message: 'needs consent', hint: 'pass --consent' });
    const ok = startJob(ws, 'scan', async () => 'fine');
    expect(await ok.done).toBe('fine');
  });

  it('cancels a running job at the next stage boundary', async () => {
    const h = startJob(ws, 'capture', async (r) => {
      await new Promise((ok) => setTimeout(ok, 20));
      r.stage('capturing', 'should not happen');
      return 'x';
    });
    h.cancel();
    await expect(h.done).rejects.toThrow(/cancelled/);
    expect(jobStatus(ws, h.job.id).job.stage).toBe('cancelled');
  });
});
