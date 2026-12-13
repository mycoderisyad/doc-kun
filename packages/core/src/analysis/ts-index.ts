import { normalizeForMatch } from '../evidence/verifier.js';
import { Node, Project, SyntaxKind, VariableDeclarationKind, ts, type SourceFile } from 'ts-morph';
import { stableId, type ClaimCandidate, type Evidence, type GraphEdge, type GraphNode, type Snapshot } from '@doc-kun/contracts';
import { spanEvidence } from '../ingestion/scan.js';

export const ANALYZER_VERSION = 'ts-index/4';

export interface SourceInput {
  path: string;
  content: string;
}

/** Declaration kinds across languages. The TypeScript indexer emits the first seven. */
export type SymbolKind =
  | 'function' | 'class' | 'interface' | 'type' | 'const' | 'variable' | 'component'
  | 'method' | 'struct' | 'enum' | 'trait' | 'union' | 'module' | 'macro' | 'static' | 'namespace' | 'property' | 'global' | 'callback';

export interface SymbolInfo {
  stableKey: string;
  nodeId: string;
  path: string;
  name: string;
  kind: SymbolKind;
  exported: boolean;
  signature: string;
  docComment: string | null;
  lineStart: number;
  lineEnd: number;
  evidenceId: string;
}

export interface ImportInfo {
  fromPath: string;
  specifier: string;
  resolvedPath: string | null;
  names: string[];
  evidenceId: string;
}

export interface TestInfo {
  stableKey: string;
  nodeId: string;
  path: string;
  title: string;
  lineStart: number;
  lineEnd: number;
  evidenceId: string;
  exercises: string[];
}

export interface TsIndex {
  nodes: GraphNode[];
  edges: GraphEdge[];
  evidence: Evidence[];
  candidates: ClaimCandidate[];
  symbols: SymbolInfo[];
  imports: ImportInfo[];
  tests: TestInfo[];
  modules: Array<{ path: string; nodeId: string; stableKey: string; evidenceId: string; lines: number }>;
  limitations: string[];
}

const TS_EXT = /\.(tsx?|mts|cts|jsx?|mjs|cjs)$/;
const RESOLVE_EXT = ['', '.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '/index.ts', '/index.tsx', '/index.js', '/index.jsx'];

export function isAnalyzable(path: string): boolean {
  return TS_EXT.test(path) && !path.endsWith('.d.ts');
}

function isTestPath(path: string): boolean {
  return /(^|\/)(__tests__|tests?|e2e)\//.test(path) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(path);
}

function dirOf(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i);
}

function joinPosix(base: string, rel: string): string | null {
  const out = base === '' ? [] : base.split('/');
  for (const part of rel.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (out.length === 0) return null;
      out.pop();
    } else out.push(part);
  }
  return out.join('/');
}

export function resolveRelative(fromPath: string, specifier: string, known: Set<string>): string | null {
  if (!specifier.startsWith('.')) return null;
  const joined = joinPosix(dirOf(fromPath), specifier);
  if (joined === null) return null;
  // Support TS ESM style ".js" specifiers that point at ".ts" sources.
  const stripped = joined.replace(/\.(js|jsx|mjs|cjs)$/, '');
  for (const base of [joined, stripped]) {
    for (const ext of RESOLVE_EXT) {
      const candidate = `${base}${ext}`;
      if (known.has(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * Static TypeScript/JavaScript index using an in-memory ts-morph project. Source is parsed, never
 * evaluated; tsconfig plugins and scripts are not run. Only statically resolvable relationships
 * are emitted as `observed`; everything else is recorded as a limitation.
 */
export function buildTsIndex(snapshot: Snapshot, sources: SourceInput[], fileEvidence: Map<string, string>, now: string): TsIndex {
  const project = new Project({
    useInMemoryFileSystem: true,
    skipFileDependencyResolution: true,
    compilerOptions: { allowJs: true, jsx: ts.JsxEmit.Preserve, target: ts.ScriptTarget.ES2022, noLib: true },
  });
  const analyzable = sources.filter((s) => isAnalyzable(s.path)).sort((a, b) => a.path.localeCompare(b.path));
  const known = new Set(analyzable.map((s) => s.path));
  const textByPath = new Map(analyzable.map((s) => [s.path, s.content]));
  const files = analyzable.map((s) => ({ path: s.path, sf: project.createSourceFile(`/${s.path}`, s.content, { overwrite: true }) }));

  const evidence = new Map<string, Evidence>();
  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  const candidates: ClaimCandidate[] = [];
  const symbols: SymbolInfo[] = [];
  const imports: ImportInfo[] = [];
  const tests: TestInfo[] = [];
  const modules: TsIndex['modules'] = [];
  const limitations: string[] = [];
  let unresolvedCalls = 0;
  let dynamicImports = 0;

  const span = (path: string, start: number, end: number, kind: 'source' | 'test' = 'source'): Evidence => {
    const text = textByPath.get(path) ?? '';
    const ev = spanEvidence(snapshot, path, text, start, end, isTestPath(path) ? 'test' : kind, now);
    evidence.set(ev.id, ev);
    return ev;
  };
  const node = (kind: GraphNode['kind'], stableKey: string, label: string, evidenceIds: string[]): GraphNode => {
    const id = stableId('node', { snapshotId: snapshot.id, stableKey });
    const existing = nodes.get(id);
    if (existing) {
      for (const e of evidenceIds) if (!existing.evidenceIds.includes(e)) existing.evidenceIds.push(e);
      return existing;
    }
    const created: GraphNode = { id, snapshotId: snapshot.id, kind, label: label.slice(0, 500), stableKey, evidenceIds: [...evidenceIds] };
    nodes.set(id, created);
    return created;
  };
  const edge = (from: string, to: string, relation: GraphEdge['relation'], status: GraphEdge['status'], evidenceIds: string[]): void => {
    if (from === to) return;
    const id = stableId('edge', { snapshotId: snapshot.id, from, to, relation });
    const existing = edges.get(id);
    if (existing) {
      for (const e of evidenceIds) if (!existing.evidenceIds.includes(e)) existing.evidenceIds.push(e);
      return;
    }
    edges.set(id, { id, snapshotId: snapshot.id, from, to, relation, status, evidenceIds: [...evidenceIds] });
  };
  let claimCounter = 0;
  const claim = (statement: string, subjectId: string, evidenceIds: string[], category: ClaimCandidate['category'], lim: string[] = []): void => {
    candidates.push({
      localId: `det-${++claimCounter}`,
      statement,
      subjectId,
      evidenceIds: [...new Set(evidenceIds)].slice(0, 50),
      scopeSnapshotId: snapshot.id,
      category,
      limitations: lim,
    });
  };

  // Pass 1: modules and declared symbols.
  const exportsByFile = new Map<string, Map<string, SymbolInfo>>();
  for (const { path, sf } of files) {
    const fileEv = fileEvidence.get(path);
    const lines = sf.getEndLineNumber();
    const modKey = `module:${path}`;
    const mod = node(isTestPath(path) ? 'test' : 'module', modKey, path, fileEv ? [fileEv] : []);
    modules.push({ path, nodeId: mod.id, stableKey: modKey, evidenceId: fileEv ?? '', lines });
    const local = new Map<string, SymbolInfo>();
    for (const decl of collectDeclarations(sf)) {
      const ev = span(path, decl.lineStart, decl.lineEnd);
      const key = `symbol:${path}#${decl.name}`;
      const symNode = node('symbol', key, `${decl.name} (${path})`, [ev.id]);
      edge(mod.id, symNode.id, 'implements', 'observed', [ev.id]);
      const info: SymbolInfo = { ...decl, stableKey: key, nodeId: symNode.id, path, evidenceId: ev.id };
      symbols.push(info);
      local.set(decl.name, info);
      const kindWord = decl.kind === 'component' ? 'React component' : decl.kind;
      claim(
        `\`${path}\` ${decl.exported ? 'exports' : 'declares'} ${kindWord} \`${decl.signature}\`.`,
        key,
        [ev.id],
        'structure',
      );
      if (decl.docComment) {
        // Quote verbatim text only; a long comment is cut at a word boundary with the ellipsis outside the quotes.
        const full = decl.docComment;
        const cut = full.length > 400 ? full.slice(0, full.lastIndexOf(' ', 400) > 200 ? full.lastIndexOf(' ', 400) : 400) : full;
        claim(`The doc comment of \`${decl.name}\` in \`${path}\` states: "${cut}"${cut === full ? '' : ' …'}`, key, [ev.id], 'structure', [
          'States what the source comment says; the comment itself is not proof of runtime behavior.',
        ]);
      }
    }
    exportsByFile.set(path, local);
  }

  // Re-exports (`export { x } from './y'`) make the barrel expose the target's symbols.
  // Repeat so chains of barrels resolve (bounded by the number of files).
  const sfByPath = new Map(files.map((f) => [f.path, f.sf]));
  for (let round = 0; round < Math.min(files.length, 8); round++) {
    let changed = false;
    for (const { path, sf } of files) {
      const own = exportsByFile.get(path);
      if (!own) continue;
      for (const exp of sf.getExportDeclarations()) {
        const specifier = exp.getModuleSpecifierValue();
        const resolved = specifier ? resolveRelative(path, specifier, known) : null;
        const targetExports = resolved ? exportsByFile.get(resolved) : undefined;
        if (!targetExports) continue;
        const named = exp.getNamedExports();
        const pairs: Array<[string, SymbolInfo | undefined]> = named.length
          ? named.map((ne) => [ne.getAliasNode()?.getText() ?? ne.getName(), targetExports.get(ne.getName())])
          : [...targetExports.entries()].filter(([, sym]) => sym.exported);
        for (const [name, sym] of pairs) {
          if (sym && !own.has(name)) {
            own.set(name, sym);
            changed = true;
          }
        }
      }
    }
    if (!changed) break;
  }

  // Pass 2: imports, calls, renders, tests.
  for (const { path, sf } of files) {
    const mod = nodes.get(stableId('node', { snapshotId: snapshot.id, stableKey: `module:${path}` }));
    if (!mod) continue;
    const bindings = new Map<string, SymbolInfo>(exportsByFile.get(path) ?? []);
    for (const decl of sf.getImportDeclarations()) {
      const specifier = decl.getModuleSpecifierValue();
      const ev = span(path, decl.getStartLineNumber(), decl.getEndLineNumber());
      const resolved = resolveRelative(path, specifier, known);
      const names: string[] = [];
      const def = decl.getDefaultImport();
      if (def) names.push(def.getText());
      for (const ni of decl.getNamedImports()) names.push(ni.getAliasNode()?.getText() ?? ni.getName());
      const ns = decl.getNamespaceImport();
      if (ns) names.push(`* as ${ns.getText()}`);
      imports.push({ fromPath: path, specifier, resolvedPath: resolved, names, evidenceId: ev.id });
      if (resolved) {
        const target = node('module', `module:${resolved}`, resolved, fileEvidence.get(resolved) ? [fileEvidence.get(resolved) as string] : []);
        edge(mod.id, target.id, 'imports', 'observed', [ev.id]);
        const targetFileEv = fileEvidence.get(resolved);
        claim(`\`${path}\` imports ${names.length ? names.map((n) => `\`${n}\``).join(', ') : 'side effects'} from \`${resolved}\`.`, `module:${path}`, targetFileEv ? [ev.id, targetFileEv] : [ev.id], 'structure');
        const targetExports = exportsByFile.get(resolved);
        for (const ni of decl.getNamedImports()) {
          const sym = targetExports?.get(ni.getName());
          if (sym) bindings.set(ni.getAliasNode()?.getText() ?? ni.getName(), sym);
        }
        if (def) {
          const targetSf = sfByPath.get(resolved);
          const defName = targetSf ? defaultExportName(targetSf) : null;
          const defSym = defName ? targetExports?.get(defName) : undefined;
          if (defSym) bindings.set(def.getText(), defSym);
        }
      } else if (specifier.startsWith('.')) {
        limitations.push(`Unresolved relative import "${specifier}" in ${path}.`);
      } else {
        const pkg = packageName(specifier);
        const ext = node('module', `package:${pkg}`, `${pkg} (external package)`, []);
        edge(mod.id, ext.id, 'depends_on', 'observed', [ev.id]);
      }
    }
    for (const exp of sf.getExportDeclarations()) {
      const specifier = exp.getModuleSpecifierValue();
      if (!specifier) continue;
      const resolved = resolveRelative(path, specifier, known);
      if (!resolved) continue;
      const ev = span(path, exp.getStartLineNumber(), exp.getEndLineNumber());
      const targetFileEv = fileEvidence.get(resolved);
      const target = node('module', `module:${resolved}`, resolved, targetFileEv ? [targetFileEv] : []);
      edge(mod.id, target.id, 'imports', 'observed', [ev.id]);
      const names = exp.getNamedExports().map((ne) => `\`${ne.getAliasNode()?.getText() ?? ne.getName()}\``);
      claim(`\`${path}\` re-exports ${names.length ? names.join(', ') : 'all exports'} from \`${resolved}\`.`, `module:${path}`, targetFileEv ? [ev.id, targetFileEv] : [ev.id], 'structure');
    }
    dynamicImports += sf.getDescendantsOfKind(SyntaxKind.CallExpression).filter((c) => c.getExpression().getKind() === SyntaxKind.ImportKeyword).length;

    // Calls and JSX renders attributed to the enclosing top-level symbol.
    const local = exportsByFile.get(path) ?? new Map<string, SymbolInfo>();
    for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const callee = call.getExpression();
      if (!Node.isIdentifier(callee)) {
        if (!Node.isPropertyAccessExpression(callee)) unresolvedCalls++;
        continue;
      }
      const target = bindings.get(callee.getText());
      if (!target) continue;
      const owner = enclosingSymbol(call, local);
      const line = call.getStartLineNumber();
      const ev = span(path, line, call.getEndLineNumber());
      const fromNode = owner ? owner.nodeId : mod.id;
      edge(fromNode, target.nodeId, 'calls', 'observed', [ev.id]);
      if (owner && owner.nodeId !== target.nodeId) {
        claim(`\`${owner.name}\` (${path}) calls \`${target.name}\` (${target.path}).`, owner.stableKey, [ev.id, owner.evidenceId, target.evidenceId], 'structure');
      }
    }
    for (const el of [...sf.getDescendantsOfKind(SyntaxKind.JsxOpeningElement), ...sf.getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement)]) {
      const tag = el.getTagNameNode().getText();
      if (!/^[A-Z]/.test(tag)) continue;
      const target = bindings.get(tag);
      if (!target) continue;
      const owner = enclosingSymbol(el, local);
      const ev = span(path, el.getStartLineNumber(), el.getEndLineNumber());
      edge(owner ? owner.nodeId : mod.id, target.nodeId, 'renders', 'observed', [ev.id]);
      if (owner && owner.nodeId !== target.nodeId) {
        claim(`\`${owner.name}\` (${path}) renders \`<${tag}>\` from \`${target.path}\`.`, owner.stableKey, [ev.id, owner.evidenceId, target.evidenceId], 'structure');
      }
    }

    if (isTestPath(path)) collectTests(sf, path, bindings, span, node, edge, claim, tests);
  }

  if (unresolvedCalls > 0) limitations.push(`${unresolvedCalls} call expression(s) with computed callees were not resolved (dynamic dispatch).`);
  if (dynamicImports > 0) limitations.push(`${dynamicImports} dynamic import() expression(s) were not resolved.`);
  limitations.push('Method calls on objects (obj.method()) are not linked; only direct calls of imported/local top-level bindings are.');

  return {
    nodes: [...nodes.values()],
    edges: [...edges.values()],
    evidence: [...evidence.values()],
    candidates,
    symbols,
    imports,
    tests,
    modules,
    limitations: [...new Set(limitations)],
  };
}

function packageName(specifier: string): string {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? specifier);
}

/** Local name of the declaration a file exports as default (`export default function f`, `export default f`). */
function defaultExportName(sf: SourceFile): string | null {
  const def = sf.getDefaultExportSymbol();
  if (!def) return null;
  for (const d of def.getDeclarations()) {
    if ((Node.isFunctionDeclaration(d) || Node.isClassDeclaration(d)) && d.getName()) return d.getName() ?? null;
    if (Node.isExportAssignment(d)) {
      const e = d.getExpression();
      if (Node.isIdentifier(e)) return e.getText();
    }
  }
  const name = def.getName();
  return name === 'default' ? null : name;
}

interface Declaration {
  name: string;
  kind: SymbolInfo['kind'];
  exported: boolean;
  signature: string;
  docComment: string | null;
  lineStart: number;
  lineEnd: number;
}


function docOf(node: Node): string | null {
  if (!Node.isJSDocable(node)) return null;
  const docs = node.getJsDocs();
  const last = docs[docs.length - 1];
  if (!last) return null;
  const text = last.getDescription().trim();
  return text ? text.replace(/\s+/g, ' ').trim() : null;
}

function returnsJsx(node: Node): boolean {
  return node.getDescendantsOfKind(SyntaxKind.JsxElement).length > 0 || node.getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement).length > 0 || node.getDescendantsOfKind(SyntaxKind.JsxFragment).length > 0;
}

/**
 * Signatures are copied from the source text (declaration start up to its body / `=>` / initializer),
 * so the backticked literal in the generated claim is verbatim source and passes literal grounding.
 * If the copied head cannot be found in the declaration span (unusual syntax), the bare name is used.
 */
function collectDeclarations(sf: SourceFile): Declaration[] {
  const out: Declaration[] = [];
  const full = sf.getFullText();
  const lines = full.split('\n');
  const head = (from: number, to: number): string =>
    full
      .slice(from, Math.max(from, to))
      .replace(/^(?:export\s+)?(?:default\s+)?(?:declare\s+)?/, '')
      .replace(/[\s=;{]+$/, '')
      .replace(/\s+/g, ' ')
      .trim();
  const grounded = (sig: string, name: string, lineStart: number, lineEnd: number): string => {
    if (!sig || sig.length > 400) return name;
    const span = normalizeForMatch(lines.slice(lineStart - 1, lineEnd).join('\n'));
    return span.includes(normalizeForMatch(sig)) ? sig : name;
  };
  const push = (d: Omit<Declaration, 'signature'> & { rawSignature: string }): void => {
    const { rawSignature, ...rest } = d;
    out.push({ ...rest, signature: grounded(rawSignature, d.name, d.lineStart, d.lineEnd) });
  };
  for (const fn of sf.getFunctions()) {
    const name = fn.getName();
    if (!name) continue;
    const component = /^[A-Z]/.test(name) && returnsJsx(fn);
    push({
      name,
      kind: component ? 'component' : 'function',
      exported: fn.isExported(),
      rawSignature: head(fn.getStart(), fn.getBody()?.getStart() ?? fn.getEnd()),
      docComment: docOf(fn),
      lineStart: fn.getStartLineNumber(true),
      lineEnd: fn.getEndLineNumber(),
    });
  }
  for (const cls of sf.getClasses()) {
    const name = cls.getName();
    if (!name) continue;
    push({ name, kind: 'class', exported: cls.isExported(), rawSignature: head(cls.getStart(), cls.getNameNode()?.getEnd() ?? cls.getStart()), docComment: docOf(cls), lineStart: cls.getStartLineNumber(true), lineEnd: cls.getEndLineNumber() });
  }
  for (const iface of sf.getInterfaces()) {
    const name = iface.getName();
    push({
      name,
      kind: 'interface',
      exported: iface.isExported(),
      rawSignature: head(iface.getStart(), iface.getNameNode().getEnd()),
      docComment: docOf(iface),
      lineStart: iface.getStartLineNumber(true),
      lineEnd: iface.getEndLineNumber(),
    });
  }
  for (const alias of sf.getTypeAliases()) {
    push({
      name: alias.getName(),
      kind: 'type',
      exported: alias.isExported(),
      rawSignature: head(alias.getStart(), alias.getNameNode().getEnd()),
      docComment: docOf(alias),
      lineStart: alias.getStartLineNumber(true),
      lineEnd: alias.getEndLineNumber(),
    });
  }
  for (const stmt of sf.getVariableStatements()) {
    const declarations = stmt.getDeclarations();
    declarations.forEach((decl, index) => {
      const nameNode = decl.getNameNode();
      if (!Node.isIdentifier(nameNode)) return;
      const name = nameNode.getText();
      const init = decl.getInitializer();
      let kind: SymbolInfo['kind'] =
        stmt.getDeclarationKind() === VariableDeclarationKind.Const ? 'const' : 'variable';
      let rawSignature: string;
      const from = index === 0 ? stmt.getDeclarationList().getStart() : decl.getStart();
      if (init !== undefined && Node.isArrowFunction(init)) {
        kind = /^[A-Z]/.test(name) && returnsJsx(init) ? 'component' : 'function';
        rawSignature = head(from, init.getEqualsGreaterThan().getStart());
      } else if (init !== undefined && Node.isFunctionExpression(init)) {
        kind = /^[A-Z]/.test(name) && returnsJsx(init) ? 'component' : 'function';
        rawSignature = head(from, init.getBody().getStart());
      } else {
        rawSignature = head(from, (decl.getTypeNode() ?? nameNode).getEnd());
      }
      push({
        name,
        kind,
        exported: stmt.isExported(),
        rawSignature,
        docComment: docOf(stmt),
        lineStart: stmt.getStartLineNumber(true),
        lineEnd: stmt.getEndLineNumber(),
      });
    });
  }
  return out.sort((a, b) => a.lineStart - b.lineStart);
}

function enclosingSymbol(node: Node, local: Map<string, SymbolInfo>): SymbolInfo | null {
  const line = node.getStartLineNumber();
  let best: SymbolInfo | null = null;
  for (const sym of local.values()) {
    if (sym.lineStart <= line && line <= sym.lineEnd && (sym.kind === 'function' || sym.kind === 'component' || sym.kind === 'class' || sym.kind === 'const' || sym.kind === 'variable')) {
      if (!best || sym.lineEnd - sym.lineStart < best.lineEnd - best.lineStart) best = sym;
    }
  }
  return best;
}

type SpanFn = (path: string, start: number, end: number) => Evidence;
type NodeFn = (kind: GraphNode['kind'], stableKey: string, label: string, evidenceIds: string[]) => GraphNode;
type EdgeFn = (from: string, to: string, relation: GraphEdge['relation'], status: GraphEdge['status'], evidenceIds: string[]) => void;
type ClaimFn = (statement: string, subjectId: string, evidenceIds: string[], category: ClaimCandidate['category'], lim?: string[]) => void;

/** Vitest/Jest/Playwright-style `describe`/`it`/`test` blocks with literal titles. */
function collectTests(sf: SourceFile, path: string, bindings: Map<string, SymbolInfo>, span: SpanFn, node: NodeFn, edge: EdgeFn, claim: ClaimFn, out: TestInfo[]): void {
  const titleOf = (call: Node): string | null => {
    if (!Node.isCallExpression(call)) return null;
    const first = call.getArguments()[0];
    if (first && (Node.isStringLiteral(first) || Node.isNoSubstitutionTemplateLiteral(first))) return first.getLiteralText();
    return null;
  };
  const calleeName = (call: Node): string | null => {
    if (!Node.isCallExpression(call)) return null;
    const e = call.getExpression();
    if (Node.isIdentifier(e)) return e.getText();
    if (Node.isPropertyAccessExpression(e)) return e.getExpression().getText();
    return null;
  };
  for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const name = calleeName(call);
    if (name !== 'it' && name !== 'test') continue;
    const title = titleOf(call);
    if (title === null) continue;
    const describes: string[] = [];
    for (const anc of call.getAncestors()) {
      if (Node.isCallExpression(anc) && calleeName(anc) === 'describe') {
        const t = titleOf(anc);
        if (t) describes.unshift(t);
      }
    }
    const fullTitle = [...describes, title].join(' > ');
    const ev = span(path, call.getStartLineNumber(), call.getEndLineNumber());
    const key = `test:${path}#${fullTitle}`;
    const testNode = node('test', key, fullTitle, [ev.id]);
    const exercised = new Set<SymbolInfo>();
    for (const inner of call.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const e = inner.getExpression();
      if (Node.isIdentifier(e)) {
        const sym = bindings.get(e.getText());
        if (sym) exercised.add(sym);
      }
    }
    // Describe a literal assertion, never infer that the test ran.
    const checks:string[]=[];
    for (const check of call.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const access=check.getExpression();
      if (!Node.isPropertyAccessExpression(access)) continue;
      const expectCall=access.getExpression();
      if(!Node.isCallExpression(expectCall) || expectCall.getExpression().getText()!=='expect') continue;
      const actual=expectCall.getArguments()[0]?.getText();
      const expected=check.getArguments()[0];
      if (!actual || actual.length>120 || /[`"\n]/.test(actual)) continue;
      if (access.getName()==='toBeNull' && !expected) checks.push('expects `'+actual+'` to be null');
      if (!expected || !(Node.isStringLiteral(expected)||Node.isNumericLiteral(expected))) continue;
      const value=expected.getText();
      if(value.length>80 || /[`"\n]/.test(value)) continue;
      if (access.getName()==='toBe') checks.push('expects `'+actual+'` to equal `'+value+'`');
      if (access.getName()==='toThrow') checks.push('expects `'+actual+'` to throw an error containing `'+value+'`');
    }
    const testIds = [...exercised].map((s) => s.stableKey);
    for (const sym of exercised) {
      edge(testNode.id, sym.nodeId, 'tests', 'observed', [ev.id]);
    }
    out.push({ stableKey: key, nodeId: testNode.id, path, title: fullTitle, lineStart: call.getStartLineNumber(), lineEnd: call.getEndLineNumber(), evidenceId: ev.id, exercises: testIds });
    claim(
      `In \`${path}\`, the test "${title}"${exercised.size ? ' calls '+[...exercised].map(s=>'`'+s.name+'`').join(', ') : ' defines a scenario'}.` +
        (checks.length ? ' The assertion '+checks[0]+'.' : ''),
      key,
      [ev.id],
      'structure',
      ['A test definition existing does not prove it passes; no test was executed by doc-kun.'],
    );
  }
}
