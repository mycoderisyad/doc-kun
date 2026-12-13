import { useEffect, useState } from 'react';
import type { GraphResponse } from '../api';
import { api } from '../api';
import { Pager } from './Pager';

const size = 8;

interface DirectoryProps {
  snapshotId: string;
  kind: string;
  selected: string | null;
  onPick: (id: string) => void;
}

export function NodeDirectory({ snapshotId, kind, selected, onPick }: DirectoryProps) {
  const [term, setTerm] = useState('');
  const [page, setPage] = useState(0);
  const [data, setData] = useState<GraphResponse | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    setData(null);
    setFailed(false);
    const timer = window.setTimeout(() => {
      void api.fetchGraph(snapshotId, { kind, q: term, offset: page * size, limit: size })
        .then(result => { if (active) setData(result); })
        .catch(() => { if (active) setFailed(true); });
    }, term ? 200 : 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [snapshotId, kind, term, page]);

  return (
    <section aria-label="Accessible graph node list" className="directory panel">
      <h2>Browse nodes {data && `(${data.matchingNodes})`}</h2>
      <input type="search" aria-label="Search nodes" placeholder="Search name or key"
        className="input sm" maxLength={200}
        value={term} onChange={event => { setTerm(event.target.value); setPage(0); }} />
      {!data ? <p role="status" className="quiet">{failed ? 'Could not load nodes.' : 'Loading nodes…'}</p> :
        <>
          {!data.nodes.length && <p className="quiet">No nodes match. Try a shorter name or clear the kind filter.</p>}
          {data.nodes.map(node => (
            <button type="button" className="pick" key={node.id} aria-pressed={selected === node.id}
              onClick={() => onPick(node.id)} title={node.stableKey}>
              <small>{node.kind.replaceAll('_', ' ')}</small>
              <span>{node.label}</span>
            </button>
          ))}
          <Pager page={page} size={size} total={data.matchingNodes} label="Node pages" onChange={setPage}/>
        </>}
    </section>
  );
}
