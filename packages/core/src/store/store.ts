import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import {
  Approval,
  CaptureAsset,
  Claim,
  Coverage,
  DocKunError,
  DocSection,
  Evidence,
  ExportRecord,
  GraphEdge,
  GraphNode,
  Job,
  JobEvent,
  Journey,
  JourneyRun,
  Project,
  ProviderRun,
  Snapshot,
  UpdatePlan,
  Verification,
  sha256,
} from '@doc-kun/contracts';
import type { z } from 'zod';
import { MIGRATIONS } from './migrations.js';

export interface SnapshotFile {
  path: string;
  contentHash: string;
  gitBlobSha: string | null;
  bytes: number;
  language: string;
}

/**
 * Single-writer SQLite evidence store. All records are validated with the shared Zod
 * contracts on write and on read; unknown/malformed rows raise instead of leaking through.
 */
export class Store {
  readonly db: DatabaseSync;

  private constructor(db: DatabaseSync) {
    this.db = db;
  }

  static open(path: string): Store {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    const db = new DatabaseSync(path);
    db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    const store = new Store(db);
    store.migrate();
    return store;
  }

  close(): void {
    this.db.close();
  }

  private migrate(): void {
    this.db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)');
    const applied = new Set(
      (this.db.prepare('SELECT version FROM schema_migrations').all() as Array<{ version: number }>).map((r) => r.version),
    );
    for (const migration of MIGRATIONS) {
      if (applied.has(migration.version)) continue;
      this.transaction(() => {
        this.db.exec(migration.sql);
        this.db
          .prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
          .run(migration.version, migration.name, new Date().toISOString());
      });
    }
  }

  /** Run `fn` atomically. Nested calls use savepoints. */
  transaction<T>(fn: () => T): T {
    const depth = this.txDepth++;
    const name = `sp_${depth}`;
    this.db.exec(depth === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${name}`);
    try {
      const result = fn();
      this.db.exec(depth === 0 ? 'COMMIT' : `RELEASE ${name}`);
      return result;
    } catch (error) {
      this.db.exec(depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${name}; RELEASE ${name}`);
      throw error;
    } finally {
      this.txDepth--;
    }
  }
  private txDepth = 0;

  // ---------- generic helpers ----------
  private parseRows<S extends z.ZodType>(schema: S, rows: unknown[]): Array<z.infer<S>> {
    return rows.map((row) => this.parseJson(schema, (row as { json: string }).json));
  }

  private parseJson<S extends z.ZodType>(schema: S, json: string): z.infer<S> {
    const result = schema.safeParse(JSON.parse(json));
    if (!result.success) {
      throw new DocKunError('internal', `Stored record failed validation: ${result.error.message.slice(0, 500)}`);
    }
    return result.data;
  }

  private all(sql: string, ...params: SQLInputValue[]): unknown[] {
    return this.db.prepare(sql).all(...params);
  }

  private get(sql: string, ...params: SQLInputValue[]): unknown {
    return this.db.prepare(sql).get(...params);
  }

  // ---------- projects ----------
  putProject(project: Project): void {
    const p = Project.parse(project);
    this.db
      .prepare('INSERT INTO projects (id, name, root_path, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name')
      .run(p.id, p.name, p.rootPath, p.createdAt);
  }

  getProject(id: string): Project | null {
    const row = this.get('SELECT id, name, root_path AS rootPath, created_at AS createdAt FROM projects WHERE id = ?', id);
    return row ? Project.parse({ ...(row as object) }) : null;
  }

  listProjects(): Project[] {
    return this.all('SELECT id, name, root_path AS rootPath, created_at AS createdAt FROM projects ORDER BY created_at').map((r) =>
      Project.parse({ ...(r as object) }),
    );
  }

  // ---------- snapshots / coverage / files ----------
  putSnapshot(snapshot: Snapshot, coverage: Coverage): void {
    const s = Snapshot.parse(snapshot);
    const c = Coverage.parse(coverage);
    this.transaction(() => {
      this.db.prepare('INSERT OR REPLACE INTO coverage (id, json) VALUES (?, ?)').run(c.id, JSON.stringify(c));
      this.db
        .prepare(
          'INSERT OR IGNORE INTO snapshots (id, project_id, commit_sha, ref, dirty, tree_hash, coverage_id, created_at, json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(s.id, s.projectId, s.commitSha, s.ref, s.dirty ? 1 : 0, s.treeHash, s.coverageId, s.createdAt, JSON.stringify(s));
      // A snapshot is recorded once. The one exception: a snapshot from before refKind existed
      // learns its ref kind on a rescan, but only while nothing was published under its label.
      const stored = this.getSnapshot(s.id);
      if (stored && !stored.refKind && s.refKind && stored.ref === s.ref && this.listExports(s.id).length === 0)
        this.db.prepare('UPDATE snapshots SET json = ? WHERE id = ?').run(JSON.stringify({ ...stored, refKind: s.refKind }), s.id);
    });
  }

  getSnapshot(id: string): Snapshot | null {
    const row = this.get('SELECT json FROM snapshots WHERE id = ?', id) as { json: string } | undefined;
    return row ? this.parseJson(Snapshot, row.json) : null;
  }

  listSnapshots(projectId: string): Snapshot[] {
    return this.parseRows(Snapshot, this.all('SELECT json FROM snapshots WHERE project_id = ? ORDER BY created_at', projectId));
  }

  getCoverage(id: string): Coverage | null {
    const row = this.get('SELECT json FROM coverage WHERE id = ?', id) as { json: string } | undefined;
    return row ? this.parseJson(Coverage, row.json) : null;
  }

  putBlob(content: Buffer): string {
    const hash = sha256(content);
    this.db.prepare('INSERT OR IGNORE INTO blobs (hash, content) VALUES (?, ?)').run(hash, content);
    return hash;
  }

  getBlob(hash: string): Buffer | null {
    const row = this.get('SELECT content FROM blobs WHERE hash = ?', hash) as { content: Uint8Array } | undefined;
    return row ? Buffer.from(row.content) : null;
  }

  putFile(snapshotId: string, file: SnapshotFile): void {
    this.db
      .prepare('INSERT OR REPLACE INTO files (snapshot_id, path, content_hash, git_blob_sha, bytes, language) VALUES (?, ?, ?, ?, ?, ?)')
      .run(snapshotId, file.path, file.contentHash, file.gitBlobSha, file.bytes, file.language);
  }

  listFiles(snapshotId: string): SnapshotFile[] {
    return this.all(
      'SELECT path, content_hash AS contentHash, git_blob_sha AS gitBlobSha, bytes, language FROM files WHERE snapshot_id = ? ORDER BY path',
      snapshotId,
    ) as unknown as SnapshotFile[];
  }

  getFile(snapshotId: string, path: string): SnapshotFile | null {
    const row = this.get(
      'SELECT path, content_hash AS contentHash, git_blob_sha AS gitBlobSha, bytes, language FROM files WHERE snapshot_id = ? AND path = ?',
      snapshotId,
      path,
    );
    return (row as SnapshotFile | undefined) ?? null;
  }

  readFileText(snapshotId: string, path: string): string | null {
    const file = this.getFile(snapshotId, path);
    if (!file) return null;
    return this.getBlob(file.contentHash)?.toString('utf8') ?? null;
  }

  // ---------- evidence ----------
  putEvidence(evidence: Evidence): void {
    const e = Evidence.parse(evidence);
    // Enrich legacy commit records on an explicit rescan without replacing evidence bytes.
    if (e.kind==='commit' && e.revision) {
      this.db.prepare("UPDATE evidence SET json=json_set(json,'$.revision',json(?)) WHERE id=? AND snapshot_id=? AND content_hash=? AND json_extract(json,'$.revision') IS NULL")
        .run(JSON.stringify(e.revision),e.id,e.snapshotId,e.contentHash);
    }
    this.db
      .prepare('INSERT OR IGNORE INTO evidence (id, snapshot_id, kind, path, line_start, line_end, content_hash, json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(e.id, e.snapshotId, e.kind, e.locator.path ?? null, e.locator.lineStart ?? null, e.locator.lineEnd ?? null, e.contentHash, JSON.stringify(e));
  }

  getEvidence(id: string): Evidence | null {
    const row = this.get('SELECT json FROM evidence WHERE id = ?', id) as { json: string } | undefined;
    return row ? this.parseJson(Evidence, row.json) : null;
  }

  fileEvidence(snapshotId: string, path: string): Evidence | undefined {
    return this.parseRows(Evidence, this.all(
      "SELECT json FROM evidence WHERE snapshot_id = ? AND path = ? AND kind = 'source' AND line_start IS NULL LIMIT 1",
      snapshotId, path,
    ))[0];
  }

  listEvidence(snapshotId: string, kind?: string): Evidence[] {
    return kind
      ? this.parseRows(Evidence, this.all('SELECT json FROM evidence WHERE snapshot_id = ? AND kind = ? ORDER BY path, line_start, id', snapshotId, kind))
      : this.parseRows(Evidence, this.all('SELECT json FROM evidence WHERE snapshot_id = ? ORDER BY kind, path, line_start, id', snapshotId));
  }

  // ---------- claims / verifications ----------
  putClaim(claim: Claim): void {
    const c = Claim.parse(claim);
    this.transaction(() => {
      this.db
        .prepare('INSERT OR REPLACE INTO claims (id, snapshot_id, subject_id, status, run_id, json) VALUES (?, ?, ?, ?, ?, ?)')
        .run(c.id, c.scopeSnapshotId, c.subjectId, c.status, c.generatedByRunId, JSON.stringify(c));
      this.db.prepare('DELETE FROM claim_evidence WHERE claim_id = ?').run(c.id);
      const insert = this.db.prepare('INSERT OR IGNORE INTO claim_evidence (claim_id, evidence_id) VALUES (?, ?)');
      for (const ev of c.evidenceIds) insert.run(c.id, ev);
    });
  }

  /** Remove claims (and their links/verifications) produced by one run, e.g. before a deterministic re-index. */
  deleteClaimsByRun(snapshotId: string, runId: string): number {
    return this.transaction(() => {
      const ids = (this.all('SELECT id FROM claims WHERE snapshot_id = ? AND run_id = ?', snapshotId, runId) as Array<{ id: string }>).map((r) => r.id);
      const delEv = this.db.prepare('DELETE FROM claim_evidence WHERE claim_id = ?');
      const delVer = this.db.prepare('DELETE FROM verifications WHERE claim_id = ?');
      for (const id of ids) {
        delEv.run(id);
        delVer.run(id);
      }
      this.db.prepare('DELETE FROM claims WHERE snapshot_id = ? AND run_id = ?').run(snapshotId, runId);
      return ids.length;
    });
  }

  getClaim(id: string): Claim | null {
    const row = this.get('SELECT json FROM claims WHERE id = ?', id) as { json: string } | undefined;
    return row ? this.parseJson(Claim, row.json) : null;
  }

  listClaims(snapshotId: string, status?: string): Claim[] {
    return status
      ? this.parseRows(Claim, this.all('SELECT json FROM claims WHERE snapshot_id = ? AND status = ? ORDER BY subject_id, id', snapshotId, status))
      : this.parseRows(Claim, this.all('SELECT json FROM claims WHERE snapshot_id = ? ORDER BY subject_id, id', snapshotId));
  }

  putVerification(v: Verification): void {
    const parsed = Verification.parse(v);
    this.db.prepare('INSERT OR REPLACE INTO verifications (id, claim_id, json) VALUES (?, ?, ?)').run(parsed.id, parsed.claimId, JSON.stringify(parsed));
  }

  listVerifications(claimId: string): Verification[] {
    return this.parseRows(Verification, this.all('SELECT json FROM verifications WHERE claim_id = ? ORDER BY id', claimId));
  }

  // ---------- graph ----------
  putGraph(nodes: GraphNode[], edges: GraphEdge[]): void {
    this.transaction(() => {
      const insNode = this.db.prepare('INSERT OR IGNORE INTO graph_nodes (id, snapshot_id, kind, stable_key, json) VALUES (?, ?, ?, ?, ?)');
      for (const node of nodes) {
        const n = GraphNode.parse(node);
        insNode.run(n.id, n.snapshotId, n.kind, n.stableKey, JSON.stringify(n));
      }
      const insEdge = this.db.prepare('INSERT OR IGNORE INTO graph_edges (id, snapshot_id, from_id, to_id, relation, status, json) VALUES (?, ?, ?, ?, ?, ?, ?)');
      const snapOf = this.db.prepare('SELECT snapshot_id AS s FROM graph_nodes WHERE id = ?');
      for (const edge of edges) {
        const e = GraphEdge.parse(edge);
        const from = snapOf.get(e.from) as { s: string } | undefined;
        const to = snapOf.get(e.to) as { s: string } | undefined;
        if (!from || !to) throw new DocKunError('invalid_input', `Edge ${e.id} references unknown node`);
        if (e.relation !== 'supersedes' && (from.s !== e.snapshotId || to.s !== e.snapshotId)) {
          throw new DocKunError('invalid_input', `Edge ${e.id} crosses snapshots; only "supersedes" may`);
        }
        insEdge.run(e.id, e.snapshotId, e.from, e.to, e.relation, e.status, JSON.stringify(e));
      }
    });
  }

  listNodes(snapshotId: string, kind?: string): GraphNode[] {
    return kind
      ? this.parseRows(GraphNode, this.all('SELECT json FROM graph_nodes WHERE snapshot_id = ? AND kind = ? ORDER BY stable_key', snapshotId, kind))
      : this.parseRows(GraphNode, this.all('SELECT json FROM graph_nodes WHERE snapshot_id = ? ORDER BY kind, stable_key', snapshotId));
  }

  getNode(id: string): GraphNode | null {
    const row = this.get('SELECT json FROM graph_nodes WHERE id = ?', id) as { json: string } | undefined;
    return row ? this.parseJson(GraphNode, row.json) : null;
  }

  listEdges(snapshotId: string): GraphEdge[] {
    return this.parseRows(GraphEdge, this.all('SELECT json FROM graph_edges WHERE snapshot_id = ? ORDER BY relation, from_id, to_id', snapshotId));
  }

  edgesFrom(nodeId: string): GraphEdge[] {
    return this.parseRows(GraphEdge, this.all('SELECT json FROM graph_edges WHERE from_id = ? ORDER BY id', nodeId));
  }

  edgesTo(nodeId: string): GraphEdge[] {
    return this.parseRows(GraphEdge, this.all('SELECT json FROM graph_edges WHERE to_id = ? ORDER BY id', nodeId));
  }

  // ---------- journeys / runs / assets ----------
  putJourney(journey: Journey): void {
    const j = Journey.parse(journey);
    this.db.prepare('INSERT OR REPLACE INTO journeys (id, snapshot_id, stable_key, json) VALUES (?, ?, ?, ?)').run(j.id, j.snapshotId, j.stableKey, JSON.stringify(j));
  }

  listJourneys(snapshotId: string): Journey[] {
    return this.parseRows(Journey, this.all('SELECT json FROM journeys WHERE snapshot_id = ? ORDER BY stable_key', snapshotId));
  }

  putJourneyRun(run: JourneyRun, assets: CaptureAsset[]): void {
    const r = JourneyRun.parse(run);
    this.transaction(() => {
      this.db
        .prepare('INSERT OR REPLACE INTO journey_runs (id, journey_id, snapshot_id, status, json) VALUES (?, ?, ?, ?, ?)')
        .run(r.id, r.journeyId, r.snapshotId, r.status, JSON.stringify(r));
      for (const asset of assets) {
        const a = CaptureAsset.parse(asset);
        if (a.snapshotId !== r.snapshotId) throw new DocKunError('invalid_input', 'Capture asset snapshot differs from its run snapshot');
        this.db
          .prepare('INSERT OR REPLACE INTO assets (id, snapshot_id, journey_run_id, status, json) VALUES (?, ?, ?, ?, ?)')
          .run(a.id, a.snapshotId, a.journeyRunId, a.status, JSON.stringify(a));
      }
    });
  }

  listJourneyRuns(snapshotId: string): JourneyRun[] {
    return this.parseRows(JourneyRun, this.all('SELECT json FROM journey_runs WHERE snapshot_id = ? ORDER BY id', snapshotId));
  }

  listAssets(snapshotId: string): CaptureAsset[] {
    return this.parseRows(CaptureAsset, this.all('SELECT json FROM assets WHERE snapshot_id = ? ORDER BY id', snapshotId));
  }

  getAsset(id: string): CaptureAsset | null {
    const row = this.get('SELECT json FROM assets WHERE id = ?', id) as { json: string } | undefined;
    return row ? this.parseJson(CaptureAsset, row.json) : null;
  }

  // ---------- sections / exports ----------
  putSection(section: DocSection): void {
    const s = DocSection.parse(section);
    this.transaction(() => {
      this.db
        .prepare('INSERT OR REPLACE INTO doc_sections (id, snapshot_id, stable_key, audience, state, json) VALUES (?, ?, ?, ?, ?, ?)')
        .run(s.id, s.snapshotId, s.stableKey, s.audience, s.publicationState, JSON.stringify(s));
      this.db.prepare('DELETE FROM section_dependencies WHERE section_id = ?').run(s.id);
      const ins = this.db.prepare('INSERT OR IGNORE INTO section_dependencies (section_id, dependency_key) VALUES (?, ?)');
      for (const dep of s.dependencyIds) ins.run(s.id, dep);
    });
  }

  deleteSections(snapshotId: string): void {
    this.transaction(() => {
      this.db.prepare('DELETE FROM section_dependencies WHERE section_id IN (SELECT id FROM doc_sections WHERE snapshot_id = ?)').run(snapshotId);
      this.db.prepare('DELETE FROM doc_sections WHERE snapshot_id = ?').run(snapshotId);
    });
  }

  /** Sections (any snapshot) depending on one of the given keys; used for impact analysis. */
  sectionsDependingOn(snapshotId: string, keys: string[]): DocSection[] {
    if (keys.length === 0) return [];
    const wanted = new Set(keys);
    return this.listSections(snapshotId).filter((s) => s.dependencyIds.some((d) => wanted.has(d)));
  }

  listSections(snapshotId: string, audience?: string): DocSection[] {
    return audience
      ? this.parseRows(DocSection, this.all('SELECT json FROM doc_sections WHERE snapshot_id = ? AND audience = ? ORDER BY stable_key', snapshotId, audience))
      : this.parseRows(DocSection, this.all('SELECT json FROM doc_sections WHERE snapshot_id = ? ORDER BY audience, stable_key', snapshotId));
  }

  putExport(record: ExportRecord): void {
    const e = ExportRecord.parse(record);
    this.db
      .prepare('INSERT OR REPLACE INTO exports (id, snapshot_id, audience, format, state, json) VALUES (?, ?, ?, ?, ?, ?)')
      .run(e.id, e.snapshotId, e.audience, e.format, e.state, JSON.stringify(e));
  }

  listExports(snapshotId?: string): ExportRecord[] {
    return snapshotId
      ? this.parseRows(ExportRecord, this.all('SELECT json FROM exports WHERE snapshot_id = ? ORDER BY id', snapshotId))
      : this.parseRows(ExportRecord, this.all('SELECT json FROM exports ORDER BY id'));
  }

  // ---------- provider runs / cache ----------
  putProviderRun(run: ProviderRun): void {
    const r = ProviderRun.parse(run);
    this.db.prepare('INSERT OR REPLACE INTO provider_runs (id, snapshot_id, json) VALUES (?, ?, ?)').run(r.id, r.snapshotId, JSON.stringify(r));
  }

  listProviderRuns(snapshotId?: string): ProviderRun[] {
    return snapshotId
      ? this.parseRows(ProviderRun, this.all('SELECT json FROM provider_runs WHERE snapshot_id = ? ORDER BY id', snapshotId))
      : this.parseRows(ProviderRun, this.all('SELECT json FROM provider_runs ORDER BY id'));
  }

  getCached(cacheKey: string): { providerRunId: string; json: string } | null {
    const row = this.get('SELECT provider_run_id AS providerRunId, json FROM provider_cache WHERE cache_key = ?', cacheKey);
    return (row as { providerRunId: string; json: string } | undefined) ?? null;
  }

  putCached(cacheKey: string, providerRunId: string, json: string): void {
    this.db.prepare('INSERT OR REPLACE INTO provider_cache (cache_key, provider_run_id, json) VALUES (?, ?, ?)').run(cacheKey, providerRunId, json);
  }

  // ---------- jobs ----------
  putJob(job: Job): void {
    const j = Job.parse(job);
    this.db.prepare('INSERT OR REPLACE INTO jobs (id, project_id, kind, stage, json) VALUES (?, ?, ?, ?, ?)').run(j.id, j.projectId, j.kind, j.stage, JSON.stringify(j));
  }

  getJob(id: string): Job | null {
    const row = this.get('SELECT json FROM jobs WHERE id = ?', id) as { json: string } | undefined;
    return row ? this.parseJson(Job, row.json) : null;
  }

  listJobs(projectId: string): Job[] {
    return this.parseRows(Job, this.all('SELECT json FROM jobs WHERE project_id = ? ORDER BY rowid', projectId));
  }

  appendJobEvent(event: JobEvent): void {
    const e = JobEvent.parse(event);
    this.db.prepare('INSERT INTO job_events (job_id, seq, json) VALUES (?, ?, ?)').run(e.jobId, e.seq, JSON.stringify(e));
  }

  listJobEvents(jobId: string, afterSeq = -1): JobEvent[] {
    return this.parseRows(JobEvent, this.all('SELECT json FROM job_events WHERE job_id = ? AND seq > ? ORDER BY seq', jobId, afterSeq));
  }

  // ---------- plans / approvals ----------
  putUpdatePlan(plan: UpdatePlan): void {
    const p = UpdatePlan.parse(plan);
    this.db.prepare('INSERT OR REPLACE INTO update_plans (id, project_id, json) VALUES (?, ?, ?)').run(p.id, p.projectId, JSON.stringify(p));
  }

  listUpdatePlans(projectId: string): UpdatePlan[] {
    return this.parseRows(UpdatePlan, this.all('SELECT json FROM update_plans WHERE project_id = ? ORDER BY rowid', projectId));
  }

  getUpdatePlan(id: string): UpdatePlan | null {
    const row = this.get('SELECT json FROM update_plans WHERE id = ?', id) as { json: string } | undefined;
    return row ? this.parseJson(UpdatePlan, row.json) : null;
  }

  putApproval(approval: Approval): void {
    const a = Approval.parse(approval);
    this.db.prepare('INSERT OR REPLACE INTO approvals (id, project_id, action, json) VALUES (?, ?, ?, ?)').run(a.id, a.projectId, a.action, JSON.stringify(a));
  }

  getApproval(id: string): Approval | null {
    const row = this.get('SELECT json FROM approvals WHERE id = ?', id) as { json: string } | undefined;
    return row ? this.parseJson(Approval, row.json) : null;
  }
}
