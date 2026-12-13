import { basename, relative, resolve, sep } from 'node:path';
import { readFileSync, statSync } from 'node:fs';
import { z } from 'zod';
import { Audience, DocKunConfig, DocKunError, Format, canonicalJson } from '@doc-kun/contracts';
import { configPath, defaultConfig, loadConfig, parseGitHubUrl, saveConfig, type Workspace } from '@doc-kun/core';
import { projectPath } from '@doc-kun/mcp/access';

const text = z.string().min(1);
const flag = z.boolean().default(false);
const csv = text.transform((s) => [...new Set(s.split(',').map((x) => x.trim()))]);
export const Options = z
  .strictObject({
    root: text.default('.'),
    json: flag,
    offline: flag,
    source: text.optional(),
    repo: text.optional(),
    ref: text.optional(),
    snapshot: text.optional(),
    dirty: flag,
    allowFetch: flag,
    apply: flag,
    dryRun: flag,
    force: flag,
    nonInteractive: flag,
    name: text.optional(),
    audience: csv.pipe(z.array(Audience)).optional(),
    format: csv.pipe(z.array(Format)).optional(),
    output: text.optional(),
    locale: text.optional(),
    historyLimit: z.coerce.number().int().min(0).optional(),
    includePrs: flag,
    maxInputTokens: z.coerce.number().int().positive().optional(),
    consentRemote: flag,
    provider: z.enum(['subq', 'fixture']).default('subq'),
    fixtureResponse: text.optional(),
    acknowledgeFixture: z.literal('I_UNDERSTAND_THIS_IS_A_FIXTURE').optional(),
    journey: text.optional(),
    baseUrl: text.optional(),
    approveExecution: flag,
    allowMutation: flag,
    expectedRevision: text.optional(),
    from: text.optional(),
    to: text.optional(),
    claim: text.optional(),
    action: z.literal('update').optional(),
    plan: text.optional(),
    port: z.coerce.number().int().min(0).max(65535).default(4173),
  })
  .refine((o) => !(o.source && o.repo), 'Choose either --repo or --source')
  .refine((o) => !(o.apply && o.dryRun), 'Choose either --apply or --dry-run')
  .refine((o) => !(o.snapshot && o.ref), 'Choose either --snapshot or --ref')
  .refine((o) => !(o.offline && o.consentRemote), 'Remote consent conflicts with --offline')
  .refine(
    (o) =>
      o.provider === 'fixture'
        ? o.acknowledgeFixture && o.fixtureResponse
        : !o.fixtureResponse && !o.acknowledgeFixture,
    'A fixture requires --provider fixture, --fixture-response and --acknowledge-fixture I_UNDERSTAND_THIS_IS_A_FIXTURE',
  );
export type Options = z.infer<typeof Options>;

export function configFor(root: string, old: DocKunConfig | null, o: Options) {
  const defaults = defaultConfig(basename(root) || 'project');
  const config = old ?? defaults;
  const audiences = o.audience ?? config.audiences;
  const formats = Object.fromEntries(audiences.map((a) => [a, o.format ?? config.formats[a] ?? defaults.formats[a]]));
  let source = config.source;
  if (o.source) source = { kind: 'local', path: o.source };
  if (o.repo) {
    const target = parseGitHubUrl(o.repo, o.ref);
    source = { kind: 'github', url: target.htmlUrl, ...(target.ref ? { ref: target.ref } : {}) };
  }
  const outputDir = relative(root, projectPath(root, o.output ?? config.outputDir))
    .split(sep)
    .join('/');
  if (outputDir.split('/').some((p) => ['.doc-kun', '.git'].includes(p.toLowerCase())))
    throw new DocKunError('invalid_config', 'Choose a separate documentation directory');
  return DocKunConfig.parse({
    ...config,
    source,
    audiences,
    formats,
    outputDir,
    projectName: o.name ?? config.projectName,
    locale: o.locale ?? config.locale,
    history: {
      ...config.history,
      maxCommits: o.historyLimit ?? config.history.maxCommits,
      includePrs: o.includePrs || config.history.includePrs,
    },
    ai: { ...config.ai, provider: o.provider, maxInputTokens: o.maxInputTokens ?? config.ai.maxInputTokens },
  });
}

export function init(root: string, o: Options) {
  const before = loadConfig(root);
  const after = configFor(root, before, o);
  const diff = Object.fromEntries(
    Object.entries(after).flatMap(([key, value]) => {
      const prev = before?.[key as keyof DocKunConfig] ?? null;
      return canonicalJson(prev) === canonicalJson(value) ? [] : [[key, { before: prev, after: value }]];
    }),
  );
  if (o.apply) saveConfig(root, after, { overwrite: o.force });
  return { dryRun: !o.apply, path: configPath(root), diff };
}

export function resolveSnapshot(ws: Workspace, ref?: string) {
  const all = ws.store.listSnapshots(ws.project.id);
  const byId = all.find((s) => s.id === ref);
  if (byId) return byId;
  const exact = all.filter((s) => s.ref === ref);
  const matches = !ref
    ? all.slice(-1)
    : exact.length
      ? exact
      : all.filter((s) => !s.dirty && s.commitSha?.startsWith(ref.toLowerCase()));
  if (matches.length > 1) throw new DocKunError('invalid_input', 'Ambiguous ref. Use a snapshot ID from status.');
  const match = matches[0];
  if (!match) throw new DocKunError('not_found', 'No matching snapshot. Scan the selected ref first.');
  return match;
}

export function jsonFile(root: string, path: string): unknown {
  const file = resolve(root, path);
  const stat = statSync(file);
  if (!stat.isFile() || stat.size > 2_000_000)
    throw new DocKunError('invalid_input', 'Expected a JSON file up to 2 MB');
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new DocKunError('invalid_input', 'Cannot read JSON input');
  }
}
