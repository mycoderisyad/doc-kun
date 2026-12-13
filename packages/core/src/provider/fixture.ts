import { DocKunError } from '@doc-kun/contracts';
import type { Provider, StructuredRequest, StructuredResult } from './provider.js';

/**
 * LABELED FIXTURE PROVIDER — for tests and offline demos only.
 * It returns responses produced by an injected function; it never calls a network API.
 * Runs using it are recorded with `fixture: true` and outputs are labeled as fixture results.
 * It can only be constructed with an explicit acknowledgement flag.
 */
export class FixtureProvider implements Provider {
  readonly id = 'fixture';
  readonly fixture = true;
  readonly model = 'fixture-provider';
  readonly endpoint = 'fixture://local';
  calls = 0;

  constructor(
    private readonly respond: (request: StructuredRequest<unknown>) => unknown,
    acknowledgement: 'I_UNDERSTAND_THIS_IS_A_FIXTURE',
  ) {
    if (acknowledgement !== 'I_UNDERSTAND_THIS_IS_A_FIXTURE') throw new DocKunError('invalid_input', 'Fixture provider requires explicit acknowledgement');
  }

  checkAvailability(): Promise<{ available: boolean; models: string[]; detail: string }> {
    return Promise.resolve({ available: true, models: [this.model], detail: 'fixture provider (no network)' });
  }

  generateStructured<T>(request: StructuredRequest<T>): Promise<StructuredResult<T>> {
    this.calls++;
    const raw = this.respond(request as StructuredRequest<unknown>);
    const parsed = request.validator.safeParse(raw);
    if (!parsed.success) return Promise.reject(new DocKunError('provider_failure', `Fixture response invalid: ${parsed.error.message.slice(0, 200)}`));
    return Promise.resolve({ data: parsed.data, usage: null, finishReason: 'stop', durationMs: 0, retries: 0, endpoint: this.endpoint, model: this.model });
  }
}
