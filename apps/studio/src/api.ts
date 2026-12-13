import { Timeline } from '@doc-kun/contracts/timeline';
import type {
  ManualPreview,
  Audience,
  CaptureAsset,
  Claim,
  ClaimStatus,
  Coverage,
  DocSection,
  Evidence,
  ExportRecord,
  Format,
  GraphEdge,
  GraphNode,
  Job,
  JobEvent,
  Journey,
  JourneyRun,
  ScanPlan,
  Snapshot,
  StructuredError,
  UpdatePlan,
  Verification,
} from '@doc-kun/contracts';

export class ApiError extends Error {
  readonly status: number;
  readonly structured: StructuredError;

  constructor(status: number, structured: StructuredError) {
    super(structured.message);
    this.name = 'ApiError';
    this.status = status;
    this.structured = structured;
  }
}

export interface SnapshotOverview {
  snapshot: Snapshot;
  coverage: Coverage | null;
  counts: {
    claims: Record<ClaimStatus, number>;
    totalClaims: number;
    nodes: number;
    edges: number;
    sections: number;
    journeys: number;
    runs: number;
    assets: number;
    exports: number;
    providerRuns: number;
  };
  /** The SubQ Savant request the guides use, with the token counts SubQ reported. */
  savant: {
    model: string;
    requests: number;
    startedAt: string;
    durationMs: number;
    estimatedInputTokens: number;
    inputTokens: number | null;
    outputTokens: number | null;
    totalTokens: number | null;
    finishReason: string | null;
  } | null;
}

export interface OverviewResponse {
  project: { id: string; name: string; createdAt: string };
  config: {
    audiences: Audience[];
    formats: Partial<Record<Audience, Format[]>>;
    outputDir: string;
    locale: string;
    sourceKind: 'local' | 'github';
    history: { maxCommits: number; includePrs: boolean; includeIssues: boolean };
    ai: { provider: string; model: string; maxInputTokens: number; maxOutputTokens: number; reasoningEffort: string | null };
    visual: { mode: string; viewport: { width: number; height: number }; annotation: string };
  };
  snapshots: SnapshotOverview[];
  latestSnapshotId: string | null;
}

export interface SectionsResponse {
  snapshotId: string;
  audience: Audience | null;
  sections: DocSection[];
  nodeIds: Record<string, string>;
  claimsById: Record<string, Claim>;
  evidenceById: Record<string, Evidence>;
}

export interface ClaimDetailResponse {
  claim: Claim;
  verifications: Verification[];
  evidence: Evidence[];
}

export interface GraphResponse {
  snapshotId: string;
  centerNodeId: string | null;
  depth: number;
  limit: number;
  matchingNodes: number;
  totalNodes: number;
  totalEdges: number;
  truncated: boolean;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface VisualAssetItem extends CaptureAsset {
  url: string;
  rawUrl: string;
}

export interface VisualsResponse {
  snapshotId: string;
  journeys: Journey[];
  runs: JourneyRun[];
  assets: VisualAssetItem[];
}

export interface PlanUpdateResponse {
  job: Job;
  plan: UpdatePlan;
  addedKeys: string[];
  removedKeys: string[];
  modifiedKeys: string[];
  renamedPaths: Array<{ from: string; to: string }>;
  journeysNeedingCapture: string[];
}

let cachedToken: string | null = null;
let cachedHeader = 'x-doc-kun-token';

async function getSessionToken(): Promise<{ header: string; token: string }> {
  if (cachedToken) return { header: cachedHeader, token: cachedToken };
  const res = await fetch('/api/session');
  if (!res.ok) {
    throw new ApiError(res.status, { code: 'internal', message: 'Failed to initialize local session token' });
  }
  const data = (await res.json()) as { token: string; header?: string };
  cachedToken = data.token;
  cachedHeader = data.header ?? 'x-doc-kun-token';
  return { header: cachedHeader, token: cachedToken };
}

async function request<T>(path: string, init: RequestInit = {}, mutate = false): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (mutate) {
    const session = await getSessionToken();
    headers.set(session.header, session.token);
  }
  let res = await fetch(path, { ...init, headers });
  if (mutate && res.status === 401) {
    cachedToken = null;
    const session = await getSessionToken();
    headers.set(session.header, session.token);
    res = await fetch(path, { ...init, headers });
  }
  const text = await res.text();
  let parsed: unknown;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  if (!res.ok) {
    if (parsed && typeof parsed === 'object' && 'code' in parsed && 'message' in parsed) {
      throw new ApiError(res.status, parsed as StructuredError);
    }
    throw new ApiError(res.status, { code: 'internal', message: `HTTP ${res.status}` });
  }
  return parsed as T;
}

export const api = {
  fetchHistory: async (id:string) => Timeline.parse(await request<unknown>('/api/snapshots/'+encodeURIComponent(id)+'/history')),
  fetchOverview: () => request<OverviewResponse>('/api/overview'),
  fetchManual: (snapshotId: string) => request<ManualPreview>('/api/snapshots/' + encodeURIComponent(snapshotId) + '/manual'),
  fetchSections: (snapshotId: string, audience?: Audience) => {
    const qs = audience ? `?audience=${encodeURIComponent(audience)}` : '';
    return request<SectionsResponse>(`/api/snapshots/${encodeURIComponent(snapshotId)}/sections${qs}`);
  },
  fetchClaims: (snapshotId: string, status?: ClaimStatus, subject?: string) => {
    const qs = '?' + new URLSearchParams({...(status ? {status} : {}), ...(subject ? {subjectId:subject} : {})});
    return request<{ snapshotId: string; claims: Claim[] }>(`/api/snapshots/${encodeURIComponent(snapshotId)}/claims${qs}`);
  },
  fetchClaimDetail: (claimId: string, snapshotId: string) => request<ClaimDetailResponse>(`/api/claims/${encodeURIComponent(claimId)}?snapshotId=${encodeURIComponent(snapshotId)}`),
  fetchGraph: (snapshotId: string, params: { relation?: string; focus?: boolean; offset?: number; pageSize?: number; q?: string; centerNodeId?: string; depth?: number; limit?: number; kind?: string; status?: string } = {}) => {
    const search = new URLSearchParams();
    if (params.relation) search.set('relation', params.relation);
    if (params.focus) search.set('focus', 'auto');
    if (params.pageSize) search.set('pageSize', String(params.pageSize));
    if (params.offset) search.set('offset', String(params.offset));
    if (params.q) search.set('q', params.q);
    if (params.centerNodeId) search.set('centerNodeId', params.centerNodeId);
    if (params.depth !== undefined) search.set('depth', String(params.depth));
    if (params.limit !== undefined) search.set('limit', String(params.limit));
    if (params.kind) search.set('kind', params.kind);
    if (params.status) search.set('status', params.status);
    const qs = search.toString();
    return request<GraphResponse>(`/api/snapshots/${encodeURIComponent(snapshotId)}/graph${qs ? `?${qs}` : ''}`);
  },
  fetchVisuals: (snapshotId: string) => request<VisualsResponse>(`/api/snapshots/${encodeURIComponent(snapshotId)}/visuals`),
  /** Same-origin GET, so a plain link downloads it; only published PDF and DOCX exports are served. */
  exportDownloadUrl: (exportId: string) => '/api/exports/' + encodeURIComponent(exportId) + '/download',
  fetchExports: (snapshotId?: string) => {
    const qs = snapshotId ? `?snapshotId=${encodeURIComponent(snapshotId)}` : '';
    return request<{ exports: ExportRecord[] }>(`/api/exports${qs}`);
  },
  fetchUpdatePlans: () => request<{ plans: UpdatePlan[] }>('/api/update-plans'),
  fetchJobs: () => request<{ jobs: Job[] }>('/api/jobs'),
  fetchJobStatus: (jobId: string, afterSeq = -1) =>
    request<{ job: Job; events: JobEvent[]; snapshotId?: string }>(`/api/jobs/${encodeURIComponent(jobId)}?afterSeq=${afterSeq}`),

  planScan: (source?: { kind: 'local'; path?: string; ref?: string | null; dirty?: boolean } | { kind: 'github'; url: string; ref?: string | null; allowFetch: boolean; includePrs?:boolean; includeIssues?:boolean }) =>
    request<{ plan: ScanPlan }>('/api/scan/plan', { method: 'POST', body: JSON.stringify(source ? { source } : {}) }, true),

  executeScan: (payload: { planHash?: string; source?: { kind: 'local'; path?: string; ref?: string | null; dirty?: boolean } | { kind: 'github'; url: string; ref?: string | null; allowFetch: boolean } }) =>
    request<{ job: Job; planHash: string }>('/api/scan/execute', { method: 'POST', body: JSON.stringify(payload) }, true),

  analyzeSnapshot: (payload: { snapshotId: string; consentRemote: boolean }) =>
    request<{ job: Job }>('/api/analyze', { method: 'POST', body: JSON.stringify(payload) }, true),

  reviewJourney: (snapshotId: string, body: string) =>
    request<{ journey: Journey }>(`/api/snapshots/${encodeURIComponent(snapshotId)}/review-journey`, { method: 'POST', body }, true),
  fetchTours: (snapshotId: string) =>
    request<{ tours: Journey[] }>(`/api/snapshots/${encodeURIComponent(snapshotId)}/tours`),
  generate: (payload: {
    snapshotId: string; audiences: Audience[]; formats: Partial<Record<Audience, Format[]>>;
    consentRemote: boolean;
    capture?: { journey: Journey; baseUrl: string; approveExecution: boolean; allowMutation: boolean };
  }) => request<{ job: Job }>('/api/generate', { method: 'POST', body: JSON.stringify(payload) }, true),

  exportDocs: (payload: { snapshotId: string; audiences?: Audience[]; formats?: Partial<Record<Audience, Format[]>> }) =>
    request<{ job: Job }>('/api/export', { method: 'POST', body: JSON.stringify(payload) }, true),

  planUpdate: (fromSnapshotId: string, toSnapshotId: string) =>
    request<PlanUpdateResponse>('/api/updates/plan', { method: 'POST', body: JSON.stringify({ fromSnapshotId, toSnapshotId }) }, true),

  applyUpdate: (planId: string, approve: boolean) =>
    request<{ job: Job }>(`/api/updates/${encodeURIComponent(planId)}/apply`, { method: 'POST', body: JSON.stringify({ approve }) }, true),

  cancelJob: (jobId: string) =>
    request<{ job: Job }>(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST', body: JSON.stringify({}) }, true),
};
