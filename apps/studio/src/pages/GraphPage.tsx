import { Link, useSearchParams } from 'react-router';
import { NodeDirectory } from '../components/NodeDirectory';
import { Pager, usePage } from '../components/Pager';
import { layoutEdges, layoutNodes } from '../graph/layout';
import { useEffect, useMemo, useState } from 'react';
import { Controls, ReactFlow, useReactFlow } from '@xyflow/react';
import type { Claim, ClaimStatus, GraphNode } from '@doc-kun/contracts';
import { api, ApiError, type GraphResponse } from '../api';
import { ClaimStatusBadge } from '../components/StatusBadge';

// React Flow 13 reads a numeric padding as pixels. The zoom floor keeps node labels readable
// on narrow canvases; the graph pans instead of shrinking.
const fitOptions = { padding: 32, maxZoom: 1.2, minZoom: 0.55 };

// Below this canvas width the whole graph no longer fits at a readable size.
const narrow = 560;
const narrowZoom = 0.75;

// Refit whenever the canvas itself changes size: the inspector column, the sidebar and
// the window can each resize it after the first layout. A narrow canvas starts at the
// centre node, large enough to read, and the rest is reached by panning.
function FitOnResize({ target, focus }: { target: HTMLElement | null; focus: string | null }) {
  const { fitView, getNode, setViewport } = useReactFlow();
  useEffect(() => {
    if (!target) return;
    let timer: number;
    const fit = () => {
      const flow = target.querySelector('.react-flow');
      const root = focus ? getNode(focus) : undefined;
      if (!flow || !root || flow.clientWidth >= narrow) return void fitView(fitOptions);
      void setViewport({
        x: 16 - root.position.x * narrowZoom,
        y: flow.clientHeight / 2 - (root.position.y + 31) * narrowZoom,
        zoom: narrowZoom,
      });
    };
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(fit, 120);
    });
    observer.observe(target);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [fitView, getNode, setViewport, target, focus]);
  return null;
}

const KIND_ORDER: GraphNode['kind'][] = [
  'feature',
  'route',
  'journey',
  'module',
  'ui_element',
  'symbol',
  'asset',
  'test',
  'doc_section',
  'claim',
  'commit',
  'pr',
  'issue',
];

export function GraphPage({
  snapshotId,
  onSelectClaim,
}: {
  snapshotId: string | null;
  onSelectClaim: (claimId: string) => void;
}) {
  const [params] = useSearchParams();
  const linked = !params.has('snapshot') || params.get('snapshot') === snapshotId ? params.get('node') : null;
  const [relation, setRelation] = useState('');
  const [depth, setDepth] = useState(2);
  const [limit, setLimit] = useState(8);
  const [kindFilter, setKindFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<ClaimStatus | ''>('');
  const [centerNodeId, setCenterNodeId] = useState<string | undefined>(linked ?? undefined);
  const scope = JSON.stringify([snapshotId, depth, limit, kindFilter, statusFilter, centerNodeId, relation]);
  const [cursor, setCursor] = useState({ scope, offset: 0 });
  if (cursor.scope !== scope) setCursor({ scope, offset: 0 });
  const offset = cursor.scope === scope ? cursor.offset : 0;

  const [graph, setGraph] = useState<GraphResponse | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [canvas, setCanvas] = useState<HTMLDivElement | null>(null);
  const [nodeClaims, setNodeClaims] = useState<Claim[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setCenterNodeId(linked ?? undefined);
    setSelectedNodeId(linked);
  }, [linked]);

  useEffect(() => {
    if (!snapshotId) {
      setGraph(null);
      return;
    }
    let cancelled = false;
    setGraph(null);
    setLoading(true);
    setError(null);
    api
      .fetchGraph(snapshotId, {
        focus: true,
        offset,
        relation,
        depth,
        limit: 200,
        pageSize: limit,
        ...(centerNodeId ? { centerNodeId } : {}),
        ...(kindFilter ? { kind: kindFilter } : {}),
        ...(statusFilter ? { status: statusFilter } : {}),
      })
      .then((res) => {
        if (!cancelled) {
          setGraph(res);
          setSelectedNodeId(res.centerNodeId ?? res.nodes[0]?.id ?? null);
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof ApiError ? err.structured.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [snapshotId, depth, limit, kindFilter, statusFilter, centerNodeId, relation, offset]);

  const selectedNode = useMemo(
    () => graph?.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [graph, selectedNodeId],
  );

  useEffect(() => {
    setNodeClaims([]);
    if (!snapshotId || !selectedNode) {
      return;
    }
    let cancelled = false;
    api
      .fetchClaims(snapshotId, undefined, selectedNode.stableKey)
      .then((res) => {
        if (!cancelled) {
          setNodeClaims(res.claims);
        }
      })
      .catch(() => {
        if (!cancelled) setError('Could not load evidence for this node.');
      });
    return () => {
      cancelled = true;
    };
  }, [snapshotId, selectedNode]);

  const rfNodes = useMemo(() => (graph ? layoutNodes(graph, selectedNodeId) : []), [graph, selectedNodeId]);
  const rfEdges = useMemo(() => (graph ? layoutEdges(graph, selectedNodeId) : []), [graph, selectedNodeId]);
  const neighbors = graph?.edges.filter((e) => e.from === selectedNodeId || e.to === selectedNodeId) ?? [];
  const links = usePage(neighbors, 'Connection pages', selectedNodeId ?? '', 4);
  const claims = usePage(nodeClaims, 'Node claim pages', selectedNodeId ?? '', 4);
  const pinned = graph?.centerNodeId ? 1 : 0;
  const size = limit;
  const contextCount = graph ? Math.max(0, graph.nodes.length - pinned - Math.min(size, graph.matchingNodes - pinned - offset)) : 0;

  if (!snapshotId) {
    return (
      <div className="page">
        <div className="empty">
          <h1>No snapshot selected</h1>
          <p>The graph is built from a scanned snapshot. Scan a repository to explore its evidence graph.</p>
          <Link className="btn primary" to="/scan">
            Plan scan
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="page wide">
      <div className="page-head">
        <div>
          <h1>Graph explorer</h1>
          <p className="lead">Select a node to inspect its connections. Double-click to follow a dependency.</p>
        </div>
      </div>

      <div className="graph-tools">
        <label className="field">
          Depth
          <select
            aria-label="Graph depth"
            value={depth}
            onChange={(e) => setDepth(Number(e.target.value))}
            className="select sm auto"
          >
            <option value={1}>1</option>
            <option value={2}>2</option>
            <option value={3}>3</option>
          </select>
        </label>
        <label className="field">
          Per page
          <select
            aria-label="Node limit"
            value={limit}
            onChange={(e) => setLimit(Number(e.target.value))}
            className="select sm auto"
          >
            <option value={4}>4</option>
            <option value={8}>8</option>
            <option value={16}>16</option>
            <option value={30}>30</option>
            <option value={60}>60</option>
          </select>
        </label>
        <label className="field">
          Start from
          <select
            aria-label="Filter node kind"
            value={kindFilter}
            onChange={(e) => {
              setKindFilter(e.target.value);
              setCenterNodeId(undefined);
              setSelectedNodeId(null);
            }}
            className="select sm auto"
          >
            <option value="">All starting points</option>
            {KIND_ORDER.map((k) => (
              <option key={k} value={k}>
                {k.replaceAll('_', ' ')}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Relationship
          <select
            aria-label="Filter relationship"
            value={relation}
            className="select sm auto"
            onChange={(e) => {
              setRelation(e.target.value);
              setCenterNodeId(undefined);
            }}
          >
            <option value="">All relationships</option>
            <option value="calls">Function calls</option>
            <option value="imports">Module imports</option>
            <option value="renders">UI rendering</option>
            <option value="tests">Tests</option>
            <option value="depends_on">Dependencies</option>
            <option value="captures">Captures</option>
          </select>
        </label>
        <label className="field">
          Edge status
          <select
            aria-label="Filter edge status"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value as ClaimStatus | '');
              setCenterNodeId(undefined);
            }}
            className="select sm auto"
          >
            <option value="">All edge statuses</option>
            <option value="observed">observed</option>
            <option value="inferred">inferred</option>
          </select>
        </label>
        {centerNodeId && (
          <button
            type="button"
            onClick={() => {
              setCenterNodeId(undefined);
              setSelectedNodeId(null);
            }}
            className="btn sm"
          >
            Reset center
          </button>
        )}
      </div>

      {error && (
        <div role="alert" className="callout bad graph-error">
          {error}
        </div>
      )}
      <div className="graph-layout">
        <div className="graph-canvas" ref={setCanvas}>
          {loading ? (
            <p role="status" className="graph-state">
              Loading graph…
            </p>
          ) : rfNodes.length === 0 ? (
            <p className="graph-state">No nodes match these filters. Widen the kind, relationship or status filter.</p>
          ) : (
            <ReactFlow
              nodes={rfNodes}
              edges={rfEdges}
              key={graph?.centerNodeId}
              onNodeDoubleClick={(_, node) => setCenterNodeId(node.id)}
              minZoom={0.1}
              nodesFocusable={false}
              edgesFocusable={false}
              nodesDraggable={false}
              nodesConnectable={false}
              fitViewOptions={fitOptions}
              fitView
              onNodeClick={(_ev, node) => setSelectedNodeId(node.id)}
            >
              <FitOnResize target={canvas} focus={graph?.centerNodeId ?? null} />
              <Controls showInteractive={false} />
            </ReactFlow>
          )}
          {graph && (
            <div className="graph-footer">
              {graph.matchingNodes - pinned > size && (
                <div className="graph-pagination">
                  <strong>
                    {pinned ? 'Neighbors' : 'Nodes'}
                    {contextCount > 0 && ` (+${contextCount} on path)`}
                  </strong>
                  <Pager
                    page={offset / size}
                    size={size}
                    total={graph.matchingNodes - pinned}
                    label="Graph pages"
                    onChange={(page) => setCursor({ scope, offset: page * size })}
                  />
                </div>
              )}
              <span>
                {graph.nodes.length} of {graph.totalNodes} nodes · {graph.edges.length} of {graph.totalEdges} links
              </span>
              <span className="line-key">Observed</span>
              <span className="line-key inferred">Inferred</span>
            </div>
          )}
        </div>

        <div className="inspector">
          <section className="panel">
            <h2>Selected node</h2>
            {!selectedNode ? (
              <p className="quiet">Select a node in the canvas, or choose one from the list below.</p>
            ) : (
              <>
                <div className="node-kind">{selectedNode.kind.replaceAll('_', ' ')}</div>
                <div className="node-name">{selectedNode.label}</div>
                <div className="node-key mono">{selectedNode.stableKey}</div>
                <div className="node-actions">
                  <button type="button" onClick={() => setCenterNodeId(selectedNode.id)} className="btn sm primary">
                    Explore from here
                  </button>
                  <Link
                    className="link"
                    to={
                      ['journey', 'asset'].includes(selectedNode.kind)
                        ? '/docs?audience=user&snapshot=' + snapshotId
                        : '/docs?snapshot=' + snapshotId + '&subject=' + encodeURIComponent(selectedNode.stableKey)
                    }
                  >
                    Read documentation
                  </Link>
                </div>
                <h3>Connections in view ({neighbors.length})</h3>
                {links.items.map((edge) => {
                  const outgoing = edge.from === selectedNode.id;
                  const other = graph?.nodes.find((n) => n.id === (outgoing ? edge.to : edge.from));
                  if (!other) return null;
                  return (
                    <button key={edge.id} type="button" className="pick" onClick={() => setSelectedNodeId(other.id)}>
                      <small>
                        {outgoing ? 'Outgoing' : 'Incoming'} · {edge.relation.replaceAll('_', ' ')} · {edge.status}
                      </small>
                      <span>{other.label}</span>
                    </button>
                  );
                })}
                {links.controls}
                <h3>Claims ({nodeClaims.length})</h3>
                {nodeClaims.length === 0 ? (
                  <p className="quiet">Evidence IDs attached: {selectedNode.evidenceIds.length}</p>
                ) : (
                  <ul>
                    {claims.items.map((c) => (
                      <li key={c.id} className="node-claim">
                        <div className="item-head">
                          <ClaimStatusBadge status={c.status} />
                          <button type="button" onClick={() => onSelectClaim(c.id)} className="text-btn">
                            Evidence
                          </button>
                        </div>
                        <p>{c.statement}</p>
                      </li>
                    ))}
                  </ul>
                )}
                {claims.controls}
              </>
            )}
          </section>

          <NodeDirectory
            key={kindFilter}
            snapshotId={snapshotId}
            kind={kindFilter}
            selected={selectedNodeId}
            onPick={(id) => {
              setSelectedNodeId(id);
              setCenterNodeId(id);
            }}
          />
        </div>
      </div>
    </div>
  );
}
