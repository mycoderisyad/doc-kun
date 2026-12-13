import { posix } from 'node:path';
import type { Node } from 'web-tree-sitter';
import { relativeTo, uniqueSuffix, type LanguageSpec } from './extract.js';

const nameField = (node: Node): string | null => node.childForFieldName('name')?.text ?? null;
const hasChild = (node: Node, type: string, text?: RegExp): boolean => node.children.some((c) => c !== null && c.type === type && (!text || text.test(c.text)));
const isHeader = (path: string): boolean => /\.(h|hh|hpp|hxx|inc)$/i.test(path);
const dirOf = (path: string): string => posix.dirname(path);

// --- Python

function pythonDocstring(def: Node): string | null {
  const first = def.childForFieldName('body')?.namedChildren[0];
  const str = first?.type === 'expression_statement' ? first.namedChildren[0] : null;
  if (!str || str.type !== 'string') return null;
  return str.text.replace(/^[rRbBuUfF]{0,2}/, '');
}

function resolvePython(fromPath: string, specifier: string, known: ReadonlySet<string>): string | null {
  const dots = /^\.+/.exec(specifier)?.[0].length ?? 0;
  const rest = specifier.slice(dots).split('.').filter(Boolean).join('/');
  if (dots > 0) {
    let base = dirOf(fromPath);
    for (let i = 1; i < dots; i++) base = dirOf(base);
    const stem = posix.normalize(posix.join(base, rest));
    for (const candidate of rest ? [`${stem}.py`, `${stem}/__init__.py`] : [posix.join(stem, '__init__.py')]) {
      if (known.has(candidate)) return candidate;
    }
    return null;
  }
  return uniqueSuffix(known, `${rest}.py`) ?? uniqueSuffix(known, `${rest}/__init__.py`);
}

const python: LanguageSpec = {
  id: 'python',
  label: 'Python',
  grammar: { source: 'repomix', name: 'python' },
  definitions: `
    (function_definition name: (identifier) @name) @def.function
    (class_definition name: (identifier) @name) @def.class
    (module (expression_statement (assignment left: (identifier) @name) @def.variable))
  `,
  separator: '.',
  containers: { class_definition: nameField },
  typeContainers: ['class_definition'],
  localScopes: ['function_definition'],
  exported: (_def, name, scope) => !name.startsWith('_') && scope.every((s) => !s.startsWith('_')),
  isTest: (def, name) => def.type === 'function_definition' && /^test_/.test(name),
  isTestFile: (path) => /(^|\/)tests?\//.test(path) || /(^|\/)(test_[^/]*|[^/]*_test|conftest)\.py$/.test(path),
  skipBeforeDoc: ['decorator'],
  docOf: (def) => (def.type === 'assignment' ? null : pythonDocstring(def)),
  calls: '(call function: (identifier) @callee)',
  imports: `
    (import_statement name: (dotted_name) @path) @import
    (import_statement name: (aliased_import name: (dotted_name) @path)) @import
    (import_from_statement module_name: (dotted_name) @path) @import
    (import_from_statement module_name: (relative_import) @path) @import
  `,
  resolveImport: resolvePython,
  packageOf: (specifier) => (specifier.startsWith('.') ? null : (specifier.split('.')[0] ?? null)),
};

// --- Go

const go: LanguageSpec = {
  id: 'go',
  label: 'Go',
  grammar: { source: 'repomix', name: 'go' },
  definitions: `
    (function_declaration name: (identifier) @name) @def.function
    (method_declaration name: (field_identifier) @name) @def.function
    (type_declaration (type_spec name: (type_identifier) @name type: (struct_type)) @sig) @def.struct
    (type_declaration (type_spec name: (type_identifier) @name type: (interface_type)) @sig) @def.interface
    (type_declaration (type_spec name: (type_identifier) @name) @sig) @def.type
    (const_declaration (const_spec name: (identifier) @name) @sig) @def.const
    (var_declaration (var_spec name: (identifier) @name) @sig) @def.variable
  `,
  separator: '.',
  containers: {},
  typeContainers: [],
  localScopes: ['block'],
  bodyFields: ['body', 'type'],
  ownerOf(def) {
    if (def.type !== 'method_declaration') return null;
    const receiver = def.childForFieldName('receiver')?.text ?? '';
    return /(\w+)\s*(?:\[[^\]]*\])?\s*\)\s*$/.exec(receiver)?.[1] ?? null;
  },
  exported: (_def, name) => /^\p{Lu}/u.test(name),
  isTest: (def, name, path) => def.type === 'function_declaration' && path.endsWith('_test.go') && /^(Test|Benchmark|Fuzz|Example)/.test(name),
  isTestFile: (path) => path.endsWith('_test.go'),
  docPattern: /^\/\//,
  calls: '(call_expression function: (identifier) @callee)',
  imports: '(import_spec path: (_) @path) @import',
  packageOf: (specifier) => specifier,
};

// --- Java

const javaTypes = ['class_declaration', 'interface_declaration', 'enum_declaration', 'record_declaration', 'annotation_type_declaration'];

const java: LanguageSpec = {
  id: 'java',
  label: 'Java',
  grammar: { source: 'repomix', name: 'java' },
  definitions: `
    (class_declaration name: (identifier) @name) @def.class
    (interface_declaration name: (identifier) @name) @def.interface
    (enum_declaration name: (identifier) @name) @def.enum
    (record_declaration name: (identifier) @name) @def.class
    (annotation_type_declaration name: (identifier) @name) @def.interface
    (method_declaration name: (identifier) @name) @def.function
    (constructor_declaration name: (identifier) @name) @def.function
  `,
  separator: '.',
  containers: Object.fromEntries(javaTypes.map((t) => [t, nameField])),
  typeContainers: javaTypes,
  localScopes: ['block', 'constructor_body', 'lambda_expression'],
  implicitThis: true,
  exported: (def) => hasChild(def, 'modifiers', /\bpublic\b/) || def.parent?.parent?.type === 'interface_declaration',
  isTest: (def) => def.type === 'method_declaration' && hasChild(def, 'modifiers', /@(Test|ParameterizedTest|RepeatedTest)\b/),
  isTestFile: (path) => /(^|\/)src\/test\//.test(path) || /Tests?\.java$/.test(path),
  docPattern: /^\/\*\*/,
  calls: '(method_invocation !object name: (identifier) @callee)',
  imports: '(import_declaration (scoped_identifier) @path) @import',
  resolveImport(_from, specifier, known) {
    const parts = specifier.split('.');
    return uniqueSuffix(known, `${parts.join('/')}.java`) ?? (parts.length > 2 ? uniqueSuffix(known, `${parts.slice(0, -1).join('/')}.java`) : null);
  },
  packageOf(specifier, known) {
    const parts = specifier.split('.');
    const file = `/${parts[parts.length - 1] ?? ''}.java`;
    for (const path of known) if (path.endsWith(file)) return null;
    return parts.length > 1 ? parts.slice(0, -1).join('.') : specifier;
  },
};

// --- C#

const csharpTypes = ['class_declaration', 'interface_declaration', 'struct_declaration', 'record_declaration'];

const csharp: LanguageSpec = {
  id: 'csharp',
  label: 'C#',
  grammar: { source: 'repomix', name: 'c_sharp' },
  definitions: `
    (class_declaration name: (identifier) @name) @def.class
    (interface_declaration name: (identifier) @name) @def.interface
    (struct_declaration name: (identifier) @name) @def.struct
    (enum_declaration name: (identifier) @name) @def.enum
    (record_declaration name: (identifier) @name) @def.class
    (delegate_declaration name: (identifier) @name) @def.type
    (method_declaration name: (identifier) @name) @def.function
    (constructor_declaration name: (identifier) @name) @def.function
    (property_declaration name: (identifier) @name) @def.property
  `,
  separator: '.',
  containers: { namespace_declaration: nameField, ...Object.fromEntries(csharpTypes.map((t) => [t, nameField])) },
  typeContainers: csharpTypes,
  localScopes: ['block', 'lambda_expression'],
  bodyFields: ['body', 'accessors'],
  implicitThis: true,
  exported: (def) => hasChild(def, 'modifier', /^public$/) || def.parent?.parent?.type === 'interface_declaration',
  isTest: (def) => def.type === 'method_declaration' && hasChild(def, 'attribute_list', /\b(Fact|Theory|Test|TestMethod|TestCase)\b/),
  isTestFile: (path) => /Tests?\.cs$/.test(path) || /(^|\/)[^/]*\.?Tests?\//.test(path),
  docPattern: /^\/\/\//,
  calls: '(invocation_expression function: (identifier) @callee)',
  imports: `
    (using_directive (qualified_name) @path) @import
    (using_directive (identifier) @path) @import
  `,
  packageOf: (specifier) => specifier,
};

// --- C and C++

const cDefinitions = `
  (function_definition declarator: (function_declarator declarator: (identifier) @name)) @def.function
  (function_definition declarator: (_ declarator: (function_declarator declarator: (identifier) @name))) @def.function
  (declaration declarator: (function_declarator declarator: (identifier) @name)) @def.function
  (declaration declarator: (_ declarator: (function_declarator declarator: (identifier) @name))) @def.function
  (struct_specifier name: (type_identifier) @name body: (_)) @def.struct
  (union_specifier name: (type_identifier) @name body: (_)) @def.union
  (enum_specifier name: (type_identifier) @name body: (_)) @def.enum
  (type_definition declarator: (type_identifier) @name) @def.type
  (preproc_def name: (identifier) @name) @def.macro
  (preproc_function_def name: (identifier) @name) @def.macro
`;

function resolveInclude(fromPath: string, specifier: string, known: ReadonlySet<string>): string | null {
  return relativeTo(fromPath, specifier, known) ?? uniqueSuffix(known, specifier.replace(/^(\.\.?\/)+/, ''));
}

const cFamily = {
  separator: '::',
  localScopes: ['compound_statement'],
  // A prototype is part of the interface only where it is published: in a header.
  skip: (def: Node, _name: string, path: string): boolean => (def.type === 'declaration' || def.type === 'field_declaration') && !isHeader(path),
  exported: (def: Node, _name: string, _scope: readonly string[], path: string): boolean => isHeader(path) && !hasChild(def, 'storage_class_specifier', /^static$/),
  isTestFile: (path: string): boolean => /(^|\/)tests?\//.test(path) || /_test\.(c|cc|cpp|cxx)$/.test(path),
  docPattern: /^\/[/*]/,
  calls: '(call_expression function: (identifier) @callee)',
  imports: '(preproc_include path: (_) @path) @import',
  resolveImport: resolveInclude,
} satisfies Partial<LanguageSpec>;

const c: LanguageSpec = {
  ...cFamily,
  id: 'c',
  label: 'C',
  grammar: { source: 'repomix', name: 'c' },
  definitions: cDefinitions,
  containers: {},
  typeContainers: [],
};

const cpp: LanguageSpec = {
  ...cFamily,
  id: 'cpp',
  label: 'C++',
  grammar: { source: 'repomix', name: 'cpp' },
  definitions: `
    ${cDefinitions}
    (class_specifier name: (type_identifier) @name body: (_)) @def.class
    (namespace_definition name: (namespace_identifier) @name) @def.namespace
    (alias_declaration name: (type_identifier) @name) @def.type
    (function_definition declarator: (function_declarator declarator: (field_identifier) @name)) @def.function
    (function_definition declarator: (_ declarator: (function_declarator declarator: (field_identifier) @name))) @def.function
    (function_definition declarator: (function_declarator declarator: (qualified_identifier name: (identifier) @name))) @def.function
    (function_definition declarator: (_ declarator: (function_declarator declarator: (qualified_identifier name: (identifier) @name)))) @def.function
    (field_declaration declarator: (function_declarator declarator: (field_identifier) @name)) @def.function
  `,
  containers: { namespace_definition: nameField, class_specifier: nameField, struct_specifier: nameField },
  typeContainers: ['class_specifier', 'struct_specifier'],
  implicitThis: true,
  ownerOf(def) {
    if (def.type !== 'function_definition') return null;
    const scope = def.descendantsOfType('qualified_identifier')[0]?.childForFieldName('scope')?.text ?? null;
    return scope && /^[\w:]+$/.test(scope) ? scope : null;
  },
};

// --- PHP

const phpTypes = ['class_declaration', 'interface_declaration', 'trait_declaration', 'enum_declaration'];

const php: LanguageSpec = {
  id: 'php',
  label: 'PHP',
  grammar: { source: 'repomix', name: 'php' },
  definitions: `
    (function_definition name: (name) @name) @def.function
    (class_declaration name: (name) @name) @def.class
    (interface_declaration name: (name) @name) @def.interface
    (trait_declaration name: (name) @name) @def.trait
    (enum_declaration name: (name) @name) @def.enum
    (method_declaration name: (name) @name) @def.function
  `,
  separator: '::',
  containers: Object.fromEntries(phpTypes.map((t) => [t, nameField])),
  typeContainers: phpTypes,
  localScopes: ['compound_statement'],
  exported: (def) => !hasChild(def, 'visibility_modifier', /^(private|protected)$/),
  isTest: (def, name, path) => def.type === 'method_declaration' && /^test/.test(name) && /Test\.php$/.test(path),
  isTestFile: (path) => /Test\.php$/.test(path) || /(^|\/)tests?\//.test(path),
  docPattern: /^\/\*\*/,
  skipBeforeDoc: ['attribute_list'],
  calls: '(function_call_expression function: (name) @callee)',
  imports: `
    (namespace_use_declaration (namespace_use_clause (qualified_name) @path)) @import
    (require_expression (string) @path) @import
    (require_once_expression (string) @path) @import
    (include_expression (string) @path) @import
    (include_once_expression (string) @path) @import
  `,
  resolveImport(from, specifier, known) {
    if (/\.(php|inc)$/.test(specifier)) return relativeTo(from, specifier, known);
    const parts = specifier.split('\\').filter(Boolean);
    // PSR-4 maps a namespace prefix to a directory; match on the trailing segments, at least two.
    for (let i = 0; i <= parts.length - 2; i++) {
      const hit = uniqueSuffix(known, `${parts.slice(i).join('/')}.php`);
      if (hit) return hit;
    }
    return null;
  },
  packageOf: (specifier) => (/\.(php|inc)$/.test(specifier) ? null : (specifier.split('\\').filter(Boolean)[0] ?? null)),
};

// --- Ruby

const ruby: LanguageSpec = {
  id: 'ruby',
  label: 'Ruby',
  grammar: { source: 'repomix', name: 'ruby' },
  definitions: `
    (method name: (_) @name) @def.function
    (singleton_method name: (_) @name) @def.function
    (class name: (_) @name) @def.class
    (module name: (_) @name) @def.module
    (assignment left: (constant) @name) @def.const
  `,
  separator: '::',
  containers: { class: nameField, module: nameField },
  typeContainers: ['class', 'module'],
  localScopes: ['method', 'singleton_method', 'block', 'do_block'],
  implicitThis: true,
  exported: (_def, name) => !name.startsWith('_'),
  isTest: (def, name) => def.type === 'method' && /^test_/.test(name),
  isTestFile: (path) => /_(test|spec)\.rb$/.test(path) || /(^|\/)(test|spec)\//.test(path),
  docPattern: /^#(?!!)/,
  calls: '(call !receiver method: (identifier) @callee)',
  imports: `
    ((call method: (identifier) @_m arguments: (argument_list (string (string_content) @path))) @import
      (#match? @_m "^require(_relative)?$"))
  `,
  resolveImport(from, specifier, known) {
    const file = specifier.endsWith('.rb') ? specifier : `${specifier}.rb`;
    return relativeTo(from, file, known) ?? uniqueSuffix(known, `lib/${file}`) ?? (file.includes('/') ? uniqueSuffix(known, file) : null);
  },
  packageOf: (specifier) => (specifier.startsWith('.') ? null : (specifier.split('/')[0] ?? null)),
};

// --- Swift

const swift: LanguageSpec = {
  id: 'swift',
  label: 'Swift',
  grammar: { source: 'repomix', name: 'swift' },
  definitions: `
    (class_declaration name: (type_identifier) @name) @def.class
    (protocol_declaration name: (type_identifier) @name) @def.interface
    (typealias_declaration name: (type_identifier) @name) @def.type
    (function_declaration name: (simple_identifier) @name) @def.function
    (protocol_function_declaration name: (simple_identifier) @name) @def.function
  `,
  separator: '.',
  containers: { class_declaration: nameField, protocol_declaration: nameField },
  typeContainers: ['class_declaration', 'protocol_declaration'],
  localScopes: ['function_body', 'lambda_literal', 'computed_property'],
  implicitThis: true,
  kindOf(def, kind) {
    if (def.type !== 'class_declaration') return kind;
    if (hasChild(def, 'struct')) return 'struct';
    if (hasChild(def, 'enum')) return 'enum';
    return kind;
  },
  exported: (def) => hasChild(def, 'modifiers', /\b(public|open)\b/),
  isTest: (def, name, path) => def.type === 'function_declaration' && /^test/.test(name) && /Tests?(\.swift$|\/)/.test(path),
  isTestFile: (path) => /Tests?\.swift$/.test(path) || /(^|\/)[^/]*Tests\//.test(path),
  docPattern: /^\/\/\/|^\/\*\*/,
  calls: '(call_expression . (simple_identifier) @callee)',
  imports: '(import_declaration (identifier) @path) @import',
  packageOf: (specifier) => specifier,
};

// --- Dart

const dartTypes = ['class_definition', 'mixin_declaration', 'extension_declaration', 'enum_declaration'];
const dartName = (node: Node): string | null => nameField(node) ?? node.namedChildren.find((c) => c?.type === 'identifier')?.text ?? null;

const dart: LanguageSpec = {
  id: 'dart',
  label: 'Dart',
  grammar: { source: 'repomix', name: 'dart' },
  definitions: `
    (class_definition name: (identifier) @name) @def.class
    (mixin_declaration (identifier) @name) @def.class
    (enum_declaration name: (identifier) @name) @def.enum
    (extension_declaration name: (identifier) @name) @def.class
    (type_alias (type_identifier) @name) @def.type
    (function_signature name: (identifier) @name) @def.function
  `,
  separator: '.',
  containers: Object.fromEntries(dartTypes.map((t) => [t, dartName])),
  typeContainers: dartTypes,
  localScopes: ['function_body', 'block'],
  exported: (_def, name, scope) => !name.startsWith('_') && scope.every((s) => !s.startsWith('_')),
  isTestFile: (path) => /_test\.dart$/.test(path),
  docPattern: /^\/\/\//,
  imports: '(library_import (import_specification (configurable_uri) @path)) @import',
  resolveImport(from, specifier, known) {
    if (specifier.startsWith('dart:')) return null;
    const pkg = /^package:[^/]+\/(.+)$/.exec(specifier);
    return pkg?.[1] ? uniqueSuffix(known, `lib/${pkg[1]}`) : relativeTo(from, specifier, known);
  },
  packageOf: (specifier) => /^package:([^/]+)\//.exec(specifier)?.[1] ?? (specifier.startsWith('dart:') ? specifier : null),
};

// --- Shell

const shell: LanguageSpec = {
  id: 'shell',
  label: 'Shell',
  grammar: { source: 'vscode', name: 'bash' },
  definitions: '(function_definition name: (word) @name) @def.function',
  separator: '.',
  containers: {},
  typeContainers: [],
  localScopes: [],
  exported: () => false,
  docPattern: /^#(?!!)/,
  calls: '(command name: (command_name (word) @callee))',
  imports: `
    ((command name: (command_name (word) @_cmd) . argument: (word) @path) @import
      (#match? @_cmd "^(source|[.])$"))
  `,
  resolveImport: (from, specifier, known) => relativeTo(from, specifier, known) ?? (known.has(specifier.replace(/^\.\//, '')) ? specifier.replace(/^\.\//, '') : null),
};

/** Languages indexed through tree-sitter grammars, keyed by `languageOf` ID. Rust has its own pass. */
export const GRAMMAR_SPECS: readonly LanguageSpec[] = [python, go, java, csharp, c, cpp, php, ruby, swift, dart, shell];

/** Files of one Go package (a directory) share a namespace, test files included. */
export function sharedNamespace(spec: LanguageSpec): ((path: string) => string) | undefined {
  if (spec.id === 'go') return dirOf;
  return undefined;
}
