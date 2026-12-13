import { z } from 'zod';
import { Audience, Format } from './domain.js';
import { Branding } from './render.js';

export const Permission = z.enum(['ask', 'allow', 'deny']);
export type Permission = z.infer<typeof Permission>;

const FormatsPerAudience = z
  .strictObject({
    developer: z.array(Format).optional(),
    user: z.array(Format).optional(),
    agent: z.array(z.literal('md')).optional(),
  })
  .refine((f) => Object.values(f).some((v) => v !== undefined && v.length > 0), 'select at least one format');

/** `.doc-kun/config.yaml`. Never contains secrets: API keys come from the environment only. */
/**
 * Default capture viewport in CSS pixels. Small enough that controls stay legible when a
 * capture is printed in an A4 column, wide enough that most apps keep their desktop layout.
 */
export const defaultViewport = { width: 1024, height: 640 } as const;

export const DocKunConfig = z
  .strictObject({
    schemaVersion: z.literal(1),
    projectName: z.string().min(1).max(200),
    source: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('local'), path: z.string().min(1) }),
      z.strictObject({ kind: z.literal('github'), url: z.string().min(1), ref: z.string().optional() }),
    ]),
    audiences: z.array(Audience).min(1),
    formats: FormatsPerAudience,
    outputDir: z.string().min(1).default('docs/generated'),
    locale: z.string().min(2).max(35).default('en-US'),
    history: z
      .strictObject({
        maxCommits: z.int().min(0).max(100_000).default(500),
        includePrs: z.boolean().default(false),
        includeIssues: z.boolean().default(false),
      })
      .default({ maxCommits: 500, includePrs: false, includeIssues: false }),
    scan: z
      .strictObject({
        include: z.array(z.string()).default([]),
        exclude: z.array(z.string()).default([]),
        maxFileBytes: z.int().positive().default(1_000_000),
        maxTotalBytes: z.int().positive().default(200_000_000),
        maxFiles: z.int().positive().default(50_000),
      })
      .default({ include: [], exclude: [], maxFileBytes: 1_000_000, maxTotalBytes: 200_000_000, maxFiles: 50_000 }),
    ai: z
      .strictObject({
        provider: z.enum(['subq', 'fixture']).default('subq'),
        model: z.string().min(1).default('subq-savant-1.4'),
        maxInputTokens: z.int().positive().max(4_000_000).default(3_000_000),
        maxOutputTokens: z.int().positive().default(32_000),
        maxRequestsPerRun: z.int().positive().max(1000).default(12),
        reasoningEffort: z.enum(['low', 'high', 'max']).optional(),
      })
      .default({ provider: 'subq', model: 'subq-savant-1.4', maxInputTokens: 3_000_000, maxOutputTokens: 32_000, maxRequestsPerRun: 12 }),
    visual: z
      .strictObject({
        mode: z.enum(['runtime', 'diagram', 'off']).default('runtime'),
        baseUrl: z.string().optional(),
        viewport: z
          .strictObject({ width: z.int().positive(), height: z.int().positive() })
          .default({ ...defaultViewport }),
        annotation: z.enum(['box', 'arrow', 'number', 'combined']).default('combined'),
      })
      .default({ mode: 'runtime', viewport: { ...defaultViewport }, annotation: 'combined' }),
    permissions: z
      .strictObject({
        remoteModel: Permission.default('ask'),
        execution: Permission.default('ask'),
        writes: Permission.default('ask'),
        publish: Permission.default('ask'),
      })
      .default({ remoteModel: 'ask', execution: 'ask', writes: 'ask', publish: 'ask' }),
    branding: Branding.partial({ projectName: true }).optional(),
    sync: z
      .strictObject({ trigger: z.enum(['manual', 'watch']).default('manual'), debounceMs: z.int().min(100).default(2000) })
      .default({ trigger: 'manual', debounceMs: 2000 }),
    agent: z
      .strictObject({ install: z.boolean().default(false), host: z.enum(['none', 'claude', 'codex', 'generic']).default('none') })
      .default({ install: false, host: 'none' }),
  })
  .superRefine((cfg, ctx) => {
    for (const audience of Object.keys(cfg.formats) as Array<keyof typeof cfg.formats>) {
      const list = cfg.formats[audience];
      if (list && list.length > 0 && !cfg.audiences.includes(audience)) {
        ctx.addIssue({ code: 'custom', path: ['formats', audience], message: `formats given for unselected audience "${audience}"` });
      }
    }
  });
export type DocKunConfig = z.infer<typeof DocKunConfig>;
export type DocKunConfigInput = z.input<typeof DocKunConfig>;
