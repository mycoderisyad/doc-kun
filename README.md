# doc-kun

Generate developer guides, client manuals and coding agent context from a versioned repository. This is a local M6 prototype.

## Run Studio

Use Node.js 24+, pnpm and Git. From the repository root run these commands in PowerShell.

```powershell
pnpm install --frozen-lockfile
pnpm --filter @doc-kun/server exec playwright install chromium
pnpm dev
```

Open [Studio](http://127.0.0.1:4174). Under **Scan & Consent**, review files and exclusions, then select **Scan and choose guides**. In **Generate guides**, select output formats for each audience. Local generation uses the stored evidence. To add semantic analysis, set `SUBQ_API_KEY` in the server environment before starting Studio and approve the displayed scope for SubQ Savant.

The client manual requires a passed browser walkthrough. Review a suggested page tour or import a journey JSON file, enter the running loopback application URL and approve the steps. For a committed snapshot the app must expose the matching full Git SHA in a `doc-kun-revision` meta tag. Review **Jobs** for any withheld formats. Open **Documentation** to read the results. Published files go to `docs/generated/<version>/` by default.

### Reading and exporting guides

On success Studio opens the first selected guide in developer, client, agent order. A partial or failed job stays on the report. Use Ctrl/Cmd+K in the developer or agent reader to search. Choose a reference number to inspect its evidence. An asterisk marks an interpretation. Use **Graph Explorer** to follow imports and calls. **History** shows recorded Git parents and branch tips within the scanned history. Rescan older snapshots to populate parent metadata.

Choose **Dark** or **Light** in Studio or switch themes in the offline HTML. Choose the PDF theme separately before publishing. Published versions remain immutable. Changing a theme does not overwrite an existing PDF.

For a new project, run the CLI generation command below from the workspace or invoke the built CLI with `--root <project>` in a project creation script. A local run needs no remote processing. Only enable remote analysis after inspecting the scan scope. No hooks are installed automatically.

For GitHub sources, opt into closed pull requests or issues before planning the scan. This also retrieves releases. The limit is 200 per type. Activity reflects retrieval time, while branch tips reflect refs observed within the scanned ancestry. The absence of an item does not establish that it never existed.

## Try the two-release inventory demo

Review the [stock entry journey](packages/visual/journeys/stock-entry.journey.json). The following command approves only the bundled local fixture, including disposable stock changes in Chromium. It creates a fresh Git repository under `fixtures/inventory-app/.work/demo-*/inventory`, scans two releases, captures annotated screenshots, exports the three guides and writes a changelog. Open the Studio URL printed in the terminal. The demo uses local analysis and needs no SubQ key.

```powershell
pnpm demo --approve-fixture
```

To try SubQ on the synthetic v1.1.0 release after reviewing the fixture, build first and run the following command. This sends the filtered fixture source, tests, documentation, static graph and Git history to SubQ. The first release remains local. Model explanations are marked as inferred. Agent guidance uses observed code and test links. Client instructions require a passed journey.

```powershell
pnpm build
node --env-file=.env scripts/demo.ts --approve-fixture --consent-remote
```

## Run the CLI from this checkout

Run `pnpm build` once. Use `pnpm doc-kun` from the root to call the workspace CLI. Each example is a separate command. The examples using release tags require those versions in your source repository and stored snapshots for both versions.

```powershell
pnpm doc-kun init --dry-run
pnpm doc-kun init --apply
pnpm doc-kun scan --source . --dry-run
pnpm doc-kun scan --source .
pnpm doc-kun generate --offline --audience developer,agent
pnpm doc-kun verify
pnpm doc-kun serve
```

`serve` previews published HTML on port 4173. Stop it with Ctrl+C. For an approved running copy of the inventory fixture, use the matching snapshot and replace the example port with the app's port.

```powershell
pnpm doc-kun capture --journey packages/visual/journeys/stock-entry.journey.json --base-url http://127.0.0.1:5174 --approve-execution --allow-mutation
pnpm doc-kun export --audience user --format pdf,docx
pnpm doc-kun changelog --from v1.0.0 --to v1.1.0
```

`generate` also accepts the capture flags above to scan, capture and export in one invocation. Omit `--offline` and add `--consent-remote` only after reviewing the scan plan to use SubQ. To connect an MCP host over stdio, configure the executable as `node` with the absolute path to `apps/cli/dist/main.js`, `--root`, the workspace path and `mcp` as separate arguments. This runs the same command as `doc-kun mcp` without a package manager banner.

## Design decisions

- TypeScript end-to-end; no Python service. HTML/CSS generated output remains standard web technology.
- Local-first CLI and single local Studio; no cloud service, auth platform, or vector database required for MVP.
- Screenshot automation uses source-derived locators, Playwright DOM APIs, and deterministic SVG annotations. No vision-agent loop, generated fake UI, or AI image generation. If runtime cannot be verified, publish a labeled structural diagram or omit the visual.
- Full history where feasible within explicit budget; no false claims of analyzing every commit. Version-specific documentation and dirty working-tree previews are separate.
- Product name is provisional; novelty, API access, and benchmark performance are not yet proven.
