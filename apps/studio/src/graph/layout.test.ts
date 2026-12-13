import { describe, expect, it } from 'vitest';
import { positions } from './layout';

describe('constellation', () => {
  it('places the chosen center first, separates even disconnected nodes and handles cycles', () => {
    const ids = Array.from({ length: 120 }, (_, i) => String(i));
    const edges = [
      { from: '1', to: '2' },
      { from: '2', to: '3' },
      { from: '3', to: '1' },
    ];
    const points = positions(ids, edges, '2');
    expect(points.get('2')).toEqual({ x: 0, y: 0 });
    expect(points).toEqual(positions(ids, edges, '2'));
    expect(points.size).toBe(120);
    for (const [id, a] of points)
      for (const [other, b] of points) {
        if (id !== other) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(45);
      }
    expect(positions([], [], null).size).toBe(0);
  });
});
