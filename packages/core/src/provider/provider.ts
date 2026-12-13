import type { z } from 'zod';

export interface StructuredRequest<T> {
  task: string;
  system: string;
  user: string;
  schemaName: string;
  /** JSON Schema sent to the API (all properties required, additionalProperties:false). */
  jsonSchema: Record<string, unknown>;
  /** Runtime validator for the parsed response. */
  validator: z.ZodType<T>;
  maxOutputTokens: number;
  reasoningEffort?: 'low' | 'high' | 'max';
}

export interface ProviderUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
}

export interface StructuredResult<T> {
  data: T;
  usage: ProviderUsage | null;
  finishReason: string | null;
  durationMs: number;
  retries: number;
  endpoint: string;
  model: string;
}

/** Provider adapter. Returns parsed candidates + usage, never published facts. */
export interface Provider {
  readonly id: string;
  readonly model: string;
  /** True for the labeled, injectable test provider. Never true in real mode. */
  readonly fixture: boolean;
  readonly endpoint: string;
  checkAvailability(signal?: AbortSignal): Promise<{ available: boolean; models: string[]; detail: string }>;
  generateStructured<T>(request: StructuredRequest<T>, signal?: AbortSignal): Promise<StructuredResult<T>>;
}
