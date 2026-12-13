import { posix } from 'node:path';
import type { Node } from 'web-tree-sitter';
import type { IndexBuilder } from '../code-index.js';
import type { SourceInput, SymbolInfo } from '../ts-index.js';
import { linkCalls, parseFiles, registerDeclarations, siblingsAbove, type CallResolver, type Decl, type LanguageSpec, type ParsedFile } from './extract.js';

interface UseItem {
  /** Inline modules enclosing the `use`. */
  scope: string[];
  path: string[];
  alias: string;
  glob: boolean;
  line: number;
  lineEnd: number;
}

interface ModDecl {
  scope: string[];
  name: string;
  pathAttr: string | null;
  line: number;
  lineEnd: number;
}

export interface RustExtra {
  uses: UseItem[];
  /** `mod name;` declarations that refer to another file. */
  mods: ModDecl[];
  /** Scopes of `mod name { ... }` blocks, each including its own name. */
  inlineMods: string[][];
}

const TEST_ATTR = /^#\[\s*(?:[\w:]+::)?(?:test|rstest|test_case|proptest|quickcheck)\b/;
const CALLEE = /^[A-Za-z_]\w*(?:::[A-Za-z_]\w*)*$/;
const BUILTIN_CRATES = new Set(['std', 'core', 'alloc', 'proc_macro', 'test']);
const CALL_LIMITATION = 'Resolved from the call path in source; no type checking was run.';

function nameOf(node: Node): string | null {
  return node.childForFieldName('name')?.text ?? null;
}

/** `impl<T> Trait for Type<T>` and `impl Type` both qualify their members with `Type`. */
function implType(node: Node): string | null {
  const type = node.childForFieldName('type');
  if (!type) return null;
  const base = /^(?:&\s*(?:'\w+\s+)?(?:mut\s+)?)?((?:\w+::)*)(\w+)/.exec(type.text);
  return base?.[2] ?? null;
}

function pathSegments(node: Node): string[] | null {
  switch (node.type) {
    case 'identifier':
    case 'crate':
    case 'super':
    case 'self':
      return [node.text];
    case 'scoped_identifier': {
      const path = node.childForFieldName('path');
      const name = node.childForFieldName('name');
      if (!name) return null;
      if (!path) return [name.text];
      const head = pathSegments(path);
      return head ? [...head, name.text] : null;
    }
    default:
      return null;
  }
}

type FlatUse = Pick<UseItem, 'path' | 'alias' | 'glob'>;

function flattenUse(node: Node, prefix: string[], out: FlatUse[]): void {
  switch (node.type) {
    case 'identifier':
    case 'crate':
    case 'super':
      out.push({ path: [...prefix, node.text], alias: node.text, glob: false });
      return;
    case 'self': {
      const last = prefix[prefix.length - 1];
      if (last) out.push({ path: prefix, alias: last, glob: false });
      return;
    }
    case 'scoped_identifier': {
      const segs = pathSegments(node);
      const last = segs?.[segs.length - 1];
      if (segs && last) out.push({ path: [...prefix, ...segs], alias: last, glob: false });
      return;
    }
    case 'use_as_clause': {
      const path = node.childForFieldName('path');
      const alias = node.childForFieldName('alias');
      const segs = path ? pathSegments(path) : null;
      if (!segs || !alias) return;
      out.push({ path: [...prefix, ...(segs.length === 1 && segs[0] === 'self' ? [] : segs)], alias: alias.text, glob: false });
      return;
    }
    case 'use_wildcard': {
      const inner = node.namedChildren[0];
      const segs = inner ? pathSegments(inner) : [];
      if (segs) out.push({ path: [...prefix, ...segs], alias: '*', glob: true });
      return;
    }
    case 'scoped_use_list': {
      const path = node.childForFieldName('path');
      const list = node.childForFieldName('list');
      const segs = path ? pathSegments(path) : [];
      if (!segs || !list) return;
      for (const child of list.namedChildren) if (child) flattenUse(child, [...prefix, ...segs], out);
      return;
    }
    case 'use_list':
      for (const child of node.namedChildren) if (child) flattenUse(child, prefix, out);
      return;
    default:
  }
}

/** Inline modules enclosing a node, or null when the node sits inside a function body. */
function inlineScope(node: Node): string[] | null {
  const scope: string[] = [];
  for (let p = node.parent; p; p = p.parent) {
    if (p.type === 'block') return null;
    if (p.type === 'mod_item') {
      const name = nameOf(p);
      if (name) scope.unshift(name);
    }
  }
  return scope;
}

function rustExtra(root: Node): RustExtra {
  const uses: UseItem[] = [];
  const mods: ModDecl[] = [];
  const inlineMods: string[][] = [];
  for (const use of root.descendantsOfType('use_declaration')) {
    if (!use) continue;
    const scope = inlineScope(use);
    const argument = use.childForFieldName('argument');
    if (!scope || !argument) continue;
    const flat: FlatUse[] = [];
    flattenUse(argument, [], flat);
    for (const f of flat) uses.push({ scope, ...f, line: use.startPosition.row + 1, lineEnd: use.endPosition.row + 1 });
  }
  for (const mod of root.descendantsOfType('mod_item')) {
    if (!mod) continue;
    const scope = inlineScope(mod);
    const name = nameOf(mod);
    if (!scope || !name) continue;
    if (mod.childForFieldName('body')) {
      inlineMods.push([...scope, name]);
      continue;
    }
    let pathAttr: string | null = null;
    for (const above of siblingsAbove(mod, ['attribute_item', 'line_comment', 'block_comment'])) {
      const m = /^#\[\s*path\s*=\s*"([^"]+)"\s*\]/.exec(above.text);
      if (m?.[1]) pathAttr = m[1];
    }
    mods.push({ scope, name, pathAttr, line: mod.startPosition.row + 1, lineEnd: mod.endPosition.row + 1 });
  }
  return { uses, mods, inlineMods };
}

export const rustSpec: LanguageSpec<RustExtra> = {
  id: 'rust',
  label: 'Rust',
  grammar: { source: 'repomix', name: 'rust' },
  definitions: `
    (function_item name: (identifier) @name) @def.function
    (function_signature_item name: (identifier) @name) @def.function
    (struct_item name: (type_identifier) @name) @def.struct
    (enum_item name: (type_identifier) @name) @def.enum
    (union_item name: (type_identifier) @name) @def.union
    (trait_item name: (type_identifier) @name) @def.trait
    (type_item name: (type_identifier) @name) @def.type
    (const_item name: (identifier) @name) @def.const
    (static_item name: (identifier) @name) @def.static
    (mod_item name: (identifier) @name) @def.module
    (macro_definition name: (identifier) @name) @def.macro
  `,
  separator: '::',
  containers: { mod_item: nameOf, impl_item: implType, trait_item: nameOf },
  typeContainers: ['impl_item', 'trait_item'],
  localScopes: ['block'],
  cutAtBrace: ['macro_definition'],
  exported(def) {
    const vis = def.namedChildren.find((c) => c?.type === 'visibility_modifier');
    if (vis) return vis.text === 'pub';
    // Trait members have no visibility of their own; they are as visible as the trait.
    const owner = def.parent?.parent;
    if (owner?.type === 'trait_item') return owner.namedChildren.some((c) => c?.type === 'visibility_modifier' && c.text === 'pub');
    return false;
  },
  isTest: (def) => def.type === 'function_item' && siblingsAbove(def, ['attribute_item', 'line_comment', 'block_comment']).some((a) => TEST_ATTR.test(a.text)),
  isTestFile: (path) => /(^|\/)(tests|benches)\//.test(path),
  docPattern: /^\/\/\/(?!\/)|^\/\*\*(?!\*)/,
  skipBeforeDoc: ['attribute_item'],
  calls: `
    (call_expression function: (identifier) @callee)
    (call_expression function: (scoped_identifier) @callee)
    (call_expression function: (generic_function function: (identifier) @callee))
    (call_expression function: (generic_function function: (scoped_identifier) @callee))
    (token_tree (identifier) @callee . (token_tree))
  `,
  // Inside macro arguments only a bare `name(...)` is taken: not a path segment, field or struct literal.
  acceptCall(callee) {
    if (callee.parent?.type !== 'token_tree') return true;
    const before = callee.previousSibling?.type;
    return before !== '::' && before !== '.' && callee.nextSibling?.text.startsWith('(') === true;
  },
  extra: rustExtra,
};

interface Mod {
  crate: string;
  segs: string[];
  file: string;
  /** Inline module scope inside `file`. */
  inline: string[];
}

type Target = { kind: 'module'; mod: Mod } | { kind: 'item'; mod: Mod; names: string[] };

interface Manifest {
  dir: string;
  name: string;
  libPath: string;
}

function readManifests(manifests: SourceInput[]): { crates: Manifest[]; dependencies: Map<string, string> } {
  const crates: Manifest[] = [];
  const dependencies = new Map<string, string>();
  for (const m of manifests) {
    const dir = posix.dirname(m.path) === '.' ? '' : posix.dirname(m.path);
    let section = '';
    let name: string | null = null;
    let libPath = 'src/lib.rs';
    for (const raw of m.content.split(/\r?\n/)) {
      const line = raw.trim();
      const header = /^\[+\s*([^\]]+?)\s*\]+$/.exec(line);
      if (header?.[1]) {
        section = header[1];
        // `[dependencies.serde]` declares a dependency in the header itself.
        const dotted = /(?:^|\.)(?:dev-|build-)?dependencies\.([\w-]+)$/.exec(section);
        if (dotted?.[1]) dependencies.set(dotted[1].replace(/-/g, '_'), dotted[1]);
        continue;
      }
      const kv = /^([\w-]+)\s*=\s*(.*)$/.exec(line);
      if (!kv?.[1]) continue;
      const value = /^"([^"]*)"/.exec(kv[2] ?? '')?.[1] ?? null;
      if (section === 'package' && kv[1] === 'name' && value) name = value;
      else if (section === 'lib' && kv[1] === 'path' && value) libPath = value;
      else if (/(?:^|\.)(?:dev-|build-)?dependencies$/.test(section)) dependencies.set(kv[1].replace(/-/g, '_'), kv[1]);
    }
    if (name) crates.push({ dir, name, libPath });
  }
  return { crates, dependencies };
}

const modKey = (crate: string, segs: readonly string[]): string => `${crate}|${segs.join('::')}`;

/**
 * Rust pass: declarations for every file, then the module tree from `mod` declarations, `use`
 * resolution, and call links for paths that resolve to exactly one declaration.
 */
export async function indexRust(builder: IndexBuilder, files: SourceInput[], manifests: SourceInput[]): Promise<void> {
  if (files.length === 0) return;
  const parsed = await parseFiles(rustSpec, files);
  const registered = registerDeclarations(builder, rustSpec as LanguageSpec, parsed);
  const known = new Set(files.map((f) => f.path));
  const byPath = new Map(parsed.map((p) => [p.path, p]));
  const { crates, dependencies } = readManifests(manifests);

  // Declarations by qualified name, tests included: they occupy names too.
  const declared = new Map<string, Map<string, Decl[]>>();
  for (const file of parsed) {
    const names = new Map<string, Decl[]>();
    for (const d of file.decls) names.set(d.qualified, [...(names.get(d.qualified) ?? []), d]);
    declared.set(file.path, names);
  }

  const mods = new Map<string, Mod>();
  const fileMod = new Map<string, { crate: string; segs: string[] }>();
  const libs = new Map<string, string>();
  const modEdges: Array<{ from: string; to: string; line: number; lineEnd: number }> = [];

  const visit = (crate: string, file: string, segs: string[], childDir: string): void => {
    if (fileMod.has(file)) return;
    fileMod.set(file, { crate, segs });
    mods.set(modKey(crate, segs), { crate, segs, file, inline: [] });
    const extra = byPath.get(file)?.extra;
    if (!extra) return;
    for (const inline of extra.inlineMods) mods.set(modKey(crate, [...segs, ...inline]), { crate, segs: [...segs, ...inline], file, inline });
    for (const m of extra.mods) {
      const dir = posix.join(childDir, ...m.scope);
      const candidates = m.pathAttr
        ? [posix.normalize(posix.join(m.scope.length ? dir : posix.dirname(file), m.pathAttr))]
        : [posix.join(dir, `${m.name}.rs`), posix.join(dir, m.name, 'mod.rs')];
      const hit = candidates.find((c) => known.has(c));
      if (!hit) continue;
      modEdges.push({ from: file, to: hit, line: m.line, lineEnd: m.lineEnd });
      visit(crate, hit, [...segs, ...m.scope, m.name], posix.basename(hit) === 'mod.rs' ? posix.dirname(hit) : hit.slice(0, -3));
    }
  };
  const root = (crate: string, file: string): void => visit(crate, file, [], posix.dirname(file));

  for (const c of crates) {
    const lib = posix.join(c.dir, c.libPath);
    if (known.has(lib)) {
      libs.set(c.name.replace(/-/g, '_'), c.name);
      root(c.name, lib);
    }
  }
  for (const c of crates) {
    const main = posix.join(c.dir, 'src/main.rs');
    if (known.has(main)) root(`${c.name}#main`, main);
    const prefix = c.dir ? `${c.dir}/` : '';
    for (const path of known) {
      if (!path.startsWith(prefix)) continue;
      if (/^(?:src\/bin|tests|examples|benches)\/[^/]+(?:\.rs|\/main\.rs)$/.test(path.slice(prefix.length))) root(`${c.name}#${path.slice(prefix.length)}`, path);
    }
  }
  // Files no crate root reaches are their own roots: names resolve within the file and its `mod` children.
  let orphans = 0;
  for (const file of parsed) {
    if (fileMod.has(file.path)) continue;
    orphans++;
    root(`file:${file.path}`, file.path);
  }
  if (crates.length > 0 && orphans > 0) {
    builder.limitations.push(`${orphans} Rust file(s) are not reachable from a crate root through \`mod\` declarations; names in them resolve within the file only.`);
  }

  const hasDecl = (mod: Mod, name: string): boolean => declared.get(mod.file)?.has([...mod.inline, name].join('::')) ?? false;
  const usesOf = (mod: Mod): UseItem[] =>
    (byPath.get(mod.file)?.extra?.uses ?? []).filter((u) => u.scope.length === mod.inline.length && u.scope.every((s, i) => s === mod.inline[i]));

  const resolve = (from: Mod, segs: readonly string[], depth: number): Target | null => {
    const first = segs[0];
    if (depth > 6 || first === undefined) return null;
    let cur: Mod | null = from;
    let i = 0;
    if (first === 'crate') {
      cur = mods.get(modKey(from.crate, [])) ?? null;
      i = 1;
    } else if (first === 'self') {
      i = 1;
    } else if (first === 'super') {
      while (segs[i] === 'super') {
        cur = cur && cur.segs.length > 0 ? (mods.get(modKey(cur.crate, cur.segs.slice(0, -1))) ?? null) : null;
        i++;
      }
    } else {
      const child = mods.get(modKey(from.crate, [...from.segs, first]));
      if (child) {
        cur = child;
        i = 1;
      } else if (hasDecl(from, first)) {
        return { kind: 'item', mod: from, names: [...segs] };
      } else {
        const named = usesOf(from).find((u) => !u.glob && u.alias === first);
        if (named) {
          const viaUse = resolve(from, named.path, depth + 1);
          return viaUse ? extend(viaUse, segs.slice(1), depth + 1) : null;
        }
        const lib = libs.get(first);
        if (lib) {
          cur = mods.get(modKey(lib, [])) ?? null;
          i = 1;
        } else {
          for (const glob of usesOf(from)) {
            if (!glob.glob) continue;
            const viaGlob = resolve(from, [...glob.path, ...segs], depth + 1);
            if (viaGlob) return viaGlob;
          }
          return null;
        }
      }
    }
    return cur ? extend({ kind: 'module', mod: cur }, segs.slice(i), depth) : null;
  };

  const extend = (target: Target, rest: readonly string[], depth: number): Target | null => {
    if (target.kind === 'item') return rest.length > 0 ? { kind: 'item', mod: target.mod, names: [...target.names, ...rest] } : target;
    let cur = target.mod;
    let i = 0;
    for (; i < rest.length; i++) {
      const child = mods.get(modKey(cur.crate, [...cur.segs, rest[i] as string]));
      if (!child) break;
      cur = child;
    }
    if (i === rest.length) return { kind: 'module', mod: cur };
    const names = rest.slice(i);
    const head = names[0] as string;
    if (hasDecl(cur, head)) return { kind: 'item', mod: cur, names: [...names] };
    if (depth > 6) return null;
    // Re-exports: `pub use inner::Name;` or `pub use inner::*;` in the module the path points at.
    const named = usesOf(cur).find((u) => !u.glob && u.alias === head);
    if (named) {
      const viaUse = resolve(cur, named.path, depth + 1);
      return viaUse ? extend(viaUse, names.slice(1), depth + 1) : null;
    }
    for (const glob of usesOf(cur)) {
      if (!glob.glob) continue;
      const viaGlob = resolve(cur, [...glob.path, ...names], depth + 1);
      if (viaGlob) return viaGlob;
    }
    return null;
  };

  // Methods by `Type::method` per crate, for impl blocks that live in another file than the type.
  const implIndex = new Map<string, Array<{ file: ParsedFile<RustExtra>; decl: Decl }>>();
  for (const file of parsed) {
    const fm = fileMod.get(file.path);
    if (!fm) continue;
    for (const decl of file.decls) {
      if (decl.kind !== 'method' || decl.isTest) continue;
      const type = decl.scope[decl.scope.length - 1];
      if (!type) continue;
      const key = `${fm.crate}|${type}::${decl.name}`;
      implIndex.set(key, [...(implIndex.get(key) ?? []), { file, decl }]);
    }
  }
  const moduleAt = (path: string, scope: readonly string[]): Mod | null => {
    const fm = fileMod.get(path);
    return fm ? (mods.get(modKey(fm.crate, [...fm.segs, ...scope])) ?? null) : null;
  };
  const identity = (t: Target): string | null => (t.kind === 'item' && t.names[0] ? `${t.mod.file}#${[...t.mod.inline, t.names[0]].join('::')}` : null);

  const symbolFor = (target: Target): SymbolInfo | null => {
    if (target.kind !== 'item' || target.names.length > 2) return null;
    const qualified = [...target.mod.inline, ...target.names].join('::');
    const here = declared.get(target.mod.file)?.get(qualified);
    if (here) {
      if (here.length !== 1) return null;
      const sym = registered.symbols.get(`${target.mod.file}#${qualified}`);
      return sym && (sym.kind === 'function' || sym.kind === 'method') ? sym : null;
    }
    if (target.names.length !== 2) return null;
    const typeId = identity(target);
    const candidates = (implIndex.get(`${target.mod.crate}|${target.names.join('::')}`) ?? []).filter(({ file, decl }) => {
      const mod = moduleAt(file.path, decl.moduleScope);
      const type = mod ? resolve(mod, [target.names[0] as string], 0) : null;
      return type !== null && identity(type) === typeId;
    });
    const only = candidates.length === 1 ? candidates[0] : undefined;
    if (!only) return null;
    return registered.symbols.get(`${only.file.path}#${only.decl.qualified}`) ?? null;
  };

  const resolver: CallResolver = (file, call, owner) => {
    if (!CALLEE.test(call.callee)) return null;
    let segs = call.callee.split('::');
    const mod = moduleAt(file.path, owner ? owner.moduleScope : []);
    if (!mod) return null;
    if (segs[0] === 'Self') {
      const type = owner && owner.scope.length > owner.moduleScope.length ? owner.scope[owner.scope.length - 1] : undefined;
      if (!type) return null;
      segs = [type, ...segs.slice(1)];
    }
    const target = resolve(mod, segs, 0);
    return target ? symbolFor(target) : null;
  };
  linkCalls(builder, parsed, registered, resolver, CALL_LIMITATION);

  // `mod name;` ties a file into its parent module.
  for (const e of modEdges) {
    const ev = builder.span(e.from, e.line, e.lineEnd);
    builder.edge(builder.nodeId(`module:${e.from}`), builder.nodeId(`module:${e.to}`), 'imports', 'observed', [ev.id]);
  }

  for (const file of parsed) {
    const from = builder.nodeId(`module:${file.path}`);
    const byTarget = new Map<string, { names: string[]; evidence: string[] }>();
    for (const use of file.extra?.uses ?? []) {
      const mod = moduleAt(file.path, use.scope);
      const target = mod ? resolve(mod, use.path, 0) : null;
      const ev = builder.span(file.path, use.line, use.lineEnd);
      const last = use.path[use.path.length - 1] ?? '';
      builder.imports.push({ fromPath: file.path, specifier: use.path.join('::'), resolvedPath: target?.mod.file ?? null, names: use.glob ? [] : [last], evidenceId: ev.id });
      if (target) {
        if (target.mod.file === file.path) continue;
        builder.edge(from, builder.nodeId(`module:${target.mod.file}`), 'imports', 'observed', [ev.id]);
        const entry = byTarget.get(target.mod.file) ?? { names: [], evidence: [] };
        if (last && !entry.names.includes(last) && !['crate', 'self', 'super'].includes(last)) entry.names.push(last);
        if (!entry.evidence.includes(ev.id)) entry.evidence.push(ev.id);
        byTarget.set(target.mod.file, entry);
        continue;
      }
      const head = use.path[0];
      if (!head || ['crate', 'self', 'super'].includes(head) || BUILTIN_CRATES.has(head)) continue;
      const pkg = dependencies.get(head);
      if (!pkg) continue;
      const dep = builder.node('module', `package:${pkg}`, `${pkg} (external package)`, []);
      builder.edge(from, dep.id, 'depends_on', 'observed', [ev.id]);
    }
    for (const [target, { names, evidence }] of byTarget) {
      if (names.length === 0) continue;
      const targetEv = builder.fileEvidence.get(target);
      builder.claim(
        `\`${file.path}\` imports ${names.slice(0, 12).map((n) => `\`${n}\``).join(', ')} from \`${target}\`.`,
        `module:${file.path}`,
        [...evidence.slice(0, 12), ...(targetEv ? [targetEv] : [])],
        'structure',
      );
    }
  }

  builder.limitations.push(
    'Rust calls are linked only for path calls (`name()`, `module::name()`, `Type::name()`) that resolve to one declaration; method calls on values, trait dispatch and macro-generated items are not resolved. Inside macro arguments only bare `name(...)` calls are read.',
    'Rust items are indexed regardless of `#[cfg]` conditions; an item may not be compiled on every target.',
  );
}
