import { LOCAL_PATH_START } from '@doc-kun/publishing';
import { redactSecrets } from '../ingestion/policy.js';

/**
 * Export-time redaction for internal (developer/agent) documents. Source excerpts may legitimately
 * contain secret-like test strings or absolute paths; they are masked rather than published, and
 * claims whose statement would need masking are withheld instead of being altered.
 */
const EXPORT_PATTERNS: RegExp[] = [
  // Same definition of an absolute path as the export check, extended to the end of the path.
  new RegExp(`${LOCAL_PATH_START}[^\\s'"\`)]*`, 'gi'),
  /\bsk-[A-Za-z0-9_-]*/g,
  /FAKE-FIXTURE-SECRET[\w-]*/gi,
  /(?:AKIA|ASIA)[A-Z0-9]{16}/g,
  /-----BEGIN[^\n]*/g,
  /gh[pousr]_[\w-]{16,}/g,
];

export function sanitizeForExport(text: string): { text: string; changed: boolean } {
  let out = redactSecrets(text);
  for (const re of EXPORT_PATTERNS) out = out.replace(re, '[REDACTED]');
  return { text: out, changed: out !== text };
}
