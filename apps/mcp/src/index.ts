import { readFileSync } from 'node:fs';
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { ClaimId, DocKunError, Format, NodeId, SnapshotId, Uuid, canonicalHash, idSchema } from '@doc-kun/contracts';
import { applyUpdate, loadConfig, planUpdate, redactSecrets, startJob, type Workspace } from '@doc-kun/core';
import { consumeApproval, snapshotFor } from './access.js';
import { context, graph, history, impact, modules, overview, publishedPrefix, status, verification } from './reads.js';

const paging = {
  cursor: z
    .string()
    .regex(/^\d{1,8}$/)
    .optional(),
  limit: z.int().min(1).max(25).optional(),
};
type Result = Record<string, unknown>;

function encode(data: Result) {
  const text = JSON.stringify(data, (_key, value: unknown) =>
    typeof value === 'string' ? redactSecrets(value) : value,
  );
  if (Buffer.byteLength(text) > 65536)
    throw new DocKunError('invalid_input', 'Response exceeds 64 KiB. Use a smaller limit.');
  return text;
}

function reply(read: () => Result): CallToolResult {
  try {
    const text = encode(read());
    return {
      content: [{ type: 'text', text }],
      structuredContent: z.record(z.string(), z.unknown()).parse(JSON.parse(text)),
    };
  } catch (error) {
    const code = error instanceof DocKunError ? error.code : 'internal';
    const message =
      error instanceof DocKunError &&
      ['approval_required', 'not_found', 'invalid_input', 'invalid_config'].includes(code)
        ? redactSecrets(error.message)
        : 'Unable to complete this operation. Review the project locally.';
    const data = { error: { code, message } };
    return { isError: true, structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data) }] };
  }
}

export async function serveMcp(ws: Workspace, signal: AbortSignal) {
  const { version } = z.object({ version: z.string() }).parse(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')));
  const server = new McpServer({ name: 'doc-kun', version });
  const configHash = canonicalHash(loadConfig(ws.root));
  const pending = new Set<Promise<unknown>>();
  const read = { readOnlyHint: true, openWorldHint: false };
  server.registerTool(
    'get_project_overview',
    {
      description:
        'Project coverage, export state and a page of modules. Defaults to the current project and latest scan.',
      annotations: read,
      inputSchema: z.strictObject({ projectId: Uuid.optional(), snapshotId: SnapshotId.optional(), ...paging }),
    },
    (opts) => reply(() => overview(ws, opts)),
  );
  server.registerTool(
    'get_module_context',
    {
      description: 'Source references, claims and related modules for one snapshot.',
      annotations: read,
      inputSchema: z.strictObject({ moduleId: NodeId, snapshotId: SnapshotId, ...paging }),
    },
    (opts) => reply(() => context(ws, opts)),
  );
  server.registerTool(
    'get_workflow_graph',
    {
      description: 'Explore a node through up to three hops and 500 edges.',
      annotations: read,
      inputSchema: z.strictObject({ nodeId: NodeId, depth: z.int().min(0).max(3).optional(), ...paging }),
    },
    (opts) => reply(() => graph(ws, opts)),
  );
  server.registerTool(
    'get_change_history',
    {
      description:
        'Compare stable-key evidence in scan order, bounded by optional snapshot IDs. Missing observations do not prove removal.',
      annotations: read,
      inputSchema: z.strictObject({
        stableKey: z.string().min(1).max(1024),
        from: SnapshotId.optional(),
        to: SnapshotId.optional(),
        ...paging,
      }),
    },
    (opts) => reply(() => history(ws, opts)),
  );
  server.registerTool(
    'verify_claim',
    {
      description: 'Retrieve a claim and recorded verification checks.',
      annotations: read,
      inputSchema: z.strictObject({ claimId: ClaimId, ...paging }),
    },
    (opts) => reply(() => verification(ws, opts.claimId, opts)),
  );
  server.registerTool(
    'get_job_status',
    {
      description: 'Read a project job and its event log.',
      annotations: read,
      inputSchema: z.strictObject({ jobId: Uuid, ...paging }),
    },
    (opts) => reply(() => status(ws, opts)),
  );
  server.registerTool(
    'plan_documentation_update',
    {
      description: 'Compute and store impact for two scanned snapshots. Review before requesting approval.',
      inputSchema: z.strictObject({ fromSnapshotId: SnapshotId, toSnapshotId: SnapshotId, ...paging }),
    },
    (opts) =>
      reply(() => {
        if (pending.size) throw new DocKunError('conflict', 'Update in progress');
        const from = snapshotFor(ws, opts.fromSnapshotId);
        const to = snapshotFor(ws, opts.toSnapshotId);
        if (from.id === to.id) throw new DocKunError('invalid_input', 'Choose two different snapshots');
        return impact(planUpdate(ws, from.id, to.id).plan, opts);
      }),
  );
  server.registerTool(
    'apply_documentation_update',
    {
      description: 'Apply one CLI-approved plan locally. No model or browser journey is invoked.',
      inputSchema: z.strictObject({ planId: idSchema('plan'), approvalId: idSchema('appr').optional() }),
    },
    ({ planId, approvalId }) =>
      reply(() => {
        if (!approvalId) throw new DocKunError('approval_required', 'An independent CLI approval is required');
        if (pending.size) throw new DocKunError('conflict', 'Update in progress');
        if (canonicalHash(loadConfig(ws.root)) !== configHash)
          throw new DocKunError('approval_required', 'Project configuration changed. Restart MCP before applying.');
        const plan = consumeApproval(ws, planId, approvalId);
        const handle = startJob(
          ws,
          'update',
          async (r) => {
            r.stage('publishing', 'Applying approved documentation update');
            const result = await applyUpdate(ws, plan.id);
            for (const a of result.export?.artifacts ?? [])
              r.stage('publishing', publishedPrefix + a.record.artifactPath);
            for (const w of result.export?.withheld ?? []) r.warn('Withheld ' + w.audience + ' ' + w.format);
            return result;
          },
          { signal },
        );
        pending.add(handle.done);
        void handle.done
          .catch(() => console.error('Documentation update failed. Check job status.'))
          .finally(() => pending.delete(handle.done));
        return { jobId: handle.job.id };
      }),
  );
  server.registerTool(
    'generate_user_guide',
    {
      description: 'Requires separate execution consent. Capture and export through the CLI.',
      inputSchema: z.strictObject({
        journeyIds: z.array(idSchema('jrn')).min(1).max(20),
        format: Format,
        approvalId: idSchema('appr').optional(),
      }),
    },
    () =>
      reply(() => {
        throw new DocKunError('approval_required', 'Use the CLI for separately approved capture and export');
      }),
  );

  const resource = (name: string, template: string, get: (id: string) => Result) => {
    server.registerResource(
      name,
      new ResourceTemplate(template, { list: undefined }),
      { mimeType: 'application/json' },
      (uri, vars) => ({
        contents: [
          { uri: uri.href, mimeType: 'application/json', text: encode(get(z.string().max(80).parse(vars.id))) },
        ],
      }),
    );
  };
  resource('overview', 'doc-kun://project/{id}/overview', (id) => overview(ws, { projectId: Uuid.parse(id) }));
  resource('modules', 'doc-kun://snapshot/{id}/modules', (id) => modules(ws, SnapshotId.parse(id), {}));
  resource('claim', 'doc-kun://claim/{id}', (id) => verification(ws, ClaimId.parse(id), {}));

  const transport = new StdioServerTransport();
  const closed = new Promise<void>((resolve) => {
    server.server.onclose = resolve;
  });
  const stop = () => {
    void server.close();
  };
  process.stdin.once('end', stop);
  signal.addEventListener('abort', stop, { once: true });
  try {
    await server.connect(transport);
    if (signal.aborted) stop();
    await closed;
    await Promise.allSettled(pending);
  } finally {
    signal.removeEventListener('abort', stop);
    process.stdin.off('end', stop);
  }
}
