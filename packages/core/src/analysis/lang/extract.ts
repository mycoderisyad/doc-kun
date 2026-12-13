import { posix } from 'node:path';
import type { Node, Query } from 'web-tree-sitter';
import { normalizeForMatch } from '../../evidence/verifier.js';
import { TEST_LIMITATION, type IndexBuilder } from '../code-index.js';
import type { SymbolInfo, SymbolKind } from '../ts-index.js';
import { compileQuery, loadGrammar, newParser, type GrammarRef } from './runtime.js';

/**
 * What a language needs to supply for structural indexing. Everything is read from the syntax
 * tree; nothing is executed and no type inference is attempted.
 */
export interface LanguageSpec<X = unknown> {
  /** Language ID as returned by `languageOf`. */
  id: string;
  label: string;
  grammar: GrammarRef;
  /**
   * Each pattern captures `@name` and one `@def.<kind>` on the declaration node. An optional
   * `@sig` marks the node the signature is read from when it is not the declaration itself.
   * When two patterns match the same declaration, the earlier pattern wins.
   */
  definitions: string;
  /** Joins container names into a qualified name: `::` or `.`. */
  separator: string;
  /** Ancestor node types that qualify a nested declaration, with how to read their name. */
  containers: Record<string, (node: Node) => string | null>;
  /** Containers that are types: a function declared inside one is a method. */
  typeContainers: readonly string[];
  /** A declaration nested in one of these is local to a body and is not indexed. */
  localScopes: readonly string[];
  /** Fields whose start ends the signature, tried in order. Default `['body']`. */
  bodyFields?: readonly string[];
  /** Declaration node types whose signature stops at the first `{`. */
  cutAtBrace?: readonly string[];
  /** Type a declaration belongs to when that is written on the declaration itself (Go receivers, `A::m`). */
  ownerOf?(def: Node): string | null;
  /** Refine the kind a pattern assigned (one node type covering `class`, `struct`, `enum`). */
  kindOf?(def: Node, kind: SymbolKind): SymbolKind;
  /** Leave a matched declaration out (prototypes outside headers). */
  skip?(def: Node, name: string, path: string): boolean;
  /** A bare call inside a type may refer to a member of that type. */
  implicitThis?: boolean;
  exported(def: Node, name: string, scope: readonly string[], path: string): boolean;
  isTest?(def: Node, name: string, path: string, scope: readonly string[]): boolean;
  isTestFile?(path: string): boolean;
  /** A comment directly above a declaration is its doc comment when its text matches. */
  docPattern?: RegExp;
  /** Sibling node types allowed between the doc comment and the declaration (attributes). */
  skipBeforeDoc?: readonly string[];
  /** Language-specific documentation (a docstring). Return the raw text. */
  docOf?(def: Node): string | null;
  /** Captures `@callee` on the callee of a direct call. */
  calls?: string;
  /** Reject a captured callee that the query alone cannot rule out. */
  acceptCall?(callee: Node): boolean;
  /** Captures `@import` on the statement and `@path` on the module specifier. */
  imports?: string;
  /** Name of the dependency an unresolved import refers to; `null` ignores it. */
  packageOf?(specifier: string, known: ReadonlySet<string>): string | null;
  /** Repository path an import refers to, when that can be decided from paths alone. */
  resolveImport?(fromPath: string, specifier: string, known: ReadonlySet<string>): string | null;
  /** Extra per-file facts for a language-specific pass. Must return plain data. */
  extra?(root: Node, source: string, path: string): X;
}

export interface Decl {
  name: string;
  /** Container names plus the name, joined by the language separator. */
  qualified: string;
  scope: string[];
  /** The part of `scope` made of namespaces or modules, without enclosing types. */
  moduleScope: string[];
  kind: SymbolKind;
  exported: boolean;
  signature: string;
  doc: string | null;
  /** First line of the declaration including its doc comment and attributes (1-based). */
  lineStart: number;
  declLine: number;
  lineEnd: number;
  isTest: boolean;
  /** False for prototypes and signatures without an implementation. */
  hasBody: boolean;
}

export interface CallSite {
  callee: string;
  line: number;
  lineEnd: number;
  /** Index into `decls` of the innermost enclosing declaration, or null at file level. */
  owner: number | null;
}

export interface ImportSite {
  specifier: string;
  line: number;
  lineEnd: number;
}

export interface ParsedFile<X = unknown> {
  path: string;
  lines: number;
  decls: Decl[];
  calls: CallSite[];
  imports: ImportSite[];
  extra: X | undefined;
  hasError: boolean;
}

const CONTAINER_KINDS = new Set<SymbolKind>(['class', 'interface', 'struct', 'enum', 'trait', 'union', 'module', 'namespace', 'component', 'global']);
const MAX_SIGNATURE = 300;

/** Last row a node occupies. A node ending at column 0 ends on the previous row. */
export function lastRow(node: Node): number {
  const end = node.endPosition;
  return end.column === 0 && end.row > node.startPosition.row ? end.row - 1 : end.row;
}

/** Named siblings directly above `node` with no blank line in between, nearest first. */
export function siblingsAbove(node: Node, types: readonly string[]): Node[] {
  const out: Node[] = [];
  let row = node.startPosition.row;
  for (let p = node.previousNamedSibling; p; p = p.previousNamedSibling) {
    if (!types.includes(p.type) || lastRow(p) < row - 1) break;
    out.push(p);
    row = p.startPosition.row;
  }
  return out;
}

function stripCommentMarkers(line: string): string {
  return line
    .replace(/^\s*(?:\/\/[/!]?|\/\*+!?|\*+(?!\/)|#+!?|--+|;+|"""|''')\s?/, '')
    .replace(/\s*(?:\*+\/|"""|''')\s*$/, '')
    .trim();
}

/**
 * Opening sentence of a doc comment. Lines that hold only a markup tag are skipped. The sentence
 * continues onto following lines only for comment styles whose markers the verifier strips
 * (`//`, block comments, docstrings); a `#` comment yields its first line.
 */
export function firstDocLine(text: string): string | null {
  const raw = text.split('\n');
  const joinable = !raw.some((line) => /^\s*(?:#|--|;)/.test(line));
  const lines = raw.map((line) => stripCommentMarkers(line).replace(/^<(\w+)>\s*(.*?)\s*<\/\1>$/, '$2'));
  const skip = (line: string): boolean => !line || /^<\/?[\w:-]+[^>]*>$/.test(line) || /^@\w+$/.test(line);
  const start = lines.findIndex((line) => !skip(line));
  if (start < 0) return null;
  let out = lines[start] as string;
  for (let i = start + 1; joinable && i < lines.length && !/[.!?:]$/.test(out); i++) {
    const next = lines[i] as string;
    // A blank line, a tag or a list item ends the opening sentence.
    if (skip(next) || /^(?:[-*+#>@|]|\d+\.|```)/.test(next) || out.length + next.length > 280) break;
    out = `${out} ${next}`;
  }
  return out;
}

/** A doc line is quotable when the verifier can match it verbatim against the source. */
export function quotable(text: string): string | null {
  if (text.length < 8 || text.includes('"')) return null;
  if ((text.match(/`/g) ?? []).length % 2 !== 0) return null;
  if (text.length <= 300) return text;
  const cut = text.lastIndexOf(' ', 300);
  return text.slice(0, cut > 150 ? cut : 300);
}

function signatureOf(spec: LanguageSpec, def: Node, sigNode: Node, name: string): string {
  let end = sigNode.endIndex;
  let cut = false;
  for (const field of spec.bodyFields ?? ['body']) {
    const body = sigNode.childForFieldName(field);
    if (body) {
      end = body.startIndex;
      cut = true;
      break;
    }
  }
  let head = sigNode.text.slice(0, Math.max(0, end - sigNode.startIndex));
  if (!cut && (head.length > MAX_SIGNATURE || spec.cutAtBrace?.includes(def.type))) {
    const brace = head.indexOf('{');
    head = brace > 0 ? head.slice(0, brace) : (head.split('\n')[0] ?? '');
  }
  const sig = normalizeForMatch(head).replace(/[\s=:{;,(]+$/, '').trim();
  if (!sig || sig.length > MAX_SIGNATURE || sig.includes('`') || !sig.includes(name)) return name;
  // The verifier matches the signature against the cited lines after the same normalization.
  return normalizeForMatch(def.text).includes(sig) ? sig : name;
}

interface Compiled {
  spec: LanguageSpec;
  parse: (source: string) => { root: Node; dispose: () => void } | null;
  definitions: Query;
  calls: Query | null;
  imports: Query | null;
}

async function compile(spec: LanguageSpec): Promise<Compiled> {
  const language = await loadGrammar(spec.grammar);
  const parser = newParser(language);
  return {
    spec,
    parse: (source) => {
      const tree = parser.parse(source);
      return tree ? { root: tree.rootNode, dispose: () => tree.delete() } : null;
    },
    definitions: compileQuery(language, spec.definitions),
    calls: spec.calls ? compileQuery(language, spec.calls) : null,
    imports: spec.imports ? compileQuery(language, spec.imports) : null,
  };
}

function extractFile<X>(c: Compiled, path: string, source: string): ParsedFile<X> {
  const spec = c.spec as LanguageSpec<X>;
  const lines = source.split('\n').length;
  const parsed = c.parse(source);
  if (!parsed) return { path, lines, decls: [], calls: [], imports: [], extra: undefined, hasError: true };
  const { root } = parsed;
  try {
    const decls: Decl[] = [];
    const declIndexByNode = new Map<number, number>();
    const skip = spec.skipBeforeDoc ?? [];
    const found = new Map<string, { def: Node; nameNode: Node; sigNode: Node; kind: SymbolKind; pattern: number }>();
    for (const match of c.definitions.matches(root)) {
      const defCap = match.captures.find((cap) => cap.name.startsWith('def.'));
      const nameCap = match.captures.find((cap) => cap.name === 'name');
      if (!defCap || !nameCap) continue;
      const key = `${defCap.node.id}:${nameCap.node.id}`;
      const previous = found.get(key);
      if (previous && previous.pattern <= match.patternIndex) continue;
      const sigCap = match.captures.find((cap) => cap.name === 'sig');
      found.set(key, { def: defCap.node, nameNode: nameCap.node, sigNode: sigCap?.node ?? defCap.node, kind: defCap.name.slice(4) as SymbolKind, pattern: match.patternIndex });
    }
    const ordered = [...found.values()].sort((a, b) => a.def.startIndex - b.def.startIndex || a.nameNode.startIndex - b.nameNode.startIndex);
    for (const { def, nameNode, sigNode, kind: rawKind } of ordered) {
      const name = nameNode.text;
      if (!name || name.length > 200 || /\s/.test(name)) continue;
      if (spec.skip?.(def, name, path)) continue;
      const scope: string[] = [];
      const moduleScope: string[] = [];
      let local = false;
      let inType = false;
      let nearest = true;
      for (let p = def.parent; p; p = p.parent) {
        if (spec.localScopes.includes(p.type)) {
          local = true;
          break;
        }
        const read = spec.containers[p.type];
        if (!read) continue;
        const containerName = read(p);
        if (!containerName) continue;
        scope.unshift(containerName);
        const isType = spec.typeContainers.includes(p.type);
        if (!isType) moduleScope.unshift(containerName);
        if (nearest) inType = isType;
        nearest = false;
      }
      if (local) continue;
      const owner = spec.ownerOf?.(def) ?? null;
      if (owner) {
        scope.push(owner);
        inType = true;
      }
      const assigned: SymbolKind = rawKind === 'function' && inType ? 'method' : rawKind;
      const kind = spec.kindOf ? spec.kindOf(def, assigned) : assigned;
      // Doc comment and attributes directly above the declaration belong to its evidence span.
      let startRow = def.startPosition.row;
      const docNodes: Node[] = [];
      for (let p = def.previousNamedSibling; p; p = p.previousNamedSibling) {
        if (lastRow(p) < startRow - 1) break;
        if (skip.includes(p.type)) startRow = p.startPosition.row;
        else if (spec.docPattern && /comment/.test(p.type) && spec.docPattern.test(p.text)) {
          startRow = p.startPosition.row;
          docNodes.unshift(p);
        } else break;
      }
      const rawDoc = spec.docOf?.(def) ?? (docNodes.length > 0 ? docNodes.map((n) => n.text.replace(/\n$/, '')).join('\n') : null);
      const docLine = rawDoc ? firstDocLine(rawDoc) : null;
      const hasBody = (spec.bodyFields ?? ['body']).some((field) => def.childForFieldName(field) !== null);
      const index = decls.length;
      decls.push({
        name,
        qualified: [...scope, name].join(spec.separator),
        scope,
        moduleScope,
        kind,
        exported: spec.exported(def, name, scope, path),
        signature: signatureOf(spec as LanguageSpec, def, sigNode, name),
        doc: docLine ? quotable(docLine) : null,
        lineStart: startRow + 1,
        declLine: def.startPosition.row + 1,
        lineEnd: lastRow(def) + 1,
        isTest: spec.isTest ? spec.isTest(def, name, path, scope) : false,
        hasBody,
      });
      declIndexByNode.set(def.id, index);
    }
    const calls: CallSite[] = [];
    if (c.calls) {
      for (const cap of c.calls.captures(root)) {
        if (cap.name !== 'callee' || spec.acceptCall?.(cap.node) === false) continue;
        let owner: number | null = null;
        for (let p = cap.node.parent; p; p = p.parent) {
          const idx = declIndexByNode.get(p.id);
          if (idx !== undefined) {
            owner = idx;
            break;
          }
        }
        calls.push({ callee: cap.node.text, line: cap.node.startPosition.row + 1, lineEnd: lastRow(cap.node) + 1, owner });
      }
    }
    const imports: ImportSite[] = [];
    if (c.imports) {
      for (const match of c.imports.matches(root)) {
        const stmt = match.captures.find((cap) => cap.name === 'import');
        const target = match.captures.find((cap) => cap.name === 'path');
        if (!stmt || !target) continue;
        const specifier = target.node.text.trim().replace(/^['"<`]|['">`]$/g, '');
        if (!specifier || specifier.length > 300 || /[\n`"]/.test(specifier)) continue;
        imports.push({ specifier, line: stmt.node.startPosition.row + 1, lineEnd: lastRow(stmt.node) + 1 });
      }
    }
    return { path, lines, decls, calls, imports, extra: spec.extra ? spec.extra(root, source, path) : undefined, hasError: root.hasError };
  } finally {
    parsed.dispose();
  }
}

export async function parseFiles<X>(spec: LanguageSpec<X>, files: Array<{ path: string; content: string }>): Promise<Array<ParsedFile<X>>> {
  const compiled = await compile(spec as LanguageSpec);
  return files.map((f) => extractFile<X>(compiled, f.path, f.content));
}

export interface TestRef {
  test: true;
  stableKey: string;
  nodeId: string;
  path: string;
  name: string;
  qualified: string;
  evidenceId: string;
}

export interface Registered {
  /** `path#qualified` to symbol, tests excluded. */
  symbols: Map<string, SymbolInfo>;
  /** Symbol or test aligned with each file's `decls`. */
  byDecl: Map<string, Array<SymbolInfo | TestRef>>;
}

export function isTestRef(x: SymbolInfo | TestRef | null | undefined): x is TestRef {
  return !!x && 'test' in x;
}

/** Evidence for containers stops after the header and first members; functions keep more. */
function evidenceEnd(decl: Decl): number {
  const cap = CONTAINER_KINDS.has(decl.kind) ? 40 : 200;
  return Math.max(decl.lineStart, Math.min(decl.lineEnd, decl.declLine + cap - 1));
}

/** Create module, symbol and test nodes with their declaration claims. */
export function registerDeclarations(builder: IndexBuilder, spec: LanguageSpec, files: ParsedFile[]): Registered {
  const symbols = new Map<string, SymbolInfo>();
  const byDecl = new Map<string, Array<SymbolInfo | TestRef>>();
  let parseErrors = 0;
  for (const file of files) {
    const { path } = file;
    if (file.hasError) parseErrors++;
    const testFile = spec.isTestFile ? spec.isTestFile(path) : false;
    const mod = builder.module(path, testFile ? 'test' : 'module', file.lines);
    const used = new Map<string, number>();
    const infos: Array<SymbolInfo | TestRef> = [];
    for (const decl of file.decls) {
      // A second declaration with the same qualified name (cfg variants, overloads) gets a suffix.
      const count = (used.get(decl.qualified) ?? 0) + 1;
      used.set(decl.qualified, count);
      const qualified = count === 1 ? decl.qualified : `${decl.qualified}~${count}`;
      const ev = builder.span(path, decl.lineStart, evidenceEnd(decl), testFile || decl.isTest ? 'test' : 'source');
      if (decl.isTest) {
        const key = `test:${path}#${qualified}`;
        const node = builder.node('test', key, qualified, [ev.id]);
        infos.push({ test: true, stableKey: key, nodeId: node.id, path, name: decl.name, qualified, evidenceId: ev.id });
        continue;
      }
      const key = `symbol:${path}#${qualified}`;
      const node = builder.node('symbol', key, `${qualified} (${path})`, [ev.id]);
      builder.edge(mod.id, node.id, 'implements', 'observed', [ev.id]);
      const info: SymbolInfo = {
        stableKey: key,
        nodeId: node.id,
        path,
        name: decl.name,
        kind: decl.kind,
        exported: decl.exported,
        signature: decl.signature,
        docComment: decl.doc,
        lineStart: decl.lineStart,
        lineEnd: decl.lineEnd,
        evidenceId: ev.id,
      };
      builder.symbols.push(info);
      symbols.set(`${path}#${qualified}`, info);
      infos.push(info);
      builder.claim(`\`${path}\` ${decl.exported ? 'exports' : 'declares'} ${decl.kind} \`${decl.signature}\`.`, key, [ev.id], 'structure');
      if (decl.doc) {
        builder.claim(`The doc comment of \`${decl.name}\` in \`${path}\` states: "${decl.doc}"`, key, [ev.id], 'structure', [
          'States what the source comment says; the comment itself is not proof of runtime behavior.',
        ]);
      }
    }
    byDecl.set(path, infos);
  }
  if (parseErrors > 0) builder.limitations.push(`${parseErrors} ${spec.label} file(s) contain syntax the parser could not fully read; declarations near those spots may be missing.`);
  return { symbols, byDecl };
}

export type CallResolver = (file: ParsedFile, call: CallSite, owner: Decl | null) => SymbolInfo | null;

/**
 * Resolves a bare call by name without type information: a member of the enclosing type when the
 * language allows an implicit receiver, then a function in the enclosing namespace of the same
 * file, then (when `packageOf` is given) a function in another file of the same package, then a
 * top-level function in a file this one imports. A name declared more than once at the level
 * where it is found is left unresolved.
 */
export function scopedResolver(
  spec: LanguageSpec,
  files: ParsedFile[],
  registered: Registered,
  packageOf?: (path: string) => string,
  importsOf?: ReadonlyMap<string, readonly string[]>,
): CallResolver {
  const sep = spec.separator;
  const local = new Map<string, Map<string, SymbolInfo | null>>();
  const shared = new Map<string, Map<string, SymbolInfo | null>>();
  for (const file of files) {
    const names = new Map<string, SymbolInfo | null>();
    const infos = registered.byDecl.get(file.path) ?? [];
    const pkg = packageOf ? packageOf(file.path) : null;
    file.decls.forEach((decl, i) => {
      const info = infos[i];
      if ((decl.kind !== 'function' && decl.kind !== 'method') || !info || isTestRef(info)) return;
      names.set(decl.qualified, names.has(decl.qualified) ? null : info);
      if (pkg === null || decl.kind !== 'function' || !decl.hasBody) return;
      const table = shared.get(pkg) ?? new Map<string, SymbolInfo | null>();
      table.set(decl.qualified, table.has(decl.qualified) ? null : info);
      shared.set(pkg, table);
    });
    local.set(file.path, names);
  }
  return (file, call, owner) => {
    if (!/^[\w$-]+$/.test(call.callee)) return null;
    const names = local.get(file.path);
    if (!names) return null;
    if (spec.implicitThis && owner && owner.scope.length > owner.moduleScope.length) {
      const member = [...owner.scope, call.callee].join(sep);
      if (names.has(member)) return names.get(member) ?? null;
    }
    const free = [...(owner ? owner.moduleScope : []), call.callee].join(sep);
    if (names.has(free)) {
      const hit = names.get(free) ?? null;
      return hit && hit.kind === 'function' ? hit : null;
    }
    if (packageOf) {
      const table = shared.get(packageOf(file.path));
      if (table?.has(free)) return table.get(free) ?? null;
    }
    let imported: SymbolInfo | null = null;
    for (const target of importsOf?.get(file.path) ?? []) {
      const hit = local.get(target)?.get(call.callee);
      if (hit === undefined) continue;
      if (hit === null || hit.kind !== 'function' || imported) return null;
      imported = hit;
    }
    return imported;
  };
}

/**
 * Link calls and write the test claims. One claim per caller and callee pair; later call sites
 * of the same pair add evidence to the edge.
 */
export function linkCalls(builder: IndexBuilder, files: ParsedFile[], registered: Registered, resolve: CallResolver, limitation: string): void {
  for (const file of files) {
    const infos = registered.byDecl.get(file.path) ?? [];
    const mod = builder.nodeId(`module:${file.path}`);
    const claimed = new Set<string>();
    // Per test: the functions it calls, each with the evidence of its first call site.
    const exercised = new Map<number, Map<SymbolInfo, string>>();
    for (const call of file.calls) {
      const ownerDecl = call.owner === null ? null : (file.decls[call.owner] ?? null);
      const target = resolve(file, call, ownerDecl);
      if (!target) continue;
      const owner = call.owner === null ? null : (infos[call.owner] ?? null);
      if (owner && owner.nodeId === target.nodeId) continue;
      const ev = builder.span(file.path, call.line, call.lineEnd);
      if (isTestRef(owner)) {
        builder.edge(owner.nodeId, target.nodeId, 'tests', 'observed', [ev.id]);
        const seen = exercised.get(call.owner as number) ?? new Map<SymbolInfo, string>();
        if (!seen.has(target)) seen.set(target, ev.id);
        exercised.set(call.owner as number, seen);
        continue;
      }
      builder.edge(owner ? owner.nodeId : mod, target.nodeId, 'calls', 'observed', [ev.id]);
      if (!owner) continue;
      const pair = `${owner.nodeId}>${target.nodeId}`;
      if (claimed.has(pair)) continue;
      claimed.add(pair);
      builder.claim(`\`${owner.name}\` (${file.path}) calls \`${target.name}\` (${target.path}).`, owner.stableKey, [ev.id, owner.evidenceId, target.evidenceId], 'structure', [limitation]);
    }
    file.decls.forEach((decl, i) => {
      const info = infos[i];
      if (!isTestRef(info)) return;
      const called = [...(exercised.get(i) ?? [])].slice(0, 8);
      const targets = called.map(([target]) => target);
      builder.tests.push({
        stableKey: info.stableKey,
        nodeId: info.nodeId,
        path: file.path,
        title: info.qualified,
        lineStart: decl.lineStart,
        lineEnd: decl.lineEnd,
        evidenceId: info.evidenceId,
        exercises: targets.map((t) => t.stableKey),
      });
      builder.claim(
        `In \`${file.path}\`, the test \`${decl.name}\`${targets.length ? ` calls ${[...new Set(targets.map((t) => `\`${t.name}\``))].join(', ')}` : ' defines a scenario'}.`,
        info.stableKey,
        // A long test is cited by its first lines, so each call site is cited as well. A call written
        // through a renamed import names the function only in its declaration, which is cited too.
        [...new Set([info.evidenceId, ...called.flatMap(([target, callEv]) => [callEv, target.evidenceId])])],
        'structure',
        targets.length ? [TEST_LIMITATION, limitation] : [TEST_LIMITATION],
      );
    });
  }
}

/** Files each file imports, for the imports a language can resolve from paths alone. */
export function resolvedImports(spec: LanguageSpec, files: ParsedFile[], known: ReadonlySet<string>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (!spec.resolveImport) return out;
  for (const file of files) {
    const targets = new Set<string>();
    for (const imp of file.imports) {
      const target = spec.resolveImport(file.path, imp.specifier, known);
      if (target && target !== file.path) targets.add(target);
    }
    out.set(file.path, [...targets]);
  }
  return out;
}

/** Record import statements: resolved ones as module edges, the rest as dependencies known by name. */
export function linkImports(builder: IndexBuilder, spec: LanguageSpec, files: ParsedFile[], known: ReadonlySet<string>): void {
  let byName = 0;
  for (const file of files) {
    const mod = builder.nodeId(`module:${file.path}`);
    const seen = new Set<string>();
    for (const imp of file.imports) {
      const resolved = spec.resolveImport ? spec.resolveImport(file.path, imp.specifier, known) : null;
      const ev = builder.span(file.path, imp.line, imp.lineEnd);
      builder.imports.push({ fromPath: file.path, specifier: imp.specifier, resolvedPath: resolved, names: [], evidenceId: ev.id });
      if (resolved && resolved !== file.path) {
        const targetEv = builder.fileEvidence.get(resolved);
        const target = builder.node('module', `module:${resolved}`, resolved, targetEv ? [targetEv] : []);
        builder.edge(mod, target.id, 'imports', 'observed', [ev.id]);
        if (seen.has(resolved)) continue;
        seen.add(resolved);
        builder.claim(`\`${file.path}\` imports \`${imp.specifier}\` from \`${resolved}\`.`, `module:${file.path}`, targetEv ? [ev.id, targetEv] : [ev.id], 'structure');
        continue;
      }
      const pkg = resolved ? null : (spec.packageOf?.(imp.specifier, known) ?? null);
      if (!pkg) continue;
      byName++;
      const dep = builder.node('module', `package:${pkg}`, `${pkg} (imported by name)`, []);
      builder.edge(mod, dep.id, 'depends_on', 'observed', [ev.id]);
    }
  }
  if (byName > 0) {
    builder.limitations.push(
      `${spec.label} imports that do not map to a file are recorded by name only; such a name may be the standard library, a dependency or code in this repository.`,
    );
  }
}

/** The one known path that equals `suffix` or ends with `/suffix`; null when none or several match. */
export function uniqueSuffix(known: ReadonlySet<string>, suffix: string): string | null {
  let hit: string | null = null;
  for (const path of known) {
    if (path === suffix || path.endsWith(`/${suffix}`)) {
      if (hit) return null;
      hit = path;
    }
  }
  return hit;
}

/** `specifier` relative to the directory of `fromPath`, when that file is known. */
export function relativeTo(fromPath: string, specifier: string, known: ReadonlySet<string>): string | null {
  const joined = posix.normalize(posix.join(posix.dirname(fromPath), specifier));
  return !joined.startsWith('..') && known.has(joined) ? joined : null;
}
