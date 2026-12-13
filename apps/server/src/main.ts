import { resolve } from 'node:path';
import { createServer } from './server.js';
import { ALLOWED_BIND_HOST } from './security.js';

function parseArgs(argv: string[]): { root: string; host: string; port: number } {
  let root = process.env['DOC_KUN_ROOT'] ?? process.cwd();
  let host = ALLOWED_BIND_HOST;
  let port = Number(process.env['DOC_KUN_PORT'] ?? '4174');
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--root' && argv[i + 1]) root = argv[++i] as string;
    else if (arg === '--host' && argv[i + 1]) host = argv[++i] as string;
    else if (arg === '--port' && argv[i + 1]) port = Number(argv[++i]);
  }
  return { root: resolve(root), host, port };
}

const args = parseArgs(process.argv.slice(2));
const server = createServer({ workspaceRoot: args.root });
const info = await server.listen({ host: args.host, port: args.port });
process.stdout.write(`doc-kun server listening at ${info.url} (project: ${server.workspace.project.name})\n`);
process.stdout.write(`session token: ${server.sessionToken}\n`);

const shutdown = async () => {
  await server.close();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
