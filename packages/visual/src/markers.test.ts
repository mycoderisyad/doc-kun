import { describe, expect, it } from 'vitest';
import type { BoxGeometry } from '@doc-kun/contracts';
import { placeMarkers } from './index.js';

describe('placeMarkers', () => {
  it('places markers inside the canvas without overlapping the target box', () => {
    const boxes: BoxGeometry[] = [
      { elementId: 'btn-save', x: 200, y: 300, width: 120, height: 40, number: 1 },
    ];
    const placed = placeMarkers(boxes, { width: 1440, height: 900 });
    expect(placed).toHaveLength(1);
    const m = placed[0]!;
    expect(m.cx - m.radius).toBeGreaterThanOrEqual(0);
    expect(m.cx + m.radius).toBeLessThanOrEqual(1440);
    expect(m.cy - m.radius).toBeGreaterThanOrEqual(0);
    expect(m.cy + m.radius).toBeLessThanOrEqual(900);
    expect(m.fallbackClamped).toBe(false);
    expect(m.overlapFallback).toBe(false);

    // Marker bounding square must not overlap padded box
    const r = m.paddedBox;
    const overlapX = Math.max(0, Math.min(m.cx + m.radius, r.x + r.width) - Math.max(m.cx - m.radius, r.x));
    const overlapY = Math.max(0, Math.min(m.cy + m.radius, r.y + r.height) - Math.max(m.cy - m.radius, r.y));
    expect(overlapX * overlapY).toBe(0);
  });

  it('avoids overlapping markers for adjacent boxes and is deterministic', () => {
    const boxes: BoxGeometry[] = [
      { elementId: 'field-a', x: 300, y: 200, width: 200, height: 36, number: 1 },
      { elementId: 'field-b', x: 300, y: 250, width: 200, height: 36, number: 2 },
      { elementId: 'btn-c', x: 300, y: 300, width: 100, height: 36, number: 3 },
    ];

    const p1 = placeMarkers(boxes, { width: 1440, height: 900 });
    const p2 = placeMarkers([...boxes].reverse(), { width: 1440, height: 900 });
    expect(p2).toEqual(p1);

    for (let i = 0; i < p1.length; i++) {
      for (let j = i + 1; j < p1.length; j++) {
        const a = p1[i]!;
        const b = p1[j]!;
        expect(Math.hypot(a.cx - b.cx, a.cy - b.cy)).toBeGreaterThanOrEqual(a.radius + b.radius);
      }
    }
  });

  it('clamps marker inside canvas and records fallback when box fills the canvas', () => {
    const boxes: BoxGeometry[] = [
      { elementId: 'huge', x: 2, y: 2, width: 96, height: 96, number: 1 },
    ];
    const placed = placeMarkers(boxes, { width: 100, height: 100 });
    const m = placed[0]!;
    expect(m.cx - m.radius).toBeGreaterThanOrEqual(0);
    expect(m.cx + m.radius).toBeLessThanOrEqual(100);
    expect(m.cy - m.radius).toBeGreaterThanOrEqual(0);
    expect(m.cy + m.radius).toBeLessThanOrEqual(100);
    expect(m.overlapFallback).toBe(true);
  });
});
