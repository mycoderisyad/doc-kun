import { resolve } from 'node:path';
import { DocKunError, ExecutionGrant, ExitCode, Journey, type Snapshot } from '@doc-kun/contracts';
import {
  analyzeWithModel,
  captureJourney,
  estimateAnalysisRequest,
  estimateTokens,
  executeScan,
  exportDocs,
  FixtureProvider,
  GlobalAnalysis,
  planScan,
  redactSecrets,
  SubqProvider,
  type ExportOutcome,
  type JobReporter,
  type SourceSpec,
  type Workspace,
} from '@doc-kun/core';
import { checkWrite } from '@doc-kun/mcp/access';
import { jsonFile, resolveSnapshot, type Options } from './options.js';

export function publication(result: ExportOutcome | null) {
  if (result?.withheld.length)
    process.exitCode = result.artifacts.length ? ExitCode.partial : ExitCode.verificationFailure;
  return result;
}

export async function prepare(ws: Workspace, o: Options, signal: AbortSignal) {
  const source = ws.config.source;
  if (source.kind === 'github' && (o.offline || o.dirty))
    throw new DocKunError('invalid_input', 'GitHub scans require network access and a committed ref');
  const input: SourceSpec =
    source.kind === 'github'
      ? { ...source, ref: o.ref ?? source.ref ?? null }
      : { kind: 'local', path: resolve(ws.root, source.path), ref: o.ref ?? null, dirty: o.dirty };
  return planScan(ws, input, { allowFetch: o.allowFetch, signal });
}

export async function scan(ws: Workspace, o: Options, r: JobReporter, generate: boolean) {
  r.stage('scanning', 'Planning repository scan');
  const prepared = await prepare(ws, o, r.signal);
  r.stage('scanning', 'Reading selected Git objects and indexing source');
  const { snapshot, claims, coverage } = await executeScan(ws, prepared, { signal: r.signal });
  const result = { snapshot, claims, coverage };
  if (!generate) return result;
  const analysis = o.offline ? null : await analyze(ws, o, r, snapshot);
  const captured = o.journey ? await capture(ws, o, r, snapshot) : undefined;
  const output = await publish(ws, r, snapshot, prepared.githubUrl);
  return { ...result, analysis, ...(captured ? { capture: captured } : {}), ...output };
}

export async function analyze(
  ws: Workspace,
  o: Options,
  r: JobReporter,
  snapshot = resolveSnapshot(ws, o.snapshot ?? o.ref),
) {
  if (o.offline)
    throw new DocKunError(
      'invalid_input',
      'Analysis is disabled by --offline. Use generate --offline for deterministic output.',
    );
  r.stage('analyzing', 'Checking analysis scope');
  const coverage = ws.store.getCoverage(snapshot.coverageId);
  if (!coverage) throw new DocKunError('not_found', 'Missing scan coverage');
  const scope = {
    snapshotId: snapshot.id,
    ref: snapshot.ref,
    commitSha: snapshot.commitSha,
    dirty: snapshot.dirty,
    source: snapshot.source,
    fileCount: coverage.scannedFiles,
    bytes: coverage.scannedBytes,
    excluded: coverage.excluded,
    history: coverage.commitRange,
    githubMetadata: coverage.githubMetadata,
    estimatedSourceTokens: estimateTokens(coverage.scannedBytes),
    estimatedRequestTokens: estimateAnalysisRequest(ws.store, snapshot.id),
    maxInputTokens: ws.config.ai.maxInputTokens,
    provider: o.provider,
    model: o.provider === 'fixture' ? 'fixture-provider' : ws.config.ai.model,
  };
  if (o.provider === 'fixture' && o.fixtureResponse && o.acknowledgeFixture) {
    const response = GlobalAnalysis.parse(jsonFile(ws.root, o.fixtureResponse));
    const provider = new FixtureProvider(() => response, o.acknowledgeFixture);
    return analyzeWithModel(ws, snapshot.id, { provider, remoteConsent: false, useCache: false, signal: r.signal });
  }
  if (!o.consentRemote || ws.config.permissions.remoteModel === 'deny') {
    throw new DocKunError(
      'approval_required',
      'SubQ would process scanned source, graph and history remotely. Review the scope and project permissions before using --consent-remote.',
      { details: { scope } },
    );
  }
  if (!ws.config.ai.model.startsWith('subq-savant-'))
    throw new DocKunError('invalid_config', 'Real analysis requires a SubQ Savant model');
  console.error(
    'SubQ remote processing will include scanned source, graph and history.',
    redactSecrets(JSON.stringify(scope)),
  );
  return analyzeWithModel(ws, snapshot.id, {
    provider: new SubqProvider({ model: ws.config.ai.model }),
    remoteConsent: true,
    signal: r.signal,
  });
}

export async function publish(ws: Workspace, r: JobReporter, snapshot: Snapshot, permalinkBase: string | null = null) {
  checkWrite(ws, snapshot.id);
  r.stage('rendering', 'Building sections and exporting selected formats');
  const outcome = await exportDocs(ws, snapshot.id, { permalinkBase });
  publication(outcome);
  return outcome;
}

export async function capture(ws: Workspace, o: Options, r: JobReporter, snapshot = resolveSnapshot(ws, o.snapshot ?? o.ref)) {
  if (ws.config.permissions.execution === 'deny')
    throw new DocKunError('approval_required', 'Execution is disabled by project permissions');
  const baseUrl = ExecutionGrant.shape.baseUrl.parse(o.baseUrl ?? ws.config.visual.baseUrl);
  const url = new URL(baseUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw new DocKunError('invalid_input', 'Use a loopback HTTP(S) URL without credentials');
  const journey = Journey.parse(jsonFile(ws.root, o.journey!));
  if (o.expectedRevision && snapshot.commitSha && o.expectedRevision !== snapshot.commitSha)
    throw new DocKunError('invalid_input', 'Expected revision must match the snapshot commit');
  const expectedRevision = o.expectedRevision ?? snapshot.commitSha;
  r.stage('capturing', 'Checking execution grant and running journey');
  const { run, assets, limitations, claimStatus, blockedRequests } = await captureJourney(ws, snapshot.id, journey, {
    baseUrl,
    approveExecution: o.approveExecution,
    allowMutation: o.allowMutation,
    ...(expectedRevision ? { expectedRevision } : {}),
    annotationStyle: ws.config.visual.annotation,
    signal: r.signal,
  });
  if (run.status !== 'passed') process.exitCode = ExitCode.verificationFailure;
  return { run, assets, limitations, claimStatus, blockedRequests };
}
