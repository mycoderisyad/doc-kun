import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { SubqProvider } from './subq.js';

// Offline tests: the SSE bodies below are hand-written test data in the OpenAI-compatible
// stream format observed live from SubQ on 2026-12-13; no network is used.
type Chunk = Record<string, unknown>;
const sse = (chunks: Chunk[], done = true): string => chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + (done ? 'data: [DONE]\n\n' : '');
const delta = (d: Record<string, unknown>, finish: string | null = null): Chunk => ({ id: 'x', object: 'chat.completion.chunk', created: 0, model: 'subq-savant-1.4', choices: [{ index: 0, delta: d, finish_reason: finish }] });
const usage: Chunk = { id: 'x', object: 'chat.completion.chunk', created: 0, model: 'subq-savant-1.4', choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } };

function fakeFetch(responses: Array<{ status: number; body: string; headers?: Record<string, string> }>, seen: unknown[]): typeof fetch {
  let i = 0;
  return (async (_url: unknown, init?: RequestInit) => {
    seen.push(JSON.parse(String(init?.body ?? '{}')));
    const r = responses[Math.min(i++, responses.length - 1)];
    if (!r) throw new Error('no response');
    const ct = r.status === 200 ? 'text/event-stream' : 'application/json';
    return new Response(r.body, { status: r.status, headers: { 'content-type': ct, ...(r.headers ?? {}) } });
  }) as typeof fetch;
}

const request = {
  task: 't',
  system: 's',
  user: 'u',
  schemaName: 'probe',
  jsonSchema: { type: 'object', properties: { answer: { type: 'integer' } }, required: ['answer'], additionalProperties: false },
  validator: z.strictObject({ answer: z.int() }),
  maxOutputTokens: 1000,
};
const make = (responses: Parameters<typeof fakeFetch>[0], seen: unknown[]) =>
  new SubqProvider({ apiKey: 'test-key', fetch: fakeFetch(responses, seen), sleep: () => Promise.resolve(), maxRetries: 2 });

describe('SubqProvider (offline, injected fetch)', () => {
  it('streams strict structured output, ignores reasoning text and reports usage', async () => {
    const seen: unknown[] = [];
    const p = make([{ status: 200, body: sse([delta({ reasoning: 'thinking {not json' }), delta({ content: '{"answer":' }), delta({ content: ' 6}' }), delta({}, 'stop'), usage]) }], seen);
    const out = await p.generateStructured(request);
    expect(out.data).toEqual({ answer: 6 });
    expect(out.usage).toEqual({ inputTokens: 10, outputTokens: 5, totalTokens: 15 });
    expect(out.finishReason).toBe('stop');
    const body = seen[0] as Record<string, unknown>;
    expect(body['stream']).toBe(true);
    expect(body['response_format']).toMatchObject({ type: 'json_schema', json_schema: { name: 'probe', strict: true } });
  });

  it('treats a stream without a finish reason as a failed, non-retried request', async () => {
    const seen: unknown[] = [];
    const p = make([{ status: 200, body: sse([delta({ content: '{"answer": 6}' })], false) }], seen);
    await expect(p.generateStructured(request)).rejects.toMatchObject({ code: 'provider_failure' });
    expect(seen).toHaveLength(1);
  });

  it('retries a truncated response with a larger output allowance', async () => {
    const seen: unknown[] = [];
    const p = make(
      [
        { status: 200, body: sse([delta({ content: '{"ans' }, 'length')]) },
        { status: 200, body: sse([delta({ content: '{"answer": 1}' }, 'stop')]) },
      ],
      seen,
    );
    const out = await p.generateStructured(request);
    expect(out.data.answer).toBe(1);
    expect(out.retries).toBe(1);
    expect((seen as Array<{ max_tokens: number }>).map((b) => b.max_tokens)).toEqual([1000, 2000]);
  });

  it('rejects schema-invalid output after bounded retries', async () => {
    const seen: unknown[] = [];
    const p = make([{ status: 200, body: sse([delta({ content: '{"answer": "six"}' }, 'stop')]) }], seen);
    await expect(p.generateStructured(request)).rejects.toThrow(/validation/);
    expect(seen).toHaveLength(3);
  });

  it('maps 401 to provider_unavailable without retrying and never echoes the key', async () => {
    const seen: unknown[] = [];
    const p = make([{ status: 401, body: JSON.stringify({ error: { message: 'bad key test-key' } }) }], seen);
    const err = await p.generateStructured(request).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'provider_unavailable' });
    expect(String((err as Error).message)).not.toContain('test-key');
    expect(seen).toHaveLength(1);
  });

  it('retries 429 with backoff, then succeeds', async () => {
    const seen: unknown[] = [];
    const p = make(
      [
        { status: 429, body: JSON.stringify({ error: { message: 'slow down' } }), headers: { 'retry-after': '1' } },
        { status: 200, body: sse([delta({ content: '{"answer": 2}' }, 'stop')]) },
      ],
      seen,
    );
    const out = await p.generateStructured(request);
    expect(out.data.answer).toBe(2);
    expect(out.retries).toBe(1);
  });
});
