import { stableId, type ClaimCandidate, type Evidence, type GraphEdge, type GraphNode, type Snapshot } from '@doc-kun/contracts';
import { spanEvidence } from '../ingestion/scan.js';
import type { ImportInfo, SymbolInfo, TestInfo, TsIndex } from './ts-index.js';

/** Index of one snapshot's code, whatever languages it holds. Same shape the TypeScript indexer produces. */
export type CodeIndex = TsIndex;

export const TEST_LIMITATION = 'A test definition existing does not prove it passes; no test was executed by doc-kun.';

/**
 * Collects nodes, edges, evidence and claim candidates for one language pass. Node and edge IDs
 * depend only on the snapshot and stable key, so passes for different languages can be merged.
 */
export class IndexBuilder {
  readonly evidence = new Map<string, Evidence>();
  readonly nodes = new Map<string, GraphNode>();
  readonly edges = new Map<string, GraphEdge>();
  readonly candidates: ClaimCandidate[] = [];
  readonly symbols: SymbolInfo[] = [];
  readonly imports: ImportInfo[] = [];
  readonly tests: TestInfo[] = [];
  readonly modules: CodeIndex['modules'] = [];
  readonly limitations: string[] = [];
  private claimCounter = 0;

  constructor(
    readonly snapshot: Snapshot,
    private readonly textByPath: Map<string, string>,
    readonly fileEvidence: Map<string, string>,
    private readonly now: string,
    /** Prefix for claim local IDs, unique per pass so merged indexes never collide. */
    private readonly claimPrefix: string,
  ) {}

  text(path: string): string {
    return this.textByPath.get(path) ?? '';
  }

  span(path: string, lineStart: number, lineEnd: number, kind: 'source' | 'test' = 'source'): Evidence {
    const ev = spanEvidence(this.snapshot, path, this.text(path), lineStart, lineEnd, kind, this.now);
    this.evidence.set(ev.id, ev);
    return ev;
  }

  nodeId(stableKey: string): string {
    return stableId('node', { snapshotId: this.snapshot.id, stableKey });
  }

  node(kind: GraphNode['kind'], stableKey: string, label: string, evidenceIds: string[]): GraphNode {
    const id = this.nodeId(stableKey);
    const existing = this.nodes.get(id);
    if (existing) {
      for (const e of evidenceIds) if (!existing.evidenceIds.includes(e)) existing.evidenceIds.push(e);
      return existing;
    }
    const created: GraphNode = { id, snapshotId: this.snapshot.id, kind, label: label.slice(0, 500), stableKey, evidenceIds: [...evidenceIds] };
    this.nodes.set(id, created);
    return created;
  }

  edge(from: string, to: string, relation: GraphEdge['relation'], status: GraphEdge['status'], evidenceIds: string[]): void {
    if (from === to) return;
    const id = stableId('edge', { snapshotId: this.snapshot.id, from, to, relation });
    const existing = this.edges.get(id);
    if (existing) {
      for (const e of evidenceIds) if (!existing.evidenceIds.includes(e)) existing.evidenceIds.push(e);
      return;
    }
    this.edges.set(id, { id, snapshotId: this.snapshot.id, from, to, relation, status, evidenceIds: [...evidenceIds] });
  }

  claim(statement: string, subjectId: string, evidenceIds: string[], category: ClaimCandidate['category'], limitations: string[] = []): void {
    this.candidates.push({
      localId: `${this.claimPrefix}-${++this.claimCounter}`,
      statement,
      subjectId,
      evidenceIds: [...new Set(evidenceIds)].slice(0, 50),
      scopeSnapshotId: this.snapshot.id,
      category,
      limitations,
    });
  }

  /** Module (or test file) node for a source file, registered once. */
  module(path: string, kind: 'module' | 'test', lines: number): GraphNode {
    const stableKey = `module:${path}`;
    const fileEv = this.fileEvidence.get(path);
    const created = this.node(kind, stableKey, path, fileEv ? [fileEv] : []);
    if (!this.modules.some((m) => m.path === path)) this.modules.push({ path, nodeId: created.id, stableKey, evidenceId: fileEv ?? '', lines });
    return created;
  }

  result(): CodeIndex {
    return {
      nodes: [...this.nodes.values()],
      edges: [...this.edges.values()],
      evidence: [...this.evidence.values()],
      candidates: this.candidates,
      symbols: this.symbols,
      imports: this.imports,
      tests: this.tests,
      modules: this.modules,
      limitations: [...new Set(this.limitations)],
    };
  }
}

/** Merge per-language indexes. Nodes and edges with the same ID are unioned by evidence. */
export function mergeIndexes(parts: CodeIndex[]): CodeIndex {
  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  const evidence = new Map<string, Evidence>();
  for (const part of parts) {
    for (const n of part.nodes) {
      const existing = nodes.get(n.id);
      if (!existing) nodes.set(n.id, { ...n, evidenceIds: [...n.evidenceIds] });
      else for (const e of n.evidenceIds) if (!existing.evidenceIds.includes(e)) existing.evidenceIds.push(e);
    }
    for (const e of part.edges) {
      const existing = edges.get(e.id);
      if (!existing) edges.set(e.id, { ...e, evidenceIds: [...e.evidenceIds] });
      else for (const id of e.evidenceIds) if (!existing.evidenceIds.includes(id)) existing.evidenceIds.push(id);
    }
    for (const ev of part.evidence) evidence.set(ev.id, ev);
  }
  return {
    nodes: [...nodes.values()],
    edges: [...edges.values()],
    evidence: [...evidence.values()],
    candidates: parts.flatMap((p) => p.candidates),
    symbols: parts.flatMap((p) => p.symbols),
    imports: parts.flatMap((p) => p.imports),
    tests: parts.flatMap((p) => p.tests),
    modules: parts.flatMap((p) => p.modules),
    limitations: [...new Set(parts.flatMap((p) => p.limitations))],
  };
}
