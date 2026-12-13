import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { DocKunError } from '@doc-kun/contracts';

/**
 * The SubQ API key lives in the user's own configuration directory, never in a project, so one
 * login serves every repository and nothing secret sits next to source code. `SUBQ_API_KEY` in the
 * environment takes precedence, for CI and one-off runs.
 */
const Credentials = z.strictObject({ subqApiKey: z.string().min(1).max(512) });
export const ApiKey = z
  .string()
  .trim()
  .min(8, 'The API key looks too short.')
  .max(512, 'The API key looks too long.')
  .regex(/^[\x21-\x7e]+$/, 'The API key must be one line of printable characters.');

/** Per-user configuration directory: DOC_KUN_CONFIG_DIR, else the platform's usual place. */
export function userConfigDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  if (env['DOC_KUN_CONFIG_DIR']) return env['DOC_KUN_CONFIG_DIR'];
  if (platform === 'win32') return join(env['APPDATA'] ?? join(homedir(), 'AppData', 'Roaming'), 'doc-kun');
  if (platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'doc-kun');
  return join(env['XDG_CONFIG_HOME'] ?? join(homedir(), '.config'), 'doc-kun');
}

export function credentialsPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(userConfigDir(env), 'credentials.json');
}

export function readStoredApiKey(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const file = credentialsPath(env);
  if (!existsSync(file)) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new DocKunError('invalid_config', 'The stored credentials file is not valid JSON.', {
      hint: 'Run `doc-kun auth logout`, then `doc-kun auth login` again.',
    });
  }
  const parsed = Credentials.safeParse(raw);
  if (!parsed.success)
    throw new DocKunError('invalid_config', 'The stored credentials file has an unexpected shape.', {
      hint: 'Run `doc-kun auth logout`, then `doc-kun auth login` again.',
    });
  return parsed.data.subqApiKey;
}

/** Writes the key atomically, readable by the current user only (POSIX mode 0600). */
export function saveApiKey(key: string, env: NodeJS.ProcessEnv = process.env): string {
  const value = ApiKey.parse(key);
  const dir = userConfigDir(env);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = credentialsPath(env);
  const tmp = file + '.' + process.pid + '.tmp';
  writeFileSync(tmp, JSON.stringify({ subqApiKey: value }, null, 2) + '\n', { mode: 0o600 });
  try {
    chmodSync(tmp, 0o600);
  } catch {
    // Windows keeps the file private through the user profile's access list.
  }
  renameSync(tmp, file);
  return file;
}

export function removeApiKey(env: NodeJS.ProcessEnv = process.env): boolean {
  const file = credentialsPath(env);
  if (!existsSync(file)) return false;
  rmSync(file);
  return true;
}

export type KeySource = 'environment' | 'stored' | 'none';

/** The key a SubQ request would use, and where it came from. */
export function resolveApiKey(env: NodeJS.ProcessEnv = process.env): { key: string | undefined; source: KeySource } {
  const fromEnv = env['SUBQ_API_KEY']?.trim();
  // An agent host can pass an unfilled placeholder such as ${user_config.key}; that is not a key.
  if (fromEnv && !/^\$\{.*\}$/.test(fromEnv)) return { key: fromEnv, source: 'environment' };
  const stored = readStoredApiKey(env);
  return stored ? { key: stored, source: 'stored' } : { key: undefined, source: 'none' };
}

/** Last four characters only, for status output. */
export function maskKey(key: string): string {
  return '••••' + key.slice(-4);
}
