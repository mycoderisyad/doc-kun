import { describe, expect, it } from 'vitest';
import type { Snapshot } from '@doc-kun/contracts';
import { buildTsIndex } from './ts-index.js';

const snapshot: Snapshot = {
  id: 'snap_tsindexunit',
  projectId: '00000000-0000-4000-8000-000000000000',
  commitSha: null,
  ref: null,
  dirty: true,
  treeHash: '0'.repeat(64),
  createdAt: '2026-12-13T00:00:00.000Z',
  source: 'local',
  coverageId: 'cov_tsindexunit',
};

const source = [
  'export const LIMIT = 3;',
  'let counter: number;',
  'var legacy = 1;',
  'export let current = 0;',
  '',
].join('\n');

describe('buildTsIndex variable declarations', () => {
  const index = buildTsIndex(snapshot, [{ path: 'src/vars.ts', content: source }], new Map(), snapshot.createdAt);
  const kinds = new Map(index.symbols.map((s) => [s.name, s.kind]));
  const statements = index.candidates.map((c) => c.statement);

  it('labels const declarations as const and let/var declarations as variables', () => {
    expect(kinds.get('LIMIT')).toBe('const');
    expect(kinds.get('counter')).toBe('variable');
    expect(kinds.get('legacy')).toBe('variable');
    expect(kinds.get('current')).toBe('variable');
  });

  it('does not describe a let declaration as a const in claims', () => {
    expect(statements).toContain('`src/vars.ts` declares variable `let counter: number`.');
    expect(statements).toContain('`src/vars.ts` exports variable `let current`.');
    expect(statements).toContain('`src/vars.ts` exports const `const LIMIT`.');
    expect(statements.some((s) => /const `(let|var) /.test(s))).toBe(false);
  });
});
