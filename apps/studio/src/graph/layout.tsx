import { MarkerType, Position, type Edge, type Node } from '@xyflow/react';
import type { GraphResponse } from '../api';

type Point = { x: number; y: number };

// Breadth-first columns keep related nodes together and leave room for labels.
export function positions(ids: string[], edges: { from: string; to: string }[], center: string | null) {
  const points = new Map<string, Point>();
  const root = center && ids.includes(center) ? center : ids[0];
  if (!root) return points;
  const neighbors = new Map(ids.map((id) => [id, new Set<string>()]));
  for (const { from, to } of edges) {
    neighbors.get(from)?.add(to);
    neighbors.get(to)?.add(from);
  }
  const seen = new Set([root]);
  let level = [root],
    column = 0;
  const capacity = Math.max(5, Math.ceil(Math.sqrt(ids.length * 2)));
  while (level.length) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += capacity) {
      const group = level.slice(i, i + capacity);
      group.forEach((id, j) => {
        points.set(id, { x: column * 256, y: (j - (group.length - 1) / 2) * 92 });
        for (const neighbor of neighbors.get(id) ?? []) {
          if (!neighbors.has(neighbor) || seen.has(neighbor)) continue;
          seen.add(neighbor);
          next.push(neighbor);
        }
      });
      column++;
    }
    if (!next.length && seen.size < ids.length) {
      for (const id of ids)
        if (!seen.has(id)) {
          seen.add(id);
          next.push(id);
        }
    }
    level = next;
  }
  return points;
}

export function layoutNodes(graph: GraphResponse, selected: string | null): Node[] {
  const coords = positions(
    graph.nodes.map((n) => n.id),
    graph.edges,
    graph.centerNodeId,
  );
  return graph.nodes.map((n) => {
    const p = coords.get(n.id)!;
    const active = n.id === selected;
    const name =
      n.kind === 'asset'
        ? n.label.split(' — ').at(-1)
        : n.kind === 'module'
          ? n.label.split('/').at(-1)
          : n.kind === 'symbol'
            ? n.label.split(' (')[0]
            : n.label;
    return {
      id: n.id,
      position: { x: p.x - 102, y: p.y - 31 },
      sourcePosition: Position.Right,
      targetPosition: Position.Left,
      ariaLabel: n.kind + ' ' + n.label,
      zIndex: active ? 10 : 1,
      className: ['kind-' + n.kind, active && 'is-picked', n.id === graph.centerNodeId && 'is-root']
        .filter(Boolean)
        .join(' '),
      data: {
        label: (
          <span className="star" title={n.label}>
            <small>{n.kind.replaceAll('_', ' ')}</small>
            <span>{name?.replaceAll('&amp;', '&')}</span>
          </span>
        ),
      },
    };
  });
}

export function layoutEdges(graph: GraphResponse, selected: string | null): Edge[] {
  return graph.edges.map((e) => {
    const active = e.from === selected || e.to === selected;
    return {
      id: e.id,
      type: 'smoothstep',
      // Stroke and arrowhead colours come from the theme in pages.css.
      markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
      source: e.from,
      target: e.to,
      selectable: false,
      focusable: false,
      ariaLabel: e.relation + ' (' + e.status + ')',
      className: [e.status === 'observed' ? 'is-observed' : 'is-inferred', active && 'is-active']
        .filter(Boolean)
        .join(' '),
    };
  });
}
