import { describe, expect, it } from 'vitest';
import { proseHtml, proseMarkdown } from './prose.js';

describe('proseHtml', () => {
  it('links https only, escapes text, and boxes an introduced command', () => {
    const html = proseHtml('Open [docs](https://example.com/a?b=1&c=2) <b>now</b>: `pnpm dev`', { lead: '<strong>Inferred</strong> · ', codeClass: 'cmd' });
    expect(html).toBe(
      '<p><strong>Inferred</strong> · Open <a href="https://example.com/a?b=1&amp;c=2" rel="noopener noreferrer">docs</a> &lt;b&gt;now&lt;/b&gt;:</p>' +
        '<pre class="cmd"><code>pnpm dev</code></pre>',
    );
    expect(proseHtml('[file](src/a.ts) and [x](javascript:alert)')).toBe('<p>file and x</p>');
  });

  it('renders lists and tables, with the footnote mark after the last text', () => {
    expect(proseHtml('- a\n- `b`', { tail: '<sup>1</sup>' })).toBe('<ul><li>a</li><li><code>b</code><sup>1</sup></li></ul>');
    expect(proseHtml('| A | B |\n|---|---|\n| 1 | [x](https://e.x) |')).toBe(
      '<div class="table"><table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td><a href="https://e.x/" rel="noopener noreferrer">x</a></td></tr></tbody></table></div>',
    );
  });
});

describe('proseMarkdown', () => {
  it('keeps links clickable and escapes other markup', () => {
    expect(proseMarkdown('See [docs](https://example.com) *not bold* <tag>')).toBe(
      'See [docs](<https://example.com/>) \\*not bold\\* &lt;tag&gt;',
    );
  });

  it('writes a fenced command, a list and a table with escaped pipes in code', () => {
    expect(proseMarkdown('Run the checks: `pnpm test`')).toBe('Run the checks:\n\n```shell\npnpm test\n```');
    expect(proseMarkdown('1. one\n2. two')).toBe('1. one\n2. two');
    expect(proseMarkdown('| Flag | Use |\n|---|---|\n| `a\\|b` | c |')).toBe('| Flag | Use |\n| --- | --- |\n| `a\\|b` | c |');
  });
});
