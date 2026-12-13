# doc-kun CLI and local MCP server

Run `pnpm install` and `pnpm build:ts` at the workspace root. The examples use `doc-kun` for `node /absolute/path/to/apps/cli/dist/main.js`. Use a trusted workspace as the current directory or pass `--root <directory>`. Source paths and output paths are relative to that workspace. Outputs stay inside it.

## Review and generate locally

```sh
doc-kun init --non-interactive --name Inventory --audience developer --format md,html
doc-kun init --name Inventory --audience developer --format md,html --apply
doc-kun scan --source . --ref v1.0.0 --dry-run --json
doc-kun generate --source . --ref v1.0.0 --offline
doc-kun serve --port 4173
```

The first command shows a configuration diff. Replacing an existing config requires both `--apply` and `--force`. Scanning opens local state under `.doc-kun`. A scan dry run prints the plan without materializing a snapshot. For GitHub, pass `--repo https://github.com/owner/repo --allow-fetch` in place of `--source .`. Even a dry run must fetch the repository to measure it.

Use `scan` without `--dry-run` to store evidence. Run `analyze --ref v1.0.0` to inspect the remote scope. Only after reviewing it, add `--consent-remote` to allow core to submit source, graph and history to SubQ. Set `SUBQ_API_KEY` in the local environment. Online `generate` requires the same consent. Offline generation skips model analysis. The test-only fixture provider requires all three flags `--provider fixture --fixture-response <GlobalAnalysis.json> --acknowledge-fixture I_UNDERSTAND_THIS_IS_A_FIXTURE`. Use a separate test workspace for fixture responses.

Preview listens on 127.0.0.1. It checks published HTML and PNG hashes. Restart it after exporting. Pass the same `--output` to preview if you overrode the configured directory during export.

## Capture and export

Start an approved loopback app independently. Review the declarative journey and confirm its revision. Add `--allow-mutation` only for disposable fixture data.

```sh
doc-kun capture --ref v1.0.0 --journey stock-entry.journey.json --base-url http://127.0.0.1:3000 --approve-execution --allow-mutation
doc-kun export --ref v1.0.0 --audience user --format md,html
doc-kun verify --claim <claim-id>
```

Capture defaults to the snapshot commit for revision checks. Pass `--expected-revision` to specify it explicitly. Agent exports support Markdown only. Withheld formats and coverage limitations appear in results.

## Review a release

```sh
doc-kun scan --ref v1.1.0
doc-kun diff --from v1.0.0 --to v1.1.0
doc-kun update --from v1.0.0 --to v1.1.0 --dry-run
doc-kun changelog --from v1.0.0 --to v1.1.0
doc-kun update --from v1.0.0 --to v1.1.0 --apply
doc-kun status --json
```

Both versions must already be scanned. Select stored versions by snapshot ID, matching ref or unique commit prefix. Planning persists impact and derived target sections. Apply regenerates affected audiences according to the project config. The changelog is stored beneath `<output>/changelogs/` so the publisher can verify the managed release folder on later exports.

Use `--json` for a single stdout object, including errors. Progress goes to stderr. Exit codes are 0 for success, 2 for invalid input, 3 for required approval or write conflicts, 4 for provider or execution failure, 5 for failed verification or fully withheld output and 6 for partial publication.

## MCP over stdio

Configure the host to spawn Node with arguments `/absolute/path/to/apps/cli/dist/main.js mcp --root /absolute/project`. Keep the host bound to a trusted workspace. No Studio process or model key is required. The server uses the [official TypeScript SDK stdio transport](https://raw.githubusercontent.com/modelcontextprotocol/typescript-sdk/v1.x/docs/server.md) pinned at 1.32.2. Check compatibility with your host before enabling it.

1. Call `get_project_overview` for snapshot IDs, then `plan_documentation_update` with `fromSnapshotId` and `toSnapshotId`. Follow `nextCursor` as `cursor` and review all affected sections. Pages allow up to 25 items. Graph traversal stops at depth 3 or 500 edges.
2. After reviewing the plan, the operator runs `doc-kun approve --action update --plan <plan-id> --json` in the same workspace. Pass the returned `approval.id` to the host only for that update. The server cannot issue approvals.
3. Call `apply_documentation_update` with `planId` and `approvalId`, then `get_job_status` with the returned `jobId`. The grant is single use, expires in 15 minutes and covers local publication only. A changed plan requires fresh approval. Restart the server after configuration changes.
4. Use `get_module_context`, `get_workflow_graph`, `get_change_history` and `verify_claim` to inspect the result. The guide tool returns `approval_required`. Capture and export guides separately through the CLI.

Run `pnpm test:integration` to exercise the built CLI, tagged fixture, loopback preview and SDK stdio client.
