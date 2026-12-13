import { createRequire } from 'node:module';
import { Language, Parser, Query } from 'web-tree-sitter';

/**
 * Tree-sitter runtime (WebAssembly, no native build). Grammars come from two prebuilt packages:
 * `@repomix/tree-sitter-wasms` and `@vscode/tree-sitter-wasm`. Both load with web-tree-sitter 0.27.
 */
export type GrammarSource = 'repomix' | 'vscode';

export interface GrammarRef {
  source: GrammarSource;
  /** File stem after `tree-sitter-`, e.g. `rust`, `c_sharp`, `bash`. */
  name: string;
}

const require = createRequire(import.meta.url);
let ready: Promise<void> | null = null;
const languages = new Map<string, Promise<Language>>();

function wasmPath(ref: GrammarRef): string {
  return ref.source === 'repomix'
    ? require.resolve(`@repomix/tree-sitter-wasms/out/tree-sitter-${ref.name}.wasm`)
    : require.resolve(`@vscode/tree-sitter-wasm/wasm/tree-sitter-${ref.name}.wasm`);
}

export async function loadGrammar(ref: GrammarRef): Promise<Language> {
  ready ??= Parser.init();
  await ready;
  const key = `${ref.source}:${ref.name}`;
  let loading = languages.get(key);
  if (!loading) {
    loading = Language.load(wasmPath(ref));
    languages.set(key, loading);
  }
  return loading;
}

export function newParser(language: Language): Parser {
  const parser = new Parser();
  parser.setLanguage(language);
  return parser;
}

export function compileQuery(language: Language, source: string): Query {
  return new Query(language, source);
}
