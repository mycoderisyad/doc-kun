import type { IndexBuilder } from '../code-index.js';
import type { SourceInput, SymbolInfo, SymbolKind } from '../ts-index.js';
import { firstDocLine, quotable, relativeTo } from './extract.js';

/**
 * Slint UI files, read with a line scanner (no grammar is bundled for Slint). Indexed: exported
 * and local components, globals, structs and enums, the public interface of each component
 * (callbacks, `in`/`out` properties, functions), imports between `.slint` files, and which
 * component instantiates which.
 */

interface SlintDecl {
  kind: SymbolKind;
  name: string;
  exported: boolean;
  /** 0-based line of the declaration and of its closing brace. */
  line: number;
  endLine: number;
  bodyStart: number;
  bodyEnd: number;
  signature: string;
  doc: string | null;
}

interface SlintImport {
  names: Array<{ name: string; alias: string }>;
  specifier: string;
  line: number;
  endLine: number;
}

/** Blank out comments and string contents, keeping offsets, newlines and the quote characters. */
export function maskSlint(text: string): string {
  const out = text.split('');
  const n = text.length;
  let i = 0;
  const blank = (at: number): void => {
    if (out[at] !== '\n') out[at] = ' ';
  };
  while (i < n) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === '/' && next === '/') {
      while (i < n && text[i] !== '\n') blank(i++);
    } else if (ch === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end < 0 ? n : end + 2;
      while (i < stop) blank(i++);
    } else if (ch === '"') {
      i++;
      while (i < n && text[i] !== '"') {
        if (text[i] === '\\') blank(i++);
        blank(i++);
      }
      i++;
    } else {
      i++;
    }
  }
  return out.join('');
}

function matchingBrace(masked: string, open: number): number {
  let depth = 0;
  for (let i = open; i < masked.length; i++) {
    if (masked[i] === '{') depth++;
    else if (masked[i] === '}' && --depth === 0) return i;
  }
  return masked.length - 1;
}

const DECL = /^[ \t]*(export[ \t]+)?(component|global|struct|enum)[ \t]+([A-Za-z_][\w-]*)([^{;]*)\{/gm;
const LEGACY = /^[ \t]*(export[ \t]+)?([A-Za-z_][\w-]*)[ \t]*:=[ \t]*([A-Za-z_][\w-]*)[ \t]*\{/gm;
const IMPORT = /\bimport\s*\{([^}]*)\}\s*from\s*"/g;
const ELEMENT = /(?:^|[\s:;{}])(?:[A-Za-z_][\w-]*\s*:=\s*)?([A-Z][\w-]*)\s*\{/g;
const MEMBERS: Array<{ kind: SymbolKind; pattern: RegExp }> = [
  { kind: 'callback', pattern: /^\s*(?:(?:pure|public)\s+)*callback\s+([A-Za-z_][\w-]*)/ },
  { kind: 'property', pattern: /^\s*(?:in-out|in|out)\s+property\s*<[^;=]*?>\s*([A-Za-z_][\w-]*)\s*(?:[:;]|<=>|$)/ },
  { kind: 'method', pattern: /^\s*(?:(?:pure|public|protected)\s+)*function\s+([A-Za-z_][\w-]*)/ },
];

function parseSlint(text: string): { decls: SlintDecl[]; imports: SlintImport[]; masked: string; lineStarts: number[] } {
  const masked = maskSlint(text);
  const lines = text.split('\n');
  const lineStarts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    lineStarts.push(offset);
    offset += line.length + 1;
  }
  const lineAt = (index: number): number => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((lineStarts[mid] as number) <= index) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const depthAtLine: number[] = [];
  let depth = 0;
  let row = 0;
  for (let i = 0; i < masked.length; i++) {
    if (i === lineStarts[row]) depthAtLine[row++] = depth;
    if (masked[i] === '{') depth++;
    else if (masked[i] === '}') depth--;
  }
  while (row < lines.length) depthAtLine[row++] = depth;

  const docAbove = (line: number): string | null => {
    const doc: string[] = [];
    for (let l = line - 1; l >= 0 && /^\s*\/\//.test(lines[l] ?? ''); l--) doc.unshift(lines[l] as string);
    const first = doc.length > 0 ? firstDocLine(doc.join('\n')) : null;
    return first ? quotable(first) : null;
  };
  const decls: SlintDecl[] = [];
  const push = (m: RegExpExecArray, kind: SymbolKind, name: string): void => {
    const line = lineAt(m.index);
    if (depthAtLine[line] !== 0) return;
    const open = m.index + m[0].length - 1;
    const close = matchingBrace(masked, open);
    const head = text.slice(m.index, open).replace(/\s+/g, ' ').trim();
    decls.push({ kind, name, exported: Boolean(m[1]), line, endLine: lineAt(close), bodyStart: open + 1, bodyEnd: close, signature: head.includes('`') || head.length > 300 ? name : head, doc: docAbove(line) });
  };
  for (const m of masked.matchAll(DECL)) {
    const word = m[2];
    const name = m[3];
    if (!word || !name) continue;
    push(m, word === 'component' ? 'component' : word === 'global' ? 'global' : word === 'struct' ? 'struct' : 'enum', name);
  }
  for (const m of masked.matchAll(LEGACY)) if (m[2]) push(m, 'component', m[2]);
  decls.sort((a, b) => a.line - b.line);

  const imports: SlintImport[] = [];
  for (const m of masked.matchAll(IMPORT)) {
    const start = m.index + m[0].length;
    const end = masked.indexOf('"', start);
    if (end < 0) continue;
    const names = (m[1] ?? '')
      .split(',')
      .map((part) => /^\s*([A-Za-z_][\w-]*)(?:\s+as\s+([A-Za-z_][\w-]*))?\s*$/.exec(part))
      .flatMap((p) => (p?.[1] ? [{ name: p[1], alias: p[2] ?? p[1] }] : []));
    imports.push({ names, specifier: text.slice(start, end), line: lineAt(m.index), endLine: lineAt(end) });
  }
  return { decls, imports, masked, lineStarts };
}

export function indexSlint(builder: IndexBuilder, files: SourceInput[], known: ReadonlySet<string>): void {
  if (files.length === 0) return;
  const parsed = files.map((f) => ({ file: f, ...parseSlint(f.content) }));
  const symbols = new Map<string, SymbolInfo>();
  const declSymbols = new Map<SlintDecl, SymbolInfo>();

  for (const { file, decls, masked, lineStarts } of parsed) {
    const { path } = file;
    const lines = file.content.split('\n');
    const maskedLines = masked.split('\n');
    const mod = builder.module(path, 'module', lines.length);
    const register = (qualified: string, name: string, kind: SymbolKind, exported: boolean, signature: string, doc: string | null, start: number, end: number): SymbolInfo | null => {
      if (symbols.has(`${path}#${qualified}`)) return null;
      const ev = builder.span(path, start + 1, end + 1);
      const key = `symbol:${path}#${qualified}`;
      const node = builder.node('symbol', key, `${qualified} (${path})`, [ev.id]);
      builder.edge(mod.id, node.id, 'implements', 'observed', [ev.id]);
      const info: SymbolInfo = { stableKey: key, nodeId: node.id, path, name, kind, exported, signature, docComment: doc, lineStart: start + 1, lineEnd: end + 1, evidenceId: ev.id };
      builder.symbols.push(info);
      symbols.set(`${path}#${qualified}`, info);
      builder.claim(`\`${path}\` ${exported ? 'exports' : 'declares'} ${kind} \`${signature}\`.`, key, [ev.id], 'structure');
      if (doc) {
        builder.claim(`The doc comment of \`${name}\` in \`${path}\` states: "${doc}"`, key, [ev.id], 'structure', [
          'States what the source comment says; the comment itself is not proof of runtime behavior.',
        ]);
      }
      return info;
    };
    for (const decl of decls) {
      let start = decl.line;
      while (start > 0 && /^\s*\/\//.test(lines[start - 1] ?? '')) start--;
      const info = register(decl.name, decl.name, decl.kind, decl.exported, decl.signature, decl.doc, start, Math.min(decl.endLine, decl.line + 39));
      if (!info) continue;
      declSymbols.set(decl, info);
      if (decl.kind !== 'component' && decl.kind !== 'global') continue;
      // Members are the statements directly inside the declaration, one brace level down.
      let depth = 1;
      for (let l = decl.line; l <= decl.endLine; l++) {
        const text = maskedLines[l] ?? '';
        const lineStart = lineStarts[l] ?? 0;
        const from = l === decl.line ? decl.bodyStart - lineStart : 0;
        const atStart = depth;
        for (let i = from; i < text.length && lineStart + i < decl.bodyEnd; i++) {
          if (text[i] === '{') depth++;
          else if (text[i] === '}') depth--;
        }
        if (atStart !== 1) continue;
        const segment = text.slice(from);
        for (const { kind, pattern } of MEMBERS) {
          const m = pattern.exec(segment);
          if (!m?.[1]) continue;
          const original = (lines[l] ?? '').slice(from);
          const stop = segment.search(/[;{]|<=>|=>|:(?!=)/);
          const signature = original.slice(0, stop < 0 ? original.length : stop).replace(/\s+/g, ' ').trim();
          const usable = signature.includes(m[1]) && !signature.includes('`') && signature.length <= 300;
          register(`${decl.name}.${m[1]}`, m[1], kind, decl.exported && (kind !== 'method' || /\bpublic\b/.test(segment)), usable ? signature : m[1], null, l, l);
          break;
        }
      }
    }
  }

  let unresolved = 0;
  for (const { file, decls, imports, masked, lineStarts } of parsed) {
    const { path } = file;
    const mod = builder.nodeId(`module:${path}`);
    const visible = new Map<string, SymbolInfo>();
    for (const decl of decls) {
      const info = declSymbols.get(decl);
      if (info) visible.set(decl.name, info);
    }
    for (const imp of imports) {
      const target = /^@|^std-widgets\.slint$/.test(imp.specifier) ? null : relativeTo(path, imp.specifier, known);
      const ev = builder.span(path, imp.line + 1, imp.endLine + 1);
      builder.imports.push({ fromPath: path, specifier: imp.specifier, resolvedPath: target, names: imp.names.map((n) => n.name), evidenceId: ev.id });
      if (!target) {
        if (!/^@|^std-widgets\.slint$/.test(imp.specifier)) unresolved++;
        continue;
      }
      const targetEv = builder.fileEvidence.get(target);
      const targetNode = builder.node('module', `module:${target}`, target, targetEv ? [targetEv] : []);
      builder.edge(mod, targetNode.id, 'imports', 'observed', [ev.id]);
      if (imp.names.length > 0) {
        builder.claim(
          `\`${path}\` imports ${imp.names.slice(0, 12).map((n) => `\`${n.name}\``).join(', ')} from \`${target}\`.`,
          `module:${path}`,
          targetEv ? [ev.id, targetEv] : [ev.id],
          'structure',
        );
      }
      for (const n of imp.names) {
        const sym = symbols.get(`${target}#${n.name}`);
        if (sym) visible.set(n.alias, sym);
      }
    }
    const lineOf = (index: number): number => {
      let l = 0;
      while (l + 1 < lineStarts.length && (lineStarts[l + 1] as number) <= index) l++;
      return l;
    };
    for (const decl of decls) {
      const owner = declSymbols.get(decl);
      if (!owner || decl.kind !== 'component') continue;
      const body = masked.slice(decl.bodyStart, decl.bodyEnd);
      const claimed = new Set<string>();
      for (const m of body.matchAll(ELEMENT)) {
        const target = m[1] ? visible.get(m[1]) : undefined;
        if (!target || target.nodeId === owner.nodeId || (target.kind !== 'component' && target.kind !== 'global')) continue;
        const line = lineOf(decl.bodyStart + m.index + m[0].lastIndexOf(m[1] as string));
        const ev = builder.span(path, line + 1, line + 1);
        builder.edge(owner.nodeId, target.nodeId, 'renders', 'observed', [ev.id]);
        if (claimed.has(target.nodeId)) continue;
        claimed.add(target.nodeId);
        builder.claim(`\`${owner.name}\` (${path}) uses element \`${m[1]}\`, declared as \`${target.name}\` (${target.path}).`, owner.stableKey, [ev.id, owner.evidenceId, target.evidenceId], 'structure', [
          'Read from the element tree in the `.slint` source; whether the element is shown depends on runtime conditions.',
        ]);
      }
    }
  }
  if (unresolved > 0) builder.limitations.push(`${unresolved} Slint import(s) point outside the scanned files (library paths or generated code) and are not linked.`);
  builder.limitations.push('Slint files are read with a line scanner: components, globals, structs, enums, callbacks, `in`/`out` properties, functions, imports and element usage are indexed; bindings, states and expressions are not analyzed.');
}
