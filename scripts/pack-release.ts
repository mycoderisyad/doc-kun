/**
 * Builds the publishable `doc-kun` npm package in release/doc-kun from the built workspace.
 *
 * The workspace packages (@doc-kun/*) travel inside the tarball as bundled dependencies, with their
 * compiled dist only. Third-party dependencies are declared at the pinned versions the packages
 * already use, so `npm install -g doc-kun` and `npx doc-kun` resolve them from the registry.
 *
 * Run after `pnpm build`:  node scripts/pack-release.ts [--pack]
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'release', 'doc-kun');
type Manifest = { name: string; version: string; dependencies?: Record<string, string>; exports?: unknown; main?: string };
const read = (path: string): Manifest => JSON.parse(readFileSync(join(root, path), 'utf8'));

/** Workspace packages shipped inside the tarball, with any extra folders they read at run time. */
const BUNDLED: Array<{ dir: string; extra?: string[] }> = [
  { dir: 'packages/contracts' },
  { dir: 'packages/core' },
  { dir: 'packages/publishing', extra: ['theme'] },
  { dir: 'packages/visual' },
  { dir: 'apps/mcp' },
  { dir: 'apps/server' },
  { dir: 'apps/cli', extra: ['skills'] },
  { dir: 'apps/studio' },
];

const rootManifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as Manifest & Record<string, unknown>;

/** Drops the `source` condition and type paths: the tarball carries JavaScript only. */
function runtimeExports(value: unknown): unknown {
  if (typeof value === 'string' || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(runtimeExports);
  const entries = Object.entries(value as Record<string, unknown>).filter(([k]) => k !== 'source' && k !== 'types');
  return Object.fromEntries(entries.map(([k, v]) => [k, runtimeExports(v)]));
}

function copyDist(from: string, to: string) {
  for (const name of readdirSync(from)) {
    const src = join(from, name);
    const dest = join(to, name);
    if (statSync(src).isDirectory()) {
      copyDist(src, dest);
      continue;
    }
    if (/\.(?:d\.ts|d\.ts\.map|js\.map|tsbuildinfo)$/.test(name) || /\.test\.js$/.test(name)) continue;
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(src, dest);
  }
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const thirdParty: Record<string, string> = {};
const bundled: string[] = [];
for (const { dir, extra = [] } of BUNDLED) {
  const manifest = read(join(dir, 'package.json'));
  const dist = join(root, dir, 'dist');
  if (!existsSync(dist)) throw new Error(`${dir}/dist is missing. Run pnpm build first.`);
  const target = join(out, 'node_modules', ...manifest.name.split('/'));
  copyDist(dist, join(target, 'dist'));
  for (const folder of extra) cpSync(join(root, dir, folder), join(target, folder), { recursive: true });
  for (const [name, version] of Object.entries(manifest.dependencies ?? {})) {
    if (name.startsWith('@doc-kun/')) continue;
    // Studio is shipped as built files; its browser dependencies are already in dist.
    if (dir === 'apps/studio') continue;
    if (thirdParty[name] && thirdParty[name] !== version) throw new Error(`Conflicting versions of ${name}: ${thirdParty[name]} and ${version}`);
    thirdParty[name] = version;
  }
  const shipped: Record<string, unknown> = { name: manifest.name, version: rootManifest.version, private: true, type: 'module' };
  if (manifest.exports) shipped['exports'] = runtimeExports(manifest.exports);
  if (manifest.main) shipped['main'] = manifest.main;
  if (dir === 'apps/cli') shipped['exports'] = { './main': './dist/main.js' };
  writeFileSync(join(target, 'package.json'), JSON.stringify(shipped, null, 2) + '\n');
  bundled.push(manifest.name);
}

mkdirSync(join(out, 'bin'), { recursive: true });
writeFileSync(join(out, 'bin', 'doc-kun.js'), "#!/usr/bin/env node\nimport '@doc-kun/cli/main';\n");
cpSync(join(root, 'LICENSE'), join(out, 'LICENSE'));
cpSync(join(root, 'README.md'), join(out, 'README.md'));

const pkg = {
  name: 'doc-kun',
  version: rootManifest.version,
  description: 'Evidence-linked developer guides, client manuals with real screenshots, and agent context from a Git repository.',
  license: rootManifest['license'],
  repository: rootManifest['repository'],
  homepage: rootManifest['homepage'],
  bugs: { url: 'https://github.com/mycoderisyad/doc-kun/issues' },
  keywords: ['documentation', 'docs', 'developer-guide', 'mcp', 'evidence', 'screenshots', 'cli'],
  type: 'module',
  bin: { 'doc-kun': 'bin/doc-kun.js' },
  engines: rootManifest['engines'],
  files: ['bin', 'README.md', 'LICENSE'],
  // npm packs a bundled dependency only when it is also a declared dependency.
  dependencies: Object.fromEntries(
    [...Object.entries(thirdParty), ...bundled.map((name) => [name, rootManifest.version] as const)].sort(([a], [b]) => a.localeCompare(b)),
  ),
  bundleDependencies: bundled,
};
writeFileSync(join(out, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
console.log(`Wrote ${relative(root, out)}: ${bundled.length} bundled packages, ${Object.keys(thirdParty).length} dependencies.`);

if (process.argv.includes('--pack')) {
  // npm is a script on Windows (npm.cmd), so it runs through the shell there; the arguments are fixed.
  const result =
    process.platform === 'win32'
      ? spawnSync('npm pack --pack-destination ..', { cwd: out, stdio: 'inherit', shell: true })
      : spawnSync('npm', ['pack', '--pack-destination', '..'], { cwd: out, stdio: 'inherit' });
  process.exitCode = result.status ?? 1;
}
