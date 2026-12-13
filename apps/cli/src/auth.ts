import { DocKunError } from '@doc-kun/contracts';
import { ApiKey, SubqProvider, credentialsPath, maskKey, removeApiKey, resolveApiKey, saveApiKey, SUBQ_DEFAULT_MODEL } from '@doc-kun/core';

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  return Buffer.concat(chunks).toString('utf8').trim();
}

/** Reads one line from the terminal without echoing it. */
function hiddenPrompt(question: string): Promise<string> {
  const input = process.stdin;
  return new Promise((resolve, reject) => {
    let value = '';
    process.stderr.write(question);
    input.setRawMode(true);
    input.resume();
    input.setEncoding('utf8');
    const done = (error?: Error) => {
      input.setRawMode(false);
      input.pause();
      input.off('data', onData);
      process.stderr.write('\n');
      if (error) reject(error);
      else resolve(value.trim());
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') return done();
        if (ch === '\u0003') return done(new DocKunError('cancelled', 'Login cancelled'));
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
        else if (ch >= ' ') value += ch;
      }
    };
    input.on('data', onData);
  });
}

export interface AuthOptions {
  keyStdin?: boolean | undefined;
  skipCheck?: boolean | undefined;
}

/**
 * `doc-kun auth login|status|logout`. The key is typed by the person at a hidden prompt (or piped
 * on stdin), confirmed with a one-token SubQ request, then saved in the user profile. Output only ever
 * shows the last four characters.
 */
export async function auth(action: string, o: AuthOptions) {
  switch (action) {
    case 'login': {
      const raw = o.keyStdin || !process.stdin.isTTY ? await readStdin() : await hiddenPrompt('SubQ API key: ');
      const parsed = ApiKey.safeParse(raw);
      if (!parsed.success) throw new DocKunError('invalid_input', parsed.error.issues[0]?.message ?? 'Invalid API key');
      let check = 'skipped';
      if (!o.skipCheck) {
        try {
          check = (await new SubqProvider({ apiKey: parsed.data, maxRetries: 0 }).verifyKey()).detail;
        } catch (error) {
          const reason = error instanceof DocKunError ? error.message : 'request failed';
          throw new DocKunError('provider_unavailable', 'SubQ did not accept this key: ' + reason, {
            hint: 'Check the key and your account, then run `doc-kun auth login` again. Nothing was saved.',
          });
        }
      }
      const file = saveApiKey(parsed.data);
      return { saved: true, file, key: maskKey(parsed.data), check, model: SUBQ_DEFAULT_MODEL };
    }
    case 'status': {
      const { key, source } = resolveApiKey();
      return {
        configured: !!key,
        source,
        key: key ? maskKey(key) : null,
        file: credentialsPath(),
        ...(source === 'environment' ? { note: 'SUBQ_API_KEY in the environment overrides the stored key.' } : {}),
        ...(!key ? { hint: 'Run `doc-kun auth login` to store a key for this user.' } : {}),
      };
    }
    case 'logout':
      return { removed: removeApiKey(), file: credentialsPath() };
    default:
      throw new DocKunError('invalid_input', 'Use `doc-kun auth login`, `doc-kun auth status` or `doc-kun auth logout`.');
  }
}
