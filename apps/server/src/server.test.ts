import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  FixtureProvider,
  executeScan,
  openWorkspace,
  planScan,
  type ScanOutcome,
  type Workspace,
} from '@doc-kun/core';
import { sha256 } from '@doc-kun/contracts';
import { setupInventoryFixture, type FixtureRepo } from '../../../scripts/fixture-setup.ts';
import { SESSION_HEADER } from './security.js';
import { createServer, type ServerInstance } from './server.js';

let tmp: string;
let fixture: FixtureRepo;
let ws: Workspace;
let v10: ScanOutcome;
let v11: ScanOutcome;
let server: ServerInstance;

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'doc-kun-server-test-'));
  fixture = setupInventoryFixture({ dir: join(tmp, 'repo') });
  ws = openWorkspace(fixture.repoPath, { projectName: 'Inventory App' });
  v10 = await executeScan(ws, await planScan(ws, { kind: 'local', path: fixture.repoPath, ref: 'v1.0.0' }));
  v11 = await executeScan(ws, await planScan(ws, { kind: 'local', path: fixture.repoPath, ref: 'v1.1.0' }));
  server = createServer({
    workspace: ws,
    studioDistDir: null,
    providerFactory: () =>
      new FixtureProvider(
        () => ({
          features: [],
          claims: [],
          edges: [],
          unknowns: [],
        }),
        'I_UNDERSTAND_THIS_IS_A_FIXTURE',
      ),
  });
}, 120_000);

afterAll(async () => {
  await server?.close();
  ws?.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe('doc-kun local server API', () => {
  it('declares the served revision in Studio pages only when given a full commit SHA', async () => {
    const dir = join(tmp, 'studio-dist');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'index.html'), '<!doctype html><html><head><title>Studio</title></head><body></body></html>');
    const sha = 'a'.repeat(40);
    const declared = createServer({ workspace: ws, studioDistDir: dir, revision: sha });
    const plain = createServer({ workspace: ws, studioDistDir: dir });
    try {
      for (const url of ['/', '/docs']) {
        const page = await declared.app.inject({ method: 'GET', url });
        expect(page.body).toContain(`<meta name="doc-kun-revision" content="${sha}" />`);
      }
      expect((await plain.app.inject({ method: 'GET', url: '/' })).body).not.toContain('doc-kun-revision');
      expect(() => createServer({ workspace: ws, studioDistDir: dir, revision: 'main' })).toThrow(/40-character/);
    } finally {
      await declared.close();
      await plain.close();
    }
  });

  it('downloads a recorded PDF export and refuses folders, changed files and unknown ids', async () => {
    const dir = join(ws.root, ws.config.outputDir, 'vtest', 'user');
    mkdirSync(dir, { recursive: true });
    const pdf = Buffer.from('%PDF-1.7 test manual');
    writeFileSync(join(dir, 'User-Manual-en-US.pdf'), pdf);
    const base = { snapshotId: v11.snapshot.id, audience: 'user' as const, sectionIds: [], createdAt: new Date().toISOString(), state: 'published' as const };
    ws.store.putExport({ ...base, id: 'exp_downloadpdf01', format: 'pdf', artifactPath: 'vtest/user/User-Manual-en-US.pdf', artifactHash: sha256(pdf) });
    ws.store.putExport({ ...base, id: 'exp_downloadmd001', format: 'md', artifactPath: 'vtest/user/markdown/index.md', artifactHash: sha256('x') });

    const ok = await server.app.inject({ method: 'GET', url: '/api/exports/exp_downloadpdf01/download' });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['content-type']).toContain('application/pdf');
    expect(ok.headers['content-disposition']).toBe('attachment; filename="User-Manual-en-US.pdf"');
    expect(ok.rawPayload.equals(pdf)).toBe(true);

    const folder = await server.app.inject({ method: 'GET', url: '/api/exports/exp_downloadmd001/download' });
    expect(folder.json()).toMatchObject({ code: 'unsupported' });
    expect((await server.app.inject({ method: 'GET', url: '/api/exports/exp_unknown0000/download' })).statusCode).toBe(404);
    expect((await server.app.inject({ method: 'GET', url: '/api/exports/..%2F..%2Fx/download' })).statusCode).toBe(400);

    writeFileSync(join(dir, 'User-Manual-en-US.pdf'), Buffer.from('%PDF-1.7 edited'));
    const changed = await server.app.inject({ method: 'GET', url: '/api/exports/exp_downloadpdf01/download' });
    expect(changed.json()).toMatchObject({ code: 'conflict' });
  });

  it('returns real project overview, snapshots, coverage, and claim counts', async () => {
    const res = await server.app.inject({ method: 'GET', url: '/api/overview' });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      project: { name: string };
      latestSnapshotId: string;
      snapshots: Array<{
        snapshot: { id: string; ref: string | null; commitSha: string | null };
        coverage: { scannedFiles: number; excluded: unknown[]; limitations: string[] };
        counts: { claims: { observed: number }; nodes: number; edges: number };
      }>;
    };
    expect(body.project.name).toBe('Inventory App');
    expect(body.snapshots).toHaveLength(2);
    const s11 = body.snapshots.find((s) => s.snapshot.id === v11.snapshot.id);
    const s10 = body.snapshots.find((s) => s.snapshot.id === v10.snapshot.id);
    expect(s11?.snapshot.ref).toBe('v1.1.0');
    expect(s11?.snapshot.commitSha).toBe(fixture.tags['v1.1.0']);
    expect(s10?.snapshot.ref).toBe('v1.0.0');
    expect(s11?.coverage.scannedFiles).toBeGreaterThan(5);
    expect(s11?.counts.claims.observed).toBeGreaterThan(15);
    expect(s11?.counts.nodes).toBeGreaterThan(10);
  });

  it('returns audience sections with claim status and claim verification detail', async () => {
    const secRes = await server.app.inject({
      method: 'GET',
      url: `/api/snapshots/${v11.snapshot.id}/sections?audience=developer`,
    });
    expect(secRes.statusCode).toBe(200);
    const secBody = secRes.json() as {
      sections: Array<{ stableKey: string; claimIds: string[] }>;
      claimsById: Record<string, { id: string; status: string }>;
    };
    expect(secBody.sections.map((s) => s.stableKey)).toEqual(
      expect.arrayContaining(['dev:architecture', 'dev:ui', 'dev:tests', 'dev:module:src/inventory.ts']),
    );
    expect(secBody.sections[0]?.stableKey).toBe('dev:00-overview');
    const firstClaimId = secBody.sections.flatMap((s) => s.claimIds)[0];
    expect(firstClaimId).toBeDefined();
    expect(secBody.claimsById[firstClaimId!]?.status).toBe('observed');

    const claimRes = await server.app.inject({
      method: 'GET',
      url: `/api/claims/${firstClaimId}`,
    });
    expect(claimRes.statusCode).toBe(200);
    const claimBody = claimRes.json() as {
      claim: { id: string; status: string };
      verifications: Array<{ result: string; method: string }>;
      evidence: Array<{ id: string; snapshotId: string }>;
    };
    expect(claimBody.claim.id).toBe(firstClaimId);
    expect(claimBody.verifications.some((v) => v.result === 'pass')).toBe(true);
    expect(claimBody.evidence.length).toBeGreaterThan(0);
  });

  it('reads a legacy snapshot without rewriting stored sections and keeps client preview separate', async () => {
    const root = '/api/snapshots/' + v10.snapshot.id;
    ws.store.deleteClaimsByRun(v10.snapshot.id,'deterministic:package/1');
    const prior = ws.store.listSections(v10.snapshot.id);
    const docs = await server.app.inject({url: root + '/sections?audience=developer'});
    expect(docs.json()).toMatchObject({sections: expect.arrayContaining([
      expect.objectContaining({stableKey:'dev:00-overview'})
    ])});
    const setup = docs.json<{sections:{stableKey:string;claimIds:string[]}[]}>().sections.find(s=>s.stableKey==='dev:01-setup');
    expect(setup?.claimIds.length).toBeGreaterThan(0);
    const id = setup!.claimIds[0]!;
    expect(ws.store.getClaim(id)).toBeNull();
    const detail=await server.app.inject({url:'/api/claims/'+id+'?snapshotId='+v10.snapshot.id});
    expect(detail.json()).toMatchObject({claim:{status:'observed',scopeSnapshotId:v10.snapshot.id}});
    const other=await server.app.inject({url:'/api/claims/'+id+'?snapshotId='+v11.snapshot.id});
    expect(other.statusCode).toBe(404);
    expect(ws.store.listSections(v10.snapshot.id)).toEqual(prior);
    const client = await server.app.inject({url: root + '/manual'});
    expect(client.statusCode).toBe(200);
    expect(client.json()).toMatchObject({chapters:[]});
    expect(client.body).not.toMatch(/claimsById|sourceFile|src\//);
  });

  it('enforces bounded graph neighborhood (depth<=3 and node limit)', async () => {
    const badDepth = await server.app.inject({
      method: 'GET',
      url: `/api/snapshots/${v11.snapshot.id}/graph?depth=4&limit=50`,
    });
    expect(badDepth.statusCode).toBe(400);
    expect(badDepth.json()).toMatchObject({ code: 'invalid_input' });

    const badLimit = await server.app.inject({
      method: 'GET',
      url: `/api/snapshots/${v11.snapshot.id}/graph?depth=2&limit=500`,
    });
    expect(badLimit.statusCode).toBe(400);
    expect(badLimit.json()).toMatchObject({ code: 'invalid_input' });

    const bounded = await server.app.inject({
      method: 'GET',
      url: `/api/snapshots/${v11.snapshot.id}/graph?depth=2&limit=8`,
    });
    expect(bounded.statusCode).toBe(200);
    const gBody = bounded.json() as {
      truncated: boolean;
      nodes: Array<{ id: string }>;
      edges: Array<{ from: string; to: string }>;
    };
    expect(gBody.nodes.length).toBeLessThanOrEqual(8);
    expect(gBody.truncated).toBe(true);
    const nodeIds = new Set(gBody.nodes.map((n) => n.id));
    for (const e of gBody.edges) {
      expect(nodeIds.has(e.from)).toBe(true);
      expect(nodeIds.has(e.to)).toBe(true);
    }

    const page = await server.app.inject({
      method: 'GET',
      url: `/api/snapshots/${v11.snapshot.id}/graph?offset=1&limit=1`,
    });
    expect(page.json()).toMatchObject({ nodes: [{ id: gBody.nodes[1]!.id }] });
    for (const query of ['offset=-1', 'offset=0.5', 'q=' + 'x'.repeat(201)]) {
      const invalid = await server.app.inject({
        method: 'GET', url: `/api/snapshots/${v11.snapshot.id}/graph?${query}`,
      });
      expect(invalid.statusCode).toBe(400);
    }

    const neighbors = async (offset: number, limit: number) => {
      const response = await server.app.inject({
        method: 'GET',
        url: '/api/snapshots/' + v11.snapshot.id + '/graph?focus=auto&depth=3&limit=' + limit + '&offset=' + offset,
      });
      return response.json<{ matchingNodes: number; nodes: { id: string }[] }>();
    };
    const full = await neighbors(0, 200);
    expect(full.nodes.length).toBeGreaterThan(2);
    const second = await neighbors(1, 2);
    expect(second.matchingNodes).toBe(full.nodes.length);
    expect(second.nodes.map(n => n.id)).toEqual([full.nodes[0]!.id, full.nodes[2]!.id]);
    const connected = await server.app.inject({
      method: 'GET',
      url: '/api/snapshots/' + v11.snapshot.id + '/graph?focus=auto&depth=3&limit=200&offset=' +
        (full.nodes.length - 2) + '&pageSize=1',
    });
    const last = connected.json<{ nodes: { id: string }[]; edges: { from: string; to: string }[] }>();
    expect(last.nodes[1]?.id).toBe(full.nodes.at(-1)?.id);
    expect(last.nodes.length).toBeLessThanOrEqual(4);
    expect(last.edges.length).toBeGreaterThanOrEqual(last.nodes.length - 1);

    const centerId = gBody.nodes[0]!.id;
    const neighborhood = await server.app.inject({
      method: 'GET',
      url: `/api/snapshots/${v11.snapshot.id}/graph?centerNodeId=${centerId}&depth=1&limit=20`,
    });
    expect(neighborhood.statusCode).toBe(200);
    expect((neighborhood.json() as { nodes: Array<{ id: string }> }).nodes.some((n) => n.id === centerId)).toBe(true);
  });

  it('requires per-process session token on mutating routes', async () => {
    const missing = await server.app.inject({
      method: 'POST',
      url: '/api/scan/plan',
      payload: {},
    });
    expect(missing.statusCode).toBe(401);
    expect(missing.json()).toMatchObject({ code: 'approval_required' });

    const wrong = await server.app.inject({
      method: 'POST',
      url: '/api/updates/plan',
      headers: { [SESSION_HEADER]: 'not-the-real-token' },
      payload: { fromSnapshotId: v10.snapshot.id, toSnapshotId: v11.snapshot.id },
    });
    expect(wrong.statusCode).toBe(401);
  });

  it('rejects non-loopback Host headers, non-loopback Origins, and non-127.0.0.1 bind hosts', async () => {
    const badHost = await server.app.inject({
      method: 'GET',
      url: '/api/overview',
      headers: { host: 'attacker.example:4174' },
    });
    expect(badHost.statusCode).toBe(403);
    expect(badHost.json()).toMatchObject({ code: 'approval_required' });

    const badOrigin = await server.app.inject({
      method: 'GET',
      url: '/api/overview',
      headers: { origin: 'https://attacker.example' },
    });
    expect(badOrigin.statusCode).toBe(403);

    await expect(server.listen({ host: '0.0.0.0', port: 0 })).rejects.toThrow(/127\.0\.0\.1/);
  });

  it('returns 409 approval_required when analyze is called without consentRemote: true', async () => {
    const noConsent = await server.app.inject({
      method: 'POST',
      url: '/api/analyze',
      headers: { [SESSION_HEADER]: server.sessionToken },
      payload: { snapshotId: v11.snapshot.id, consentRemote: false },
    });
    expect(noConsent.statusCode).toBe(409);
    expect(noConsent.json()).toMatchObject({ code: 'approval_required' });

    const withConsent = await server.app.inject({
      method: 'POST',
      url: '/api/analyze',
      headers: { [SESSION_HEADER]: server.sessionToken },
      payload: { snapshotId: v11.snapshot.id, consentRemote: true },
    });
    expect(withConsent.statusCode).toBe(202);
    const { job } = withConsent.json() as { job: { id: string } };
    expect(job.id).toBeDefined();

    // Poll job completion
    let stage = 'queued';
    for (let i = 0; i < 40; i++) {
      const st = await server.app.inject({ method: 'GET', url: `/api/jobs/${job.id}` });
      stage = (st.json() as { job: { stage: string } }).job.stage;
      if (stage === 'completed' || stage === 'failed') break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(stage).toBe('completed');
  });

  it('computes an update plan with affected items and gates apply on approve: true', async () => {
    const planRes = await server.app.inject({
      method: 'POST',
      url: '/api/updates/plan',
      headers: { [SESSION_HEADER]: server.sessionToken },
      payload: { fromSnapshotId: v10.snapshot.id, toSnapshotId: v11.snapshot.id },
    });
    expect(planRes.statusCode).toBe(200);
    const body = planRes.json() as {
      plan: {
        id: string;
        changedPaths: Array<{ path: string; change: string; oldPath?: string }>;
        affected: Array<{ targetKind: string; stableKey: string; reasons: Array<{ kind: string; detail: string }> }>;
      };
      renamedPaths: Array<{ from: string; to: string }>;
    };
    expect(body.renamedPaths).toEqual([{ from: 'src/utils.ts', to: 'src/lib/format.ts' }]);
    expect(body.plan.affected.length).toBeGreaterThan(0);
    expect(body.plan.affected.some((a) => a.stableKey.includes('src/inventory.ts'))).toBe(true);

    const unapprovedApply = await server.app.inject({
      method: 'POST',
      url: `/api/updates/${body.plan.id}/apply`,
      headers: { [SESSION_HEADER]: server.sessionToken },
      payload: { approve: false },
    });
    expect(unapprovedApply.statusCode).toBe(409);
    expect(unapprovedApply.json()).toMatchObject({ code: 'approval_required' });
  });

  it('focuses a connected neighborhood and generates local guides, explaining missing client evidence', async () => {
    const snapshotId = v11.snapshot.id;
    const graph = await server.app.inject({ method: 'GET', url: '/api/snapshots/' + snapshotId + '/graph?focus=auto' });
    expect(graph.json()).toMatchObject({ centerNodeId: expect.stringMatching(/^node_/), edges: expect.arrayContaining([expect.anything()]) });
    const headers = { [SESSION_HEADER]: server.sessionToken };
    const url = '/api/generate';
    const payload = { snapshotId, audiences: ['developer','agent','user'], formats: { developer: ['md'], agent: ['md'], user: ['md'] } };
    const denied = await server.app.inject({ method: 'POST', url, headers,
      payload: { ...payload, capture: { baseUrl: 'http://127.0.0.1:5200', journey: {} } } });
    expect(denied.statusCode).toBe(409);
    const response = await server.app.inject({ method: 'POST', url, headers, payload });
    expect(response.statusCode).toBe(202);
    const { job } = response.json<{ job: { id: string } }>();
    await expect.poll(async () => {
      const state = await server.app.inject({ method: 'GET', url: '/api/jobs/' + job.id });
      return state.json<{ job: { stage: string } }>().job.stage;
    }, { timeout: 10000 }).toBe('partial');
    const result = await server.app.inject({ method: 'GET', url: '/api/jobs/' + job.id });
    expect(result.body).toContain('developer/markdown/index.md');
    expect(result.body).toContain('agent/markdown/index.md');
    expect(result.body).toContain('no verified sections');
  });

  it('rejects scan sources outside workspace root, unapproved GitHub fetch, and non-loopback capture URLs', async () => {
    const outsideLocal = await server.app.inject({
      method: 'POST',
      url: '/api/scan/plan',
      headers: { [SESSION_HEADER]: server.sessionToken },
      payload: { source: { kind: 'local', path: '../../outside-dir' } },
    });
    expect(outsideLocal.statusCode).toBe(400);

    const githubNoConsent = await server.app.inject({
      method: 'POST',
      url: '/api/scan/plan',
      headers: { [SESSION_HEADER]: server.sessionToken },
      payload: { source: { kind: 'github', url: 'https://github.com/example/repo', allowFetch: false } },
    });
    expect(githubNoConsent.statusCode).toBe(409);
    expect(githubNoConsent.json()).toMatchObject({ code: 'approval_required' });

    const captureBadUrl = await server.app.inject({
      method: 'POST',
      url: '/api/capture',
      headers: { [SESSION_HEADER]: server.sessionToken },
      payload: {
        snapshotId: v11.snapshot.id,
        baseUrl: 'https://example.com',
        approveExecution: true,
        journey: {},
      },
    });
    expect(captureBadUrl.statusCode).toBe(400);
    expect(captureBadUrl.json()).toMatchObject({ code: 'invalid_input' });
  });
});
