import { describe, expect, it } from 'vitest';
import type { Snapshot } from '@doc-kun/contracts';
import { versionLabelFor } from './export.js';

const base: Snapshot = {
  id: 'snap_exportunit',
  projectId: '00000000-0000-4000-8000-000000000000',
  commitSha: '05356d87727b0123456789abcdef0123456789ab',
  ref: 'v1.0.0',
  dirty: false,
  treeHash: 'a'.repeat(64),
  createdAt: '2026-12-13T00:00:00.000Z',
  source: 'local',
  coverageId: 'cov_exportunit',
};

describe('versionLabelFor', () => {
  it('uses a safe tag name', () => {
    expect(versionLabelFor(base)).toBe('v1.0.0');
  });

  it('never uses symbolic refs as version labels', () => {
    for (const ref of ['HEAD', 'HEAD~1', 'main^', '@', 'v1@{2}']) {
      expect(versionLabelFor({ ...base, ref })).toBe('05356d87727b');
    }
  });

  it('falls back to the tree hash without a commit and marks dirty trees', () => {
    expect(versionLabelFor({ ...base, ref: null, commitSha: null, dirty: true })).toBe('aaaaaaaaaaaa-dirty-aaaaaaaa');
    expect(versionLabelFor({ ...base, dirty: true, treeHash: 'b'.repeat(64) })).toBe('v1.0.0-dirty-bbbbbbbb');
  });

  it('rejects refs with path separators', () => {
    expect(versionLabelFor({ ...base, ref: 'feature/x' })).toBe('05356d87727b');
  });
});
