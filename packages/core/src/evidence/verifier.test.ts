import { describe, expect, it } from 'vitest';
import { containsToken, normalizeForMatch } from './verifier.js';

describe('normalizeForMatch', () => {
  it('joins member access chains split across lines', () => {
    const source = 'api\n      .fetchOverview()\n      ?.then(render)';
    expect(normalizeForMatch(source)).toContain('api.fetchOverview()?.then(render)');
  });

  it('keeps sentence boundaries and spaced operators intact', () => {
    expect(normalizeForMatch('Saved. Then reload')).toBe('Saved. Then reload');
    expect(normalizeForMatch('a ? b : c')).toBe('a ? b : c');
    expect(normalizeForMatch('x .5')).toBe('x .5');
  });

  it('strips doc comment markers and collapses whitespace', () => {
    expect(normalizeForMatch('/**\n * Adds   stock.\n */')).toBe('Adds stock.');
  });
});

describe('containsToken', () => {
  it('matches whole tokens only', () => {
    expect(containsToken('validateQuantity(x)', 'valid')).toBe(false);
    expect(containsToken('if (valid) return', 'valid')).toBe(true);
    expect(containsToken('glob: `*` (no slash)', '*')).toBe(true);
    expect(containsToken('x', '')).toBe(false);
  });
});
