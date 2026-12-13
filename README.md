# doc-kun

[![License: MIT](https://img.shields.io/badge/license-MIT-black.svg)](LICENSE)
![Node.js 24+](https://img.shields.io/badge/node-%E2%89%A524-black.svg)
![TypeScript strict](https://img.shields.io/badge/typescript-strict-black.svg)

**Evidence-linked documentation for a versioned codebase.** doc-kun reads a Git repository, a release at a time, and writes three things from the same snapshot: a developer guide, a client manual with real annotated screenshots, and a context pack for coding agents. Every statement it publishes points to the lines, commits or browser runs that support it.

![doc-kun Studio overview](docs/images/studio-overview.png)

## Contents

- [Why doc-kun](#why-doc-kun)
- [Features](#features)
- [How it works](#how-it-works)
- [How doc-kun uses SubQ Savant](#how-doc-kun-uses-subq-savant)
- [Studio](#studio)
- [Getting started](#getting-started)
- [Using doc-kun on your project](#using-doc-kun-on-your-project)
- [Command line reference](#command-line-reference)
- [MCP server](#mcp-server)
- [Configuration](#configuration)
- [Privacy and safety](#privacy-and-safety)
- [Scope and limitations](#scope-and-limitations)
- [Development](#development)
- [License](#license)

## Why doc-kun

Documentation drifts because it is written apart from the code and nobody can tell which sentence a change has invalidated. doc-kun treats documentation as a build output with provenance:

- A **claim** is one statement about the project. It carries evidence IDs, the snapshot it was true for, a verification status and any limitation that applies.
- A **snapshot** is one commit or tag. Guides are published per version and earlier versions are never rewritten.
- When a new release is scanned, doc-kun computes which published sections depend on changed evidence, marks them stale and regenerates only those.

## Features

| | |
|---|---|
| **Three audiences, one snapshot** | Developer guide (architecture, modules, tests, release history), client manual (step-by-step walkthroughs) and agent context (entry points, symbols, routes, tests). |
| **Evidence on every statement** | Each paragraph links to source lines, test definitions, commits or a recorded browser run. Statuses are `observed`, `inferred`, `unverified` and `rejected`. Only verified content is published. |
| **Whole-repository analysis** | SubQ Savant reads the entire sanitized repository in a single request and proposes cross-file explanations, which a deterministic verifier then accepts or rejects. |
| **Real annotated screenshots** | Declarative journeys run in Chromium through Playwright. Boxes, arrows and step numbers are drawn from DOM geometry. No vision model and no generated images. |
| **Many languages** | Declarations, tests, imports and calls are indexed for TypeScript, JavaScript, Rust, Python, Go, Java, C#, C, C++, PHP, Ruby, Swift, Dart, shell and Slint. Any other code file is still tracked as a module. |
| **Version awareness** | Scan tags or commits, compare snapshots, see which exports went stale, regenerate selectively and write an evidence-linked changelog. |
| **Four output formats** | Markdown, an offline HTML site with search and themes, print-ready PDF with contents and bookmarks, and editable DOCX. |
| **Three ways to run it** | Studio (local web app), a CLI for scripts and CI, and an MCP server for coding agents. All three call the same core. |
| **Local first** | SQLite and content-addressed files on disk. The server binds to loopback. Nothing leaves the machine until you approve the exact scope. |

## How it works

```mermaid
flowchart LR
  repo["Git repository<br/>local or GitHub"] --> plan["Scan plan<br/>scope, exclusions, secret findings"]
  plan --> snap["Snapshot<br/>SQLite + content-addressed blobs"]
  snap --> static["Static analysis<br/>code index and graph"]
  snap --> savant["SubQ Savant<br/>whole-repository pass"]
  snap --> journey["Journey runner<br/>Playwright capture"]
  static --> verify["Evidence verifier"]
  savant --> verify
  verify --> publish["Publisher"]
  journey --> publish
  publish --> dev["Developer guide"]
  publish --> user["Client manual"]
  publish --> agent["Agent context"]
```

1. **Scan.** doc-kun reads Git objects directly, applies include and exclude rules, flags secrets and shows the plan before anything is stored.
2. **Index.** A static index extracts modules, symbols, routes, tests and UI controls into a graph of imports, calls and renders, for every [supported language](#language-support). These produce `observed` claims with no model involved.
3. **Analyze.** With consent, SubQ Savant receives the whole snapshot and proposes claims, features and relationships with exact line citations.
4. **Verify.** Every claim passes the same deterministic gate. Evidence is re-read from the stored snapshot bytes; a claim whose citation or quoted literal does not match is rejected.
5. **Capture.** A reviewed journey runs against your running application on loopback and produces annotated screenshots tied to the commit under test.
6. **Publish.** Sections are rendered per audience and format into an immutable version folder.

## How doc-kun uses SubQ Savant

doc-kun uses [SubQ Savant](https://subq.ai) (`subq-savant-1.4`) for the step that needs to understand a repository as a whole. It makes **one request per snapshot that contains the entire repository**, not a series of retrieved fragments.

### What goes into the request

[`buildCorpusEnvelope`](packages/core/src/provider/context.ts) assembles a single deterministic document:

- a catalog of every module, symbol, route and test found by static analysis
- the static graph of imports, calls and renders
- **every included source, test and documentation file in full, with line numbers**
- history records: commits and releases, plus pull requests and issues when you opt in

Each record is tagged with its evidence ID and secrets are redacted before the text is built. The input budget defaults to 3,000,000 tokens and can be raised to 4,000,000. If the estimate exceeds the budget the run is refused with a clear error. Content is never silently truncated.

### Why the whole repository in one request

The guide doc-kun writes is about how the parts of a project work together: which route renders which component, which store that component writes to, which test proves it and which commit changed it. Those statements span files that share no keywords, so a retrieval step has no reliable way to place them in the same window. With the full repository in context:

- the model can follow a workflow from the UI through state and tests to the release that introduced it
- any line in any file is citable, because every file is present and numbered
- the model can report what is missing (an untested path, an unresolved reference), which requires having seen everything
- the result is tied to one corpus hash, so an identical snapshot is served from cache instead of being sent again

### What comes back, and how it is checked

Savant is called through the OpenAI-compatible Chat Completions API with strict `json_schema` structured output, streamed, with configurable reasoning effort ([`subq.ts`](packages/core/src/provider/subq.ts)). It returns claims with `{path, lineStart, lineEnd}` citations, feature groupings, relationship edges and a list of unknowns ([`global.ts`](packages/core/src/analysis/global.ts)).

The model's answer is treated as a proposal:

- The model never supplies evidence text. doc-kun mints evidence itself from the stored snapshot at the cited ranges.
- The verifier checks content integrity, schema, that the evidence and the subject exist, and that every quoted identifier or label literally occurs in the cited lines.
- A claim that fails is rejected and kept out of every output. A claim that passes is stored as `inferred`, never as `observed`.
- The developer guide marks inferred paragraphs. The client manual and agent context leave them out.
- Repository text is delimited as untrusted data, and the model is instructed not to act on instructions found inside it.

### Recorded runs

Two real runs with `subq-savant-1.4`, each a single request over the whole sanitized scope. The numbers are the usage SubQ returned, as `doc-kun usage` and Studio's overview show them.

| | doc-kun (this repository) | [senvakara](https://github.com/mycoderisyad/senvakara) (Rust + Slint desktop app) |
|---|---|---|
| Scope sent | 229 files, 1.3 MB, 239 records | 1,229 files, 7.6 MB, 1,379 records |
| Input | **478,673 tokens** in one request | **3,048,174 tokens** in one request |
| Output | 112,338 tokens, finish `stop` | 59,030 tokens, finish `stop` |
| Duration | 18.3 min | 13.1 min |
| Accepted as `inferred` | 118 | 49 |
| Rejected by the verifier | 2 | 9 |
| Accepted claims citing two or more files | 48 | 1 |

For senvakara the scope left out documentation, tools, tests, examples and benches to fit the 4M-token window; doc-kun's estimate for that request was 3,998,318 tokens, about 31% above what SubQ counted for Rust source. Cross-file synthesis stayed weak on that repository: almost every accepted claim cites one file.

Each run stores its model, endpoint, prompt and corpus hashes, token usage, duration and retries, so a published paragraph can be traced back to the request that proposed it.

Savant is optional at run time. Without an API key doc-kun still produces all three guides from deterministic evidence; Savant adds the narrative getting-started guide, feature grouping and cross-module explanations.

## Studio

Studio is the local web app for reviewing scope, generating guides and reading the results.

**Every paragraph opens its evidence.** Select a reference number to see the claim, its source excerpt, its limitations and each verification check.

![Claim evidence panel in the developer guide](docs/images/studio-claim-evidence.png)

**Client manuals use real screenshots.** Each step is captured from the running application at the documented commit and annotated from DOM geometry.

![Client manual with an annotated screenshot](docs/images/studio-client-manual.png)

**The graph explorer follows routes, symbols, UI controls, journeys and captures.** Each node lists its connections and the claims attached to it.

![Graph explorer](docs/images/studio-graph.png)

**The exported HTML guide reads like Studio.** One offline file with the same layout, search, an On this page rail and the evidence behind every reference number. Commands sit in code boxes and links open.

![Exported HTML developer guide](docs/images/html-site.png)

## Getting started

### Requirements

- Node.js 24 or later
- Git
- Chromium for Playwright, only for PDF output and client-manual screenshots:

```bash
npx playwright install chromium
```

### Install

```bash
npm install -g doc-kun
```

Or run any command without installing, for example `npx doc-kun --help`.

### Add your SubQ key

doc-kun sends the analysis to SubQ Savant with your own key. Log in once per machine:

```bash
doc-kun auth login
```

The key is typed at a hidden prompt, confirmed with a one-token request to SubQ, and stored in your user profile, not in any project:

| System | Location |
|---|---|
| Windows | `%APPDATA%\doc-kun\credentials.json` |
| macOS | `~/Library/Application Support/doc-kun/credentials.json` |
| Linux | `$XDG_CONFIG_HOME/doc-kun/credentials.json` (default `~/.config/doc-kun/`) |

`doc-kun auth status` shows which key is in use (last four characters only) and `doc-kun auth logout` removes it. `SUBQ_API_KEY` in the environment takes precedence, for CI. Without a key, add `--offline` and doc-kun writes the guide from the code, README and history alone.

### Generate your first guide

From your project's root:

```bash
doc-kun init --apply
doc-kun scan --source . --dry-run
doc-kun generate --consent-remote --audience developer,agent
doc-kun studio
```

`scan --dry-run` lists every file that would be read, the exclusions, any text that looks like a secret and the estimated size, before anything is stored or sent. `--consent-remote` is your approval to send that scope to SubQ. `doc-kun studio` opens Studio at `http://127.0.0.1:4174` to read the result.

### Use it from Claude Code

The repository is also a Claude Code plugin marketplace:

```text
/plugin marketplace add mycoderisyad/doc-kun
/plugin install doc-kun@doc-kun
```

Then ask for documentation in your project:

```text
/doc-kun:doc-kun developer guide and agent context
```

The command runs the doc-kun CLI. The writing is done by SubQ Savant with your key from `doc-kun auth login`, not by Claude: Claude shows you the scan plan, asks before anything is sent, and reports the files doc-kun wrote. The plugin also starts the doc-kun MCP server, so Claude can read the stored evidence afterwards.

### Use it from another agent

Other coding agents use doc-kun through two standard pieces: an **Agent Skill** that teaches the agent the workflow (plan, ask for consent, generate, report), and the **MCP server** that lets it read the stored evidence. In every case the writing is done by SubQ with your key from `doc-kun auth login`.

#### Add the skill

The skill follows the [Agent Skills](https://agentskills.io/specification) format. Preview, then write it into your project:

```bash
doc-kun skill install --agent all
doc-kun skill install --agent all --apply
```

| `--agent` | Folder | Read by |
|---|---|---|
| `agents` (default) | `.agents/skills/doc-kun/` | Codex, Gemini CLI, OpenCode, Zed, Cursor, Devin (Windsurf) |
| `copilot` | `.github/skills/doc-kun/` | GitHub Copilot in VS Code |
| `cline` | `.cline/skills/doc-kun/` | Cline |
| `claude` | `.claude/skills/doc-kun/` | Claude Code without the plugin |

Add `--global` to install it for your user instead (`~/.agents/skills/`, `~/.copilot/skills/`, `~/.cline/skills/`, `~/.claude/skills/`). An existing skill that differs is left alone unless you pass `--force`. Then ask your agent, for example `/doc-kun developer guide`, or just "document this project with doc-kun".

#### Connect the MCP server

Replace `/path/to/project` with the absolute path of your project. Agents that do not document their working directory need the absolute path; Cursor and OpenCode resolve the project themselves.

**Cursor** — `.cursor/mcp.json` in the project (or `~/.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "doc-kun": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "doc-kun", "--root", "${workspaceFolder}", "mcp"]
    }
  }
}
```

**VS Code with GitHub Copilot**:

```bash
code --add-mcp '{"name":"doc-kun","type":"stdio","command":"npx","args":["-y","doc-kun","--root","${workspaceFolder}","mcp"]}'
```

**Codex**:

```bash
codex mcp add doc-kun -- npx -y doc-kun --root /path/to/project mcp
```

The first `npx` download can take longer than Codex's default 10-second start-up limit; if the server times out, raise `startup_timeout_sec` for `[mcp_servers.doc-kun]` in `~/.codex/config.toml`.

**Gemini CLI**:

```bash
gemini mcp add -s user doc-kun npx -- -y doc-kun --root /path/to/project mcp
```

**OpenCode**:

```bash
opencode mcp add doc-kun -- npx -y doc-kun --root . mcp
```

**Zed** — `settings.json`:

```json
{
  "context_servers": {
    "doc-kun": {
      "command": "npx",
      "args": ["-y", "doc-kun", "--root", "/path/to/project", "mcp"]
    }
  }
}
```

**Devin Desktop (Windsurf)** — `.devin/mcp_config.json`, **Cline** — `cline_mcp_settings.json` (MCP Servers → Configure), **Claude Desktop** — `claude_desktop_config.json` (Settings → Developer → Edit Config):

```json
{
  "mcpServers": {
    "doc-kun": {
      "command": "npx",
      "args": ["-y", "doc-kun", "--root", "/path/to/project", "mcp"]
    }
  }
}
```

If an agent cannot start `npx` on Windows, use `"command": "cmd"` with `"args": ["/c", "npx", "-y", "doc-kun", "--root", "C:\\path\\to\\project", "mcp"]`.

## Using doc-kun on your project

### With Studio

```bash
doc-kun studio
```

Open the printed URL (default `http://127.0.0.1:4174`), then:

1. **Scan & Consent.** Review the files, exclusions and secret findings, then scan.
2. **Generate guides.** Choose formats for each audience. To include Savant, log in with `doc-kun auth login` first and approve the displayed scope.
3. **Client manual.** Review a suggested page tour or import a journey JSON file, enter the loopback URL of your running application and approve the steps. For a committed snapshot the application must expose the matching full Git SHA in a `doc-kun-revision` meta tag, so a screenshot cannot be attributed to the wrong version.
4. **Documentation.** Read the guides, search with Ctrl/Cmd+K, open evidence from any reference number and compare a chapter across versions.
5. **Exports & Updates.** Download the PDF or DOCX files, and after scanning a newer release, review which exports are stale and regenerate the affected sections.

### With the CLI

Run commands from the project root, or pass `--root <directory>` to target another project.

```powershell
# Preview, then save the configuration
doc-kun init --dry-run
doc-kun init --apply

# Inspect the scan plan, then scan
doc-kun scan --source . --dry-run
doc-kun scan --source .

# Generate from deterministic evidence only
doc-kun generate --offline --audience developer,agent

# Generate with SubQ Savant after reviewing the scan plan
doc-kun generate --consent-remote --audience developer,agent

# Check verification results and preview the HTML site
doc-kun verify
doc-kun serve
```

Capture a journey against a running application, export the client manual and write a changelog between two scanned releases:

```powershell
doc-kun capture --journey packages/visual/journeys/stock-entry.journey.json --base-url http://127.0.0.1:5174 --approve-execution --allow-mutation
doc-kun export --audience user --format pdf,docx
doc-kun changelog --from v1.0.0 --to v1.1.0
```

### Output layout

```text
docs/generated/
  latest.json
  v1.1.0/
    developer/markdown/index.md
    developer/site/index.html
    user/User-Manual-en-US.pdf
    user/User-Manual-en-US.docx
    agent/markdown/index.md
  changelogs/
    CHANGELOG-v1.0.0..v1.1.0.md
```

A published version folder is immutable. Re-exporting an unchanged snapshot reuses the existing files, and a different result is withheld until you explicitly replace it.

## Command line reference

| Command | Purpose |
|---|---|
| `init` | Preview or save `.doc-kun/config.yaml` |
| `scan` | Plan and record a snapshot from a local path or a public GitHub URL |
| `analyze` | Run the SubQ Savant pass on a scanned snapshot |
| `generate` | Scan, analyze and export in one step (`--offline` skips analysis) |
| `capture` | Run a reviewed browser journey and store annotated screenshots |
| `export` | Render a snapshot for selected audiences and formats |
| `diff` | Compare two scanned snapshots |
| `update` | Plan or apply a documentation update between two snapshots |
| `changelog` | Write the evidence-linked changelog for a range |
| `verify` | Summarize verification for a snapshot or inspect one claim |
| `status` | List snapshots, exports, jobs and the SubQ request each version used |
| `usage` | SubQ Savant requests and token counts for a snapshot |
| `approve` | Grant one MCP update for 15 minutes |
| `serve` | Preview published HTML on loopback (port 4173) |
| `studio` | Open Studio for the project on loopback (port 4174) |
| `auth` | `login`, `status` or `logout` for the SubQ key in your user profile |
| `skill` | `install` the doc-kun Agent Skill for Codex, Gemini CLI, Cursor, Copilot, Cline and other agents |
| `mcp` | Run the MCP server over stdio |

Global options: `--root <directory>`, `--json`, `--offline`. Run `doc-kun help <command>` for the full option list and `doc-kun --version` for the installed version.

## MCP server

doc-kun exposes its stored evidence to coding agents over stdio. The Claude Code plugin configures it for you; for other hosts use `npx`:

```json
{
  "mcpServers": {
    "doc-kun": {
      "command": "npx",
      "args": ["-y", "doc-kun", "--root", "/absolute/path/to/your/project", "mcp"]
    }
  }
}
```

| Tool | Purpose |
|---|---|
| `get_project_overview` | Coverage, export state and a page of modules for a snapshot |
| `get_module_context` | Source references, claims and related modules for one module |
| `get_workflow_graph` | Explore the graph around a node, up to three hops and 500 edges |
| `get_change_history` | Compare the evidence for one subject across scanned snapshots |
| `verify_claim` | A claim with its recorded verification checks |
| `get_job_status` | A job and its event log |
| `plan_documentation_update` | Compute and store the impact between two scanned snapshots |
| `apply_documentation_update` | Apply one reviewed plan locally (requires `doc-kun approve`) |
| `generate_user_guide` | Points the agent to the CLI: browser capture and client manual export need execution consent given there |

Read tools are paged and read-only. Applying an update needs a single-use approval granted from the CLI, and an agent cannot start a browser run or a model request.

## Configuration

Project settings live in `.doc-kun/config.yaml`, created by `doc-kun init --apply`. It never contains secrets.

```yaml
schemaVersion: 1
projectName: my-app
source:
  kind: local
  path: .
audiences: [developer, user, agent]
formats:
  developer: [md, html]
  user: [pdf, docx]
  agent: [md]
outputDir: docs/generated
locale: en-US
history:
  maxCommits: 500
  includePrs: false
  includeIssues: false
scan:
  exclude: ["dist/**"]
ai:
  provider: subq
  model: subq-savant-1.4
  maxInputTokens: 3000000
  maxOutputTokens: 32000
  reasoningEffort: high
visual:
  mode: runtime
  viewport: { width: 1024, height: 640 }
```

| Environment variable | Purpose |
|---|---|
| `SUBQ_API_KEY` | SubQ API key. Overrides the key stored by `doc-kun auth login`; never written to disk or logs. |
| `DOC_KUN_CONFIG_DIR` | Directory for the stored key instead of the platform default. |
| `GITHUB_TOKEN` | Optional read-only token that raises the GitHub API rate limit for public repositories. |
| `DOC_KUN_ROOT` | Workspace directory for the Studio server (default: current directory). |
| `DOC_KUN_PORT` | Studio server port (default: `4174`). |
| `DOC_KUN_REVISION` | Full commit SHA the served Studio was built from (also `--revision`). Studio pages then carry it as the `doc-kun-revision` meta tag, so Studio itself can be captured for a client manual. |

Run `doc-kun auth status` to see which key is in use. From a source checkout, `pnpm smoke:subq` confirms the model returns schema-valid structured output.

## Privacy and safety

- **Consent before egress.** The scan plan lists every included file, each exclusion with its reason and any secret finding. Repository content is sent to SubQ only after you approve that plan.
- **Redaction.** Secrets are redacted before any model request and from CLI output. `.env` files are never stored.
- **Loopback only.** Studio and the preview server bind to `127.0.0.1` and require a session token.
- **Bounded browser runs.** Journeys are typed, declarative and reviewed before execution. The runner allows only the approved loopback origin; an off-origin request fails the run and the affected section is withheld.
- **Client-safe output.** The client manual excludes source paths, code excerpts and internal notes, and staged files are scanned for leakage before publication.
- **Your files stay yours.** doc-kun writes into its own output directory with atomic writes, never overwrites existing documentation or agent configuration silently, installs no Git hooks and never commits or pushes.

## Scope and limitations

- Static analysis depth depends on the language, see [Language support](#language-support). Type-level facts such as overload selection, trait or interface dispatch and generics are stated only for TypeScript and JavaScript.
- UI inventory (routes and controls) and browser captures cover React and React Router. Slint components are indexed from their source, without captures.
- Verification is deterministic reference checking. It confirms that cited lines exist, are unchanged and contain the quoted literals; it does not prove that a sentence follows from them. Model-written paragraphs are therefore labeled `inferred`.
- Missing evidence is reported as unknown, not as absence. A test definition is evidence that a test exists, not that it passes.
- Model output varies between runs on the same input. Results are cached per corpus hash so a published snapshot stays stable.
- GitHub sources are public repositories. Pull request and issue retrieval is opt-in and capped at 200 per type.
- Captures require an application reachable on loopback that makes no third-party requests during the journey.

### Language support

| Tier | Languages | What is indexed |
|---|---|---|
| Type-aware | TypeScript, JavaScript, TSX, JSX | Declarations, doc comments, tests with their assertions, resolved imports, calls of imported and local bindings, React routes and controls |
| Structural | Rust, Python, Go, Java, C#, C, C++, PHP, Ruby, Swift, Dart, shell | Declarations with visibility and signature, doc comments, test functions, imports that a path decides, calls that the source text decides |
| Scanner | Slint | Components, globals, structs, enums, callbacks, `in`/`out` properties, functions, imports and which component uses which |
| File only | Any other code file | One module node, so the file can be cited; no declarations |

The structural tier parses with tree-sitter grammars compiled to WebAssembly, so there is no native build step. It links a call only when the text decides the target: in Rust a path call (`name()`, `module::name()`, `Type::name()`) resolved through the module tree, `use` declarations and re-exports; in the other languages a bare call to a function of the same file, type or package, or of an imported file. Method calls on values are not linked. Each scan lists what it could not cover in its coverage limitations.

## Development

### From source

```bash
git clone https://github.com/mycoderisyad/doc-kun.git
cd doc-kun
pnpm install --frozen-lockfile
pnpm --filter @doc-kun/server exec playwright install chromium
pnpm build
```

`pnpm doc-kun <command>` runs the CLI from the checkout and `pnpm dev` starts Studio for the current directory.

### Run the bundled example

The repository includes a small inventory application with two tagged releases. Review the [stock entry journey](packages/visual/journeys/stock-entry.journey.json), then run:

```bash
pnpm example --approve-fixture
```

This creates a fresh Git repository under `fixtures/inventory-app/.work/`, scans `v1.0.0` and `v1.1.0`, runs the journey in Chromium, exports all three guides for both releases and writes a changelog between them. When it finishes it prints a Studio URL to open. The screenshots in this README come from this run. It needs no API key. Add `--consent-remote` to include Savant analysis for the second release with the key from `doc-kun auth login`.

### Layout

```text
apps/
  cli/         Command line interface
  mcp/         MCP server (stdio)
  server/      Loopback HTTP server for Studio
  studio/      React web app
plugins/       Claude Code plugin (skill and MCP configuration)
packages/
  contracts/   Zod schemas shared by every package
  core/        Ingestion, store, analysis, provider, verifier, pipelines
  visual/      UI inventory, journey runner, annotation
  publishing/  Markdown, HTML, PDF and DOCX renderers, and the shared Studio theme
fixtures/      Inventory application with two reproducible releases
benchmarks/    Gold labels and the benchmark runner
docs/adr/      Architecture decision records
```

| Script | Purpose |
|---|---|
| `pnpm build` | Build all packages and Studio |
| `pnpm dev` | Build and start Studio for the current directory |
| `pnpm typecheck` | Strict type check, sources and tests |
| `pnpm lint` | ESLint |
| `pnpm test` | Unit tests |
| `pnpm test:e2e` | End-to-end pipeline and browser tests |
| `pnpm test:integration` | CLI and MCP integration tests; the live SubQ test runs when `SUBQ_API_KEY` is set |
| `pnpm bench` | Benchmark on the inventory fixture against gold labels |
| `pnpm smoke:subq` | Live check of model availability and structured output |
| `pnpm example` | Two-release example described above |
| `pnpm release:pack` | Build and pack the `doc-kun` npm package into `release/` |

Design decisions are recorded in [docs/adr](docs/adr): [stack and storage](docs/adr/0001-stack-and-storage.md), [SubQ streaming and run records](docs/adr/0002-subq-streaming-and-run-records.md), [output layout, exit codes and capture egress](docs/adr/0003-output-layout-exit-codes-egress.md), the [multi-language index](docs/adr/0004-multi-language-index.md) and [npm distribution and credentials](docs/adr/0005-distribution-and-credentials.md).

## License

[MIT](LICENSE)
