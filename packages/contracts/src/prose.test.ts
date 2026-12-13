import { describe, expect, it } from 'vitest';
import { parseInline, parseProse, proseText } from './prose.js';

describe('parseInline', () => {
  it('makes https links and bare https URLs clickable, keeps other links as text', () => {
    expect(parseInline('See [the docs](https://example.com/docs) or https://example.com/a.')).toEqual([
      { kind: 'text', text: 'See ' },
      { kind: 'link', text: 'the docs', href: 'https://example.com/docs' },
      { kind: 'text', text: ' or ' },
      { kind: 'link', text: 'https://example.com/a', href: 'https://example.com/a' },
      { kind: 'text', text: '.' },
    ]);
    expect(parseInline('[ADR](docs/adr) and [x](javascript:alert(1)) and [y](http://plain.example)')).toEqual([
      { kind: 'text', text: 'ADR' },
      { kind: 'text', text: ' and ' },
      { kind: 'text', text: 'x' },
      { kind: 'text', text: ') and ' },
      { kind: 'text', text: 'y' },
    ]);
    expect(parseInline('[a](https://user:pw@example.com)')).toEqual([{ kind: 'text', text: 'a' }]);
  });

  it('reads code and bold, and a link label never keeps backticks', () => {
    expect(parseInline('**Scan.** Run `pnpm build` and [`buildCorpus`](https://e.x/c).')).toEqual([
      { kind: 'strong', text: 'Scan.' },
      { kind: 'text', text: ' Run ' },
      { kind: 'code', text: 'pnpm build' },
      { kind: 'text', text: ' and ' },
      { kind: 'link', text: 'buildCorpus', href: 'https://e.x/c' },
      { kind: 'text', text: '.' },
    ]);
  });
});

describe('parseProse', () => {
  it('puts the command a sentence introduces into its own block', () => {
    expect(parseProse('Install the dependencies from the repository root: `pnpm install`')).toEqual([
      { kind: 'command', lead: [{ kind: 'text', text: 'Install the dependencies from the repository root:' }], command: 'pnpm install' },
    ]);
    // Not a command: stays inline.
    expect(parseProse('The setting is named: `maxInputTokens`.')[0]?.kind).toBe('paragraph');
  });

  it('keeps lists and pipe tables', () => {
    const blocks = parseProse('- one `a`\n- two\n  continued\n\n| Tool | Purpose |\n|---|---|\n| `get` | Reads \\| pages |');
    expect(blocks[0]).toEqual({
      kind: 'list',
      ordered: false,
      items: [[{ kind: 'text', text: 'one ' }, { kind: 'code', text: 'a' }], [{ kind: 'text', text: 'two continued' }]],
    });
    expect(blocks[1]).toEqual({
      kind: 'table',
      head: [[{ kind: 'text', text: 'Tool' }], [{ kind: 'text', text: 'Purpose' }]],
      rows: [[[{ kind: 'code', text: 'get' }], [{ kind: 'text', text: 'Reads | pages' }]]],
    });
    expect(parseProse('1. **Scan.** reads\n2. Index')[0]).toMatchObject({ kind: 'list', ordered: true });
  });

  it('gives plain text for search', () => {
    expect(proseText('Open [Studio](https://e.x) with: `pnpm dev`')).toBe('Open Studio with: pnpm dev');
  });
});
