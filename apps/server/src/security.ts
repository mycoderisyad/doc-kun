import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { DocKunError } from '@doc-kun/contracts';

export const SESSION_HEADER = 'x-doc-kun-token';
export const ALLOWED_BIND_HOST = '127.0.0.1';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export function generateSessionToken(): string {
  return randomBytes(32).toString('hex');
}

export function assertLoopbackBindHost(host: string): asserts host is '127.0.0.1' {
  if (host !== ALLOWED_BIND_HOST) {
    throw new DocKunError('invalid_input', `Server must bind strictly to ${ALLOWED_BIND_HOST}, got "${host}"`, {
      hint: `Pass host "${ALLOWED_BIND_HOST}".`,
    });
  }
}

export function isLoopbackHostHeader(hostHeader: string | undefined): boolean {
  if (!hostHeader || typeof hostHeader !== 'string') return false;
  const trimmed = hostHeader.trim().toLowerCase();
  if (!trimmed || /[\s/@\\]/.test(trimmed)) return false;

  if (trimmed.startsWith('[')) {
    const match = /^\[::1\](?::(\d{1,5}))?$/.exec(trimmed);
    if (!match) return false;
    if (match[1] !== undefined) {
      const port = Number(match[1]);
      return Number.isInteger(port) && port >= 1 && port <= 65535;
    }
    return true;
  }

  const colonIdx = trimmed.indexOf(':');
  const hostname = colonIdx >= 0 ? trimmed.slice(0, colonIdx) : trimmed;
  const portStr = colonIdx >= 0 ? trimmed.slice(colonIdx + 1) : undefined;
  if (hostname !== '127.0.0.1' && hostname !== 'localhost') return false;
  if (portStr !== undefined) {
    if (!/^\d{1,5}$/.test(portStr)) return false;
    const port = Number(portStr);
    return Number.isInteger(port) && port >= 1 && port <= 65535;
  }
  return true;
}

export function isLoopbackOrigin(originHeader: string | undefined): boolean {
  if (originHeader === undefined) return true;
  if (!originHeader || originHeader === 'null') return false;
  let parsed: URL;
  try {
    parsed = new URL(originHeader);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
}

export function isAllowedFetchSite(secFetchSite: string | undefined): boolean {
  if (secFetchSite === undefined) return true;
  const value = secFetchSite.trim().toLowerCase();
  return value === 'same-origin' || value === 'same-site' || value === 'none';
}

export function verifySessionToken(provided: string | string[] | undefined, expected: string): boolean {
  if (typeof provided !== 'string' || !provided) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Resolve a local scan path inside the configured workspace root.
 * Rejects absolute paths outside root, traversal (`..`), and symlinks escaping root.
 */
export function resolveSafeLocalSource(wsRoot: string, inputPath = '.'): string {
  if (inputPath.includes('\0')) {
    throw new DocKunError('invalid_input', 'Scan path contains NUL byte');
  }
  const target = resolve(wsRoot, inputPath);
  if (target !== wsRoot && !target.startsWith(wsRoot + sep)) {
    throw new DocKunError('invalid_input', 'Local scan path must stay inside the workspace root');
  }
  if (!existsSync(target)) {
    throw new DocKunError('not_found', `Scan source path does not exist inside workspace: ${inputPath}`);
  }
  const canonical = realpathSync(target);
  if (canonical !== wsRoot && !canonical.startsWith(wsRoot + sep)) {
    throw new DocKunError('invalid_input', 'Local scan path resolves outside the workspace root');
  }
  return canonical;
}

export function assertLoopbackUrl(rawUrl: string): string {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new DocKunError('invalid_input', `Invalid baseUrl: ${rawUrl}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new DocKunError('invalid_input', 'Capture baseUrl must use http: or https:');
  }
  if (url.username || url.password) {
    throw new DocKunError('invalid_input', 'Capture baseUrl must not contain credentials');
  }
  if (!LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) {
    throw new DocKunError('invalid_input', `Capture baseUrl must target loopback (127.0.0.1, localhost, or [::1]), got "${url.hostname}"`);
  }
  return url.toString().replace(/\/+$/, '');
}

/** Resolve an asset path strictly inside `.doc-kun/assets`. Never accepts raw user paths. */
export function resolveSafeAssetFile(stateDir: string, relativeAssetPath: string): string {
  const assetsRoot = realpathSync(resolve(stateDir, 'assets'));
  const candidate = resolve(assetsRoot, ...relativeAssetPath.split('/'));
  if (!candidate.startsWith(assetsRoot + sep) || !existsSync(candidate)) {
    throw new DocKunError('not_found', 'Capture asset file not found on disk');
  }
  const canonical = realpathSync(candidate);
  if (!canonical.startsWith(assetsRoot + sep)) {
    throw new DocKunError('invalid_input', 'Asset path escapes .doc-kun/assets');
  }
  return canonical;
}
