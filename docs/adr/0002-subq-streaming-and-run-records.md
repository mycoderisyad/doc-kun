# ADR 0002 — SubQ adapter streams responses; incomplete streams fail

Status: accepted (M2), 2026-12-13

## Context

Spec 05 describes a non-streaming structured call. The first live fixture analysis
(`benchmarks/results/live-analysis-fixture-2026-12-12T17-52-03-058Z.json` was the retry) failed
after ~311 s with a connection closed by the network while the model was still reasoning
(`reasoning_effort: high`, reasoning shares `max_tokens`). Long non-streamed requests keep a
silent socket open for minutes, so intermediaries can drop them.

Verified facts (docs.subq.ai and a live probe on 2026-12-13): Chat Completions is
OpenAI-compatible; `stream: true` emits SSE chunks with `delta.reasoning` before `delta.content`;
`stream_options.include_usage` adds a final usage chunk with
`completion_tokens_details.reasoning_tokens`; the docs say a stream that ends before
`data: [DONE]` must be treated as failed. Streaming together with
`response_format: json_schema` (strict) is not documented but worked live (probe returned a
schema-valid object, `finish_reason: stop`).

## Decision

- `packages/core/src/provider/subq.ts` always streams with `stream_options.include_usage`,
  accumulates content/refusal/finish reason/usage/model, then validates the assembled JSON with
  the same Zod schema as before.
- A stream with no finish reason is a `provider_failure` and is **not retried** (the provider may
  already have done expensive work; the job surfaces the failure instead of silently repeating).
- `finish_reason: length` retries once with a doubled `max_tokens`; schema-invalid output retries
  up to 3 attempts; 401 is never retried and never echoes the key; 429/5xx retry with backoff.
- Connection errors map to `provider_failure` with the underlying cause and a hint, never
  "HTTP unknown".

## Consequences

- Live runs complete under long reasoning; offline tests (`subq.test.ts`) cover SSE parsing,
  usage capture, incomplete streams, length retry, schema retries, 401 and 429 with an injected
  fetch.
- If SubQ documents a non-streaming keep-alive or changes streaming + json_schema behaviour,
  revisit and re-run `pnpm smoke:subq`.
