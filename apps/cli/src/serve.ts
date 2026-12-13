import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { DocKunError, RepoPath, Sha256Hex, sha256 } from '@doc-kun/contracts';
import type { Workspace } from '@doc-kun/core';
import { outputRoot, projectPath } from '@doc-kun/mcp/access';

const manifest = z.object({ files: z.record(RepoPath, Sha256Hex) });
const host = '127.0.0.1';

// Build a URL allowlist from the export records. Request paths never select arbitrary files.
export async function preview(ws: Workspace, port: number) {
  const root = outputRoot(ws);
  const files = new Map<string, { path: string; hash: string; type: string }>();
  const exports = ws.store
    .listSnapshots(ws.project.id)
    .flatMap((s) => ws.store.listExports(s.id))
    .filter((e) => e.format === 'html' && e.state === 'published')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  let home = '';
  for (const e of exports) {
    const path = RepoPath.parse(e.artifactPath);
    if (files.has('/' + path)) continue;
    const version = path.split('/')[0]!;
    try {
      const data = manifest.parse(
        JSON.parse(await readFile(projectPath(root, join(version, 'manifest.public.json')), 'utf8')),
      );
      if (data.files[path.slice(version.length + 1)] !== e.artifactHash) continue;
      files.set('/' + path, { path, hash: e.artifactHash, type: 'text/html; charset=utf-8' });
      if (!home) home = '/' + path;
      for (const [name, hash] of Object.entries(data.files)) {
        const asset = version + '/' + name;
        if (asset.startsWith(dirname(path).replaceAll('\\', '/') + '/assets/') && asset.endsWith('.png'))
          files.set('/' + asset, { path: asset, hash, type: 'image/png' });
      }
    } catch {
      continue;
    } // Export could belong to a different output root or have been removed.
  }
  if (!home) throw new DocKunError('not_found', 'Export HTML in the selected output directory first');
  const server = createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    res.setHeader('Cache-Control', 'no-store');
    if (
      req.headers.host !== host + ':' + port ||
      (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host)
    ) {
      res.writeHead(403).end();
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end();
      return;
    }
    try {
      const path = decodeURIComponent(req.url?.split('?')[0] ?? '');
      if (path === '/') {
        res.writeHead(302, { Location: home }).end();
        return;
      }
      const entry = files.get(path);
      if (entry) {
        const bytes = await readFile(projectPath(root, entry.path));
        if (sha256(bytes) === entry.hash) {
          res.writeHead(200, { 'Content-Type': entry.type }).end(req.method === 'HEAD' ? undefined : bytes);
          return;
        }
      }
    } catch {
      /* malformed URL or unavailable asset */
    }
    res.writeHead(404).end();
  });
  server.listen(port, host);
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new DocKunError('execution_failed', 'Could not bind preview');
  port = address.port;
  return { server, url: 'http://' + host + ':' + port };
}

export async function serve(ws: Workspace, port: number, signal: AbortSignal, json: boolean) {
  const { server, url } = await preview(ws, port);
  if (json) console.log(JSON.stringify({ url }));
  else console.error('Preview available at ' + url);
  if (!signal.aborted) await once(signal, 'abort');
  await new Promise<void>((resolve) => server.close(() => resolve()));
}
