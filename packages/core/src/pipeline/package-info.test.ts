import { describe, expect, it } from 'vitest';
import { packageStatements, readmeIntro } from './package-info.js';

it('reports declared metadata only and never copies script bodies or invalid fields', () => {
  const data = JSON.stringify({
    name: 'demo',
    description: 'A stock app',
    scripts: { dev: 'private command', build: 3 },
    engines: { node: '>=24' },
    packageManager: 'pnpm@12.0.0',
  });
  const text = packageStatements(data).join(' ');
  expect(text).toContain('A stock app');
  expect(text).toContain('pnpm@12.0.0');
  expect(text).toContain('>=24');
  expect(text).toContain('`dev`');
  expect(text).not.toMatch(/private command|build/);
  expect(packageStatements('{')).toEqual([]);
  expect(packageStatements('{"description":"FAKE-FIXTURE-SECRET"}')).toEqual([]);
});

it('explains the first run and checks without guessing a package manager', () => {
  const scripts = { dev: 'private', test: 'private' };
  const guide = packageStatements(JSON.stringify({ scripts, packageManager: 'pnpm@10.0.0' })).join(' ');
  expect(guide).toContain('pnpm run dev');
  expect(guide).toContain('pnpm run test');
  expect(guide).not.toContain('private');
  expect(packageStatements(JSON.stringify({scripts})).join(' ')).not.toMatch(/npm run/);
});

describe('readmeIntro', () => {
  it('reads the first prose paragraph after badges, without emphasis or link markup', () => {
    const readme = [
      '# tool',
      '',
      '[![License](https://img.shields.io/badge/x.svg)](LICENSE)',
      '![Node](https://img.shields.io/badge/y.svg)',
      '',
      '**Fast reports for your [team](https://example.com).** It reads logs and writes a summary.',
      '',
      '## Install',
    ].join('\n');
    expect(readmeIntro(readme)).toBe('Fast reports for your team. It reads logs and writes a summary.');
  });

  it('keeps whole sentences within 360 characters and rejects quotes or a missing title', () => {
    const long = '# t\n\nFirst sentence is here. ' + 'Word '.repeat(80) + 'end.\n';
    expect(readmeIntro(long)).toBe('First sentence is here.');
    expect(readmeIntro('# t\n\nIt says "hi" to you.\n')).toBeUndefined();
    expect(readmeIntro('No title here. Just text.\n')).toBeUndefined();
  });
});
