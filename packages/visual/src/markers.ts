import type { BoxGeometry } from '@doc-kun/contracts';

export interface MarkerCanvas {
  width: number;
  height: number;
  markerRadius?: number;
  padding?: number;
  gap?: number;
}

export interface PaddedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PlacedMarker {
  elementId: string;
  number: number;
  cx: number;
  cy: number;
  radius: number;
  targetX: number;
  targetY: number;
  arrowStartX: number;
  arrowStartY: number;
  candidateIndex: number;
  score: number;
  fallbackClamped: boolean;
  overlapFallback: boolean;
  paddedBox: PaddedRect;
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
}

function rectOverlapArea(
  ax: number,
  ay: number,
  aw: number,
  ah: number,
  bx: number,
  by: number,
  bw: number,
  bh: number,
): number {
  const ox = Math.max(0, Math.min(ax + aw, bx + bw) - Math.max(ax, bx));
  const oy = Math.max(0, Math.min(ay + ah, by + bh) - Math.max(ay, by));
  return ox * oy;
}

function computePaddedBox(box: BoxGeometry, pad: number, canvasWidth: number, canvasHeight: number): PaddedRect {
  const margin = 2;
  const x1 = clamp(box.x - pad, margin, Math.max(margin, canvasWidth - margin));
  const y1 = clamp(box.y - pad, margin, Math.max(margin, canvasHeight - margin));
  const x2 = clamp(box.x + box.width + pad, x1 + 1, Math.max(x1 + 1, canvasWidth - margin));
  const y2 = clamp(box.y + box.height + pad, y1 + 1, Math.max(y1 + 1, canvasHeight - margin));
  return {
    x: x1,
    y: y1,
    width: x2 - x1,
    height: y2 - y1,
  };
}

function candidatePositions(rect: PaddedRect, r: number, gap: number): Array<{ x: number; y: number }> {
  const offset = gap + r;
  const left = rect.x;
  const right = rect.x + rect.width;
  const top = rect.y;
  const bottom = rect.y + rect.height;
  const midX = rect.x + rect.width / 2;
  const midY = rect.y + rect.height / 2;

  return [
    { x: right + offset, y: top - offset },       // 0: top-right
    { x: midX, y: top - offset },                 // 1: top-center
    { x: right + offset, y: midY },               // 2: right-center
    { x: left - offset, y: midY },                // 3: left-center
    { x: midX, y: bottom + offset },              // 4: bottom-center
    { x: right + offset, y: bottom + offset },    // 5: bottom-right
    { x: left - offset, y: top - offset },        // 6: top-left
    { x: left - offset, y: bottom + offset },     // 7: bottom-left
    { x: left + r, y: top - offset },             // 8: top-left-aligned
    { x: right - r, y: top - offset },            // 9: top-right-aligned
    { x: left + r, y: bottom + offset },          // 10: bottom-left-aligned
    { x: right - r, y: bottom + offset },         // 11: bottom-right-aligned
  ];
}

/**
 * Deterministically places numbered circular markers around padded target boxes by
 * scoring candidate positions against canvas bounds, all boxes, and prior markers.
 */
export function placeMarkers(
  boxes: ReadonlyArray<BoxGeometry>,
  canvas: MarkerCanvas,
): PlacedMarker[] {
  const r = canvas.markerRadius ?? 14;
  const pad = canvas.padding ?? 6;
  const gap = canvas.gap ?? 12;

  const sorted = [...boxes].sort((a, b) =>
    a.number !== b.number ? a.number - b.number : a.elementId.localeCompare(b.elementId),
  );

  const paddedBoxes = sorted.map((b) => computePaddedBox(b, pad, canvas.width, canvas.height));
  const placed: PlacedMarker[] = [];

  for (let idx = 0; idx < sorted.length; idx++) {
    const box = sorted[idx]!;
    const rect = paddedBoxes[idx]!;
    const candidates = candidatePositions(rect, r, gap);

    let bestIdx = 0;
    let bestScore = Number.POSITIVE_INFINITY;
    let bestCandidate = candidates[0]!;

    for (let cIdx = 0; cIdx < candidates.length; cIdx++) {
      const cand = candidates[cIdx]!;
      let score = 0;

      // 1. Out-of-bounds penalty
      const minX = r + 2;
      const maxX = canvas.width - r - 2;
      const minY = r + 2;
      const maxY = canvas.height - r - 2;
      const oobX = Math.max(0, minX - cand.x) + Math.max(0, cand.x - maxX);
      const oobY = Math.max(0, minY - cand.y) + Math.max(0, cand.y - maxY);
      if (oobX > 0 || oobY > 0) {
        score += 100_000 + (oobX + oobY) * 100;
      }

      // 2. Overlap with any padded box
      const mx = cand.x - r;
      const my = cand.y - r;
      const md = r * 2;
      for (const otherRect of paddedBoxes) {
        const area = rectOverlapArea(mx, my, md, md, otherRect.x, otherRect.y, otherRect.width, otherRect.height);
        if (area > 0) {
          score += 10_000 + area;
        }
      }

      // 3. Overlap with already-placed markers
      for (const prev of placed) {
        const dist = Math.hypot(cand.x - prev.cx, cand.y - prev.cy);
        const minDist = r + prev.radius + 4;
        if (dist < minDist) {
          score += 5_000 + (minDist - dist) * 100;
        }
      }

      // 4. Tie-breaker: closer to padded box edge
      const nearestX = clamp(cand.x, rect.x, rect.x + rect.width);
      const nearestY = clamp(cand.y, rect.y, rect.y + rect.height);
      const distToBox = Math.hypot(cand.x - nearestX, cand.y - nearestY);
      score += distToBox * 0.01;

      if (score < bestScore - 1e-9) {
        bestScore = score;
        bestIdx = cIdx;
        bestCandidate = cand;
      }
    }

    const minCx = r + 2;
    const maxCx = Math.max(minCx, canvas.width - r - 2);
    const minCy = r + 2;
    const maxCy = Math.max(minCy, canvas.height - r - 2);
    const cx = clamp(bestCandidate.x, minCx, maxCx);
    const cy = clamp(bestCandidate.y, minCy, maxCy);
    const fallbackClamped = Math.abs(cx - bestCandidate.x) > 1e-6 || Math.abs(cy - bestCandidate.y) > 1e-6;
    const overlapFallback = bestScore >= 5_000;

    const targetX = clamp(cx, rect.x, rect.x + rect.width);
    const targetY = clamp(cy, rect.y, rect.y + rect.height);
    const dx = targetX - cx;
    const dy = targetY - cy;
    const len = Math.hypot(dx, dy);
    const arrowStartX = len > r ? cx + (dx / len) * r : cx;
    const arrowStartY = len > r ? cy + (dy / len) * r : cy;

    placed.push({
      elementId: box.elementId,
      number: box.number,
      cx,
      cy,
      radius: r,
      targetX,
      targetY,
      arrowStartX,
      arrowStartY,
      candidateIndex: bestIdx,
      score: bestScore,
      fallbackClamped,
      overlapFallback,
      paddedBox: rect,
    });
  }

  return placed;
}
