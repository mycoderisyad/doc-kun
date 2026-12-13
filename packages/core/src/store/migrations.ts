/** Numbered, append-only migrations. Never edit a released migration; add a new one. */
export const MIGRATIONS: Array<{ version: number; name: string; sql: string }> = [
  {
    version: 1,
    name: 'initial evidence graph',
    sql: `
CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  root_path TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE coverage (
  id TEXT PRIMARY KEY,
  json TEXT NOT NULL
);
CREATE TABLE snapshots (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  commit_sha TEXT,
  ref TEXT,
  dirty INTEGER NOT NULL,
  tree_hash TEXT NOT NULL,
  coverage_id TEXT NOT NULL REFERENCES coverage(id),
  created_at TEXT NOT NULL,
  json TEXT NOT NULL
);
CREATE INDEX snapshots_project ON snapshots(project_id);
CREATE TABLE blobs (
  hash TEXT PRIMARY KEY,
  content BLOB NOT NULL
);
CREATE TABLE files (
  snapshot_id TEXT NOT NULL REFERENCES snapshots(id),
  path TEXT NOT NULL,
  content_hash TEXT NOT NULL REFERENCES blobs(hash),
  git_blob_sha TEXT,
  bytes INTEGER NOT NULL,
  language TEXT NOT NULL,
  PRIMARY KEY (snapshot_id, path)
);
CREATE TABLE evidence (
  id TEXT PRIMARY KEY,
  snapshot_id TEXT NOT NULL REFERENCES snapshots(id),
  kind TEXT NOT NULL,
  path TEXT,
  line_start INTEGER,
  line_end INTEGER,
  content_hash TEXT NOT NULL,
  json TEXT NOT NULL
);
CREATE INDEX evidence_snapshot ON evidence(snapshot_id);
CREATE INDEX evidence_hash ON evidence(content_hash);
CREATE TABLE claims (
  id TEXT PRIMARY KEY,
  snapshot_id TEXT NOT NULL REFERENCES snapshots(id),
  subject_id TEXT NOT NULL,
  status TEXT NOT NULL,
  run_id TEXT NOT NULL,
  json TEXT NOT NULL
);
CREATE INDEX claims_snapshot ON claims(snapshot_id);
CREATE INDEX claims_subject ON claims(subject_id);
CREATE TABLE claim_evidence (
  claim_id TEXT NOT NULL REFERENCES claims(id),
  evidence_id TEXT NOT NULL REFERENCES evidence(id),
  PRIMARY KEY (claim_id, evidence_id)
);
CREATE TABLE verifications (
  id TEXT PRIMARY KEY,
  claim_id TEXT NOT NULL REFERENCES claims(id),
  json TEXT NOT NULL
);
CREATE INDEX verifications_claim ON verifications(claim_id);
CREATE TABLE graph_nodes (
  id TEXT PRIMARY KEY,
  snapshot_id TEXT NOT NULL REFERENCES snapshots(id),
  kind TEXT NOT NULL,
  stable_key TEXT NOT NULL,
  json TEXT NOT NULL
);
CREATE INDEX graph_nodes_snapshot ON graph_nodes(snapshot_id);
CREATE INDEX graph_nodes_stable ON graph_nodes(stable_key);
CREATE TABLE graph_edges (
  id TEXT PRIMARY KEY,
  snapshot_id TEXT NOT NULL REFERENCES snapshots(id),
  from_id TEXT NOT NULL REFERENCES graph_nodes(id),
  to_id TEXT NOT NULL REFERENCES graph_nodes(id),
  relation TEXT NOT NULL,
  status TEXT NOT NULL,
  json TEXT NOT NULL
);
CREATE INDEX graph_edges_from ON graph_edges(from_id);
CREATE INDEX graph_edges_to ON graph_edges(to_id);
CREATE TABLE journeys (
  id TEXT PRIMARY KEY,
  snapshot_id TEXT NOT NULL REFERENCES snapshots(id),
  stable_key TEXT NOT NULL,
  json TEXT NOT NULL
);
CREATE TABLE journey_runs (
  id TEXT PRIMARY KEY,
  journey_id TEXT NOT NULL REFERENCES journeys(id),
  snapshot_id TEXT NOT NULL REFERENCES snapshots(id),
  status TEXT NOT NULL,
  json TEXT NOT NULL
);
CREATE TABLE assets (
  id TEXT PRIMARY KEY,
  snapshot_id TEXT NOT NULL REFERENCES snapshots(id),
  journey_run_id TEXT REFERENCES journey_runs(id),
  status TEXT NOT NULL,
  json TEXT NOT NULL
);
CREATE TABLE doc_sections (
  id TEXT PRIMARY KEY,
  snapshot_id TEXT NOT NULL REFERENCES snapshots(id),
  stable_key TEXT NOT NULL,
  audience TEXT NOT NULL,
  state TEXT NOT NULL,
  json TEXT NOT NULL
);
CREATE INDEX doc_sections_snapshot ON doc_sections(snapshot_id);
CREATE TABLE section_dependencies (
  section_id TEXT NOT NULL REFERENCES doc_sections(id),
  dependency_key TEXT NOT NULL,
  PRIMARY KEY (section_id, dependency_key)
);
CREATE INDEX section_dependencies_key ON section_dependencies(dependency_key);
CREATE TABLE exports (
  id TEXT PRIMARY KEY,
  snapshot_id TEXT NOT NULL REFERENCES snapshots(id),
  audience TEXT NOT NULL,
  format TEXT NOT NULL,
  state TEXT NOT NULL,
  json TEXT NOT NULL
);
CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  kind TEXT NOT NULL,
  stage TEXT NOT NULL,
  json TEXT NOT NULL
);
CREATE INDEX jobs_stage ON jobs(stage);
CREATE TABLE job_events (
  job_id TEXT NOT NULL REFERENCES jobs(id),
  seq INTEGER NOT NULL,
  json TEXT NOT NULL,
  PRIMARY KEY (job_id, seq)
);
CREATE TABLE provider_runs (
  id TEXT PRIMARY KEY,
  snapshot_id TEXT NOT NULL REFERENCES snapshots(id),
  json TEXT NOT NULL
);
CREATE TABLE provider_cache (
  cache_key TEXT PRIMARY KEY,
  provider_run_id TEXT NOT NULL,
  json TEXT NOT NULL
);
CREATE TABLE update_plans (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  json TEXT NOT NULL
);
CREATE TABLE approvals (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  action TEXT NOT NULL,
  json TEXT NOT NULL
);
`,
  },
];
