import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync, renameSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { DocKunConfig, DocKunError, type DocKunConfigInput, type Project } from '@doc-kun/contracts';
import { Store } from '../store/store.js';

export const STATE_DIR = '.doc-kun';

export interface Workspace {
  /** Canonical absolute workspace root (where .doc-kun lives). */
  root: string;
  stateDir: string;
  store: Store;
  config: DocKunConfig;
  project: Project;
  close(): void;
}

export function configPath(root: string): string {
  return join(root, STATE_DIR, 'config.yaml');
}

/** Safe YAML: core schema only (no custom tags), then strict Zod validation. */
export function loadConfig(root: string): DocKunConfig | null {
  const path = configPath(root);
  if (!existsSync(path)) return null;
  let raw: unknown;
  try {
    raw = parseYaml(readFileSync(path, 'utf8'), { schema: 'core', customTags: [], maxAliasCount: 50 });
  } catch (cause) {
    throw new DocKunError('invalid_config', `Cannot parse ${path}`, { cause });
  }
  const parsed = DocKunConfig.safeParse(raw);
  if (!parsed.success) {
    throw new DocKunError('invalid_config', `Invalid config: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  }
  return parsed.data;
}

export function defaultConfig(projectName: string, overrides: Partial<DocKunConfigInput> = {}): DocKunConfig {
  return DocKunConfig.parse({
    schemaVersion: 1,
    projectName,
    source: { kind: 'local', path: '.' },
    audiences: ['developer', 'user', 'agent'],
    formats: { developer: ['md', 'html'], user: ['md', 'html', 'pdf', 'docx'], agent: ['md'] },
    ...overrides,
  });
}

/** Atomic write: temp file + rename. */
export function atomicWrite(path: string, content: string | Buffer): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, content);
  renameSync(tmp, path);
}

export function saveConfig(root: string, config: DocKunConfig, opts: { overwrite: boolean }): string {
  const path = configPath(root);
  if (existsSync(path) && !opts.overwrite) {
    throw new DocKunError('conflict', `${path} already exists`, { hint: 'Use --force to replace it after reviewing the diff.' });
  }
  mkdirSync(join(root, STATE_DIR), { recursive: true });
  atomicWrite(path, stringifyYaml(DocKunConfig.parse(config)));
  ensureStateIgnored(root);
  return path;
}

/** Keep internal state out of Git without touching the user's .gitignore. */
function ensureStateIgnored(root: string): void {
  const ignore = join(root, STATE_DIR, '.gitignore');
  if (!existsSync(ignore)) writeFileSync(ignore, '# doc-kun internal state (evidence DB, assets, caches)\n*\n');
}

export function openWorkspace(rootInput: string, opts: { config?: DocKunConfig; projectName?: string } = {}): Workspace {
  if (!existsSync(rootInput)) throw new DocKunError('not_found', `Project root does not exist: ${rootInput}`);
  const root = realpathSync(resolve(rootInput));
  const stateDir = join(root, STATE_DIR);
  mkdirSync(stateDir, { recursive: true });
  ensureStateIgnored(root);
  const config = opts.config ?? loadConfig(root) ?? defaultConfig(opts.projectName ?? (root.split(/[\\/]/).pop() || 'project'));
  const store = Store.open(join(stateDir, 'doc-kun.sqlite'));
  let project = store.listProjects().find((p) => p.rootPath === root) ?? null;
  if (!project) {
    project = { id: randomUUID(), name: config.projectName, rootPath: root, createdAt: new Date().toISOString() };
    store.putProject(project);
  }
  return { root, stateDir, store, config, project, close: () => store.close() };
}
