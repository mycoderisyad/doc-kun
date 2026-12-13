import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { z } from 'zod';
import { ScanPlan, Snapshot, UpdatePlan } from '@doc-kun/contracts';
import { setupInventoryFixture } from '../../../scripts/fixture-setup.ts';
import { openWorkspace } from '@doc-kun/core';
import { preview } from './serve.js';

const root = mkdtempSync(join(tmpdir(), 'doc-kun-cli-'));
const repo = join(root, 'fixture repo');
const cli = resolve(import.meta.dirname, '../dist/main.js');
beforeAll(() => {
  setupInventoryFixture({ dir: repo });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function run(code: number, ...args: string[]): unknown {
  const child = spawnSync(process.execPath, [cli, ...args, '--json'], {
    cwd: root,
    shell: false,
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, SUBQ_API_KEY: '', DOC_KUN_CONFIG_DIR: join(root, 'user-config') },
  });
  expect(child.status, child.stderr + child.stdout).toBe(code);
  return z.record(z.string(), z.unknown()).parse(JSON.parse(child.stdout));
}

it('previews init without writes and requires force before replacement', () => {
  const path = join(root, '.doc-kun', 'config.yaml');
  const args = ['init', '--non-interactive', '--audience', 'developer', '--source', repo];
  expect(run(0, ...args)).toMatchObject({ dryRun: true, diff: expect.any(Object) });
  expect(existsSync(path)).toBe(false);
  run(0, ...args, '--apply');
  const before = readFileSync(path, 'utf8');
  run(3, ...args, '--name', 'Changed', '--apply');
  expect(readFileSync(path, 'utf8')).toBe(before);
  run(0, ...args, '--name', 'Changed', '--apply', '--force');
  expect(readFileSync(path, 'utf8')).toContain('Changed');
});

it('scans tagged Git objects, requires explicit consent, publishes offline, and reviews a real update', async () => {
  run(0, 'init', '--audience', 'developer', '--apply', '--force');
  const source = ['--source', repo, '--ref', 'v1.0.0'];
  const dry = z
    .object({
      plan: ScanPlan,
      fileCount: z.number().positive(),
      bytes: z.number().positive(),
      secretFindingsCount: z.number(),
    })
    .parse(run(0, 'scan', ...source, '--dry-run'));
  expect(dry.fileCount).toBe(dry.plan.includedFiles.length);
  expect(dry.plan.excluded.length).toBeGreaterThan(0);
  expect(dry.plan.estimatedInputTokens).toBeGreaterThan(0);
  expect(run(0, 'status')).toMatchObject({ snapshots: [] });
  const first = z.object({ snapshot: Snapshot }).parse(run(0, 'scan', ...source)).snapshot;
  expect(run(3, 'analyze')).toMatchObject({
    error: { code: 'approval_required', details: { scope: { snapshotId: first.id } } },
  });
  run(4, 'analyze', '--consent-remote');
  run(2, 'analyze', '--offline', '--consent-remote');
  run(2, 'analyze', '--provider', 'fixture');
  const journey = resolve(import.meta.dirname, '../../../packages/visual/journeys/stock-entry.journey.json');
  run(2, 'capture', '--journey', journey, '--base-url', 'https://example.org', '--approve-execution');
  run(3, 'capture', '--journey', journey, '--base-url', 'http://127.0.0.1:5200', '--approve-execution');
  run(2, 'scan', '--source', repo, '--ref', 'missing-tag');
  run(3, 'scan', '--repo', 'https://github.com/example/fixture');
  run(2, 'scan', '--unknown-option');
  run(0, 'generate', ...source, '--offline', '--audience', 'developer', '--format', 'md,html');
  const docs = join(root, 'docs/generated/v1.0.0/developer');
  expect(readFileSync(join(docs, 'markdown/index.md'), 'utf8')).toContain('inventory.ts');
  expect(readFileSync(join(docs, 'site/index.html'), 'utf8')).toContain('inventory.ts');
  const ws = openWorkspace(root);
  const { server, url } = await preview(ws, 0);
  const claim = ws.store.listClaims(first.id, 'observed')[0]!;
  try {
    expect(await (await fetch(url)).text()).toContain('inventory.ts');
    expect((await fetch(url + '/v1.0.0/developer/site/index.html', { method: 'POST' })).status).toBe(405);
    expect((await fetch(url + '/%2e%2e%2f.doc-kun%2fconfig.yaml')).status).toBe(404);
    expect((await fetch(url + '/.doc-kun/config.yaml')).status).toBe(404);
    expect(
      (await fetch(url + '/v1.0.0/developer/site/index.html', { headers: { Origin: 'https://example.org' } })).status,
    ).toBe(403);
  } finally {
    server.close();
    ws.close();
  }
  expect(run(0, 'verify', '--claim', claim.id)).toMatchObject({
    verifications: expect.arrayContaining([expect.objectContaining({ result: 'pass' })]),
  });
  run(5, 'export', '--audience', 'user', '--format', 'md');
  run(6, 'export', '--audience', 'developer,user', '--format', 'html');
  run(0, 'scan', '--source', repo, '--ref', 'v1.1.0');
  const range = ['--from', 'v1.0.0', '--to', 'v1.1.0'];
  const { plan } = z
    .object({ plan: UpdatePlan, dryRun: z.literal(true) })
    .parse(run(0, 'update', ...range, '--dry-run'));
  expect(plan.affected.some((a) => a.stableKey === 'dev:module:src/inventory.ts')).toBe(true);
  expect(run(0, 'status')).toMatchObject({ staleExports: [] });
  expect(run(0, 'diff', '--from', first.commitSha?.slice(0, 8) ?? '', '--to', plan.toSnapshotId)).toMatchObject({
    plan: { id: plan.id },
  });
  const log = z.object({ file: z.string(), markdown: z.string() }).parse(run(0, 'changelog', ...range));
  expect(log.markdown).toContain('Record stock');
  expect(readFileSync(log.file, 'utf8')).toBe(log.markdown);
  writeFileSync(log.file, 'manual edit');
  run(3, 'changelog', ...range);
  expect(readFileSync(log.file, 'utf8')).toBe('manual edit');
  run(0, 'update', ...range, '--apply');
  expect(run(0, 'status')).toMatchObject({
    staleExports: expect.arrayContaining([expect.objectContaining({ snapshotId: first.id })]),
  });
});

it('stores the SubQ key in the user profile, shows only its last characters and removes it', () => {
  const key = 'test-key-abcdef123456';
  expect(run(0, 'auth', 'status')).toMatchObject({ configured: false, source: 'none', key: null });
  const login = spawnSync(process.execPath, [cli, 'auth', 'login', '--key-stdin', '--skip-check', '--json'], {
    cwd: root,
    input: key + '\n',
    encoding: 'utf8',
    env: { ...process.env, SUBQ_API_KEY: '', DOC_KUN_CONFIG_DIR: join(root, 'user-config') },
  });
  expect(login.status, login.stderr).toBe(0);
  expect(login.stdout).not.toContain(key);
  expect(JSON.parse(login.stdout)).toMatchObject({ saved: true, key: '••••3456', check: 'skipped' });
  expect(readFileSync(join(root, 'user-config', 'credentials.json'), 'utf8')).toContain(key);
  expect(existsSync(join(root, '.doc-kun', 'credentials.json'))).toBe(false);
  expect(run(0, 'auth', 'status')).toMatchObject({ configured: true, source: 'stored', key: '••••3456' });
  expect(run(0, 'auth', 'logout')).toMatchObject({ removed: true });
  run(2, 'auth', 'unknown');
});

it('previews the agent skill, writes it with --apply and never replaces a different skill without --force', () => {
  const dest = join(root, 'skill-project');
  mkdirSync(dest, { recursive: true });
  const preview = z
    .object({ dryRun: z.literal(true), skills: z.array(z.object({ agent: z.string(), file: z.string(), state: z.string() })) })
    .parse(run(0, '--root', dest, 'skill', 'install', '--agent', 'all'));
  expect(preview.skills.map((s) => s.agent)).toEqual(['agents', 'copilot', 'cline', 'claude']);
  expect(existsSync(join(dest, '.agents', 'skills', 'doc-kun', 'SKILL.md'))).toBe(false);
  run(0, '--root', dest, 'skill', 'install', '--apply');
  const skill = readFileSync(join(dest, '.agents', 'skills', 'doc-kun', 'SKILL.md'), 'utf8');
  expect(skill).toMatch(/^---\r?\nname: doc-kun\r?\ndescription: /);
  mkdirSync(join(dest, '.cline', 'skills', 'doc-kun'), { recursive: true });
  writeFileSync(join(dest, '.cline', 'skills', 'doc-kun', 'SKILL.md'), 'mine');
  run(3, '--root', dest, 'skill', 'install', '--agent', 'cline', '--apply');
  expect(readFileSync(join(dest, '.cline', 'skills', 'doc-kun', 'SKILL.md'), 'utf8')).toBe('mine');
  run(0, '--root', dest, 'skill', 'install', '--agent', 'cline', '--apply', '--force');
  expect(readFileSync(join(dest, '.cline', 'skills', 'doc-kun', 'SKILL.md'), 'utf8')).toBe(skill);
  run(2, '--root', dest, 'skill', 'install', '--agent', 'nope');
});
