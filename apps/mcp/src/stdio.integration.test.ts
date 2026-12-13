import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Approval, idSchema, Uuid } from '@doc-kun/contracts';
import { openWorkspace, executeScan, planScan, exportDocs, defaultConfig, saveConfig } from '@doc-kun/core';
import { setupInventoryFixture } from '../../../scripts/fixture-setup.ts';

it('initializes over stdio, bounds reads, and requires an independent single-use grant for apply', async () => {
  const root = mkdtempSync(join(tmpdir(), 'doc-kun-mcp-'));
  const cli = resolve(import.meta.dirname, '../../cli/dist/main.js');
  const client = new Client({ name: 'test-host', version: '1' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli, 'mcp', '--root', root],
    stderr: 'pipe',
  });
  try {
    const repo = setupInventoryFixture({ dir: join(root, 'repo') });
    saveConfig(root, defaultConfig('Inventory', { audiences: ['developer'], formats: { developer: ['md', 'html'] } }), {
      overwrite: false,
    });
    const ws = openWorkspace(root);
    const projectId = ws.project.id;
    const scan = async (ref: string) =>
      (await executeScan(ws, await planScan(ws, { kind: 'local', path: repo.repoPath, ref }))).snapshot.id;
    const fromSnapshotId = await scan('v1.0.0');
    await exportDocs(ws, fromSnapshotId);
    const toSnapshotId = await scan('v1.1.0');
    const module = ws.store.listNodes(toSnapshotId, 'module')[0]!;
    const claimId = ws.store.listClaims(toSnapshotId)[0]!.id;
    ws.close();
    await client.connect(transport);
    expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual([
      'apply_documentation_update',
      'generate_user_guide',
      'get_change_history',
      'get_job_status',
      'get_module_context',
      'get_project_overview',
      'get_workflow_graph',
      'plan_documentation_update',
      'verify_claim',
    ]);
    async function call(name: string, args: Record<string, unknown>, fail = false) {
      const result = await client.callTool({ name, arguments: args });
      expect(Boolean(result.isError), JSON.stringify(result.content)).toBe(fail);
      return result.structuredContent;
    }
    expect(await call('get_project_overview', { projectId, limit: 1 })).toMatchObject({
      snapshot: { id: toSnapshotId },
      coverage: { scannedFiles: expect.any(Number) },
      nextCursor: expect.any(String),
    });
    await call('get_project_overview', { projectId: crypto.randomUUID() }, true);
    await call('get_project_overview', { projectId, limit: 1000 }, true);
    await call('get_project_overview', { projectId, root: 'elsewhere' }, true);
    await call('get_module_context', { moduleId: module.id, snapshotId: fromSnapshotId }, true);
    await call('get_module_context', { moduleId: module.id, snapshotId: toSnapshotId });
    await call('get_workflow_graph', { nodeId: module.id, depth: 4 }, true);
    await call('get_workflow_graph', { nodeId: module.id, depth: 2 });
    await call('get_change_history', { stableKey: module.stableKey, limit: 1 });
    await call('verify_claim', { claimId });
    const resource = await client.readResource({ uri: 'doc-kun://snapshot/' + toSnapshotId + '/modules' });
    expect(z.object({ text: z.string() }).parse(resource.contents[0]).text).toContain(module.id);
    const { planId } = z
      .object({ planId: idSchema('plan') })
      .parse(await call('plan_documentation_update', { fromSnapshotId, toSnapshotId }));
    await call('apply_documentation_update', { planId }, true);
    expect(await call('apply_documentation_update', { planId, approvalId: 'appr_invalid' }, true)).toMatchObject({
      error: { code: 'approval_required' },
    });
    const approve = () =>
      z.object({ approval: Approval }).parse(
        JSON.parse(
          execFileSync(process.execPath, [cli, 'approve', '--action', 'update', '--plan', planId, '--json'], {
            cwd: root,
            shell: false,
            encoding: 'utf8',
          }),
        ),
      ).approval;
    const grant = approve();
    const audit = openWorkspace(root);
    audit.store.putApproval({ ...grant, id: 'appr_expired', expiresAt: '2001-01-01T00:00:00.000Z' });
    audit.store.putApproval({ ...grant, id: 'appr_wrongaction', action: 'execution' });
    audit.close();
    for (const approvalId of ['appr_expired', 'appr_wrongaction'])
      await call('apply_documentation_update', { planId, approvalId }, true);
    const other = z
      .object({ planId: idSchema('plan') })
      .parse(await call('plan_documentation_update', { fromSnapshotId: toSnapshotId, toSnapshotId: fromSnapshotId }));
    await call('apply_documentation_update', { planId: other.planId, approvalId: grant.id }, true);
    const { jobId } = z
      .object({ jobId: Uuid })
      .parse(await call('apply_documentation_update', { planId, approvalId: grant.id }));
    await expect
      .poll(
        async () =>
          z.object({ job: z.object({ stage: z.string() }) }).parse(await call('get_job_status', { jobId })).job.stage,
        { timeout: 15000 },
      )
      .toBe('completed');
    expect(await call('get_job_status', { jobId })).toMatchObject({
      artifacts: expect.arrayContaining(['v1.1.0/developer/site/index.html']),
    });
    expect(existsSync(join(root, 'docs/generated/v1.1.0/developer/site/index.html'))).toBe(true);
    await call('apply_documentation_update', { planId, approvalId: grant.id }, true);
  } finally {
    await client.close();
    rmSync(root, { recursive: true, force: true });
  }
});
