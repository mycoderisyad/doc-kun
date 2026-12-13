import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance } from 'fastify';
import type { z } from 'zod';
import {
  DocKunError,
  sha256,
  UpdatePlan,
  canonicalHash,
  type Audience,
  type Claim,
  type ClaimStatus,
  type Evidence,
  type Format,
  type GraphEdge,
  type GraphNode,
  type Job,
} from '@doc-kun/contracts';
import {
  SubqProvider,
  analyzeWithModel,
  applyUpdate,
  buildSections,
  composeSections,
  orderDeveloperSections,
  savantUsage,
  packageFacts,
  timeline,
  previewManual,
  bindJourney,
  inventoryFor,
  captureJourney,
  executeScan,
  exportDocs,
  suggestTours,
  jobStatus,
  openWorkspace,
  planScan,
  planUpdate,
  startJob,
  type JobHandle,
  type PlanResult,
  type Provider,
  type SourceSpec,
  type Workspace,
} from '@doc-kun/core';
import { toStructuredError } from './errors.js';
import {
  AnalyzeBody,
  ApplyUpdateBody,
  AssetParams,
  AssetQuery,
  CaptureBody,
  ClaimParams,
  ClaimsQuery,
  ExportBody,
  ExportParams,
  ExportsQuery,
  GraphQuery,
  GenerateBody,
  JobEventsQuery,
  JobParams,
  PlanParams,
  PlanUpdateBody,
  ScanExecuteBody,
  ScanPlanBody,
  SectionsQuery,
  SnapshotParams,
} from './schemas.js';
import {
  ALLOWED_BIND_HOST,
  SESSION_HEADER,
  assertLoopbackBindHost,
  assertLoopbackUrl,
  generateSessionToken,
  isAllowedFetchSite,
  isLoopbackHostHeader,
  isLoopbackOrigin,
  resolveSafeAssetFile,
  resolveSafeLocalSource,
  verifySessionToken,
} from './security.js';

/** Single-file export formats Studio can download; HTML and Markdown are folders. */
const DOWNLOAD_TYPES: Partial<Record<Format, string>> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

export interface ServerOptions {
  /** Workspace root to open (used if `workspace` is not already provided). */
  workspaceRoot?: string;
  /** Pre-opened workspace (caller retains lifecycle if `ownsWorkspace` is false). */
  workspace?: Workspace;
  /** Override session token (defaults to a fresh per-process 32-byte random hex token). */
  sessionToken?: string;
  /** Injectable provider factory (defaults to SubqProvider; never uses FixtureProvider unless injected). */
  providerFactory?: (ws: Workspace) => Provider;
  /** Directory containing built @doc-kun/studio assets (index.html + assets/*). Pass null to disable static UI. */
  studioDistDir?: string | null;
  /** Enable Fastify request logging (default false). */
  logger?: boolean;
  /**
   * Commit the served Studio was built from, declared by the operator. When set, Studio's index.html
   * carries it as <meta name="doc-kun-revision"> so a capture run can confirm it photographs that commit.
   */
  revision?: string;
}

export interface ServerInstance {
  app: FastifyInstance;
  workspace: Workspace;
  sessionToken: string;
  listen(opts?: { host?: string; port?: number }): Promise<{ url: string; host: string; port: number }>;
  close(): Promise<void>;
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const TERMINAL_STAGES = new Set(['completed', 'failed', 'cancelled', 'partial']);
const NODE_KIND_PRIORITY: Record<GraphNode['kind'], number> = {
  feature: 0,
  route: 1,
  journey: 2,
  module: 3,
  ui_element: 4,
  symbol: 5,
  asset: 6,
  test: 7,
  doc_section: 8,
  claim: 9,
  commit: 10,
  pr: 11,
  issue: 12,
};

const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const STUDIO_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";

function parseInput<S extends z.ZodType>(schema: S, value: unknown): z.infer<S> {
  const res = schema.safeParse(value);
  if (!res.success) {
    const issues = res.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
    throw new DocKunError('invalid_input', `Validation failed: ${issues.map((i) => `${i.path || 'input'}: ${i.message}`).join('; ').slice(0, 400)}`, {
      details: { issues },
    });
  }
  return res.data;
}

function defaultStudioDistDir(): string | null {
  const here = fileURLToPath(new URL('.', import.meta.url));
  const candidate = resolve(here, '..', '..', 'studio', 'dist');
  return existsSync(join(candidate, 'index.html')) ? candidate : null;
}

export function createServer(opts: ServerOptions): ServerInstance {
  const ownsWorkspace = !opts.workspace;
  const ws =
    opts.workspace ??
    (() => {
      if (!opts.workspaceRoot) {
        throw new DocKunError('invalid_input', 'Either workspace or workspaceRoot must be provided');
      }
      return openWorkspace(opts.workspaceRoot);
    })();

  const sessionToken = opts.sessionToken ?? generateSessionToken();
  const providerFactory =
    opts.providerFactory ??
    ((workspace: Workspace): Provider => {
      if (workspace.config.ai.provider !== 'subq') {
        throw new DocKunError('provider_unavailable', `Provider "${workspace.config.ai.provider}" requires explicit injection in test mode`, {
          hint: 'Configure ai.provider: subq, then run `doc-kun auth login` or set SUBQ_API_KEY.',
        });
      }
      return new SubqProvider({ model: workspace.config.ai.model });
    });

  const studioDistDir = opts.studioDistDir === undefined ? defaultStudioDistDir() : opts.studioDistDir;
  const resolvedStudioDir = studioDistDir && existsSync(studioDistDir) ? realpathSync(resolve(studioDistDir)) : null;
  if (opts.revision !== undefined && !/^[0-9a-f]{40}$/.test(opts.revision)) {
    throw new DocKunError('invalid_input', 'The served revision must be a full 40-character commit SHA.');
  }
  const studioIndex = (file: string): string | Buffer => {
    const html = readFileSync(file);
    if (!opts.revision) return html;
    return html.toString('utf8').replace('<head>', `<head>
    <meta name="doc-kun-revision" content="${opts.revision}" />`);
  };

  const plannedScans = new Map<string, PlanResult>();
  const scanSnapshots = new Map<string, string>();
  const activeJobs = new Map<string, JobHandle<unknown>>();

  const app = Fastify({
    logger: opts.logger ?? false,
    bodyLimit: 2_097_152,
  });

  app.setErrorHandler((error, _request, reply) => {
    const { status, body } = toStructuredError(error);
    void reply.code(status).type('application/json; charset=utf-8').send(body);
  });

  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith('/api/')) {
      void reply.code(404).send(new DocKunError('not_found', `Unknown route: ${request.method} ${request.url}`).toJSON());
      return;
    }
    if (resolvedStudioDir && request.method === 'GET') {
      const indexFile = join(resolvedStudioDir, 'index.html');
      if (existsSync(indexFile)) {
        void reply
          .code(200)
          .header('Content-Security-Policy', STUDIO_CSP)
          .type('text/html; charset=utf-8')
          .send(studioIndex(indexFile));
        return;
      }
    }
    void reply.code(404).send(new DocKunError('not_found', 'Resource not found').toJSON());
  });

  // Security headers on every response
  app.addHook('onSend', async (_request, reply, payload) => {
    void reply.header('X-Content-Type-Options', 'nosniff');
    void reply.header('X-Frame-Options', 'DENY');
    void reply.header('Referrer-Policy', 'no-referrer');
    return payload;
  });

  // Host, Origin, Sec-Fetch-Site, and session token enforcement
  app.addHook('onRequest', async (request, reply) => {
    if (!isLoopbackHostHeader(request.headers.host)) {
      const err = new DocKunError('approval_required', 'Rejected non-loopback Host header (DNS rebinding protection)');
      return reply.code(403).send(err.toJSON());
    }
    const fetchSite = typeof request.headers['sec-fetch-site'] === 'string' ? request.headers['sec-fetch-site'] : undefined;
    if (!isAllowedFetchSite(fetchSite)) {
      const err = new DocKunError('approval_required', 'Rejected cross-site request');
      return reply.code(403).send(err.toJSON());
    }
    const origin = typeof request.headers.origin === 'string' ? request.headers.origin : undefined;
    if (!isLoopbackOrigin(origin)) {
      const err = new DocKunError('approval_required', 'Rejected non-loopback Origin header');
      return reply.code(403).send(err.toJSON());
    }
    if (MUTATING_METHODS.has(request.method)) {
      const provided = request.headers[SESSION_HEADER];
      if (!verifySessionToken(provided, sessionToken)) {
        const err = new DocKunError('approval_required', 'Missing or invalid local session token', {
          hint: `Provide the session token in the ${SESSION_HEADER} header.`,
        });
        return reply.code(401).send(err.toJSON());
      }
    }
    return undefined;
  });

  function requireSnapshot(snapshotId: string) {
    const snap = ws.store.getSnapshot(snapshotId);
    if (!snap || snap.projectId !== ws.project.id) {
      throw new DocKunError('not_found', `Unknown snapshot ${snapshotId}`);
    }
    return snap;
  }

  function validateSourceSpec(rawSource: z.infer<typeof ScanPlanBody>['source']): { source: SourceSpec; allowFetch: boolean } {
    if (!rawSource) {
      if (ws.config.source.kind === 'github') {
        return {
          source: { kind: 'github', url: ws.config.source.url, ref: ws.config.source.ref ?? null },
          allowFetch: false,
        };
      }
      return {
        source: { kind: 'local', path: resolveSafeLocalSource(ws.root, ws.config.source.path) },
        allowFetch: false,
      };
    }
    if (rawSource.kind === 'local') {
      const safePath = resolveSafeLocalSource(ws.root, rawSource.path);
      return {
        source: {
          kind: 'local',
          path: safePath,
          ...(rawSource.ref !== undefined ? { ref: rawSource.ref } : {}),
          ...(rawSource.dirty !== undefined ? { dirty: rawSource.dirty } : {}),
        },
        allowFetch: false,
      };
    }
    return {
      source: {
        kind: 'github',
        url: rawSource.url,
        includePrs: rawSource.includePrs ?? ws.config.history.includePrs,
        includeIssues: rawSource.includeIssues ?? ws.config.history.includeIssues,
        ...(rawSource.ref !== undefined ? { ref: rawSource.ref } : {}),
      },
      allowFetch: rawSource.allowFetch,
    };
  }

  function trackJob<T>(kind: Job['kind'], work: Parameters<typeof startJob<T>>[2]): JobHandle<T> {
    // startJob relies on the core workspace queue; track handles for cancellation and attach a catch to avoid unhandled rejection warnings.
    const handle = startJob(ws, kind, work);
    activeJobs.set(handle.job.id, handle);
    void handle.done.catch(() => undefined).finally(() => {
      activeJobs.delete(handle.job.id);
    });
    return handle;
  }

  // -------------------- Session & Overview --------------------

  app.get('/api/health', async () => ({
    ok: true,
    projectId: ws.project.id,
    projectName: ws.project.name,
  }));

  app.get('/api/session', async () => ({
    token: sessionToken,
    header: SESSION_HEADER,
    projectId: ws.project.id,
    projectName: ws.project.name,
  }));

  app.get('/api/overview', async () => {
    const snapshots = ws.store.listSnapshots(ws.project.id).map((snapshot) => {
      const coverage = ws.store.getCoverage(snapshot.coverageId);
      const claims = ws.store.listClaims(snapshot.id);
      const claimCounts: Record<ClaimStatus, number> = { observed: 0, inferred: 0, unverified: 0, rejected: 0 };
      for (const c of claims) claimCounts[c.status]++;
      return {
        snapshot,
        coverage,
        counts: {
          claims: claimCounts,
          totalClaims: claims.length,
          nodes: ws.store.listNodes(snapshot.id).length,
          edges: ws.store.listEdges(snapshot.id).length,
          sections: ws.store.listSections(snapshot.id).length,
          journeys: ws.store.listJourneys(snapshot.id).length,
          runs: ws.store.listJourneyRuns(snapshot.id).length,
          assets: ws.store.listAssets(snapshot.id).length,
          exports: ws.store.listExports(snapshot.id).length,
          providerRuns: ws.store.listProviderRuns(snapshot.id).length,
        },
        savant: savantUsage(ws.store, snapshot.id),
      };
    });
    const ordered = [...snapshots].reverse();
    return {
      project: {
        id: ws.project.id,
        name: ws.project.name,
        createdAt: ws.project.createdAt,
      },
      config: {
        audiences: ws.config.audiences,
        formats: ws.config.formats,
        outputDir: ws.config.outputDir,
        locale: ws.config.locale,
        sourceKind: ws.config.source.kind,
        history: ws.config.history,
        ai: {
          provider: ws.config.ai.provider,
          model: ws.config.ai.model,
          maxInputTokens: ws.config.ai.maxInputTokens,
          maxOutputTokens: ws.config.ai.maxOutputTokens,
          reasoningEffort: ws.config.ai.reasoningEffort ?? null,
        },
        visual: ws.config.visual,
      },
      snapshots: ordered,
      latestSnapshotId: ordered[0]?.snapshot.id ?? null,
    };
  });

  // -------------------- Sections, Claims, Evidence --------------------

  app.get('/api/snapshots/:snapshotId/manual', async (request) => {
    const { snapshotId } = parseInput(SnapshotParams, request.params);
    requireSnapshot(snapshotId);
    return previewManual(ws, snapshotId);
  });

  app.get('/api/snapshots/:snapshotId/history', async request=>{
    const {snapshotId}=parseInput(SnapshotParams,request.params);
    requireSnapshot(snapshotId);
    return timeline(ws.store,snapshotId);
  });

  app.get('/api/snapshots/:snapshotId/sections', async (request) => {
    const { snapshotId } = parseInput(SnapshotParams, request.params);
    const { audience } = parseInput(SectionsQuery, request.query);
    requireSnapshot(snapshotId);
    const stored = ws.store.listSections(snapshotId);
    // Older workspaces start with imports and have empty feature chapters.
    // Recompose only the preview, preserving previously recorded publication gates.
    const extra = audience === 'user' || stored.some(s => s.stableKey === 'dev:01-setup')
      ? [] : packageFacts(ws.store,snapshotId).map(x=>x.claim).filter(c=>!ws.store.getClaim(c.id));
    const legacy = extra.length > 0 || !stored.some(s => s.stableKey === 'dev:00-overview');
    const states = new Map(stored.map(s => [s.stableKey, s.publicationState]));
    const sections = orderDeveloperSections(ws.store, legacy ? composeSections(ws, snapshotId, extra) : stored)
      .filter(s => !audience || s.audience === audience)
      .map(s => ({...s, publicationState: states.get(s.stableKey) ?? s.publicationState}));
    const claimMap = new Map<string, Claim>();
    const evidenceIds = new Set<string>();
    for (const s of sections) {
      for (const cid of s.claimIds) {
        if (!claimMap.has(cid)) {
          const c = ws.store.getClaim(cid) ?? extra.find(c=>c.id===cid);
          if (c) {
            claimMap.set(cid, c);
            for (const eid of c.evidenceIds) evidenceIds.add(eid);
          }
        }
      }
      for (const b of s.blocks) {
        if (b.kind === 'code') evidenceIds.add(b.evidenceId);
      }
    }
    const evidenceById: Record<string, Evidence> = {};
    for (const eid of evidenceIds) {
      const ev = ws.store.getEvidence(eid);
      if (ev) evidenceById[eid] = ev;
    }
    return {
      snapshotId,
      audience: audience ?? null,
      sections,
      nodeIds: audience === 'developer'
        ? Object.fromEntries(ws.store.listNodes(snapshotId).map(n => [n.stableKey, n.id])) : {},
      claimsById: Object.fromEntries(claimMap.entries()),
      evidenceById,
    };
  });

  app.get('/api/snapshots/:snapshotId/claims', async (request) => {
    const { snapshotId } = parseInput(SnapshotParams, request.params);
    const query = parseInput(ClaimsQuery, request.query);
    requireSnapshot(snapshotId);
    let claims = ws.store.listClaims(snapshotId, query.status);
    if (query.subjectId) {
      claims = claims.filter((c) => c.subjectId === query.subjectId);
    }
    return { snapshotId, claims };
  });

  app.get('/api/claims/:claimId', async (request) => {
    const { claimId } = parseInput(ClaimParams, request.params);
    const stored = ws.store.getClaim(claimId);
    const { snapshotId } = parseInput(SnapshotParams.partial(), request.query);
    if (snapshotId) requireSnapshot(snapshotId);
    const derived = !stored && snapshotId ? packageFacts(ws.store,snapshotId).find(x=>x.claim.id===claimId) : undefined;
    const claim = stored ?? derived?.claim;
    if (!claim || (snapshotId && snapshotId!==claim.scopeSnapshotId)) throw new DocKunError('not_found', `Unknown claim ${claimId}`);
    requireSnapshot(claim.scopeSnapshotId);
    const verifications = derived?.verifications ?? ws.store.listVerifications(claim.id);
    const evidence = claim.evidenceIds.flatMap((id) => {
      const ev = ws.store.getEvidence(id);
      return ev ? [ev] : [];
    });
    return { claim, verifications, evidence };
  });

  // -------------------- Bounded Graph Neighborhood --------------------

  app.get('/api/snapshots/:snapshotId/graph', async (request) => {
    const { snapshotId } = parseInput(SnapshotParams, request.params);
    const query = parseInput(GraphQuery, request.query);
    requireSnapshot(snapshotId);
    if (query.pageSize && (!query.focus || 1 + query.pageSize * query.depth > query.limit)) {
      throw new DocKunError('invalid_input', 'Paged neighborhoods need focus and enough room for connecting paths.');
    }

    const allNodes = ws.store.listNodes(snapshotId);
    const allEdges = ws.store.listEdges(snapshotId);
    const filteredEdges = allEdges.filter(e => (!query.status || e.status === query.status) &&
      (!query.relation || e.relation === query.relation));
    const nodeById = new Map(allNodes.map((n) => [n.id, n]));

    // Start the canvas on a connected component. Directory queries keep their stable sort.
    if (query.focus && !query.centerNodeId) {
      const degree = new Map<string, number>();
      for (const edge of filteredEdges) {
        for (const id of [edge.from, edge.to]) degree.set(id, (degree.get(id) ?? 0) + 1);
      }
      const candidates = allNodes.filter(n => (!query.kind || n.kind === query.kind) && degree.has(n.id));
      const first = candidates.sort((a, b) =>
        NODE_KIND_PRIORITY[a.kind] - NODE_KIND_PRIORITY[b.kind] ||
        Math.abs((degree.get(a.id) ?? 0) - 3) - Math.abs((degree.get(b.id) ?? 0) - 3)
      )[0];
      if (first) query.centerNodeId = first.id;
    }
    let matchingNodes: number;
    let selectedNodes: GraphNode[];
    if (query.centerNodeId) {
      const center = nodeById.get(query.centerNodeId);
      if (!center) {
        throw new DocKunError('not_found', `Unknown graph node ${query.centerNodeId} in snapshot ${snapshotId}`);
      }
      const adj = new Map<string, string[]>();
      for (const e of filteredEdges) {
        const fromList = adj.get(e.from) ?? [];
        fromList.push(e.to);
        adj.set(e.from, fromList);
        const toList = adj.get(e.to) ?? [];
        toList.push(e.from);
        adj.set(e.to, toList);
      }
      const visited = new Set<string>([center.id]);
      const parents = new Map<string, string>();
      const queue: Array<{ id: string; dist: number }> = [{ id: center.id, dist: 0 }];
      for (let i = 0; i < queue.length; i++) {
        const cur = queue[i];
        if (!cur || cur.dist >= query.depth) continue;
        for (const nextId of adj.get(cur.id) ?? []) {
          if (visited.has(nextId)) continue;
          const nextNode = nodeById.get(nextId);
          if (!nextNode) continue;
          if (!query.focus && query.kind && nextNode.kind !== query.kind) continue;
          visited.add(nextId);
          if (query.pageSize) parents.set(nextId, cur.id);
          queue.push({ id: nextId, dist: cur.dist + 1 });
        }
      }
      // Offset counts neighbors. Reserve the first slot for the center on every page.
      matchingNodes = queue.length;
      const start = 1 + query.offset;
      const ids = new Set([center.id, ...queue.slice(start, start + (query.pageSize ?? query.limit - 1)).map(n => n.id)]);
      // Iterating a Set also visits appended ancestors. Each path follows actual filtered edges.
      for (const id of ids) {
        const parent = parents.get(id);
        if (parent) ids.add(parent);
      }
      selectedNodes = [...ids].map(id => nodeById.get(id)!);
    } else {
      const term = query.q?.toLowerCase();
      const pool = allNodes.filter(n =>
        !(query.focus && (query.status || query.relation)) &&
        (!query.kind || n.kind === query.kind) &&
        (!term || n.label.toLowerCase().includes(term) || n.stableKey.toLowerCase().includes(term))
      );
      matchingNodes = pool.length;
      pool.sort((a, b) => {
        const pa = NODE_KIND_PRIORITY[a.kind] ?? 99;
        const pb = NODE_KIND_PRIORITY[b.kind] ?? 99;
        if (pa !== pb) return pa - pb;
        return a.stableKey.localeCompare(b.stableKey);
      });
      selectedNodes = pool.slice(query.offset, query.offset + (query.pageSize ?? query.limit));
    }

    const selectedIds = new Set(selectedNodes.map((n) => n.id));
    const selectedEdges: GraphEdge[] = filteredEdges.filter((e) => selectedIds.has(e.from) && selectedIds.has(e.to));
    const totalFilteredNodes = query.kind ? allNodes.filter((n) => n.kind === query.kind).length : allNodes.length;
    const truncated = selectedNodes.length < totalFilteredNodes || selectedEdges.length < filteredEdges.length;

    return {
      snapshotId,
      centerNodeId: query.centerNodeId ?? null,
      depth: query.depth,
      limit: query.limit,
      matchingNodes,
      totalNodes: allNodes.length,
      totalEdges: allEdges.length,
      truncated,
      nodes: selectedNodes,
      edges: selectedEdges,
    };
  });

  // -------------------- Visuals & Assets --------------------

  app.get('/api/snapshots/:snapshotId/visuals', async (request) => {
    const { snapshotId } = parseInput(SnapshotParams, request.params);
    requireSnapshot(snapshotId);
    const journeys = ws.store.listJourneys(snapshotId);
    const runs = ws.store.listJourneyRuns(snapshotId);
    const assets = ws.store.listAssets(snapshotId).map((a) => ({
      ...a,
      url: `/api/assets/${a.id}`,
      rawUrl: `/api/assets/${a.id}?variant=raw`,
    }));
    return { snapshotId, journeys, runs, assets };
  });

  app.get('/api/assets/:assetId', async (request, reply) => {
    const { assetId } = parseInput(AssetParams, request.params);
    const { variant } = parseInput(AssetQuery, request.query);
    let found = null;
    for (const snap of ws.store.listSnapshots(ws.project.id)) {
      const match = ws.store.listAssets(snap.id).find((a) => a.id === assetId);
      if (match) {
        found = match;
        break;
      }
    }
    if (!found) {
      throw new DocKunError('not_found', `Unknown asset ${assetId}`);
    }
    const relPath = variant === 'raw' ? found.rawPath : found.annotatedPath;
    const absFile = resolveSafeAssetFile(ws.stateDir, relPath);
    const bytes = readFileSync(absFile);
    return reply.type('image/png').header('Cache-Control', 'private, max-age=3600').send(bytes);
  });

  // -------------------- Exports & Update Plans --------------------

  app.get('/api/exports', async (request) => {
    const { snapshotId } = parseInput(ExportsQuery, request.query);
    if (snapshotId) {
      requireSnapshot(snapshotId);
    }
    const projectSnapIds = new Set(ws.store.listSnapshots(ws.project.id).map((s) => s.id));
    const exportsList = ws.store
      .listExports(snapshotId)
      .filter((e) => projectSnapIds.has(e.snapshotId))
      .reverse();
    return { exports: exportsList };
  });

  // A recorded, published PDF or DOCX export as a download. The path comes from the export record,
  // never from the request; it must stay inside the output root and still match the recorded hash.
  app.get('/api/exports/:exportId/download', async (request, reply) => {
    const { exportId } = parseInput(ExportParams, request.params);
    const record = ws.store.listExports().find((e) => e.id === exportId);
    if (!record || !ws.store.listSnapshots(ws.project.id).some((s) => s.id === record.snapshotId)) {
      throw new DocKunError('not_found', `Unknown export ${exportId}`);
    }
    const type = DOWNLOAD_TYPES[record.format];
    if (!type) throw new DocKunError('unsupported', `A ${record.format} export is a folder; open it from ${ws.config.outputDir}.`);
    if (record.state !== 'published') throw new DocKunError('conflict', `Export ${exportId} is ${record.state}.`);
    const root = resolve(ws.root, ws.config.outputDir);
    const candidate = resolve(root, ...record.artifactPath.split('/'));
    if (!existsSync(root) || !candidate.startsWith(realpathSync(root) + sep) || !existsSync(candidate)) {
      throw new DocKunError('not_found', 'The exported file is no longer on disk.');
    }
    const file = realpathSync(candidate);
    if (!file.startsWith(realpathSync(root) + sep)) throw new DocKunError('invalid_input', 'Export path escapes the output root.');
    const bytes = readFileSync(file);
    if (sha256(bytes) !== record.artifactHash) throw new DocKunError('conflict', 'The exported file changed after it was recorded. Export again.');
    const name = file.slice(file.lastIndexOf(sep) + 1).replace(/[^\w.-]/g, '_');
    return reply
      .type(type)
      .header('Content-Disposition', `attachment; filename="${name}"`)
      .header('Cache-Control', 'no-store')
      .send(bytes);
  });

  app.get('/api/update-plans', async () => {
    const rows = ws.store.db
      .prepare('SELECT json FROM update_plans WHERE project_id = ? ORDER BY rowid DESC')
      .all(ws.project.id) as Array<{ json: string }>;
    const plans = rows.map((r) => UpdatePlan.parse(JSON.parse(r.json)));
    return { plans };
  });

  app.get('/api/update-plans/:planId', async (request) => {
    const { planId } = parseInput(PlanParams, request.params);
    const plan = ws.store.getUpdatePlan(planId);
    if (!plan || plan.projectId !== ws.project.id) {
      throw new DocKunError('not_found', `Unknown update plan ${planId}`);
    }
    return { plan };
  });

  // -------------------- Jobs & Events --------------------

  app.get('/api/jobs', async () => {
    const jobs = ws.store.listJobs(ws.project.id).reverse();
    return { jobs };
  });

  app.get('/api/jobs/:jobId', async (request) => {
    const { jobId } = parseInput(JobParams, request.params);
    const { afterSeq } = parseInput(JobEventsQuery, request.query);
    return { ...jobStatus(ws, jobId, afterSeq), snapshotId: scanSnapshots.get(jobId) };
  });

  app.get('/api/jobs/:jobId/events', async (request, reply) => {
    const { jobId } = parseInput(JobParams, request.params);
    const query = parseInput(JobEventsQuery, request.query);
    const wantsSse =
      query.stream === 'true' ||
      query.stream === '1' ||
      (typeof request.headers.accept === 'string' && request.headers.accept.includes('text/event-stream'));

    const initial = jobStatus(ws, jobId, query.afterSeq);
    if (!wantsSse) {
      return initial;
    }

    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
    });

    let lastSeq = query.afterSeq;
    let closed = false;
    const writeEvent = (name: string, data: unknown): void => {
      if (closed || raw.destroyed) return;
      raw.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    for (const ev of initial.events) {
      lastSeq = ev.seq;
      writeEvent('job_event', ev);
    }
    writeEvent('job_status', initial.job);

    if (TERMINAL_STAGES.has(initial.job.stage)) {
      raw.end();
      return;
    }

    const timer = setInterval(() => {
      if (closed || raw.destroyed) {
        clearInterval(timer);
        return;
      }
      try {
        const next = jobStatus(ws, jobId, lastSeq);
        for (const ev of next.events) {
          lastSeq = ev.seq;
          writeEvent('job_event', ev);
        }
        if (TERMINAL_STAGES.has(next.job.stage)) {
          writeEvent('job_status', next.job);
          closed = true;
          clearInterval(timer);
          raw.end();
        }
      } catch {
        closed = true;
        clearInterval(timer);
        raw.end();
      }
    }, 150);

    request.raw.on('close', () => {
      closed = true;
      clearInterval(timer);
    });
    return;
  });

  // -------------------- Mutating Endpoints (Token + Job Runner) --------------------

  app.post('/api/scan/plan', async (request) => {
    const body = parseInput(ScanPlanBody, request.body ?? {});
    const { source, allowFetch } = validateSourceSpec(body.source);
    const planned = await planScan(ws, source, { allowFetch });
    plannedScans.set(planned.plan.planHash, planned);
    return { plan: planned.plan };
  });

  app.post('/api/scan/execute', async (request, reply) => {
    const body = parseInput(ScanExecuteBody, request.body ?? {});
    let planned: PlanResult | undefined = body.planHash ? plannedScans.get(body.planHash) : undefined;
    if (body.planHash && !planned) {
      throw new DocKunError('conflict', 'The reviewed plan expired. Review the source again before scanning.');
    }
    if (!planned) {
      const { source, allowFetch } = validateSourceSpec(body.source);
      planned = await planScan(ws, source, { allowFetch });
      plannedScans.set(planned.plan.planHash, planned);
    }
    const chosen = planned;
    const handle = trackJob('scan', async (r) => {
      r.stage('scanning', `Scanning ${chosen.plan.sourceLabel} (${chosen.plan.includedFiles.length} files)...`, {
        completed: 0,
        total: chosen.plan.includedFiles.length,
      });
      const outcome = await executeScan(ws, chosen, { signal: r.signal });
      r.stage('verifying', 'Building canonical documentation sections...', {
        completed: chosen.plan.includedFiles.length,
        total: chosen.plan.includedFiles.length,
      });
      buildSections(ws, outcome.snapshot.id);
      scanSnapshots.set(r.jobId, outcome.snapshot.id);
      r.stage('verifying', `Snapshot ready: ${outcome.snapshot.id}`);
      return {
        snapshotId: outcome.snapshot.id,
        claims: outcome.claims,
      };
    });
    return reply.code(202).send({ job: handle.job, planHash: chosen.plan.planHash });
  });

  function approveRemote(snapshotId: string) {
    const snapshot = requireSnapshot(snapshotId);
    if (ws.config.permissions.remoteModel === 'deny')
      throw new DocKunError('approval_required', 'Remote processing is disabled for this project.');
    const now = new Date().toISOString();
    ws.store.putApproval({
      id: `appr_${canonicalHash({ snapshotId: snapshot.id, action: 'remote_model', at: now }).slice(0, 20)}`,
      projectId: ws.project.id,
      action: 'remote_model',
      scopeHash: snapshot.treeHash,
      snapshotId: snapshot.id,
      grantedBy: 'studio',
      grantedAt: now,
      expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
    });

  }

  app.get('/api/snapshots/:snapshotId/tours', async request => {
    const { snapshotId } = parseInput(SnapshotParams, request.params);
    requireSnapshot(snapshotId);
    return { tours: suggestTours(ws, snapshotId) };
  });

  app.post('/api/snapshots/:snapshotId/review-journey', async request => {
    const { snapshotId } = parseInput(SnapshotParams, request.params);
    requireSnapshot(snapshotId);
    return { journey: bindJourney(request.body, snapshotId, inventoryFor(ws, snapshotId)) };
  });

  app.post('/api/generate', async (request, reply) => {
    const body = parseInput(GenerateBody, request.body);
    const snapshot = requireSnapshot(body.snapshotId);
    const { capture, audiences } = body;
    if (ws.config.permissions.publish === 'deny' || ws.config.permissions.writes === 'deny')
      throw new DocKunError('approval_required', 'Publishing is disabled for this project.');
    const formats: Partial<Record<Audience, Format[]>> = {};
    for (const audience of audiences) {
      const selected = body.formats?.[audience] ?? ws.config.formats[audience];
      if (!selected?.length) throw new DocKunError('invalid_input', 'Select a format for ' + audience);
      formats[audience] = [...new Set(selected)];
    }
    if (capture && (!audiences.includes('user') || !capture.approveExecution || ws.config.permissions.execution === 'deny'))
      throw new DocKunError('approval_required', 'Select the client manual and approve capture first.');
    const baseUrl = capture && assertLoopbackUrl(capture.baseUrl);
    if (body.consentRemote) approveRemote(snapshot.id);
    const handle = trackJob('generate', async r => {
      if (body.consentRemote) {
        r.stage('analyzing', 'Analyzing the reviewed snapshot with SubQ Savant');
        await analyzeWithModel(ws, snapshot.id, { provider: providerFactory(ws), remoteConsent: true, signal: r.signal });
      }
      if (capture && baseUrl) {
        r.stage('capturing', 'Checking the approved journey and capturing annotated screenshots');
        const result = await captureJourney(ws, snapshot.id, capture.journey, {
          baseUrl, approveExecution: true, grantedBy: 'studio', allowMutation: capture.allowMutation,
          annotationStyle: ws.config.visual.annotation, signal: r.signal,
          ...(snapshot.commitSha ? { expectedRevision: snapshot.commitSha } : {}),
        });
        if (result.run.status !== 'passed') {
          buildSections(ws, snapshot.id);
          throw new DocKunError('verification_failed', 'Capture failed. Review the failed step in Visual Guides before publishing.');
        }
      }
      r.stage('verifying', 'Building audience guides from verified evidence');
      buildSections(ws, snapshot.id);
      r.stage('rendering', 'Writing guides to ' + ws.config.outputDir);
      const result = await exportDocs(ws, snapshot.id, { audiences: [...new Set(audiences)], formats, rebuildSections: false });
      for (const item of result.withheld) r.warn(item.audience + ' / ' + item.format + ' — ' + item.reason);
      for (const item of result.artifacts) r.stage('rendering', item.record.artifactPath);
      if (!result.artifacts.length) throw new DocKunError('verification_failed', 'No guides published. Review the warnings above.');
      if (result.withheld.length) r.stage('partial', 'Some files were withheld. Review the warnings and available exports.');
    });
    return reply.code(202).send({ job: handle.job });
  });

  app.post('/api/analyze', async (request, reply) => {
    const body = parseInput(AnalyzeBody, request.body ?? {});
    const snapshot = requireSnapshot(body.snapshotId);
    if (body.consentRemote !== true) {
      throw new DocKunError(
        'approval_required',
        'Remote model analysis requires explicit consentRemote: true after reviewing the scan plan scope.',
        { hint: 'Review the scan plan scope, exclusions, and token estimate, then send consentRemote: true.' },
      );
    }

    approveRemote(snapshot.id);
    const provider = providerFactory(ws);
    const handle = trackJob('generate', async (r) => {
      r.stage('analyzing', `Analyzing snapshot ${snapshot.id} with ${provider.model}...`);
      const outcome = await analyzeWithModel(ws, snapshot.id, {
        provider,
        remoteConsent: true,
        ...(body.maxInputTokens !== undefined ? { maxInputTokens: body.maxInputTokens } : {}),
        ...(body.maxOutputTokens !== undefined ? { maxOutputTokens: body.maxOutputTokens } : {}),
        ...(body.reasoningEffort !== undefined ? { reasoningEffort: body.reasoningEffort } : {}),
        signal: r.signal,
      });
      r.stage('verifying', 'Rebuilding documentation sections with verified claims...');
      buildSections(ws, snapshot.id);
      return outcome;
    });
    return reply.code(202).send({ job: handle.job });
  });

  app.post('/api/capture', async (request, reply) => {
    const body = parseInput(CaptureBody, request.body ?? {});
    const snapshot = requireSnapshot(body.snapshotId);
    if (body.approveExecution !== true) {
      throw new DocKunError(
        'approval_required',
        'Running a browser capture journey requires explicit approveExecution: true.',
        { hint: 'Review the journey steps and target loopback URL, then send approveExecution: true.' },
      );
    }
    const baseUrl = assertLoopbackUrl(body.baseUrl);
    const handle = trackJob('capture', async (r) => {
      r.stage('capturing', `Running browser capture against ${baseUrl}...`);
      const outcome = await captureJourney(ws, snapshot.id, body.journey, {
        baseUrl,
        approveExecution: true,
        grantedBy: 'studio',
        allowMutation: body.allowMutation,
        ...(body.expectedRevision !== undefined ? { expectedRevision: body.expectedRevision } : {}),
        ...(body.annotationStyle !== undefined ? { annotationStyle: body.annotationStyle } : {}),
        ...(body.accent !== undefined ? { accent: body.accent } : {}),
        signal: r.signal,
      });
      r.stage('verifying', 'Updating user manual sections with captured assets...');
      buildSections(ws, snapshot.id);
      return {
        journeyId: outcome.journey.id,
        runId: outcome.run.id,
        status: outcome.run.status,
        assetCount: outcome.assets.length,
      };
    });
    return reply.code(202).send({ job: handle.job });
  });

  app.post('/api/export', async (request, reply) => {
    const body = parseInput(ExportBody, request.body ?? {});
    const snapshot = requireSnapshot(body.snapshotId);
    const formatsOverride: Partial<Record<Audience, Format[]>> = {};
    if (body.formats?.developer) formatsOverride.developer = body.formats.developer;
    if (body.formats?.user) formatsOverride.user = body.formats.user;
    if (body.formats?.agent) formatsOverride.agent = body.formats.agent;

    const handle = trackJob('export', async (r) => {
      r.stage('rendering', `Rendering documentation exports for snapshot ${snapshot.id}...`);
      const outcome = await exportDocs(ws, snapshot.id, {
        ...(body.audiences ? { audiences: body.audiences } : {}),
        ...(Object.keys(formatsOverride).length > 0 ? { formats: formatsOverride } : {}),
        ...(body.permalinkBase !== undefined ? { permalinkBase: body.permalinkBase } : {}),
      });
      return {
        versionLabel: outcome.versionLabel,
        artifactCount: outcome.artifacts.length,
        withheld: outcome.withheld,
      };
    });
    return reply.code(202).send({ job: handle.job });
  });

  app.post('/api/updates/plan', async (request) => {
    const body = parseInput(PlanUpdateBody, request.body ?? {});
    requireSnapshot(body.fromSnapshotId);
    requireSnapshot(body.toSnapshotId);
    const handle = trackJob('update', async (r) => {
      r.stage('verifying', `Planning documentation impact from ${body.fromSnapshotId} to ${body.toSnapshotId}...`);
      return planUpdate(ws, body.fromSnapshotId, body.toSnapshotId);
    });
    const result = await handle.done;
    return { job: handle.job, ...result };
  });

  app.post('/api/updates/:planId/apply', async (request, reply) => {
    const { planId } = parseInput(PlanParams, request.params);
    const body = parseInput(ApplyUpdateBody, request.body ?? {});
    const plan = ws.store.getUpdatePlan(planId);
    if (!plan || plan.projectId !== ws.project.id) {
      throw new DocKunError('not_found', `Unknown update plan ${planId}`);
    }
    if (body.approve !== true) {
      throw new DocKunError(
        'approval_required',
        'Applying an update plan requires explicit approve: true.',
        { hint: 'Review the affected sections and stale exports in the plan, then send approve: true.' },
      );
    }

    const now = new Date().toISOString();
    ws.store.putApproval({
      id: `appr_${canonicalHash({ planId, action: 'apply_update', at: now }).slice(0, 20)}`,
      projectId: ws.project.id,
      action: 'apply_update',
      scopeHash: canonicalHash(plan),
      snapshotId: plan.toSnapshotId,
      grantedBy: 'studio',
      grantedAt: now,
      expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
    });

    const handle = trackJob('update', async (r) => {
      r.stage('publishing', `Applying update plan ${planId}...`);
      return applyUpdate(ws, planId, {
        ...(body.permalinkBase !== undefined ? { permalinkBase: body.permalinkBase } : {}),
      });
    });
    return reply.code(202).send({ job: handle.job });
  });

  app.post('/api/jobs/:jobId/cancel', async (request) => {
    const { jobId } = parseInput(JobParams, request.params);
    const status = jobStatus(ws, jobId);
    const handle = activeJobs.get(jobId);
    if (!handle) {
      if (TERMINAL_STAGES.has(status.job.stage)) {
        throw new DocKunError('conflict', `Job ${jobId} is already in terminal stage "${status.job.stage}"`);
      }
      throw new DocKunError('conflict', `Job ${jobId} is not owned by this server process`);
    }
    handle.cancel();
    return { job: jobStatus(ws, jobId).job };
  });

  // -------------------- Built Studio Static Assets --------------------

  if (resolvedStudioDir) {
    app.get('/*', async (request, reply) => {
      if (request.url.startsWith('/api/')) {
        throw new DocKunError('not_found', `Unknown API route ${request.url}`);
      }
      const cleanPath = (request.url.split('?')[0] ?? '/').replace(/^\/+/, '');
      const rel = cleanPath === '' ? 'index.html' : cleanPath;
      const candidate = resolve(resolvedStudioDir, ...rel.split('/'));
      const isInside = candidate === resolvedStudioDir || candidate.startsWith(resolvedStudioDir + sep);
      const target =
        isInside && existsSync(candidate) && statSync(candidate).isFile()
          ? realpathSync(candidate)
          : join(resolvedStudioDir, 'index.html');
      if (!target.startsWith(resolvedStudioDir + sep)) {
        throw new DocKunError('not_found', 'Resource not found');
      }
      const ext = extname(target).toLowerCase();
      const mime = MIME_BY_EXT[ext] ?? 'application/octet-stream';
      if (ext === '.html') {
        void reply.header('Content-Security-Policy', STUDIO_CSP);
      }
      return reply.type(mime).send(ext === '.html' ? studioIndex(target) : readFileSync(target));
    });
  }

  return {
    app,
    workspace: ws,
    sessionToken,
    async listen(listenOpts = {}) {
      const host = listenOpts.host ?? ALLOWED_BIND_HOST;
      assertLoopbackBindHost(host);
      const port = listenOpts.port ?? 4174;
      const address = await app.listen({ host, port });
      const addrInfo = app.server.address();
      const actualPort = typeof addrInfo === 'object' && addrInfo ? addrInfo.port : port;
      return { url: address, host, port: actualPort };
    },
    async close() {
      await app.close();
      if (ownsWorkspace) ws.close();
    },
  };
}
