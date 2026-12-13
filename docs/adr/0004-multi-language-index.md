# ADR 0004 — Multi-language static index

Status: accepted, 2026-12-13

## Decision

The static index covers more than TypeScript. Every language produces the same graph and claim
shapes, so sections, exports, the verifier and the model pass need no per-language code.

| Tier | Languages | How |
| --- | --- | --- |
| Type-aware | TypeScript, JavaScript, TSX, JSX | ts-morph (`analysis/ts-index.ts`), unchanged |
| Structural | Rust, Python, Go, Java, C#, C, C++, PHP, Ruby, Swift, Dart, shell | tree-sitter grammars (`analysis/lang/`) |
| Scanner | Slint | line scanner (`analysis/lang/slint.ts`) |
| File only | any other code file | one `module:` node, no declarations |

`buildLanguageIndex` returns the `TsIndex` shape (`CodeIndex`); `executeScan` merges it with the
TypeScript index. Stable keys keep their form: `module:<path>`, `symbol:<path>#<qualified name>`,
`test:<path>#<qualified name>`, `package:<name>`. Qualified names use the language's own separator
(`Store::open`, `Server.Run`). A second declaration with the same qualified name in one file gets a
`~2` suffix.

## Parser

tree-sitter runs as WebAssembly through `web-tree-sitter` 0.27.2 (MIT). There is no native build
step, which keeps installs identical on Windows, macOS and Linux (ADR 0001). Grammars are prebuilt
`.wasm` files from two packages, pinned:

- `@repomix/tree-sitter-wasms` 0.1.17 (Unlicense): Rust, Python, Go, Java, C#, C, C++, PHP, Ruby,
  Swift, Dart.
- `@vscode/tree-sitter-wasm` 0.3.1 (MIT): Bash.

`tree-sitter-wasms` 0.1.13 was rejected: its grammars do not load with web-tree-sitter 0.27.

A language is described by a `LanguageSpec` (`analysis/lang/extract.ts`): a declaration query, the
node types that qualify or hide a nested declaration, visibility, test detection, doc comment style,
a call query and an import query. Nothing is executed and no types are inferred.

## Resolution rules

A link is written as `observed` only when the source text alone decides it. Anything else is left
unlinked and disclosed in the coverage limitations.

- **Rust** (`analysis/lang/rust.ts`) builds the module tree from `Cargo.toml` crate roots and `mod`
  declarations, then resolves `use` paths, re-exports (`pub use`, globs) and workspace crate names.
  A call is linked when its path (`name()`, `module::name()`, `Type::name()`, `Self::name()`)
  resolves to exactly one function. Method calls on values and trait dispatch are not linked.
  External crates become `package:` nodes only when the crate is declared in a manifest.
- **Other grammar languages** link a bare call by name: a member of the enclosing type where the
  language has an implicit receiver, a function of the same file, a function of the same Go
  package, or a top-level function of a file the caller imports. A name declared more than once at
  the level where it is found stays unlinked.
- **Imports** become `imports` edges when a path decides the target (relative paths, Python
  modules, Java packages, PSR-4 suffixes, `#include`, `require_relative`, `source`). Other imports
  are recorded as `package:<name>` nodes labelled "imported by name".
- **Slint** links `import { A } from "file.slint"` and writes a `renders` edge when a component
  instantiates another component it declared or imported.

Test functions (`#[test]`, `test_*`, `Test*` in `_test.go`, `@Test`, `[Fact]`, …) become `test:`
nodes. A test claim says which functions the test calls and carries the limitation that no test was
run.

## Evidence

Declaration evidence is the line span of the declaration including its doc comment and attributes,
capped at 200 lines (40 for types and modules). A claim about a call cites the call site and both
declarations; a test claim cites the test and each call site it names. Signatures and doc text are
quoted only when the verifier can find them verbatim in that span; otherwise the claim falls back to
the bare name or is not written. `normalizeForMatch` strips `//`, `///` and `//!` at line starts so
that a sentence spanning several doc-comment lines can be quoted as one.

## Related changes

- The export sanitizer and the developer/agent export check now share one definition of an
  absolute machine path (`LOCAL_PATH_START` in `packages/publishing/src/leakage.ts`). Before, the
  check rejected text the sanitizer had left alone (`/data/local/tmp/…`, an `/api/users/:id`
  route), which withheld a whole guide. The client-audience check is unchanged.
- Code blocks in guides are fenced with the language of their source file.
- What an index pass could not cover is stored in the snapshot's coverage limitations.

## Consequences

- A repository in any of the structural languages yields a developer guide and agent context
  without a model. Type-level facts (overload selection, trait or interface dispatch, generics) are
  outside what the structural tier states.
- Items are indexed regardless of conditional compilation (`#[cfg]`, `#ifdef`).
- Adding a grammar language is one `LanguageSpec` plus tests; languages without a bundled grammar
  stay in the file-only tier until one is added.
