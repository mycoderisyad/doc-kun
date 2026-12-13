import { createRequire } from 'node:module';
import { lstat, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { z } from 'zod';
import { DocKunError, ID_PREFIXES, RenderBundle } from '@doc-kun/contracts';
import { entries } from './files.js';
import { pngText } from './png.js';
import { pdfText } from './pdf-text.js';

export interface LeakageReport {
  ok: boolean;
  findings: string[];
}

// Resolve the ZIP implementation bundled with the pinned docx dependency under pnpm.
const zip: unknown = createRequire(import.meta.resolve('docx'))('fflate');
export function unzipDocx(data: Buffer) {
  if (!zip || typeof zip !== 'object' || !('unzipSync' in zip) || typeof zip.unzipSync !== 'function')
    throw new DocKunError('unsupported', 'DOCX reader unavailable.');
  let size = 0;
  const parts: unknown = zip.unzipSync(data, {
    filter: (entry: { originalSize: number }) => {
      size += entry.originalSize;
      if (size > 256 * 1024 * 1024) throw new DocKunError('budget_exceeded', 'DOCX exceeds scan limit.');
      return true;
    },
  });
  return z.record(z.string(), z.instanceof(Uint8Array)).parse(parts);
}

/**
 * Start of an absolute path on a machine: a drive letter, a well-known root directory that is not
 * a segment of a longer path, a `file://` URL or a UNC share. The export sanitizer masks what this
 * matches and the developer/agent export check rejects what is left, so both must share it.
 */
export const LOCAL_PATH_START =
  /(?:\b[a-z]:[\\/]|(?<![\w.~-])\/(?:Users|home|var|tmp|etc|root|private|opt|usr|srv|mnt|Volumes|Library|System|proc|dev|snap|bin|sbin|lib|lib64|boot)\/|file:\/\/|\\\\[\w.-]+\\)/
    .source;
const localPathStart = new RegExp(LOCAL_PATH_START, 'i');

const patterns = {
  'local path': /(?:\b[a-z]:[\\/]|\/(?:Users|home|var|tmp|etc|root|private|opt)\/|file:\/\/|\\\\[\w.-]+\\)/i,
  'internal ID': new RegExp('(?:' + ID_PREFIXES.join('|') + ')_[a-z0-9]+', 'i'),
  'source path':
    /[\\/][^\\/\s<>"']+\.(?:[cm]?[jt]sx?|pyi?|go|rs|java|cs|rb|php|kt|kts|swift|scala|c|cc|cpp|h|hpp|vue|svelte|sh|ps1|sql)\b/i,
  secret: /(?:\bsk-|FAKE-FIXTURE-SECRET|(?:AKIA|ASIA)[A-Z0-9]{16}|-----BEGIN|gh[pousr]_[\w-]{16,})/i,
  'internal address':
    /https?:\/\/(?:localhost\b|127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|\[::1\]|[\w.-]+\.(?:internal|local)\b)/i,
};

function checker(bundle: RenderBundle) {
  const found = new Set<string>();
  const forbidden = bundle.evidence
    .flatMap((e) => [e.path, e.permalink, e.visibility === 'internal' ? e.excerpt?.trim() : undefined])
    .filter((s): s is string => !!s);
  function check(text: string) {
    const normalized = text
      // Embedded typefaces are doc-kun's own binary assets; base64 can spell a secret-like prefix by chance.
      .replace(/url\(data:font\/woff2;base64,[A-Za-z0-9+/=]+\)/g, 'url()')
      .replaceAll('&lt;', '<')
      .replaceAll('&gt;', '>')
      .replaceAll('&quot;', '"')
      .replaceAll('&#39;', "'")
      .replaceAll('&apos;', "'")
      .replaceAll('&amp;', '&')
      .replace(/\\([_.[\]()])/g, '$1');
    for (const [reason, re] of Object.entries(patterns)) if (re.test(normalized)) found.add(reason);
    const posix = normalized.replaceAll('\\', '/');
    if (forbidden.some((value) => normalized.includes(value) || posix.includes(value))) found.add('private evidence');
  }
  return { check, found, report: (): LeakageReport => ({ ok: found.size === 0, findings: [...found] }) };
}

export function requireSafe(report: LeakageReport) {
  if (!report.ok)
    throw new DocKunError('verification_failed', 'Client export withheld because the leakage scan failed.', {
      details: { findings: report.findings },
    });
}

export function checkContent(bundle: RenderBundle, value: unknown) {
  const scan = checker(bundle);
  function visit(v: unknown) {
    if (typeof v === 'string') {
      if (bundle.audience === 'user') scan.check(v);
      else if (localPathStart.test(v) || patterns.secret.test(v))
        throw new DocKunError('verification_failed', 'Export contains a secret or absolute path.');
    } else if (v && typeof v === 'object') Object.values(v).forEach(visit);
  }
  visit(value);
  requireSafe(scan.report());
}

export async function scanClientLeakage(files: string[] | string, bundle: RenderBundle): Promise<LeakageReport> {
  const parsed = RenderBundle.parse(bundle);
  if (parsed.audience !== 'user') return { ok: true, findings: [] };
  const scan = checker(parsed);
  const paths =
    typeof files === 'string'
      ? (await entries(files)).files.map((name) => {
          scan.check(name);
          return join(files, name);
        })
      : files;
  for (const file of paths) {
    scan.check(basename(file));
    if (!(await lstat(file)).isFile()) throw new DocKunError('invalid_input', 'Expected a regular export file.');
    const bytes = await readFile(file);
    try {
      if (/\.docx$/i.test(file)) {
        for (const [name, part] of Object.entries(unzipDocx(bytes))) {
          if (name.endsWith('.png')) {
            pngText(Buffer.from(part)).forEach(scan.check);
            continue;
          }
          const content = Buffer.from(part).toString();
          scan.check(content);
          if (name.endsWith('.xml')) scan.check(content.replace(/<[^>]*>/g, ''));
        }
      } else if (/\.pdf$/i.test(file)) scan.check(pdfText(bytes));
      else if (/\.png$/i.test(file)) pngText(bytes).forEach(scan.check);
      else scan.check(bytes.toString());
    } catch {
      scan.found.add('unreadable document');
    }
  }
  return scan.report();
}
