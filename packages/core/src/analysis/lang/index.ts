import type { Snapshot } from '@doc-kun/contracts';
import { languageOf } from '../../ingestion/policy.js';
import { IndexBuilder, type CodeIndex } from '../code-index.js';
import type { SourceInput } from '../ts-index.js';
import { linkCalls, linkImports, parseFiles, registerDeclarations, resolvedImports, scopedResolver, type LanguageSpec } from './extract.js';
import { indexRust } from './rust.js';
import { indexSlint } from './slint.js';
import { GRAMMAR_SPECS, sharedNamespace } from './specs.js';

export const LANGUAGE_ANALYZER_VERSION = 'lang-index/1';

/** Languages with declaration-level indexing outside the TypeScript indexer. */
export const STRUCTURAL_LANGUAGE_IDS: readonly string[] = ['rust', ...GRAMMAR_SPECS.map((s) => s.id), 'slint'];

/** Formats that carry data or prose, not code: they get no module node. */
const NOT_CODE = new Set(['text', 'json', 'markdown', 'yaml', 'toml', 'css', 'html', 'typescript', 'javascript']);
/** Files above this size are generated or vendored far more often than written by hand. */
const MAX_PARSE_BYTES = 1_500_000;

export interface LanguageIndexOptions {
  /** Rethrow a failing language pass instead of recording it as a limitation. */
  strict?: boolean;
}

function groupByLanguage(sources: SourceInput[]): Map<string, SourceInput[]> {
  const hasCpp = sources.some((s) => languageOf(s.path) === 'cpp');
  const groups = new Map<string, SourceInput[]>();
  for (const source of sources) {
    let lang = languageOf(source.path);
    // A `.h` file is read as C++ when the repository has C++ sources next to it.
    if (lang === 'c' && hasCpp && /\.h$/i.test(source.path)) lang = 'cpp';
    groups.set(lang, [...(groups.get(lang) ?? []), source]);
  }
  return groups;
}

async function indexWithSpec(builder: IndexBuilder, spec: LanguageSpec, files: SourceInput[], known: ReadonlySet<string>): Promise<void> {
  const parsed = await parseFiles(spec, files);
  const registered = registerDeclarations(builder, spec, parsed);
  const shared = sharedNamespace(spec);
  linkCalls(builder, parsed, registered, scopedResolver(spec, parsed, registered, shared, resolvedImports(spec, parsed, known)), 'Resolved by name; no type checking was run.');
  linkImports(builder, spec, parsed, known);
  if (spec.calls) {
    builder.limitations.push(
      `${spec.label} calls are linked by name: within a file${spec.implicitThis ? ', within a type' : ''}${shared ? ', within a package' : ''}${spec.resolveImport ? ', or to a top-level function of an imported file' : ''}. Calls through objects and names declared more than once are not resolved.`,
    );
  } else {
    builder.limitations.push(`${spec.label} calls are not linked.`);
  }
}

/**
 * Index every non-TypeScript source file of a snapshot: declarations, tests, imports and calls
 * for languages with a grammar, a scanner for Slint, and a module node for any other code file
 * so that it can still be cited as a subject.
 */
export async function buildLanguageIndex(snapshot: Snapshot, sources: SourceInput[], fileEvidence: Map<string, string>, now: string, opts: LanguageIndexOptions = {}): Promise<CodeIndex> {
  const builder = new IndexBuilder(snapshot, new Map(sources.map((s) => [s.path, s.content])), fileEvidence, now, 'lang');
  const known = new Set(sources.map((s) => s.path));
  const fileOnly = new Map<string, number>();
  const asFile = (lang: string, source: SourceInput): void => {
    builder.module(source.path, 'module', source.content.split('\n').length);
    fileOnly.set(lang, (fileOnly.get(lang) ?? 0) + 1);
  };
  const run = async (label: string, files: SourceInput[], lang: string, pass: (parseable: SourceInput[]) => Promise<void> | void): Promise<void> => {
    const parseable = files.filter((f) => f.content.length <= MAX_PARSE_BYTES);
    const oversized = files.filter((f) => f.content.length > MAX_PARSE_BYTES);
    for (const f of oversized) asFile(lang, f);
    if (oversized.length > 0) builder.limitations.push(`${oversized.length} ${label} file(s) larger than ${MAX_PARSE_BYTES} bytes are indexed as files only.`);
    try {
      await pass(parseable);
    } catch (err) {
      if (opts.strict) throw err;
      builder.limitations.push(`${label} indexing stopped early (${err instanceof Error ? err.message : String(err)}); declarations for that language are incomplete.`);
    }
  };

  const groups = groupByLanguage(sources);
  const specs = new Map(GRAMMAR_SPECS.map((s) => [s.id, s]));
  for (const [lang, files] of groups) {
    if (NOT_CODE.has(lang)) continue;
    if (lang === 'rust') {
      const manifests = sources.filter((s) => /(^|\/)Cargo\.toml$/.test(s.path));
      await run('Rust', files, lang, (parseable) => indexRust(builder, parseable, manifests));
    } else if (lang === 'slint') {
      await run('Slint', files, lang, (parseable) => indexSlint(builder, parseable, known));
    } else {
      const spec = specs.get(lang);
      if (spec) await run(spec.label, files, lang, (parseable) => indexWithSpec(builder, spec, parseable, known));
      else for (const f of files) asFile(lang, f);
    }
  }
  if (fileOnly.size > 0) {
    const list = [...fileOnly].sort((a, b) => b[1] - a[1]).map(([lang, count]) => `${lang} (${count})`);
    builder.limitations.push(`Indexed as files only, without declarations: ${list.join(', ')}.`);
  }
  return builder.result();
}
