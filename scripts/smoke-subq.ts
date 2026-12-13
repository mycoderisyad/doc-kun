/**
 * Real SubQ Savant smoke test (opt-in; requires SUBQ_API_KEY in the environment).
 * 1) lists models and checks the pinned model is available,
 * 2) sends one tiny structured-output request,
 * 3) writes a sanitized result record (no key, no prompts beyond the tiny fixed one).
 *
 * Usage: pnpm smoke:subq   (builds first)  |  node scripts/smoke-subq.ts
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { SubqProvider, SUBQ_DEFAULT_MODEL } from '../packages/core/dist/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(here, '..', 'benchmarks', 'results');

async function main(): Promise<number> {
  const startedAt = new Date().toISOString();
  if (!process.env['SUBQ_API_KEY']) {
    process.stderr.write('BLOCKED: SUBQ_API_KEY is not set. Smoke test not run.\n');
    return 4;
  }
  const model = process.env['DOC_KUN_MODEL'] ?? SUBQ_DEFAULT_MODEL;
  const provider = new SubqProvider({ model, maxRetries: 1 });
  const availability = await provider.checkAvailability();
  process.stderr.write(`models: ${availability.models.length} listed; ${availability.detail}\n`);
  const validator = z.strictObject({ evidenceId: z.string(), functionName: z.string(), lineCount: z.int() });
  const result = await provider.generateStructured({
    task: 'smoke',
    system: 'You extract facts from the supplied record only. Return the requested JSON.',
    user: '<record id="ev_smoke000000000000001" kind="source" path="src/a.ts">\n   1| export function addStock(a: number, b: number): number {\n   2|   return a + b;\n   3| }\n</record>\nReturn the record id, the exported function name and the number of numbered lines.',
    schemaName: 'smoke_facts',
    jsonSchema: {
      type: 'object',
      properties: { evidenceId: { type: 'string' }, functionName: { type: 'string' }, lineCount: { type: 'integer' } },
      required: ['evidenceId', 'functionName', 'lineCount'],
      additionalProperties: false,
    },
    validator,
    maxOutputTokens: 4000,
    reasoningEffort: 'low',
  });
  const correct = result.data.evidenceId === 'ev_smoke000000000000001' && result.data.functionName === 'addStock' && result.data.lineCount === 3;
  const record = {
    kind: 'subq-smoke',
    startedAt,
    finishedAt: new Date().toISOString(),
    endpoint: result.endpoint,
    requestedModel: model,
    respondedModel: result.model,
    modelListed: availability.available,
    listedModelCount: availability.models.length,
    finishReason: result.finishReason,
    usage: result.usage,
    durationMs: result.durationMs,
    retries: result.retries,
    output: result.data,
    schemaValid: true,
    semanticCheck: { expected: { evidenceId: 'ev_smoke000000000000001', functionName: 'addStock', lineCount: 3 }, matches: correct },
  };
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, `smoke-subq-${startedAt.replace(/[:.]/g, '-')}.json`);
  writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(record, null, 2)}\nwritten: ${file}\n`);
  // Exit 0 = real API + strict structured output worked. Semantic mismatch is reported, not hidden.
  return 0;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    const err = error as { code?: string; message?: string; hint?: string };
    process.stderr.write(`SMOKE FAILED: ${err.code ?? 'error'}: ${err.message ?? String(error)}${err.hint ? `\nhint: ${err.hint}` : ''}\n`);
    process.exit(4);
  },
);
