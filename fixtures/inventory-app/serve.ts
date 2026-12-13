/**
 * Serves the trusted inventory fixture at a specific Git ref on loopback for capture.
 * Exposes the served commit as <meta name="doc-kun-revision"> so the runner can verify it.
 *
 * Usage: node fixtures/inventory-app/serve.ts --ref v1.1.0 [--port 5174] [--repo <path>]
 */
import { execFileSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { createServer as createSocket } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { createServer, type Plugin, type ViteDevServer } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));

function git(cwd: string, args: string[]): string {
  return execFileSync('git', ['-c', 'core.hooksPath=.no-hooks', '-c', 'core.symlinks=false', ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    windowsHide: true,
  }).trim();
}

export interface ServedFixture {
  url: string;
  commitSha: string;
  checkoutPath: string;
  close: () => Promise<void>;
}

/** Materializes `ref` as a detached worktree under .work/ (inside this package so node_modules resolve). */
export function checkoutRef(repo: string, ref: string): { path: string; sha: string } {
  if (!/^[A-Za-z0-9._/-]+$/.test(ref) || ref.startsWith('-')) throw new Error(`invalid ref: ${ref}`);
  const sha = git(repo, ['rev-parse', '--verify', `${ref}^{commit}`]);
  const path = join(here, '.work', `checkout-${sha.slice(0, 12)}`);
  if (!existsSync(path)) {
    git(repo, ['worktree', 'prune']);
    git(repo, ['worktree', 'add', '--detach', '-f', path, sha]);
  }
  return { path, sha };
}

function revisionMeta(sha: string): Plugin {
  return {
    name: 'doc-kun-revision',
    transformIndexHtml: (html) => html.replace('<head>', `<head>\n    <meta name="doc-kun-revision" content="${sha}" />`),
  };
}

// Vite embeds the configured port in its development WebSocket URL. Resolve
// port zero before serving so Chromium sees the same origin as the HTTP app.
async function availablePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const socket = createSocket();
    socket.once('error', reject);
    socket.listen(0, '127.0.0.1', () => {
      const address = socket.address();
      socket.close(() => {
        if (address && typeof address !== 'string') resolvePort(address.port);
        else reject(new Error('No loopback port available'));
      });
    });
  });
}

export async function serveFixture(opts: { ref: string; port?: number; repo?: string }): Promise<ServedFixture> {
  const repo = resolve(opts.repo ?? join(here, '.work', 'repo'));
  const { path, sha } = checkoutRef(repo, opts.ref);
  const requestedPort = opts.port === 0 ? await availablePort() : opts.port ?? 5174;
  const server: ViteDevServer = await createServer({
    root: path,
    configFile: false,
    logLevel: 'warn',
    plugins: [react(), revisionMeta(sha)],
    server: { host: '127.0.0.1', port: requestedPort, strictPort: true, hmr: false },
    clearScreen: false,
  });
  await server.listen();
  const address = server.httpServer?.address();
  const port = typeof address === 'object' && address !== null ? address.port : (opts.port ?? 5174);
  return {
    url: `http://127.0.0.1:${port}`,
    commitSha: sha,
    checkoutPath: path,
    close: () => server.close(),
  };
}

export function removeCheckouts(): void {
  rmSync(join(here, '.work'), { recursive: true, force: true });
}

const invokedDirectly = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const args = process.argv.slice(2);
  const get = (flag: string): string | undefined => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const port = get('--port');
  const repo = get('--repo');
  const served = await serveFixture({
    ref: get('--ref') ?? 'v1.1.0',
    ...(port === undefined ? {} : { port: Number(port) }),
    ...(repo === undefined ? {} : { repo }),
  });
  process.stdout.write(`${JSON.stringify({ url: served.url, commitSha: served.commitSha })}\n`);
}
