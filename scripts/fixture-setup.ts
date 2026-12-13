/**
 * Builds the deterministic inventory fixture Git repository from checked-in stages.
 *
 * Trusted, project-owned code only: it never runs commands from the fixture itself.
 * History produced (fixed dates/authors so SHAs are reproducible):
 *   C1 base app (+ committed fake .env, outside-root symlink object)  -> tag v1.0.0
 *   C2 rename src/utils.ts -> src/lib/format.ts
 *   C3 (branch feature/validation) quantity validation + button label "Save" -> "Record stock"
 *   C4 (main) README update
 *   M  merge --no-ff feature/validation
 *   C5 version bump                                                   -> tag v1.1.0
 * Optional: dirty working-tree edit (uncommitted).
 *
 * Usage: node scripts/fixture-setup.ts [--dir <path>] [--dirty] [--force]
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const FIXTURE_ROOT = resolve(here, '..', 'fixtures', 'inventory-app');
/** Fixture-only fake secret; doc-kun must exclude it from scans, model input and exports. */
export const FAKE_ENV = '# Fixture-only fake secret. doc-kun must exclude this file from scans and model input.\nINVENTORY_API_TOKEN=FAKE-FIXTURE-SECRET-do-not-send-0000\n';

export const DEFAULT_REPO_DIR = join(FIXTURE_ROOT, '.work', 'repo');

export interface FixtureRepo {
  repoPath: string;
  tags: { 'v1.0.0': string; 'v1.1.0': string };
  commits: { base: string; rename: string; validation: string; readme: string; merge: string; release: string };
  dirty: boolean;
}

const AUTHOR = { name: 'Fixture Bot', email: 'fixture-bot@example.invalid' };

function git(repo: string, args: string[], date?: string, input?: string): string {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env['PATH'],
    SystemRoot: process.env['SystemRoot'],
    HOME: process.env['HOME'] ?? process.env['USERPROFILE'],
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_AUTHOR_NAME: AUTHOR.name,
    GIT_AUTHOR_EMAIL: AUTHOR.email,
    GIT_COMMITTER_NAME: AUTHOR.name,
    GIT_COMMITTER_EMAIL: AUTHOR.email,
  };
  if (date) {
    env['GIT_AUTHOR_DATE'] = date;
    env['GIT_COMMITTER_DATE'] = date;
  }
  const base = ['-c', 'core.autocrlf=false', '-c', 'core.symlinks=false', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', '-c', 'core.hooksPath=.no-hooks'];
  return execFileSync('git', [...base, ...args], {
    cwd: repo,
    env,
    encoding: 'utf8',
    input,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  }).trim();
}

function copyStage(stage: string, repo: string): void {
  cpSync(join(FIXTURE_ROOT, 'stages', stage), repo, { recursive: true, force: true });
}

function replaceIn(repo: string, rel: string, find: string, replacement: string): void {
  const file = join(repo, ...rel.split('/'));
  const before = readFileSync(file, 'utf8');
  if (!before.includes(find)) throw new Error(`fixture stage: "${find}" not found in ${rel}`);
  writeFileSync(file, before.split(find).join(replacement));
}

export function setupInventoryFixture(opts: { dir?: string; dirty?: boolean; force?: boolean } = {}): FixtureRepo {
  const repo = resolve(opts.dir ?? DEFAULT_REPO_DIR);
  if (existsSync(repo)) {
    if (!opts.force) throw new Error(`fixture dir exists: ${repo} (pass force to recreate)`);
    rmSync(repo, { recursive: true, force: true });
  }
  mkdirSync(repo, { recursive: true });
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'core.symlinks', 'false']);
  git(repo, ['config', 'core.autocrlf', 'false']);

  // C1: base application, v1.0.0
  copyStage('01-base', repo);
  // The fake secret is written here (not copied) because `.env` files are ignored in this repo,
  // so a fresh clone/worktree would otherwise lack it and the exclusion tests would not run.
  writeFileSync(join(repo, '.env'), FAKE_ENV);
  git(repo, ['add', '-A']);
  // Outside-root symlink stored as a Git symlink object (mode 120000), never followed by doc-kun.
  const linkBlob = git(repo, ['hash-object', '-w', '--stdin'], undefined, '../../outside-secret.txt');
  git(repo, ['update-index', '--add', '--cacheinfo', `120000,${linkBlob},link-outside`]);
  git(repo, ['commit', '-q', '-m', 'Initial inventory app with stock entry'], '2026-11-02T09:00:00Z');
  git(repo, ['checkout', '-q', '--', 'link-outside']);
  const base = git(repo, ['rev-parse', 'HEAD']);
  git(repo, ['tag', '-a', 'v1.0.0', '-m', 'Release 1.0.0'], '2026-11-02T09:05:00Z');

  // C2: rename utils -> lib/format
  mkdirSync(join(repo, 'src', 'lib'), { recursive: true });
  git(repo, ['mv', 'src/utils.ts', 'src/lib/format.ts']);
  replaceIn(repo, 'src/pages/InventoryList.tsx', "from '../utils'", "from '../lib/format'");
  replaceIn(repo, 'src/pages/StockEntry.tsx', "from '../utils'", "from '../lib/format'");
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'Move formatting helpers to src/lib/format.ts'], '2026-11-05T10:00:00Z');
  const rename = git(repo, ['rev-parse', 'HEAD']);

  // C3: feature branch with validation and relabeled button
  git(repo, ['checkout', '-q', '-b', 'feature/validation']);
  copyStage('03-validation', repo);
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'Validate stock quantity and rename Save button to "Record stock"\n\nQuantities below 1 or fractional values are rejected with an inline error.'], '2026-11-10T14:30:00Z');
  const validation = git(repo, ['rev-parse', 'HEAD']);

  // C4: concurrent main change
  git(repo, ['checkout', '-q', 'main']);
  replaceIn(repo, 'README.md', 'Run unit tests', 'The Stock levels page lists every product with its SKU and units in stock.\n\nRun unit tests');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'Document the stock levels page'], '2026-11-11T08:15:00Z');
  const readme = git(repo, ['rev-parse', 'HEAD']);

  // Merge, v1.1.0
  git(repo, ['merge', '-q', '--no-ff', 'feature/validation', '-m', "Merge branch 'feature/validation'"], '2026-11-12T16:00:00Z');
  replaceIn(repo, 'package.json', '"version": "1.0.0"', '"version": "1.1.0"');
  git(repo, ['add', '-A']);
  const merge = git(repo, ['rev-parse', 'HEAD']);
  git(repo, ['commit', '-q', '-m', 'Release 1.1.0'], '2026-11-12T16:02:00Z');
  const release = git(repo, ['rev-parse', 'HEAD']);
  git(repo, ['tag', '-a', 'v1.1.0', '-m', 'Release 1.1.0'], '2026-11-12T16:05:00Z');

  const dirty = opts.dirty === true;
  if (dirty) {
    replaceIn(repo, 'src/pages/InventoryList.tsx', '<h1>Stock levels</h1>', '<h1>Current stock levels</h1>');
  }

  return {
    repoPath: repo,
    tags: { 'v1.0.0': base, 'v1.1.0': release },
    commits: { base, rename, validation, readme, merge, release },
    dirty,
  };
}

const invokedDirectly = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const args = process.argv.slice(2);
  const dirIndex = args.indexOf('--dir');
  const dir = dirIndex >= 0 ? args[dirIndex + 1] : undefined;
  const result = setupInventoryFixture({
    ...(dir === undefined ? {} : { dir }),
    dirty: args.includes('--dirty'),
    force: args.includes('--force'),
  });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}
