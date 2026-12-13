import { describe, expect, it } from 'vitest';
import {
  Claim,
  ClaimCandidate,
  DocKunConfig,
  Evidence,
  ExecutionGrant,
  GraphEdge,
  RepoPath,
  Snapshot,
  canonicalJson,
  stableId,
  toRepoPath,
} from './index.js';

const snap = 'snap_0123456789abcdef0123';
const ev = 'ev_0123456789abcdef0123';
const hash = 'a'.repeat(64);

describe('RepoPath', () => {
  it.each(['src/a.ts', 'a', 'dir/sub/file.tsx'])('accepts %s', (p) => {
    expect(RepoPath.safeParse(p).success).toBe(true);
  });
  it.each(['/etc/passwd', 'C:/x', 'a\\b', '../x', 'a/../b', 'a//b', './a', 'a\0b', ''])('rejects %j', (p) => {
    expect(RepoPath.safeParse(p).success).toBe(false);
  });
  it('normalizes Windows-style relative paths', () => {
    expect(toRepoPath('src\\pages\\A.tsx')).toBe('src/pages/A.tsx');
    expect(() => toRepoPath('..\\secret')).toThrow();
  });
});

describe('Evidence', () => {
  const base = {
    id: ev,
    snapshotId: snap,
    kind: 'source',
    locator: { path: 'src/a.ts', lineStart: 1, lineEnd: 3 },
    contentHash: hash,
    capturedAt: '2026-12-13T00:00:00.000Z',
    visibility: 'internal',
  } as const;
  it('round-trips', () => {
    expect(Evidence.parse(base)).toEqual(base);
  });
  it('rejects inverted line range', () => {
    expect(Evidence.safeParse({ ...base, locator: { path: 'src/a.ts', lineStart: 5, lineEnd: 2 } }).success).toBe(false);
  });
  it('rejects line span without path', () => {
    expect(Evidence.safeParse({ ...base, locator: { lineStart: 1, lineEnd: 2 } }).success).toBe(false);
  });
  it('rejects unknown fields (strict)', () => {
    expect(Evidence.safeParse({ ...base, trusted: true }).success).toBe(false);
  });
  it('rejects non-https external URLs', () => {
    expect(Evidence.safeParse({ ...base, locator: { externalUrl: 'http://x.test/a' } }).success).toBe(false);
  });
});

describe('Claim', () => {
  const candidate = {
    localId: 'c1',
    statement: 'addStock adds quantity to the product stock.',
    subjectId: 'symbol:src/inventory.ts#addStock',
    evidenceIds: [ev],
    scopeSnapshotId: snap,
    category: 'behavior',
    limitations: [],
  } as const;
  it('candidate requires evidence', () => {
    expect(ClaimCandidate.safeParse({ ...candidate, evidenceIds: [] }).success).toBe(false);
  });
  it('candidate cannot smuggle a status field', () => {
    expect(ClaimCandidate.safeParse({ ...candidate, status: 'observed' }).success).toBe(false);
  });
  it('claim parses', () => {
    const claim = { ...candidate, id: 'clm_0123456789abcdef0123', status: 'unverified', verificationIds: [], audience: ['developer'], generatedByRunId: 'r1' };
    expect(Claim.parse(claim).status).toBe('unverified');
  });
});

describe('Snapshot', () => {
  it('requires commitSha for a clean ref snapshot', () => {
    const s = {
      id: snap, projectId: '6f1c2b8e-3d4a-4b5c-9d6e-7f8091a2b3c4', commitSha: null, ref: 'v1.0.0', dirty: false,
      treeHash: hash, createdAt: '2026-12-13T00:00:00.000Z', source: 'local', coverageId: 'cov_0123456789abcdef0123',
    };
    expect(Snapshot.safeParse(s).success).toBe(false);
    expect(Snapshot.safeParse({ ...s, commitSha: 'b'.repeat(40) }).success).toBe(true);
  });
});

describe('GraphEdge', () => {
  it('rejects unknown relation', () => {
    expect(GraphEdge.safeParse({ id: 'edge_0123456789abcdef0123', snapshotId: snap, from: 'node_0123456789abcdef0123', to: 'node_0123456789abcdef0124', relation: 'resembles', status: 'observed', evidenceIds: [] }).success).toBe(false);
  });
});

describe('stable ids', () => {
  it('are deterministic and key-order independent', () => {
    expect(stableId('ev', { a: 1, b: 2 })).toBe(stableId('ev', { b: 2, a: 1 }));
    expect(stableId('ev', { a: 1 })).not.toBe(stableId('ev', { a: 2 }));
    expect(canonicalJson({ b: [2, { d: 1, c: undefined }], a: 'x' })).toBe('{"a":"x","b":[2,{"d":1}]}');
  });
});

describe('ExecutionGrant', () => {
  const grant = {
    id: 'appr_0123456789abcdef0123', baseUrl: 'http://127.0.0.1:5174', allowedRouteIds: ['stock'], allowedRoutes: { stock: '/stock' }, allowMutation: true,
    timeoutMs: 60000, approvedBy: 'cli', approvedAt: '2026-12-13T00:00:00.000Z', expiresAt: '2026-12-13T01:00:00.000Z',
  };
  it('accepts loopback', () => {
    expect(ExecutionGrant.safeParse(grant).success).toBe(true);
  });
  it('rejects non-loopback hosts', () => {
    expect(ExecutionGrant.safeParse({ ...grant, baseUrl: 'http://example.com' }).success).toBe(false);
  });
  it('rejects missing allowedRoutes', () => {
    const { allowedRoutes: _omitted, ...withoutRoutes } = grant;
    expect(ExecutionGrant.safeParse(withoutRoutes).success).toBe(false);
  });
});

describe('DocKunConfig', () => {
  it('applies defaults', () => {
    const cfg = DocKunConfig.parse({ schemaVersion: 1, projectName: 'Inventory', source: { kind: 'local', path: '.' }, audiences: ['user'], formats: { user: ['pdf'] } });
    expect(cfg.ai.model).toBe('subq-savant-1.4');
    expect(cfg.permissions.remoteModel).toBe('ask');
  });
  it('rejects formats for an unselected audience', () => {
    expect(DocKunConfig.safeParse({ schemaVersion: 1, projectName: 'X', source: { kind: 'local', path: '.' }, audiences: ['user'], formats: { developer: ['md'] } }).success).toBe(false);
  });
  it('rejects unknown keys such as an apiKey', () => {
    expect(DocKunConfig.safeParse({ schemaVersion: 1, projectName: 'X', source: { kind: 'local', path: '.' }, audiences: ['user'], formats: { user: ['md'] }, apiKey: 'sk-x' }).success).toBe(false);
  });
});
