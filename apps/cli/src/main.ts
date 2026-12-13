#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { Command, CommanderError } from 'commander';
import { z } from 'zod';
import { DocKunError, ExitCode, exitCodeFor } from '@doc-kun/contracts';
import { redactSecrets } from '@doc-kun/core';
import { Options } from './options.js';
import { execute } from './commands.js';

const abort = new AbortController();
process.once('SIGINT', () => abort.abort());
const json = process.argv.includes('--json');
let stdio = false;
const program = new Command()
  .name('doc-kun')
  .version(z.object({ version: z.string() }).parse(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))).version)
  .exitOverride()
  .configureOutput({
    writeErr: () => {},
    writeOut: (s) => process.stdout.write(json ? JSON.stringify({ help: s }) + '\n' : s),
  })
  .option('--root <directory>', 'project workspace (default cwd)')
  .option('--json', 'emit a single JSON object')
  .option('--offline', 'disable remote operations and skip model generation');

function command(name: string, description: string) {
  return program
    .command(name)
    .description(description)
    .action(async function () {
      stdio = name === 'mcp';
      const options = Options.parse(this.optsWithGlobals());
      const data = await execute(name, options, abort.signal);
      if (!data) return;
      if (!options.json && 'markdown' in data) {
        console.error('Wrote ' + data.file);
        process.stdout.write(redactSecrets(data.markdown));
      } else
        console.log(
          JSON.stringify(
            data,
            (_key, v: unknown) => (typeof v === 'string' ? redactSecrets(v) : v),
            options.json ? undefined : 2,
          ),
        );
    });
}

function source(c: Command) {
  return c
    .option('--source <path>', 'local source relative to the workspace')
    .option('--repo <url>', 'public GitHub URL')
    .option('--history-limit <count>', 'maximum commit count')
    .option('--include-prs', 'include GitHub pull requests');
}
function scan(c: Command) {
  return source(c)
    .option('--ref <ref>', 'Git tag, branch or commit')
    .option('--allow-fetch', 'allow GitHub fetch')
    .option('--dirty', 'scan the local working tree');
}
function output(c: Command) {
  return c
    .option('--audience <list>', 'comma-separated developer,user,agent')
    .option('--format <list>', 'comma-separated md,html,pdf,docx')
    .option('--output <directory>', 'output directory in the workspace')
    .option('--locale <locale>', 'document locale');
}
function snapshot(c: Command) {
  return c
    .option('--snapshot <id>', 'stored snapshot (default latest)')
    .option('--ref <ref>', 'stored ref or commit prefix');
}
function model(c: Command) {
  return c
    .option('--consent-remote', 'consent to SubQ processing the selected scope')
    .option('--provider <name>', 'subq (default) or explicit fixture')
    .option('--fixture-response <file>', 'test-only GlobalAnalysis JSON')
    .option('--acknowledge-fixture <literal>', 'I_UNDERSTAND_THIS_IS_A_FIXTURE')
    .option('--max-input-tokens <count>', 'analysis budget');
}
function range(c: Command) {
  return c
    .requiredOption('--from <snapshot>', 'baseline snapshot ID, ref or commit prefix')
    .requiredOption('--to <snapshot>', 'target snapshot ID, ref or commit prefix');
}
output(source(command('init', 'Preview or save configuration')))
  .option('--name <name>', 'project name')
  .option('--non-interactive', 'use flags only (default)')
  .option('--dry-run', 'preview changes (default)')
  .option('--apply', 'write configuration')
  .option('--force', 'allow replacing existing configuration with --apply');
scan(command('scan', 'Scan repository and record evidence')).option('--dry-run', 'show scan plan only');
model(snapshot(command('analyze', 'Analyze a scanned snapshot with SubQ')));
model(output(scan(command('generate', 'Scan, analyze and export. Use --offline to skip analysis.'))))
  .option('--journey <file>', 'capture a reviewed journey before exporting')
  .option('--base-url <url>', 'running loopback app')
  .option('--approve-execution', 'approve browser execution')
  .option('--allow-mutation', 'allow disposable fixture changes')
  .option('--expected-revision <sha>', 'runtime commit SHA');
snapshot(command('capture', 'Run a reviewed browser journey'))
  .requiredOption('--journey <file>', 'declarative journey JSON')
  .option('--base-url <url>', 'approved loopback URL')
  .option('--approve-execution', 'approve browser execution')
  .option('--allow-mutation', 'allow disposable fixture changes')
  .option('--expected-revision <sha>', 'runtime commit SHA');
output(snapshot(command('export', 'Export a scanned snapshot')));
range(command('diff', 'Compare scanned snapshots'));
range(command('update', 'Plan a documentation update'))
  .option('--dry-run', 'plan only (default)')
  .option('--apply', 'apply the reviewed range');
range(command('changelog', 'Write and display the evidence-linked changelog'));
command('approve', 'Grant one MCP update for 15 minutes')
  .requiredOption('--action <action>', 'update')
  .requiredOption('--plan <id>', 'reviewed plan ID');
command('status', 'List snapshots, exports and jobs');
snapshot(command('usage', 'Show the SubQ Savant requests and token counts for a snapshot'));
snapshot(command('verify', 'Summarize snapshot verification or inspect one claim')).option('--claim <id>', 'claim ID');
command('serve', 'Preview generated HTML on loopback')
  .option('--output <directory>', 'published output directory in the workspace')
  .option('--port <number>', 'port (default 4173)');
command('mcp', 'Run MCP over stdio');
program
  .command('auth')
  .description('Store, check or remove the SubQ API key in your user profile')
  .argument('<action>', 'login, status or logout')
  .option('--key-stdin', 'read the key from standard input instead of a hidden prompt')
  .option('--skip-check', 'save without asking SubQ to confirm the key')
  .action(async function (action: string) {
    const o = z.object({ json: z.boolean().optional(), keyStdin: z.boolean().optional(), skipCheck: z.boolean().optional() }).parse(this.optsWithGlobals());
    const { auth } = await import('./auth.js');
    console.log(JSON.stringify(await auth(action, o), null, o.json ? undefined : 2));
  });
program
  .command('skill')
  .description('Install the doc-kun Agent Skill (SKILL.md) for coding agents')
  .argument('<action>', 'install')
  .option('--agent <list>', 'agents (default), copilot, cline, claude or all')
  .option('--global', 'install for your user instead of this project')
  .option('--apply', 'write the files (default is a preview)')
  .option('--force', 'replace a different existing doc-kun skill')
  .action(async function (action: string) {
    if (action !== 'install') throw new DocKunError('invalid_input', 'Use `doc-kun skill install`.');
    const o = z
      .object({
        root: z.string().default('.'),
        json: z.boolean().optional(),
        agent: z.string().transform((s) => s.split(',').map((x) => x.trim()).filter(Boolean)).optional(),
        global: z.boolean().optional(),
        apply: z.boolean().optional(),
        force: z.boolean().optional(),
      })
      .parse(this.optsWithGlobals());
    const { installSkill } = await import('./skill.js');
    console.log(JSON.stringify(installSkill(o), null, o.json ? undefined : 2));
  });
program
  .command('studio')
  .description('Open Studio for this project on loopback')
  .option('--port <number>', 'port (default 4174)')
  .action(async function () {
    const o = z
      .object({ root: z.string().default('.'), json: z.boolean().optional(), port: z.coerce.number().int().min(0).max(65535).default(4174) })
      .parse(this.optsWithGlobals());
    const { studio } = await import('./studio.js');
    await studio(o.root, o.port, abort.signal, !!o.json);
  });

function failure(err: unknown): DocKunError {
  if (err instanceof DocKunError) return err;
  if (err instanceof CommanderError) return new DocKunError('invalid_input', err.message);
  if (err instanceof z.ZodError)
    return new DocKunError('invalid_input', err.issues.map((i) => i.path.join('.') + ' ' + i.message).join(', '));
  if (err instanceof Error && 'code' in err && (err.code === 'ENOENT' || err.code === 'ENOTDIR'))
    return new DocKunError('invalid_input', 'Input file or directory not found');
  return new DocKunError(
    'execution_failed',
    abort.signal.aborted ? 'Operation cancelled' : 'Operation failed. Check workspace access and configuration.',
  );
}

try {
  await program.parseAsync(process.argv);
} catch (err) {
  if (!(err instanceof CommanderError && err.exitCode === 0)) {
    const error = failure(err);
    const code = exitCodeFor(error.code);
    process.exitCode =
      code !== 1 ? code : error.code === 'conflict' ? ExitCode.approvalRequired : ExitCode.providerFailure;
    const data = JSON.stringify(
      { error: error.toJSON() },
      (_key, v: unknown) => (typeof v === 'string' ? redactSecrets(v) : v),
      json ? undefined : 2,
    );
    if (json && !stdio) console.log(data);
    else console.error(data);
  }
}
