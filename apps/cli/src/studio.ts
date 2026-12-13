import { resolve } from 'node:path';
import { DocKunError } from '@doc-kun/contracts';

/** `doc-kun studio`: Studio for the project in the current (or --root) directory, on loopback. */
export async function studio(root: string, port: number, signal: AbortSignal, json: boolean) {
  const { createServer, ALLOWED_BIND_HOST } = await import('@doc-kun/server');
  const server = createServer({ workspaceRoot: resolve(root) });
  let info: { url: string };
  try {
    info = await server.listen({ host: ALLOWED_BIND_HOST, port });
  } catch (error) {
    await server.close();
    if (error instanceof Error && 'code' in error && error.code === 'EADDRINUSE')
      throw new DocKunError('conflict', `Port ${port} is already in use.`, { hint: 'Pass --port <number> to use another port.' });
    throw error;
  }
  const line = { studio: info.url, project: server.workspace.project.name, stop: 'Press Ctrl+C to stop.' };
  process.stdout.write((json ? JSON.stringify(line) : `doc-kun Studio for ${line.project}: ${line.studio}\n${line.stop}`) + '\n');
  await new Promise<void>((done) => signal.addEventListener('abort', () => done(), { once: true }));
  await server.close();
}
