import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DocKunError } from '@doc-kun/contracts';

/**
 * Folders where coding agents look for Agent Skills (agentskills.io), checked against each agent's
 * documentation on 2026-12-13. One SKILL.md serves every agent that reads the folder.
 */
export const SKILL_TARGETS = {
  agents: {
    project: '.agents/skills',
    user: '.agents/skills',
    readBy: 'Codex, Gemini CLI, OpenCode, Zed, Cursor, Devin (Windsurf)',
  },
  copilot: { project: '.github/skills', user: '.copilot/skills', readBy: 'GitHub Copilot in VS Code' },
  cline: { project: '.cline/skills', user: '.cline/skills', readBy: 'Cline' },
  claude: { project: '.claude/skills', user: '.claude/skills', readBy: 'Claude Code (without the plugin), OpenCode, Cursor' },
} as const;
export type SkillTarget = keyof typeof SKILL_TARGETS;

export interface SkillOptions {
  root: string;
  agent?: string[] | undefined;
  global?: boolean | undefined;
  apply?: boolean | undefined;
  force?: boolean | undefined;
}

function skillSource(): string {
  return readFileSync(new URL('../skills/doc-kun/SKILL.md', import.meta.url), 'utf8');
}

/**
 * `doc-kun skill install`: previews by default; `--apply` writes. A different existing SKILL.md is
 * the user's file and is left alone unless `--force` is given.
 */
export function installSkill(o: SkillOptions) {
  const names = o.agent?.length ? (o.agent.includes('all') ? (Object.keys(SKILL_TARGETS) as SkillTarget[]) : o.agent) : ['agents'];
  const unknown = names.filter((n) => !(n in SKILL_TARGETS));
  if (unknown.length)
    throw new DocKunError('invalid_input', `Unknown agent target: ${unknown.join(', ')}`, {
      hint: `Use one or more of ${Object.keys(SKILL_TARGETS).join(', ')}, or all.`,
    });
  const content = skillSource();
  const base = o.global ? homedir() : resolve(o.root);
  const plan = (names as SkillTarget[]).map((name) => {
    const target = SKILL_TARGETS[name];
    const file = join(base, o.global ? target.user : target.project, 'doc-kun', 'SKILL.md');
    const existing = existsSync(file) ? readFileSync(file, 'utf8') : null;
    const state = existing === null ? 'create' : existing === content ? 'unchanged' : o.force ? 'replace' : 'conflict';
    return { agent: name, readBy: target.readBy, file, state };
  });
  if (o.apply) {
    const conflicts = plan.filter((p) => p.state === 'conflict');
    if (conflicts.length)
      throw new DocKunError('conflict', 'A different doc-kun skill already exists: ' + conflicts.map((c) => c.file).join(', '), {
        hint: 'Review that file; pass --force to replace it.',
      });
    for (const p of plan) {
      if (p.state === 'unchanged') continue;
      mkdirSync(dirname(p.file), { recursive: true });
      const tmp = p.file + '.' + process.pid + '.tmp';
      writeFileSync(tmp, content);
      renameSync(tmp, p.file);
    }
  }
  return {
    dryRun: !o.apply,
    scope: o.global ? 'user' : 'project',
    skills: plan,
    ...(o.apply ? {} : { next: 'Run again with --apply to write these files.' }),
  };
}
