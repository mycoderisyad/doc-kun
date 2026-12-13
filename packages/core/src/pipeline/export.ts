import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import {
  DocKunError,
  SCHEMA_VERSION,
  stableId,
  type Audience,
  type Claim,
  type DocSection,
  type ExportRecord,
  type Format,
  type GraphEdge,
  type GraphNode,
  type Journey,
  type JourneyRun,
  type RenderAsset,
  type RenderBundle,
  type RenderClaim,
  type RenderEvidence,
  type RenderedArtifact,
  type Snapshot,
} from '@doc-kun/contracts';
import { manualPreview, renderDocx, renderHtmlSite, renderMarkdown, renderPdf } from '@doc-kun/publishing';
import { readPngInfo } from '@doc-kun/visual';
import { sanitizeForExport } from './sanitize.js';
import { buildSections, orderDeveloperSections } from './sections.js';
import { atomicWrite, type Workspace } from './workspace.js';

export interface ExportOptions {
  /** Defaults to the configured audiences. */
  audiences?: Audience[];
  /** Per-audience override of configured formats. */
  formats?: Partial<Record<Audience, Format[]>>;
  /** Absolute or workspace-relative output root; defaults to config.outputDir. */
  outDir?: string;
  /** `https://github.com/<owner>/<repo>` to emit commit-pinned permalinks in developer docs. */
  permalinkBase?: string | null;
  now?: string;
  /** Rebuild canonical sections from the current claims before exporting (default true). */
  rebuildSections?: boolean;
  /**
   * Published version folders are immutable: an artifact already exported for this snapshot is
   * reused when identical and withheld when different. Set true to deliberately replace it.
   */
  replaceExisting?: boolean;
}

export interface ExportOutcome {
  versionLabel: string;
  outputRoot: string;
  artifacts: Array<RenderedArtifact & { audience: Audience; record: ExportRecord }>;
  withheld: Array<{ audience: Audience; format: Format; reason: string }>;
}

const TITLES: Record<Audience, string> = { developer: 'Developer Guide', user: 'User Manual', agent: 'Agent Context' };

/** Folder name for a snapshot's versioned output: the ref when safe, else the short SHA. */
function isSymbolicRef(ref: string | null): boolean {
  return ref !== null && /^(?:HEAD|FETCH_HEAD|ORIG_HEAD|@)$|[~^@]/.test(ref);
}

export function versionLabelFor(snapshot: Snapshot): string {
  const symbolic = isSymbolicRef(snapshot.ref);
  const commit = snapshot.commitSha?.slice(0, 12) ?? snapshot.treeHash.slice(0, 12);
  const named = snapshot.ref && !symbolic && /^[A-Za-z0-9._-]{1,64}$/.test(snapshot.ref) ? snapshot.ref : null;
  // A tag names one commit for good. A branch moves, so its folder also names the commit; a snapshot
  // recorded before refKind existed keeps the label its exports were published under.
  const base = !named ? commit : snapshot.refKind === 'branch' || snapshot.refKind === 'commit' ? `${named}-${commit}` : named;
  // Each distinct dirty tree gets its own folder, so one preview never overwrites another.
  return snapshot.dirty ? `${base}-dirty-${snapshot.treeHash.slice(0, 8)}` : base;
}

function permalink(base: string | null | undefined, sha: string | undefined, path: string | undefined, a?: number, b?: number): string | undefined {
  if (!base || !sha || !path || !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(base)) return undefined;
  const lines = a ? `#L${a}${b && b !== a ? `-L${b}` : ''}` : '';
  return `${base}/blob/${sha}/${path.split('/').map(encodeURIComponent).join('/')}${lines}`;
}

/** Build the canonical render input for one audience. Exporters never add facts beyond this. */
export function buildRenderBundle(ws: Workspace, snapshotId: string, audience: Audience, opts: { now?: string; permalinkBase?: string | null; versions?: RenderBundle['versions'] } = {}): RenderBundle {
  const store = ws.store;
  const snapshot = store.getSnapshot(snapshotId);
  if (!snapshot) throw new DocKunError('not_found', `Unknown snapshot ${snapshotId}`);
  const coverage = store.getCoverage(snapshot.coverageId);
  if (!coverage) throw new DocKunError('not_found', `Missing coverage for ${snapshotId}`);
  const listed: DocSection[] = store.listSections(snapshotId, audience).filter((s) => s.publicationState === 'verified' || s.publicationState === 'draft');
  const sections = audience === 'developer' ? orderDeveloperSections(store, listed) : listed;

  const claimIds = new Set<string>();
  const evidenceIds = new Set<string>();
  const nodeIds = new Set<string>();
  const edgeIds = new Set<string>();
  const journeyIds = new Set<string>();
  const assetIds = new Set<string>();
  for (const s of sections) {
    for (const id of s.claimIds) claimIds.add(id);
    for (const b of s.blocks) {
      if (b.kind === 'paragraph') b.claimIds.forEach((id) => claimIds.add(id));
      else if (b.kind === 'code') evidenceIds.add(b.evidenceId);
      else if (b.kind === 'graph') {
        b.nodeIds.forEach((id) => nodeIds.add(id));
        b.edgeIds.forEach((id) => edgeIds.add(id));
      } else if (b.kind === 'steps') journeyIds.add(b.journeyId);
      else assetIds.add(b.assetId);
    }
  }
  // Claims whose statement contains a secret-like string or an absolute path are withheld (not rewritten).
  const withheldClaims = new Set<string>();
  const claims: Claim[] = [...claimIds].flatMap((id) => {
    const c = store.getClaim(id);
    if (!c) return [];
    if (sanitizeForExport(c.statement).changed) {
      withheldClaims.add(c.id);
      return [];
    }
    return [c];
  });
  if (withheldClaims.size > 0) {
    for (let i = 0; i < sections.length; i++) {
      const s = sections[i] as DocSection;
      sections[i] = {
        ...s,
        claimIds: s.claimIds.filter((id) => !withheldClaims.has(id)),
        blocks: s.blocks.filter((b) => b.kind !== 'paragraph' || !b.claimIds.some((id) => withheldClaims.has(id))),
      };
    }
  }
  for (const c of claims) c.evidenceIds.forEach((id) => evidenceIds.add(id));
  const developer = audience === 'developer';
  const nodes: GraphNode[] = developer ? [...nodeIds].flatMap((id) => store.getNode(id) ?? []) : [];
  if (developer) for (const n of nodes) n.evidenceIds.forEach((id) => evidenceIds.add(id));
  const edges: GraphEdge[] = developer ? store.listEdges(snapshotId).filter((e) => edgeIds.has(e.id)) : [];

  const evidence: RenderEvidence[] = [...evidenceIds].flatMap((id) => {
    const ev = store.getEvidence(id);
    if (!ev) return [];
    if (!developer) return [{ id: ev.id, kind: ev.kind, visibility: ev.visibility }];
    const { path, lineStart, lineEnd } = ev.locator;
    const commitSha = ev.locator.commitSha ?? snapshot.commitSha ?? undefined;
    const link = ev.locator.externalUrl ?? permalink(opts.permalinkBase, snapshot.dirty ? undefined : commitSha, path, lineStart, lineEnd);
    const r: RenderEvidence = { id: ev.id, kind: ev.kind, visibility: ev.visibility };
    if (path) r.path = path;
    if (lineStart) r.lineStart = lineStart;
    if (lineEnd) r.lineEnd = lineEnd;
    if (commitSha) r.commitSha = commitSha;
    if (link) r.permalink = link;
    if (ev.excerpt !== undefined) r.excerpt = sanitizeForExport(ev.excerpt).text;
    return [r];
  });

  // Journey text comes from drafts and the live DOM: mask sensitive fixture values, secrets and
  // absolute paths before any audience sees it.
  const rawJourneys = store.listJourneys(snapshotId).filter((j) => journeyIds.has(j.id));
  const scrubbers = new Map(rawJourneys.map((j) => [j.id, journeyScrubber(j)]));
  const journeys = rawJourneys.map((j) => scrubJourney(j, scrubbers.get(j.id) ?? sanitizeText));
  const journeyRuns = store
    .listJourneyRuns(snapshotId)
    .filter((r) => journeyIds.has(r.journeyId))
    .map((r) => scrubRun(r, scrubbers.get(r.journeyId) ?? sanitizeText));
  const assetDir = resolve(ws.stateDir, 'assets');
  const assets: RenderAsset[] = store
    .listAssets(snapshotId)
    .filter((a) => assetIds.has(a.id))
    .flatMap((a) => {
      const sourceFile = resolve(assetDir, ...a.annotatedPath.split('/'));
      if (!sourceFile.startsWith(assetDir + sep) || !existsSync(sourceFile)) return [];
      const info = readPngInfo(readFileSync(sourceFile));
      const journey = journeys.find((j) => journeyRuns.some((r) => r.id === a.journeyRunId && r.journeyId === j.id));
      const step = journey?.steps.find((s) => s.id === a.stepId);
      const slug = (journey?.stableKey ?? 'journey').replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
      return [
        {
          id: a.id,
          sourceFile,
          outputName: `assets/${slug}-${a.stepId.replace(/[^A-Za-z0-9-]+/g, '-')}-${a.capturePhase}.png`,
          mediaType: 'image/png' as const,
          width: info.width,
          height: info.height,
          alt: `${journey?.title ?? 'Journey'}: ${step?.instructionDraft ?? a.stepId}`,
          caption: step?.instructionDraft ?? '',
          label: 'observed_ui' as const,
          capture: a,
        },
      ];
    });

  const renderClaims: RenderClaim[] = claims.map((c) => ({ id: c.id, statement: c.statement, status: c.status, limitations: c.limitations, evidenceIds: c.evidenceIds }));
  const projectName = ws.config.branding?.projectName ?? ws.config.projectName;
  return {
    schemaVersion: SCHEMA_VERSION,
    audience,
    locale: ws.config.locale,
    title: `${projectName} ${TITLES[audience]}`,
    branding: { ...(ws.config.branding ?? {}), projectName },
    // A symbolic ref such as HEAD names no version; renderers fall back to the commit SHA.
    snapshot: { id: snapshot.id, ref: isSymbolicRef(snapshot.ref) ? null : snapshot.ref, commitSha: snapshot.commitSha, dirty: snapshot.dirty },
    generatedAt: opts.now ?? new Date().toISOString(),
    coverage,
    sections,
    claims: renderClaims,
    evidence,
    assets,
    journeys,
    journeyRuns,
    graph: { nodes, edges },
    draft: sections.some((s) => s.publicationState === 'draft'),
    versions: opts.versions ?? [],
  };
}

export function previewManual(ws: Workspace, snapshotId: string) {
  return manualPreview(buildRenderBundle(ws, snapshotId, 'user'), join(ws.stateDir, 'assets'));
}

function sanitizeText(text: string): string {
  return sanitizeForExport(text).text;
}

function journeyScrubber(j: Journey): (text: string) => string {
  const secrets = (j.sensitiveFixtureValueIds ?? [])
    .map((id) => j.fixtureValues[id])
    .filter((v): v is string => typeof v === 'string' && v.length > 0)
    .sort((a, b) => b.length - a.length);
  return (text) => sanitizeText(secrets.reduce((out, v) => out.split(v).join('[REDACTED]'), text));
}

function scrubJourney(j: Journey, scrub: (text: string) => string): Journey {
  const sensitive = new Set(j.sensitiveFixtureValueIds ?? []);
  return {
    ...j,
    title: scrub(j.title),
    fixtureValues: Object.fromEntries(Object.entries(j.fixtureValues).map(([k, v]) => [k, sensitive.has(k) ? '[REDACTED]' : scrub(v)])),
    steps: j.steps.map((st) => ({ ...st, instructionDraft: scrub(st.instructionDraft),
      assertAfter: st.assertAfter.map(a=>a.kind==='text' ? {...a,expected:scrub(a.expected)} : a) })),
  };
}

function scrubRun(r: JourneyRun, scrub: (text: string) => string): JourneyRun {
  return {
    ...r,
    steps: r.steps.map((st) => ({
      ...st,
      observedLabel: st.observedLabel === null ? null : scrub(st.observedLabel),
      error: st.error === null ? null : scrub(st.error),
      assertions: st.assertions.map((a) => ({ ...a, detail: scrub(a.detail) })),
    })),
  };
}

const RENDERERS: Record<Format, (b: RenderBundle, out: string, opts: { assetRoot: string }) => Promise<RenderedArtifact>> = {
  md: renderMarkdown,
  html: renderHtmlSite,
  pdf: renderPdf,
  docx: renderDocx,
};

/**
 * Render every selected audience/format into `<outputDir>/<version>/`. Earlier versions are never
 * touched (immutable); `<outputDir>/latest.json` points at the newest export.
 */
export async function exportDocs(ws: Workspace, snapshotId: string, opts: ExportOptions = {}): Promise<ExportOutcome> {
  const store = ws.store;
  const snapshot = store.getSnapshot(snapshotId);
  if (!snapshot) throw new DocKunError('not_found', `Unknown snapshot ${snapshotId}`);
  if (opts.rebuildSections !== false) buildSections(ws, snapshotId);
  const now = opts.now ?? new Date().toISOString();
  const outputRoot = resolve(ws.root, opts.outDir ?? ws.config.outputDir);
  const versionLabel = versionLabelFor(snapshot);
  const versionDir = join(outputRoot, versionLabel);
  const audiences = opts.audiences ?? ws.config.audiences;

  // Version selector: every snapshot of this project already exported, plus this one.
  const labels = new Set<string>([versionLabel]);
  for (const s of store.listSnapshots(ws.project.id)) if (store.listExports(s.id).length > 0) labels.add(versionLabelFor(s));

  const artifacts: ExportOutcome['artifacts'] = [];
  const withheld: ExportOutcome['withheld'] = [];
  for (const audience of audiences) {
    const formats = opts.formats?.[audience] ?? ws.config.formats[audience] ?? [];
    if (formats.length === 0) continue;
    // The page's own version links to itself, so the selector can mark it even when a branch name repeats.
    const versions = [...labels].sort().map((label) => ({ label, href: label === versionLabel ? 'index.html' : `../../../${label}/${audience}/site/index.html` }));
    const bundle = buildRenderBundle(ws, snapshotId, audience, { now, permalinkBase: opts.permalinkBase ?? null, versions });
    if (bundle.sections.length === 0) {
      for (const format of formats) withheld.push({ audience, format, reason: 'no verified sections for this audience' });
      continue;
    }
    for (const format of formats) {
      if (audience === 'agent' && format !== 'md') {
        withheld.push({ audience, format, reason: 'agent output supports Markdown only' });
        continue;
      }
      const previous = store
        .listExports(snapshotId)
        .find((e) => e.audience === audience && e.format === format && e.state === 'published' && existsSync(join(outputRoot, ...e.artifactPath.split('/'))));
      if (previous && !opts.replaceExisting) {
        // Re-render with the original timestamp into a scratch folder and compare bytes.
        const scratch = mkdtempSync(join(tmpdir(), 'doc-kun-recheck-'));
        try {
          const again = await RENDERERS[format]({ ...bundle, generatedAt: previous.createdAt }, scratch, { assetRoot: resolve(ws.stateDir, 'assets') });
          if (again.artifactHash === previous.artifactHash) {
            artifacts.push({ ...again, audience, record: previous });
          } else {
            withheld.push({ audience, format, reason: `version ${versionLabel} is already published with different content; published versions are immutable (export with replaceExisting to overwrite)` });
          }
        } catch (err) {
          if (!(err instanceof DocKunError && err.code === 'verification_failed')) throw err;
          withheld.push({ audience, format, reason: err.message });
        } finally {
          rmSync(scratch, { recursive: true, force: true });
        }
        continue;
      }
      try {
        const art = await RENDERERS[format](bundle, versionDir, { assetRoot: resolve(ws.stateDir, 'assets') });
        const record: ExportRecord = {
          id: stableId('exp', { snapshotId, audience, format, artifactHash: art.artifactHash }),
          snapshotId,
          audience,
          format,
          artifactPath: `${versionLabel}/${art.artifactPath}`,
          artifactHash: art.artifactHash,
          sectionIds: bundle.sections.map((s) => s.id),
          createdAt: now,
          state: 'published',
        };
        store.putExport(record);
        artifacts.push({ ...art, audience, record });
      } catch (err) {
        if (err instanceof DocKunError && err.code === 'verification_failed') {
          withheld.push({ audience, format, reason: err.message });
          continue;
        }
        throw err;
      }
    }
  }
  if (artifacts.length > 0) {
    atomicWrite(
      join(outputRoot, 'latest.json'),
      `${JSON.stringify({ version: versionLabel, snapshotId, commitSha: snapshot.commitSha, ref: snapshot.ref, dirty: snapshot.dirty, exportedAt: now }, null, 2)}\n`,
    );
  }
  return { versionLabel, outputRoot, artifacts, withheld };
}
