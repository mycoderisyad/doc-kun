import { z } from 'zod';
import type { Store } from '../store/store.js';
import { verifyCandidate } from '../evidence/verifier.js';
import { sanitizeForExport } from './sanitize.js';

const text = z
  .string()
  .trim()
  .min(1)
  .max(480)
  .regex(/^[^\r\n`"<>]+$/)
  .optional()
  .catch(undefined);
const manifest = z.object({
  name: text,
  description: text,
  packageManager: z
    .string()
    .regex(/^(?:npm|pnpm|yarn|bun)@[\w.+-]{1,96}$/)
    .optional()
    .catch(undefined),
  engines: z
    .object({
      node: z
        .string()
        .regex(/^[0-9v.xX*<>=~^ |+-]{1,80}$/)
        .optional(),
    })
    .optional()
    .catch(undefined),
  scripts: z.record(z.string(), z.unknown()).optional().catch(undefined),
});

/**
 * Opening sentences of a README: the first prose paragraph under the title, after badges and
 * images, with emphasis and link markup removed. Whole sentences only, at most 360 characters.
 */
export function readmeIntro(content: string): string | undefined {
  const lines = content.split(/\r?\n/);
  const title = lines.findIndex((l) => /^# \S/.test(l));
  if (title < 0) return undefined;
  const paragraph: string[] = [];
  for (const line of lines.slice(title + 1)) {
    const t = line.trim();
    if (!paragraph.length && (!t || /^(?:!?\[!\[|!\[|<)/.test(t))) continue;
    if (!t || /^(?:#|[-*+] |\d+\.|```|\||>)/.test(t)) break;
    paragraph.push(t);
  }
  const text = paragraph
    .join(' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/\s+/g, ' ');
  let out = '';
  for (const sentence of text.match(/[^.!?]+[.!?]+(?=\s|$)/g) ?? []) {
    if ((out + sentence).trim().length > 360) break;
    out += sentence;
  }
  out = out.trim();
  return /^[A-Z][^<>"`]{11,359}[.!?]$/.test(out) ? out : undefined;
}

export function packageStatements(raw: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  const result = manifest.safeParse(parsed);
  if (!result.success) return [];
  const { name, description, engines, packageManager, scripts } = result.data;
  const rows: string[] = [];
  if (description) rows.push('The package description reads “' + description + '”');
  if (name && /^[a-z0-9@._/-]+$/i.test(name)) rows.push('The root package is named `' + name + '`.');
  if (packageManager) rows.push('The project specifies `' + packageManager + '` as its package manager.');
  if (engines?.node) rows.push('The declared Node.js version range is `' + engines.node + '`.');
  const names = ['dev', 'start', 'build', 'test', 'test:e2e', 'lint', 'typecheck', 'deploy'].filter(
    (k) => typeof scripts?.[k] === 'string' && scripts[k].trim(),
  );
  const manager = packageManager?.split('@')[0];
  if (manager)
    rows.push(
      'Review the package scripts, then install dependencies from the project root with ' + manager + ' install.',
    );
  const tasks: Record<string, string> = {
    dev: 'Start development',
    start: 'Start the application',
    build: 'Create a build',
    test: 'Run the test suite',
    'test:e2e': 'Run end-to-end tests',
    lint: 'Check code style',
    typecheck: 'Check types',
    deploy: 'Review the deployment script',
  };
  for (const k of names) {
    const script = '`' + k + '`';
    rows.push(
      tasks[k] +
        (manager && k !== 'deploy'
          ? ' with ' + manager + ' run ' + k + ' (' + script + ' script).'
          : ' using the ' + script + ' script in package.json.'),
    );
  }
  return rows.filter((row) => !sanitizeForExport(row).changed);
}

export function packageFacts(store: Store, snapshotId: string) {
  const raw = store.readFileText(snapshotId, 'package.json');
  const evidence = store.fileEvidence(snapshotId, 'package.json');
  const rows =
    raw && evidence ? packageStatements(raw).map((statement) => ({ statement, evidence, path: 'package.json' })) : [];
  const doc = store
    .listEvidence(snapshotId, 'existing_doc')
    .find((e) => e.locator.path === 'README.md' && !e.locator.lineStart);
  if (doc) {
    const content = store.readFileText(snapshotId, 'README.md') ?? '';
    const intro = readmeIntro(content);
    if (intro && !sanitizeForExport(intro).changed)
      rows.unshift({ statement: 'From the project README — “' + intro + '”', evidence: doc, path: 'README.md' });
    const commands = [
      ...content.matchAll(/^(npm|pnpm|yarn|bun) (install|ci|(?:run )?(dev|start|build|test|test:e2e))\r?$/gm),
    ];
    for (const match of commands.slice(0, 6)) {
      if (match[3] && !rows.some((r) => r.statement.includes('`' + match[3] + '`'))) continue;
      rows.push({
        statement:
          'The README shows how to ' +
          (match[3] ? 'run the ' + match[3] + ' script' : 'install dependencies') +
          ' with `' +
          match[0].trim() +
          '`.',
        evidence: doc,
        path: 'README.md',
      });
    }
  }
  return rows.map(({ statement, evidence, path }, index) =>
    verifyCandidate(
      {
        localId: 'manifest-' + index,
        statement,
        subjectId: 'path:' + path,
        evidenceIds: [evidence.id],
        scopeSnapshotId: snapshotId,
        category: 'structure',
        limitations: [
          path === 'README.md'
            ? 'From the project README. Check against the current version before use.'
            : 'Based on package.json. Scripts have not been run.',
        ],
      },
      {
        store,
        snapshotId,
        runId: 'deterministic:package/1',
        origin: 'deterministic',
        knownSubjects: new Set(['path:package.json']),
      },
    ),
  );
}
