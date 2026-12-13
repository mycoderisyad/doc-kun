import type { Evidence, Snapshot } from '@doc-kun/contracts';
import { spanEvidence } from '../ingestion/scan.js';
import { verifyCandidate, type VerifiedClaim } from '../evidence/verifier.js';
import type { Store } from '../store/store.js';
import { sanitizeForExport } from './sanitize.js';

export const README_RUN_ID = 'deterministic:readme/1';
const README = 'README.md';
const LIMITATION = 'From the project README. Check against the current version before use.';
/** Statements stay below the 2000-character claim limit. */
const STATEMENT_BUDGET = 1800;

export type ReadmeBlock =
  | { kind: 'prose'; lineStart: number; lineEnd: number; heading?: string; chunks: string[] }
  | { kind: 'code'; lineStart: number; lineEnd: number; heading?: string; language: string };
export interface ReadmeChapter {
  title: string;
  slug: string;
  lineStart: number;
  blocks: ReadmeBlock[];
}

const SKIPPED = /^(?:contents|table of contents|toc|daftar isi)$/i;
const LANGUAGE: Record<string, string> = { sh: 'bash', shell: 'bash', console: 'bash', zsh: 'bash', ps1: 'powershell', yml: 'yaml' };

function slugify(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 64) || 'section'
  );
}

/** Heading text without emphasis, code or link markup. */
function headingText(raw: string): string {
  return raw
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[`*_]/g, '')
    .replace(/\s+#+\s*$/, '')
    .trim();
}

/** Images, badges and raw HTML say nothing a reader can act on in a guide. */
function decorative(lines: string[]): boolean {
  return lines.every((l) => /^\s*(?:!\[|\[!\[|<)/.test(l));
}

/** Splits a long list or table into statements that each fit a claim; a table repeats its header. */
function chunk(lines: string[]): string[] {
  const table = lines[0]?.trim().startsWith('|') && /^\s*\|?[\s:-]+\|/.test(lines[1] ?? '');
  const head = table ? lines.slice(0, 2) : [];
  const body = table ? lines.slice(2) : lines;
  const out: string[][] = [];
  let size = 0;
  for (const line of body) {
    const continuation = !table && /^\s{2,}\S/.test(line);
    if (out.length && size + line.length > STATEMENT_BUDGET && !continuation) {
      out.push([]);
      size = 0;
    }
    if (!out.length) out.push([]);
    out.at(-1)!.push(line);
    size += line.length + 1;
  }
  return out.map((rows) => [...head, ...rows].join('\n'));
}

/**
 * Chapters of a README: one per second-level heading, in reading order. Prose, lists and tables are
 * kept as written (link and code markup included); fenced code keeps its language. Lines are 1-based.
 */
export function parseReadme(content: string): ReadmeChapter[] {
  const lines = content.split('\n').map((l) => l.replace(/\r$/, ''));
  const chapters: ReadmeChapter[] = [];
  let chapter: ReadmeChapter | undefined;
  let heading: string | undefined;
  let prose: { start: number; lines: string[] } | undefined;
  const flush = () => {
    if (!prose || !chapter) return (prose = undefined);
    const text = prose.lines.map((l) => l.replace(/^\s*>\s?/, ''));
    if (!decorative(prose.lines)) {
      chapter.blocks.push({
        kind: 'prose',
        lineStart: prose.start,
        lineEnd: prose.start + prose.lines.length - 1,
        ...(heading ? { heading } : {}),
        chunks: chunk(text),
      });
      heading = undefined;
    }
    prose = undefined;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = /^\s*(```+|~~~+)\s*([\w+-]*)/.exec(line);
    if (fence) {
      flush();
      const close = lines.findIndex((l, j) => j > i && l.trim().startsWith(fence[1]!));
      const end = close < 0 ? lines.length : close;
      if (chapter && end - 1 >= i + 1 && lines.slice(i + 1, end).some((l) => l.trim())) {
        const raw = (fence[2] || 'text').toLowerCase();
        chapter.blocks.push({
          kind: 'code',
          lineStart: i + 2,
          lineEnd: end,
          ...(heading ? { heading } : {}),
          language: LANGUAGE[raw] ?? raw,
        });
        heading = undefined;
      }
      i = end;
      continue;
    }
    const title = /^(#{1,6})\s+(.+)$/.exec(line);
    if (title) {
      flush();
      const level = title[1]!.length;
      const text = headingText(title[2]!);
      if (level === 1) {
        chapter = undefined;
      } else if (level === 2) {
        chapter = SKIPPED.test(text) ? undefined : { title: text, slug: slugify(text), lineStart: i + 1, blocks: [] };
        if (chapter) chapters.push(chapter);
        heading = undefined;
      } else heading = text;
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    if (/^\s*(?:---+|\*\*\*+)\s*$/.test(line)) {
      flush();
      continue;
    }
    if (!prose) prose = { start: i + 1, lines: [] };
    prose.lines.push(line);
  }
  flush();
  return chapters.filter((c) => c.blocks.length > 0);
}

/** The evidence a README block is cited by; identical for every scan of the same bytes. */
export function readmeBlockEvidence(
  snapshot: Pick<Snapshot, 'id' | 'commitSha' | 'dirty'>,
  content: string,
  block: ReadmeBlock,
  capturedAt: string,
): Evidence {
  return spanEvidence(snapshot, README, content, block.lineStart, block.lineEnd, 'existing_doc', capturedAt);
}

/**
 * README chapters as observed claims: each paragraph, list or table quotes the README and cites
 * its exact lines. Code blocks get evidence only; sections cite them as code blocks. A statement
 * that would need redaction (secret, absolute path) is left out rather than altered.
 */
export function readmeFacts(store: Store, snapshot: Pick<Snapshot, 'id' | 'commitSha' | 'dirty'>, capturedAt: string): VerifiedClaim[] {
  const included = store.listEvidence(snapshot.id, 'existing_doc').some((e) => e.locator.path === README && !e.locator.lineStart);
  const content = included ? store.readFileText(snapshot.id, README) : null;
  if (!content) return [];
  const results: VerifiedClaim[] = [];
  let n = 0;
  for (const chapter of parseReadme(content)) {
    for (const block of chapter.blocks) {
      const evidence = readmeBlockEvidence(snapshot, content, block, capturedAt);
      if (block.kind === 'code') {
        if (!sanitizeForExport(evidence.excerpt ?? '').changed) store.putEvidence(evidence);
        continue;
      }
      store.putEvidence(evidence);
      for (const statement of block.chunks) {
        if (sanitizeForExport(statement).changed) continue;
        results.push(
          verifyCandidate(
            {
              localId: 'readme-' + String(n++).padStart(4, '0'),
              statement,
              subjectId: 'path:' + README,
              evidenceIds: [evidence.id],
              scopeSnapshotId: snapshot.id,
              category: 'structure',
              limitations: [LIMITATION],
            },
            { store, snapshotId: snapshot.id, runId: README_RUN_ID, origin: 'deterministic', knownSubjects: new Set(['path:' + README]) },
          ),
        );
      }
    }
  }
  return results;
}
