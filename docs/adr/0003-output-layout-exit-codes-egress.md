# ADR 0003 — Output layout, changelog location, exit codes and capture egress policy

Status: accepted (M4–M6), 2026-12-13

## Output layout and version labels

- Exports are written to `<outputDir>/<versionLabel>/<audience>/<format>/…`; previous version
  folders are never rewritten (old versions are retained, spec 08/M5). `<outputDir>/latest.json`
  points to the newest label.
- Re-exporting a snapshot whose artifact is already published re-renders it into a scratch folder
  with the original timestamp: identical bytes → the published record is reused; different bytes →
  the artifact is withheld with a reason. Only an explicit `replaceExisting` overwrites it
  (`exportDocs` in `packages/core/src/pipeline/export.ts`).
- `versionLabelFor(snapshot)` uses the snapshot ref when it is a safe tag/branch name; symbolic
  refs (`HEAD`, `~`, `^`, `@`) fall back to the first 12 characters of the commit SHA (or tree hash
  for local, non-Git scans), with `-dirty-<treeHash8>` appended for dirty working trees (each dirty tree gets its own folder).
- Changelogs go to `<outputDir>/changelogs/CHANGELOG-<from>..<to>.md` (or an explicit `outDir`),
  not into a version folder: version folders are owned by the publisher and must stay immutable
  after export. The CLI `changelog` command uses the same `<outputDir>/changelogs/` folder and
  refuses (`conflict`) to replace an existing changelog whose content differs
  (`apps/cli/src/commands.ts`, `changelog`).

## Exit codes

`exitCodeFor` in `packages/contracts/src/ops.ts` is exhaustive over error codes:
`conflict` → 3 (`approvalRequired`: replacing user-owned state needs `--force`/approval);
`cancelled` and `internal` → 4 (`providerFailure` bucket: the run did not complete). CLI
integration tests pin these values.

## Capture egress policy (visual runner)

The deterministic journey runner (`packages/visual/src/runner.ts`) allows only the approved
loopback origin and the journey's approved routes. Any off-origin request, off-origin redirect or
cross-origin WebSocket is blocked **and fails the run** (the guide section is withheld), rather
than being silently dropped. This is strict by design: a screenshot taken while the app could not
reach a dependency may not show the real UI. Apps that need third-party origins at runtime are
not supported for capture yet; this is a documented limitation, not a bug.
