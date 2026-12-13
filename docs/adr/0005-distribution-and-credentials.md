# ADR 0005 — npm distribution, stored SubQ key, Claude Code plugin

Status: accepted, 2026-12-13

## Context

doc-kun ran only from a source checkout (`git clone`, `pnpm install`, `pnpm build`), and the SubQ key
came from `SUBQ_API_KEY`, in practice a `.env` file next to the source. Users expect to install a CLI
with one command and to log in once, and coding agents need a single entry point.

## Decision

- **One npm package, `doc-kun`.** `scripts/pack-release.ts` stages `release/doc-kun`: the compiled
  workspace packages (`@doc-kun/*`, Studio's built files, the publishing theme) travel inside the
  tarball as bundled dependencies; third-party dependencies are declared at the versions the workspace
  pins. No bundler: Node resolves the bundled packages and their dependencies by the usual walk up
  `node_modules`. `doc-kun studio` starts Studio from the installed package.
- **The key lives in the user profile.** `doc-kun auth login` reads the key at a hidden prompt (or
  stdin), confirms it with a one-token chat request, and writes `credentials.json` (mode 0600) in the
  platform configuration directory, or `DOC_KUN_CONFIG_DIR`. `SUBQ_API_KEY` overrides it. Output only
  ever shows the last four characters. The model list is not used for the check: SubQ lists models
  for an invalid key (observed 2026-12-13).
- **Claude Code plugin in `plugins/doc-kun`**, listed by `.claude-plugin/marketplace.json`. One skill
  (`/doc-kun:doc-kun`) runs the CLI, shows the scan plan and asks before `--consent-remote`; the
  writing is done by SubQ, not by the agent. `.mcp.json` starts `npx -y doc-kun --root
  ${CLAUDE_PROJECT_DIR} mcp`. The key is never handled by the agent: the user runs `auth login` in
  their own terminal.
- **Other agents get one Agent Skill.** `apps/cli/skills/doc-kun/SKILL.md` follows the agentskills.io
  format and ships in the package. `doc-kun skill install` previews, then (`--apply`) copies it to the
  folders agents read: `.agents/skills` (Codex, Gemini CLI, OpenCode, Zed, Cursor, Devin),
  `.github/skills` (Copilot), `.cline/skills` (Cline), `.claude/skills` (Claude Code without the
  plugin), or the `--global` equivalents. A different existing skill is kept unless `--force`.
  Agent folders and MCP formats were checked against each agent's documentation on 2026-12-13.

## Consequences

- The plugin and `npx doc-kun` need the package on the npm registry; publishing is a manual step
  from the owner's npm account (`pnpm release:pack`, then `npm publish ./release/doc-kun-<version>.tgz`; the `./` keeps npm from reading the path as a GitHub shorthand).
- PDF output and captures still need Chromium (`npx playwright install chromium`).
- The plugin version in `plugins/doc-kun/.claude-plugin/plugin.json` must be bumped with each release.
