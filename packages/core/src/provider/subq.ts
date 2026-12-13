import OpenAI from 'openai';
import { DocKunError } from '@doc-kun/contracts';
import type { Provider, StructuredRequest, StructuredResult } from './provider.js';
import { resolveApiKey } from './credentials.js';

export const SUBQ_BASE_URL = 'https://api.subq.ai/v1';
export const SUBQ_DEFAULT_MODEL = 'subq-savant-1.4';

export interface SubqOptions {
  apiKey?: string;
  model?: string;
  baseURL?: string;
  /** Bounded retries for 429/5xx/malformed output. No unbounded retries. */
  maxRetries?: number;
  timeoutMs?: number;
  /** For tests: injected fetch. */
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * SubQ Savant via the OpenAI-compatible Chat Completions endpoint (docs.subq.ai, verified
 * 2026-12-13: response_format json_schema with strict, reasoning_effort low|high|max, max_tokens).
 * The API key comes from SUBQ_API_KEY or `doc-kun auth login` (user profile); it is never logged.
 */
export class SubqProvider implements Provider {
  readonly id = 'subq';
  readonly fixture = false;
  readonly model: string;
  readonly endpoint: string;
  private readonly client: OpenAI;
  private readonly maxRetries: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(opts: SubqOptions = {}) {
    const apiKey = opts.apiKey ?? resolveApiKey().key;
    if (!apiKey) {
      throw new DocKunError('provider_missing_key', 'No SubQ API key is configured', {
        hint: 'Run `doc-kun auth login` once (the key is stored in your user profile, not the project), set SUBQ_API_KEY, or use --offline for deterministic-only output.',
      });
    }
    this.model = opts.model ?? SUBQ_DEFAULT_MODEL;
    this.endpoint = `${opts.baseURL ?? SUBQ_BASE_URL}/chat/completions`;
    this.maxRetries = opts.maxRetries ?? 2;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.client = new OpenAI({
      apiKey,
      baseURL: opts.baseURL ?? SUBQ_BASE_URL,
      maxRetries: 0, // retries handled here, bounded and logged
      timeout: opts.timeoutMs ?? 15 * 60_000,
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
    });
  }

  async checkAvailability(signal?: AbortSignal): Promise<{ available: boolean; models: string[]; detail: string }> {
    try {
      const models: string[] = [];
      for await (const m of this.client.models.list(signal ? { signal } : undefined)) models.push(m.id);
      const available = models.includes(this.model);
      return { available, models, detail: available ? `model ${this.model} listed` : `model ${this.model} not in /models` };
    } catch (error) {
      throw mapError(error);
    }
  }

  /**
   * Confirms the key itself. The model list is public (verified 2026-12-13: an invalid key still
   * lists models), so this sends the smallest billable request: one user word, one output token.
   */
  async verifyKey(signal?: AbortSignal): Promise<{ valid: true; detail: string }> {
    try {
      await this.client.chat.completions.create(
        { model: this.model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1 },
        signal ? { signal } : undefined,
      );
      return { valid: true, detail: `key accepted by ${this.model}` };
    } catch (error) {
      throw mapError(error);
    }
  }

  async generateStructured<T>(request: StructuredRequest<T>, signal?: AbortSignal): Promise<StructuredResult<T>> {
    let retries = 0;
    let lastError: unknown = null;
    let maxTokens = request.maxOutputTokens;
    const started = Date.now();
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      if (signal?.aborted) throw new DocKunError('cancelled', 'Provider request cancelled');
      try {
        // Streaming keeps long reasoning requests alive through network idle limits. Verified live
        // (2026-12-13): SubQ streams json_schema output with `delta.reasoning` before `delta.content`
        // and a final usage chunk when include_usage is set. A stream ending without a finish
        // reason is a failure (docs: "Treat a stream that ends before data: [DONE] as failed").
        const stream = await this.client.chat.completions.create(
          {
            model: this.model,
            messages: [
              { role: 'system', content: request.system },
              { role: 'user', content: request.user },
            ],
            stream: true,
            stream_options: { include_usage: true },
            max_tokens: maxTokens,
            ...(request.reasoningEffort ? { reasoning_effort: request.reasoningEffort } : {}),
            response_format: {
              type: 'json_schema',
              json_schema: { name: request.schemaName, strict: true, schema: request.jsonSchema },
            },
          },
          signal ? { signal } : undefined,
        );
        let content = '';
        let refusal = '';
        let finishReason: string | null = null;
        let responseModel: string | null = null;
        let rawUsage: OpenAI.CompletionUsage | null = null;
        for await (const chunk of stream) {
          responseModel ??= chunk.model ?? null;
          if (chunk.usage) rawUsage = chunk.usage;
          const c = chunk.choices[0];
          if (!c) continue;
          if (c.delta.content) content += c.delta.content;
          if (c.delta.refusal) refusal += c.delta.refusal;
          if (c.finish_reason) finishReason = c.finish_reason;
        }
        if (finishReason === null) throw new DocKunError('provider_failure', 'SubQ stream ended without a finish reason (incomplete response)');
        const usage = rawUsage
          ? { inputTokens: rawUsage.prompt_tokens ?? null, outputTokens: rawUsage.completion_tokens ?? null, totalTokens: rawUsage.total_tokens ?? null }
          : null;
        if (refusal) throw new DocKunError('provider_failure', `Model refused: ${refusal.slice(0, 300)}`);
        if (finishReason === 'length') {
          // Truncated: retry once with a larger allowance (reasoning shares the output budget).
          lastError = new DocKunError('provider_failure', 'Structured output truncated (finish_reason=length)');
          maxTokens = Math.min(maxTokens * 2, 128_000);
          retries++;
          continue;
        }
        let json: unknown;
        try {
          json = JSON.parse(content);
        } catch {
          lastError = new DocKunError('provider_failure', 'Model returned non-JSON content');
          retries++;
          continue;
        }
        const parsed = request.validator.safeParse(json);
        if (!parsed.success) {
          lastError = new DocKunError('provider_failure', `Structured output failed validation: ${parsed.error.message.slice(0, 300)}`);
          retries++;
          continue;
        }
        return { data: parsed.data, usage, finishReason, durationMs: Date.now() - started, retries, endpoint: this.endpoint, model: responseModel ?? this.model };
      } catch (error) {
        if (error instanceof DocKunError && error.code !== 'provider_failure') throw error;
        const mapped = mapError(error);
        lastError = mapped;
        const status = statusOf(error);
        const retryable = status === 429 || (status !== null && status >= 500) || status === null;
        if (!retryable || attempt === this.maxRetries || signal?.aborted) throw mapped;
        // Only retry when the request certainly did not complete server-side (HTTP error received).
        if (status === null) throw mapped;
        retries++;
        const retryAfter = retryAfterMs(error);
        await this.sleep(retryAfter ?? Math.min(30_000, 1000 * 2 ** attempt + Math.floor(Math.random() * 250)));
      }
    }
    throw lastError instanceof DocKunError ? lastError : new DocKunError('provider_failure', 'Provider request failed');
  }
}

function statusOf(error: unknown): number | null {
  if (error instanceof OpenAI.APIError && typeof error.status === 'number') return error.status;
  return null;
}

function retryAfterMs(error: unknown): number | null {
  if (!(error instanceof OpenAI.APIError)) return null;
  const header = error.headers?.get?.('retry-after');
  if (!header) return null;
  const seconds = Number(header);
  return Number.isFinite(seconds) ? Math.min(seconds * 1000, 120_000) : null;
}

function mapError(error: unknown): DocKunError {
  if (error instanceof DocKunError) return error;
  if (error instanceof OpenAI.APIUserAbortError) return new DocKunError('cancelled', 'Provider request cancelled');
  if (error instanceof OpenAI.APIConnectionTimeoutError) {
    return new DocKunError('provider_failure', 'SubQ request timed out on the client', { hint: 'Retry with a lower reasoning effort or a smaller scope.' });
  }
  if (error instanceof OpenAI.APIConnectionError) {
    const cause = error.cause instanceof Error ? `: ${error.cause.message.slice(0, 200)}` : '';
    return new DocKunError('provider_failure', `SubQ connection failed before a response was received${cause}`, {
      hint: 'The connection was closed without an HTTP status (network or gateway). Retry with streaming or a lower reasoning effort.',
    });
  }
  if (error instanceof OpenAI.APIError) {
    const status = error.status;
    if (status === 401 || status === 403) {
      return new DocKunError('provider_unavailable', `SubQ rejected the credentials (HTTP ${status})`, { hint: 'Check the key with `doc-kun auth status`, run `doc-kun auth login` again, and check account access.' });
    }
    if (status === 404) return new DocKunError('provider_unavailable', 'SubQ model or endpoint not found (HTTP 404)', { hint: 'Verify the model ID with `doc-kun provider check`.' });
    if (status === 429) return new DocKunError('provider_failure', 'SubQ rate limit reached (HTTP 429)', { hint: 'Wait and retry, or lower request concurrency.' });
    return new DocKunError('provider_failure', `SubQ request failed (HTTP ${status ?? 'unknown'})`);
  }
  const message = error instanceof Error ? error.message : String(error);
  return new DocKunError('provider_failure', `SubQ request failed: ${message.replace(/sk-[A-Za-z0-9_-]+/g, '[REDACTED]').slice(0, 300)}`);
}
