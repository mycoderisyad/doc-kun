import { describe, expect, it } from 'vitest';
import { parseReadme } from './readme-guide.js';

const README = [
  '# tool', //                                   1
  '', //                                         2
  '[![CI](https://img.shields.io/x.svg)](ci)', // 3
  '', //                                         4
  'Intro paragraph.', //                         5
  '', //                                         6
  '## Contents', //                              7
  '- [Install](#install)', //                    8
  '', //                                         9
  '## Getting started', //                       10
  '', //                                         11
  '### Install', //                              12
  '', //                                         13
  '```sh', //                                    14
  'pnpm install', //                             15
  'pnpm build', //                               16
  '```', //                                      17
  '', //                                         18
  'Then open [Studio](https://example.com).', // 19
  '', //                                         20
  '![screenshot](docs/s.png)', //                21
  '', //                                         22
  '## MCP server', //                            23
  '', //                                         24
  '| Tool | Purpose |', //                        25
  '|---|---|', //                                26
  '| `a` | b |', //                              27
].join('\r\n');

describe('parseReadme', () => {
  it('splits chapters by second-level heading, skips contents, badges and images, keeps line ranges', () => {
    expect(parseReadme(README)).toEqual([
      {
        title: 'Getting started',
        slug: 'getting-started',
        lineStart: 10,
        blocks: [
          { kind: 'code', lineStart: 15, lineEnd: 16, heading: 'Install', language: 'bash' },
          { kind: 'prose', lineStart: 19, lineEnd: 19, chunks: ['Then open [Studio](https://example.com).'] },
        ],
      },
      {
        title: 'MCP server',
        slug: 'mcp-server',
        lineStart: 23,
        blocks: [{ kind: 'prose', lineStart: 25, lineEnd: 27, chunks: ['| Tool | Purpose |\n|---|---|\n| `a` | b |'] }],
      },
    ]);
  });

  it('splits a long table into claim-sized statements that each repeat the header', () => {
    const rows = Array.from({ length: 60 }, (_, i) => `| \`row-${i}\` | ${'x'.repeat(40)} |`);
    const [chapter] = parseReadme(['## Reference', '', '| Name | Value |', '|---|---|', ...rows].join('\n'));
    const block = chapter!.blocks[0]!;
    expect(block).toMatchObject({ kind: 'prose', lineStart: 3, lineEnd: 64 });
    const chunks = block.kind === 'prose' ? block.chunks : [];
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      expect(c.length).toBeLessThan(2000);
      expect(c.startsWith('| Name | Value |\n|---|---|\n')).toBe(true);
    }
    expect(chunks.join('\n').match(/row-\d+/g)).toHaveLength(60);
  });
});
