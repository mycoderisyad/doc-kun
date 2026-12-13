import {
  ClaimCandidate,
  sha256,
  stableId,
  type Audience,
  type Claim,
  type ClaimStatus,
  type Evidence,
  type Verification,
} from '@doc-kun/contracts';
import type { Store } from '../store/store.js';

export type ClaimOrigin = 'deterministic' | 'model' | 'runtime';

export interface VerifyContext {
  store: Store;
  snapshotId: string;
  runId: string;
  origin: ClaimOrigin;
  /** Stable keys of graph nodes known in this snapshot (symbol/module/test/route…). */
  knownSubjects: Set<string>;
  audience?: Audience[];
}

export interface VerifiedClaim {
  claim: Claim;
  verifications: Verification[];
}

const RUNTIME_KINDS = new Set(['runtime', 'ui_dom', 'screenshot']);
const HISTORY_KINDS = new Set(['commit', 'git_diff', 'pr', 'issue', 'release']);
const MOTIVE = /\b(because|in order to|so that|to (?:improve|fix|support|prevent|avoid|enable|allow)|motivat|reason|intended|rationale)\b/i;
/** Purpose/causal wording outside quoted literals ("was created to X", "due to", "aims to"). */
const PURPOSE = /\b(?:because|since|due to|so that|in order|purpose|goal|aim(?:s|ed)?|intend\w*|motivat\w*|reason\w*|rationale|why)\b|\b(?:was|were|is|are|been)\s+(?:\w+\s+){0,2}to\s+[a-z]/i;

/** Normalize text for literal matching: drop comment markers, collapse whitespace. */
export function normalizeForMatch(text: string): string {
  return (
    text
      // Chained member access split across lines (`api` / `.fetchOverview()`) reads as
      // `api.fetchOverview()`. Joined only after code characters, never across a comment end.
      .replace(/([A-Za-z0-9_$)\]])[ \t]*\r?\n\s*(\??\.)(?=[A-Za-z_$])/g, '$1$2')
      .replace(/\/\*\*?|\*\//g, ' ')
      .replace(/^\s*\*\s?/gm, ' ')
      // Line comment markers at the start of a line, so a sentence spanning `///` lines reads as one.
      .replace(/^[ \t]*\/\/[/!]?[ \t]?/gm, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

const WORD = /[A-Za-z0-9_$]/;

/** True when `needle` occurs in `hay` and is not glued to a longer identifier on either side. */
export function containsToken(hay: string, needle: string): boolean {
  if (needle === '') return false;
  const guardStart = WORD.test(needle[0] ?? '');
  const guardEnd = WORD.test(needle[needle.length - 1] ?? '');
  for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + 1)) {
    const before = i > 0 ? hay[i - 1] ?? '' : '';
    const after = hay[i + needle.length] ?? '';
    if ((!guardStart || !WORD.test(before)) && (!guardEnd || !WORD.test(after))) return true;
  }
  return false;
}

/** Literals the statement asserts verbatim: `code spans` and "double-quoted text". */
export function extractLiterals(statement: string): string[] {
  const out: string[] = [];
  for (const m of statement.matchAll(/`([^`]+)`/g)) if (m[1]) out.push(m[1]);
  for (const m of statement.matchAll(/"([^"]{2,})"/g)) if (m[1]) out.push(m[1]);
  return out;
}

function evidenceText(store: Store, ev: Evidence): string {
  if (ev.excerpt !== undefined) return ev.excerpt;
  if (ev.locator.path) return store.readFileText(ev.snapshotId, ev.locator.path) ?? '';
  return '';
}

/** `<Tag>` / `<Tag />` literals must match an opening `<Tag` in the cited text, not the bare name. */
function tagOpening(literal: string): string | null {
  const m = /^<([A-Za-z_$][\w$.]*)\s*\/?>$/.exec(literal);
  return m ? `<${m[1]}` : null;
}

/**
 * Deterministic publication gate. Model self-reported confidence is never an input.
 * Status rules:
 *  - any failed integrity/grounding check -> rejected
 *  - deterministic extractor claims with all checks passing -> observed
 *  - runtime claims backed by passed journey evidence -> observed
 *  - model claims -> at most inferred (semantic entailment is not machine-proven);
 *    instruction claims without runtime evidence -> unverified (withheld)
 */
export function verifyCandidate(raw: unknown, ctx: VerifyContext): VerifiedClaim {
  const checks: Array<Omit<Verification, 'id' | 'claimId'>> = [];
  const parsed = ClaimCandidate.safeParse(raw);
  const fallbackStatement = typeof raw === 'object' && raw !== null && 'statement' in raw ? String((raw as { statement: unknown }).statement).slice(0, 2000) : 'invalid candidate';
  if (!parsed.success) {
    return finalize(
      {
        localId: 'invalid',
        statement: fallbackStatement || 'invalid candidate',
        subjectId: 'invalid',
        evidenceIds: [],
        scopeSnapshotId: ctx.snapshotId,
        category: 'inference',
        limitations: [],
      },
      [{ check: 'schema', result: 'fail', method: 'deterministic', detail: parsed.error.message.slice(0, 500), evidenceIds: [] }],
      ctx,
      'rejected',
    );
  }
  const c = parsed.data;
  checks.push({ check: 'schema', result: 'pass', method: 'deterministic', detail: 'candidate matches schema', evidenceIds: [] });

  if (c.scopeSnapshotId !== ctx.snapshotId) {
    checks.push({ check: 'snapshot_scope', result: 'fail', method: 'deterministic', detail: `scope ${c.scopeSnapshotId} != ${ctx.snapshotId}`, evidenceIds: [] });
    return finalize(c, checks, ctx, 'rejected');
  }

  const evidence: Evidence[] = [];
  for (const id of c.evidenceIds) {
    const ev = ctx.store.getEvidence(id);
    if (!ev || ev.snapshotId !== ctx.snapshotId) {
      checks.push({ check: 'evidence_exists', result: 'fail', method: 'deterministic', detail: `unknown or out-of-snapshot evidence ${id}`, evidenceIds: [] });
      return finalize(c, checks, ctx, 'rejected');
    }
    evidence.push(ev);
  }
  checks.push({ check: 'evidence_exists', result: 'pass', method: 'deterministic', detail: `${evidence.length} evidence record(s) in snapshot`, evidenceIds: c.evidenceIds });

  // Source existence + content integrity.
  for (const ev of evidence) {
    if (!ev.locator.path || !['source', 'test', 'existing_doc'].includes(ev.kind)) continue;
    const text = ctx.store.readFileText(ctx.snapshotId, ev.locator.path);
    if (text === null) {
      checks.push({ check: 'source_exists', result: 'fail', method: 'deterministic', detail: `file ${ev.locator.path} not in snapshot`, evidenceIds: [ev.id] });
      return finalize(c, checks, ctx, 'rejected');
    }
    if (ev.locator.lineStart !== undefined && ev.locator.lineEnd !== undefined) {
      const lines = text.split('\n');
      if (ev.locator.lineEnd > lines.length) {
        checks.push({ check: 'line_range', result: 'fail', method: 'deterministic', detail: `lines ${ev.locator.lineStart}-${ev.locator.lineEnd} exceed ${lines.length}`, evidenceIds: [ev.id] });
        return finalize(c, checks, ctx, 'rejected');
      }
      const actual = lines.slice(ev.locator.lineStart - 1, ev.locator.lineEnd).join('\n');
      if (sha256(actual) !== ev.contentHash || (ev.excerpt !== undefined && ev.excerpt !== actual)) {
        checks.push({ check: 'content_integrity', result: 'fail', method: 'deterministic', detail: `span hash mismatch for ${ev.locator.path}`, evidenceIds: [ev.id] });
        return finalize(c, checks, ctx, 'rejected');
      }
    } else if (sha256(text) !== ev.contentHash) {
      checks.push({ check: 'content_integrity', result: 'fail', method: 'deterministic', detail: `file hash mismatch for ${ev.locator.path}`, evidenceIds: [ev.id] });
      return finalize(c, checks, ctx, 'rejected');
    }
  }
  checks.push({ check: 'content_integrity', result: 'pass', method: 'deterministic', detail: 'stored hashes recomputed from snapshot bytes', evidenceIds: c.evidenceIds });

  // Subject must be a known graph entity (fake symbol detection).
  if (/^(symbol|module|test|route|ui|journey):/.test(c.subjectId) && !ctx.knownSubjects.has(c.subjectId)) {
    checks.push({ check: 'subject_exists', result: 'fail', method: 'deterministic', detail: `subject ${c.subjectId} not found in snapshot index`, evidenceIds: [] });
    return finalize(c, checks, ctx, 'rejected');
  }
  checks.push({ check: 'subject_exists', result: knownSubject(c.subjectId, ctx) ? 'pass' : 'unknown', method: 'deterministic', detail: c.subjectId, evidenceIds: [] });

  // Literal grounding: every quoted literal must occur in cited evidence (or be a cited path).
  const haystack = evidence.map((ev) => normalizeForMatch(evidenceText(ctx.store, ev))).join('\n');
  const paths = new Set(evidence.flatMap((ev) => (ev.locator.path ? [ev.locator.path] : [])));
  // A cited commit/release/PR's own SHA is part of its locator, not its excerpt.
  const historyShas = evidence.flatMap((ev) => (HISTORY_KINDS.has(ev.kind) && ev.locator.commitSha ? [ev.locator.commitSha.toLowerCase()] : []));
  const isCitedSha = (lit: string): boolean => /^[0-9a-f]{7,40}$/i.test(lit) && historyShas.some((sha) => sha.startsWith(lit.toLowerCase()));
  // Paths are exempt only when they are the locator of cited evidence.
  const ungrounded = extractLiterals(c.statement).filter((lit) => {
    if (paths.has(lit) || isCitedSha(lit)) return false;
    const tag = tagOpening(lit);
    if (tag) return !containsToken(haystack, tag);
    // A literal made only of comment-marker characters (`*`) must not normalize to nothing.
    return !containsToken(haystack, normalizeForMatch(lit) || lit.trim());
  });
  if (ungrounded.length > 0) {
    checks.push({
      check: 'literal_grounding',
      result: 'fail',
      method: 'deterministic',
      detail: `not found in cited evidence: ${ungrounded.map((l) => JSON.stringify(l.slice(0, 80))).join(', ')}`,
      evidenceIds: c.evidenceIds,
    });
    return finalize(c, checks, ctx, 'rejected');
  }
  checks.push({ check: 'literal_grounding', result: 'pass', method: 'deterministic', detail: 'all quoted literals occur in cited evidence', evidenceIds: c.evidenceIds });

  const hasRuntime = evidence.some((e) => RUNTIME_KINDS.has(e.kind));
  const hasHistory = evidence.some((e) => HISTORY_KINDS.has(e.kind));
  const limitations = [...c.limitations];
  let status: ClaimStatus;

  if (c.category === 'historical') {
    if (!hasHistory) {
      checks.push({ check: 'history', result: 'fail', method: 'deterministic', detail: 'historical claim cites no commit/diff/PR/issue/release evidence', evidenceIds: [] });
      return finalize(c, checks, ctx, 'rejected');
    }
    const prose = c.statement.replace(/`[^`]*`|"[^"]*"/g, ' ');
    const motiveInStatement = MOTIVE.test(prose) || PURPOSE.test(prose);
    const motiveInEvidence = evidence.some((e) => HISTORY_KINDS.has(e.kind) && MOTIVE.test(e.excerpt ?? ''));
    checks.push({ check: 'history', result: 'pass', method: 'deterministic', detail: 'cites exact history evidence', evidenceIds: c.evidenceIds });
    if (motiveInStatement && !motiveInEvidence) limitations.push('Stated rationale is an interpretation; no explicit rationale found in cited history.');
    status = ctx.origin === 'deterministic' && !motiveInStatement ? 'observed' : 'inferred';
  } else if (c.category === 'instruction') {
    if (!hasRuntime) {
      checks.push({ check: 'runtime', result: 'unknown', method: 'deterministic', detail: 'instruction not demonstrated by a passed journey run', evidenceIds: [] });
      status = 'unverified';
    } else {
      checks.push({ check: 'runtime', result: 'pass', method: 'deterministic', detail: 'backed by passed journey evidence', evidenceIds: c.evidenceIds });
      status = ctx.origin === 'model' ? 'inferred' : 'observed';
    }
  } else if (c.category === 'behavior') {
    if (hasRuntime && ctx.origin === 'runtime') {
      status = 'observed';
    } else {
      limitations.push('Derived from source/test text; behavior was not executed by doc-kun.');
      status = 'inferred';
    }
    checks.push({ check: 'runtime', result: hasRuntime ? 'pass' : 'unknown', method: 'deterministic', detail: hasRuntime ? 'runtime evidence cited' : 'no runtime evidence', evidenceIds: [] });
  } else if (c.category === 'inference') {
    status = 'inferred';
  } else {
    status = ctx.origin === 'model' ? 'inferred' : 'observed';
  }

  if (ctx.origin === 'model') {
    checks.push({
      check: 'semantic_entailment',
      result: 'unknown',
      method: 'deterministic',
      detail: 'Model-generated wording: references and literals verified, semantic entailment not machine-proven.',
      evidenceIds: [],
    });
  }
  return finalize({ ...c, limitations }, checks, ctx, status);
}

function knownSubject(subject: string, ctx: VerifyContext): boolean {
  return ctx.knownSubjects.has(subject);
}

function finalize(c: ClaimCandidate, checks: Array<Omit<Verification, 'id' | 'claimId'>>, ctx: VerifyContext, status: ClaimStatus): VerifiedClaim {
  const id = stableId('clm', { snapshotId: ctx.snapshotId, statement: c.statement, subjectId: c.subjectId, evidenceIds: [...c.evidenceIds].sort(), origin: ctx.origin });
  const verifications: Verification[] = checks.map((check) => ({ ...check, id: stableId('ver', { claimId: id, check: check.check, detail: check.detail }), claimId: id }));
  const audience: Audience[] = ctx.audience ?? (c.category === 'instruction' ? ['user'] : ['developer', 'agent']);
  const claim: Claim = {
    ...c,
    evidenceIds: c.evidenceIds.length > 0 ? c.evidenceIds : [],
    id,
    status,
    verificationIds: verifications.map((v) => v.id),
    audience,
    generatedByRunId: ctx.runId,
  };
  return { claim, verifications };
}

/** Persist verified claims. Rejected invalid-schema candidates without evidence are reported, not stored. */
export function storeVerified(store: Store, results: VerifiedClaim[]): { stored: number; dropped: number } {
  let stored = 0;
  let dropped = 0;
  store.transaction(() => {
    for (const r of results) {
      if (r.claim.evidenceIds.length === 0) {
        dropped++;
        continue;
      }
      store.putClaim(r.claim);
      for (const v of r.verifications) store.putVerification(v);
      stored++;
    }
  });
  return { stored, dropped };
}
