import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { Pager } from './Pager';

function render(page: number, total: number) {
  return renderToStaticMarkup(createElement(Pager, {
    page, total, size: 8, label: 'Node pages', onChange: () => undefined,
  }));
}

it('omits navigation for empty and single-page results', () => {
  expect(render(0, 0)).toBe('');
  expect(render(0, 8)).toBe('');
});

it('reports the visible range and stops at both ends', () => {
  expect(render(0, 17)).toContain('1–8 of 17');
  expect(render(0, 17)).toMatch(/disabled="">Previous/);
  expect(render(1, 17)).not.toContain('disabled');
  expect(render(2, 17)).toContain('17–17 of 17');
  expect(render(2, 17)).toMatch(/disabled="">Next/);
});
