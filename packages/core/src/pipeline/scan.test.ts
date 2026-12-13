import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupInventoryFixture, type FixtureRepo } from '../../../../scripts/fixture-setup.ts';
import { timeline } from './timeline.js';
import { Git } from '../ingestion/git.js';
import { diffCommits } from '../ingestion/history.js';
import { verifyCandidate } from '../evidence/verifier.js';
import { executeScan, planScan, type ScanOutcome } from './scan.js';
import { openWorkspace, type Workspace } from './workspace.js';

let tmp: string;
let fixture: FixtureRepo;
let ws: Workspace;
let v1: ScanOutcome;
let v11: ScanOutcome;

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'doc-kun-scan-'));
  fixture = setupInventoryFixture({ dir: join(tmp, 'repo') });
  ws = openWorkspace(join(tmp, 'repo'));
  v1 = await executeScan(ws, await planScan(ws, { kind: 'local', path: fixture.repoPath, ref: 'v1.0.0' }));
  v11 = await executeScan(ws, await planScan(ws, { kind: 'local', path: fixture.repoPath, ref: 'v1.1.0' }));
}, 120_000);

afterAll(() => {
  ws?.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe('scan of the inventory fixture', () => {
  it('captures reachable parents and keeps later branch tips out of earlier versions', () => {
    const commits = ws.store.listEvidence(v11.snapshot.id,'commit');
    expect(commits.find(e => e.locator.commitSha === v11.snapshot.commitSha)?.revision?.parents.length).toBeGreaterThan(0);
    expect(ws.store.listEvidence(v1.snapshot.id,'commit').some(e=>e.locator.commitSha===v11.snapshot.commitSha)).toBe(false);
  });

  it('describes test examples and commands without claiming execution',()=>{
    const rows=ws.store.listClaims(v11.snapshot.id,'observed');
    expect(rows.some(c=>c.statement.includes('at least 1') && c.statement.includes('expects'))).toBe(true);
    expect(rows.some(c=>c.statement.includes('pnpm install'))).toBe(true);
  });

  it('projects real Git ancestry and links merged PRs without exposing bodies',()=>{
    const snapshotId=v11.snapshot.id;
    const commit=ws.store.listEvidence(snapshotId,'commit')[0]!;
    ws.store.putEvidence({...commit,id:'ev_testpr001',kind:'pr',locator:{externalId:'pr:3',externalUrl:'https://github.com/org/repo/pull/3'},
      excerpt:'PR #3: Update\nmerged_at: 2026-01-01\nmerge_commit_sha: '+commit.locator.commitSha+'\nprivate content'});
    ws.store.putEvidence({...commit,id:'ev_testissue001',kind:'issue',locator:{externalId:'issue:9',externalUrl:'https://example.com'},
      excerpt:'Issue #9: Report [open]\nprivate content'});
    const result=timeline(ws.store,snapshotId);
    expect(result.commits[0]?.sha).toBe(v11.snapshot.commitSha);
    expect(result.activity.find(a=>a.kind==='pr')?.merge).toBe(commit.locator.commitSha);
    expect(result.activity.find(a=>a.kind==='issue')?.url).toBeNull();
    expect(result.activity.map(a=>a.state)).toEqual(['Merged','Open']);
    expect(JSON.stringify(result)).not.toContain('private content');
  });

  it('reads a bare clone through its tree without scanning Git metadata',async()=>{
    const bare=join(tmp,'mirror.git');
    cpSync(join(fixture.repoPath,'.git'),bare,{recursive:true});
    await new Git(tmp).run(['config','--file',join(bare,'config'),'core.bare','true']);
    const planned=await planScan(ws,{kind:'local',path:bare,ref:'v1.1.0'});
    expect(planned.plan.commitSha).toBe(v11.snapshot.commitSha);
    expect(planned.plan.history.available).toBe(true);
    expect(planned.plan.includedFiles.map(f=>f.path)).toContain('src/inventory.ts');
    expect(planned.plan.includedFiles.every(f=>f.blobSha && !/^(HEAD|config|objects\/|hooks\/)/.test(f.path))).toBe(true);
  });

  it('pins snapshots to exact tag commits', () => {
    expect(v1.snapshot.commitSha).toBe(fixture.tags['v1.0.0']);
    expect(v1.snapshot.ref).toBe('v1.0.0');
    expect(v11.snapshot.commitSha).toBe(fixture.tags['v1.1.0']);
    expect(v1.snapshot.dirty).toBe(false);
    expect(v1.snapshot.id).not.toBe(v11.snapshot.id);
  });

  it('records whether the scanned ref is a tag or a moving branch', async () => {
    expect(v1.snapshot.refKind).toBe('tag');
    const git = new Git(fixture.repoPath);
    expect(await git.refKind('main')).toBe('branch');
    expect(await git.refKind('v1.1.0')).toBe('tag');
    expect(await git.refKind(fixture.tags['v1.0.0']!)).toBe('commit');
  });

  it('reads versioned content from Git objects, not the working tree', () => {
    expect(ws.store.readFileText(v1.snapshot.id, 'src/pages/StockEntry.tsx')).toContain('>Save</button>');
    expect(ws.store.readFileText(v11.snapshot.id, 'src/pages/StockEntry.tsx')).toContain('>Record stock</button>');
    expect(ws.store.readFileText(v1.snapshot.id, 'src/utils.ts')).not.toBeNull();
    expect(ws.store.readFileText(v11.snapshot.id, 'src/utils.ts')).toBeNull();
    expect(ws.store.readFileText(v11.snapshot.id, 'src/lib/format.ts')).not.toBeNull();
  });

  it('excludes .env and never stores the fake secret; does not follow symlinks', () => {
    const paths = ws.store.listFiles(v11.snapshot.id).map((f) => f.path);
    expect(paths).not.toContain('.env');
    expect(paths).not.toContain('link-outside');
    for (const p of paths) expect(ws.store.readFileText(v11.snapshot.id, p)).not.toContain('FAKE-FIXTURE-SECRET');
    const excluded = v11.coverage.excluded.map((e) => e.pathOrCategory);
    expect(excluded).toContain('env-files');
    expect(excluded).toContain('symlink');
  });

  it('records history with merge handling and tags', () => {
    expect(v11.coverage.commitRange.count).toBe(6);
    expect(v11.coverage.commitRange.truncated).toBe(false);
    expect(v11.coverage.limitations.join(' ')).toMatch(/merge commit/);
    const tags = ws.store.listEvidence(v11.snapshot.id, 'release').map((e) => e.locator.externalId);
    expect(tags).toEqual(expect.arrayContaining(['tag:v1.0.0', 'tag:v1.1.0']));
  });

  it('builds a static graph with observed import and call edges', () => {
    const symbols = v11.index.symbols.map((s) => s.stableKey);
    expect(symbols).toContain('symbol:src/inventory.ts#validateQuantity');
    expect(symbols).toContain('symbol:src/inventory.ts#addStock');
    const callClaims = ws.store.listClaims(v11.snapshot.id).filter((c) => c.statement.includes('calls `validateQuantity`'));
    expect(callClaims.length).toBeGreaterThan(0);
    expect(callClaims.every((c) => c.status === 'observed')).toBe(true);
  });

  it('extracts UI inventory with the actual button label per version', () => {
    const names = (o: ScanOutcome): Array<string | undefined> => o.inventory.elements.filter((e) => e.testId === 'save-stock').map((e) => e.name);
    expect(names(v1)).toEqual(['Save']);
    expect(names(v11)).toEqual(['Record stock']);
    expect(v11.inventory.routes.map((r) => r.path).sort()).toEqual(['/', '/stock']);
  });

  it('verifies every deterministic claim (no rejections)', () => {
    const why = v11.rejected.map((r) => `${r.claim.statement} => ${r.verifications.filter((v) => v.result === 'fail').map((v) => `${v.check}: ${v.detail}`).join(' | ')}`);
    expect(why).toEqual([]);
    expect(v11.claims.rejected).toBe(0);
    expect(v11.claims.observed).toBeGreaterThan(20);
  });

  it('rejects an invalid ref', async () => {
    await expect(planScan(ws, { kind: 'local', path: fixture.repoPath, ref: 'v9.9.9' })).rejects.toThrow(/does not resolve/);
    await expect(planScan(ws, { kind: 'local', path: fixture.repoPath, ref: '--upload-pack=x' })).rejects.toThrow(/Unsafe/);
  });

  it('detects the rename between tags', async () => {
    const diff = await diffCommits(new Git(fixture.repoPath), v1.snapshot, v11.snapshot, new Date().toISOString());
    const rename = diff.changes.find((c) => c.change === 'renamed');
    expect(rename).toMatchObject({ oldPath: 'src/utils.ts', path: 'src/lib/format.ts' });
    expect(diff.changes.map((c) => c.path)).toContain('src/pages/StockEntry.tsx');
  });
});

describe('verifier negatives', () => {
  const ctx = () => ({
    store: ws.store,
    snapshotId: v11.snapshot.id,
    runId: 'test',
    origin: 'model' as const,
    knownSubjects: new Set(ws.store.listNodes(v11.snapshot.id).map((n) => n.stableKey)),
  });
  const ev = () => v11.index.symbols.find((s) => s.name === 'addStock')!.evidenceId;
  const base = () => ({ localId: 'x', subjectId: 'symbol:src/inventory.ts#addStock', evidenceIds: [ev()], scopeSnapshotId: v11.snapshot.id, category: 'structure' as const, limitations: [] });

  it('rejects an invented evidence ID', () => {
    const r = verifyCandidate({ ...base(), statement: 'addStock exists.', evidenceIds: ['ev_00000000000000000000'] }, ctx());
    expect(r.claim.status).toBe('rejected');
  });
  it('rejects a fake symbol subject', () => {
    const r = verifyCandidate({ ...base(), statement: 'deleteStock exists.', subjectId: 'symbol:src/inventory.ts#deleteStock' }, ctx());
    expect(r.claim.status).toBe('rejected');
  });
  it('rejects a quoted identifier that is not in the cited code', () => {
    const r = verifyCandidate({ ...base(), statement: '`addStock` calls `persistToServer`.' }, ctx());
    expect(r.claim.status).toBe('rejected');
  });
  it('rejects a fake UI label', () => {
    const r = verifyCandidate({ ...base(), statement: 'The page has a `Submit order` button.' }, ctx());
    expect(r.claim.status).toBe('rejected');
  });
  it('rejects a wrong snapshot scope', () => {
    const r = verifyCandidate({ ...base(), statement: '`addStock` exists.', scopeSnapshotId: v1.snapshot.id }, ctx());
    expect(r.claim.status).toBe('rejected');
  });
  it('rejects a historical claim without history evidence', () => {
    const r = verifyCandidate({ ...base(), category: 'historical', statement: '`addStock` was added to fix a bug.' }, ctx());
    expect(r.claim.status).toBe('rejected');
  });
  it('caps grounded model claims at inferred and marks behavior as not executed', () => {
    const r = verifyCandidate({ ...base(), category: 'behavior', statement: '`addStock` throws for unknown products.' }, ctx());
    expect(r.claim.status).toBe('inferred');
    expect(r.claim.limitations.join(' ')).toMatch(/not executed/);
  });
  it('withholds instructions without runtime evidence', () => {
    const r = verifyCandidate({ ...base(), category: 'instruction', statement: 'Click `addStock`.' }, ctx());
    expect(r.claim.status).toBe('unverified');
  });
  it('grounds a cited commit SHA from the evidence locator, but not an uncited one', () => {
    const commits = ws.store.listEvidence(v11.snapshot.id).filter((e) => e.kind === 'commit' && e.locator.commitSha);
    const [cited, other] = [commits[0]!, commits[1]!];
    const sha = cited.locator.commitSha!;
    const hist = { ...base(), subjectId: 'history', category: 'historical' as const, evidenceIds: [cited.id] };
    expect(verifyCandidate({ ...hist, statement: `Commit \`${sha}\` is recorded.` }, ctx()).claim.status).toBe('inferred');
    expect(verifyCandidate({ ...hist, statement: `Commit \`${sha.slice(0, 7)}\` is recorded.` }, ctx()).claim.status).toBe('inferred');
    const wrong = verifyCandidate({ ...hist, statement: `Commit \`${other.locator.commitSha!}\` is recorded.` }, ctx());
    expect(wrong.claim.status).toBe('rejected');
  });
});
