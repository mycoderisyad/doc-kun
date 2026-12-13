import { Link, useSearchParams } from 'react-router';
import { Pager, usePage } from '../components/Pager';
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Audience, Claim, ClaimStatus, DocSection } from '@doc-kun/contracts';
import { api, ApiError, type SectionsResponse, type SnapshotOverview } from '../api';
import { Chapter, chapterFor } from '../components/Chapter';
import { Icon } from '../components/Icon';
import { Manual } from '../components/Manual';
import { ClaimStatusBadge } from '../components/StatusBadge';

type Props = {
  versions: SnapshotOverview[];
  snapshotId: string | null;
  onSelectClaim: (id: string) => void;
  sidebarSlot: HTMLElement | null;
  onNavigate: () => void;
};

const AUDIENCES = [
  ['developer', 'Developer'],
  ['user', 'Client manual'],
  ['agent', 'Agent context'],
] as const;

export function DocsPage({ versions, snapshotId, onSelectClaim, sidebarSlot, onNavigate }: Props) {
  const [params, setParams] = useSearchParams();
  const mode = params.get('audience');
  const audience: Audience = mode === 'user' || mode === 'agent' ? mode : 'developer';
  const subject = params.get('subject');
  if (!snapshotId)
    return (
      <div className="page">
        <div className="empty">
          <h1>No snapshot to read yet</h1>
          <p>Documentation is written from a scanned snapshot. Review the scan scope, then choose your guides.</p>
          <Link className="btn primary" to="/scan">
            Plan scan
          </Link>
        </div>
      </div>
    );
  const switcher = (
    <div role="group" aria-label="Audience selector" className="segmented">
      {AUDIENCES.map(([a, label]) => (
        <button key={a} type="button" aria-pressed={a === audience} onClick={() => setParams({ audience: a })}>
          {label}
        </button>
      ))}
    </div>
  );
  return (
    <div className="page wide documentation">
      <h1 className="sr-only">Documentation</h1>
      {audience === 'user' ? (
        <>
          <div className="docs-bar">
            {switcher}
            <div className="docs-tools">
              <Link to="/generate?audience=user" className="btn sm">
                Generate guides
              </Link>
            </div>
          </div>
          <div className="docs-body">
            <Manual snapshotId={snapshotId} />
          </div>
        </>
      ) : (
        <Guide
          versions={versions}
          key={snapshotId + audience + subject}
          snapshotId={snapshotId}
          subject={subject}
          audience={audience}
          onSelectClaim={onSelectClaim}
          sidebarSlot={sidebarSlot}
          onNavigate={onNavigate}
          switcher={switcher}
        />
      )}
    </div>
  );
}

const closedKey = 'doc-kun-nav-closed';
// The chapter groups a reader has folded away, kept across visits.
function storedClosed(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(closedKey) ?? '[]');
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

function group(section: DocSection) {
  if(section.stableKey.startsWith('dev:03-example-')) return 'Examples';
  if(['dev:architecture','dev:history','dev:tests','dev:ui','dev:notes'].includes(section.stableKey)) return 'Reference';
  return section.stableKey.startsWith('dev:module:')
    ? 'Modules'
    : section.stableKey.startsWith('dev:feature:')
      ? 'Features'
      : 'Guide';
}

function Guide({
  versions,
  snapshotId,
  subject,
  audience,
  onSelectClaim,
  sidebarSlot,
  onNavigate,
  switcher,
}: Props & {
  snapshotId: string;
  subject: string | null;
  audience: Audience;
  switcher: React.ReactNode;
}) {
  const [sectionsData, setSectionsData] = useState<SectionsResponse>();
  const [allClaims, setAllClaims] = useState<Claim[]>([]);
  const [params, setParams] = useSearchParams();
  const viewMode = params.get('view') === 'claims' ? 'claims' : 'sections';
  const status = params.get('status');
  const statusFilter: ClaimStatus | 'all' =
    status === 'observed' || status === 'inferred' || status === 'unverified' || status === 'rejected' ? status : 'all';
  const [selected, setSelected] = useState<string>();
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let live = true;
    setLoading(true);
    setError('');
    const load =
      viewMode === 'sections'
        ? api.fetchSections(snapshotId, audience).then((data) => {
            if (live) setSectionsData(data);
          })
        : api.fetchClaims(snapshotId, statusFilter === 'all' ? undefined : statusFilter).then((data) => {
            if (live) setAllClaims(data.claims);
          });
    void load
      .catch((err) => {
        if (live) setError(err instanceof ApiError ? err.structured.message : String(err));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [snapshotId, audience, statusFilter, viewMode]);

  useEffect(()=>{
    const searchShortcut=(event:KeyboardEvent)=>{
      if((event.metaKey || event.ctrlKey) && event.key.toLowerCase()==='k'){
        event.preventDefault();
        document.querySelector<HTMLInputElement>('input[aria-label="Search documentation"]')?.focus();
      }
    };
    window.addEventListener('keydown',searchShortcut);
    return ()=>window.removeEventListener('keydown',searchShortcut);
  },[]);
  const query = search.trim().toLowerCase();
  const sections = useMemo(() => {
    const list = sectionsData?.sections ?? [];
    const rank = { Guide: 0, Features: 1, Examples:2, Reference:3, Modules: 4 };
    return list
      .filter(
        (s) =>
          !query ||
          s.title.toLowerCase().includes(query) ||
          s.stableKey.toLowerCase().includes(query) ||
          s.blocks.some((b) => b.kind === 'paragraph' && b.text.toLowerCase().includes(query)),
      )
      .sort((a, b) => rank[group(a)] - rank[group(b)]);
  }, [sectionsData, query]);
  const related = subject && sectionsData ? chapterFor(sectionsData.sections, subject) : undefined;
  const active = sections.find((s) => s.stableKey === (selected ?? related?.stableKey)) ?? sections[0];
  const chapterSize = 24;
  const chapterPage = active ? Math.floor(sections.indexOf(active) / chapterSize) : 0;
  const visibleChapters = sections.slice(chapterPage * chapterSize, (chapterPage + 1) * chapterSize);
  const filteredClaims = useMemo(
    () =>
      allClaims.filter(
        (c) => !query || c.statement.toLowerCase().includes(query) || c.subjectId.toLowerCase().includes(query),
      ),
    [allClaims, query],
  );
  const listing = usePage(filteredClaims, 'Claim pages', JSON.stringify([query, statusFilter]));
  const open = (key: string | undefined) => {
    setSelected(key);
    onNavigate();
    window.scrollTo(0, 0);
  };
  const showChapters = !loading && !error && viewMode === 'sections' && !!sectionsData && !!active;
  const chapterGroups: { label: string; items: DocSection[] }[] = [];
  for (const s of visibleChapters) {
    const last = chapterGroups.at(-1);
    if (last?.label === group(s)) last.items.push(s);
    else chapterGroups.push({ label: group(s), items: [s] });
  }
  // Opening a chapter unfolds its group, so the current chapter is never hidden by an old choice.
  const [nav, setNav] = useState(() => ({ closed: storedClosed(), chapter: active?.stableKey }));
  if (active && nav.chapter !== active.stableKey)
    setNav({ closed: nav.closed.filter((label) => label !== group(active)), chapter: active.stableKey });
  const toggleGroup = (label: string) => {
    const closed = nav.closed.includes(label) ? nav.closed.filter((l) => l !== label) : [...nav.closed, label];
    setNav({ ...nav, closed });
    try {
      localStorage.setItem(closedKey, JSON.stringify(closed));
    } catch {
      // Storage can be unavailable; the groups still fold for this visit.
    }
  };

  return (
    <>
      <div className="docs-bar">
        {switcher}
        <div className="docs-tools">
          <label className="search">
            <Icon name="search" />
            <input
              type="search"
              aria-label="Search documentation"
              className="input sm"
              placeholder={viewMode === 'sections' ? 'Search this guide' : 'Search all claims'}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <kbd>Ctrl K</kbd>
          </label>
          {viewMode === 'claims' && (
            <select
              aria-label="Filter by claim status"
              className="select sm auto"
              value={statusFilter}
              onChange={(e) => {
                params.set('status', e.target.value);
                setParams(params);
              }}
            >
              <option value="all">All statuses</option>
              {['observed', 'inferred', 'unverified', 'rejected'].map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
          )}
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              setSearch('');
              if (viewMode === 'sections') params.set('view', 'claims');
              else params.delete('view');
              setParams(params);
            }}
          >
            {viewMode === 'sections' ? 'Verify claims' : 'Back to guide'}
          </button>
          <Link to="/generate" className="btn sm">
            Generate guides
          </Link>
        </div>
      </div>
      {error && (
        <p role="alert" className="callout bad docs-body">
          {error}
        </p>
      )}
      {loading && (
        <p role="status" className="loading">
          Loading documentation…
        </p>
      )}
      {showChapters &&
        sidebarSlot &&
        createPortal(
          <nav aria-label="Documentation sections">
            {chapterGroups.map((g) => {
              const shown = !nav.closed.includes(g.label);
              const id = 'chapters-' + g.label.toLowerCase();
              return (
                <div key={g.label} className="nav-group">
                  <h2 className="nav-label">
                    <button
                      type="button"
                      className="nav-fold"
                      aria-expanded={shown}
                      aria-controls={id}
                      onClick={() => toggleGroup(g.label)}
                    >
                      <span>{g.label}</span>
                      <span className="nav-count">{g.items.length}</span>
                      <Icon name="down" />
                    </button>
                  </h2>
                  <div id={id} hidden={!shown}>
                    {g.items.map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        className="nav-link"
                        aria-current={active === s ? 'location' : undefined}
                        aria-label={s.title}
                        title={s.title}
                        onClick={() => open(s.stableKey)}
                      >
                        {s.title.replace(/^(Feature: |Module |Example · )/, '')}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
            <Pager
              page={chapterPage}
              size={chapterSize}
              total={sections.length}
              label="Chapter pages"
              onChange={(next) => open(sections[next * chapterSize]?.stableKey)}
            />
          </nav>,
          sidebarSlot,
        )}
      {!loading &&
        !error &&
        viewMode === 'sections' &&
        sectionsData &&
        (active ? (
          <>
            <select
              aria-label="Choose chapter"
              className="select chapter-pick"
              value={active.id}
              onChange={(e) => setSelected(sections.find((s) => s.id === e.target.value)?.stableKey)}
            >
              {sections.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title}
                </option>
              ))}
            </select>
            <div className="docs-body">
              {subject && !related && !selected && (
                <p role="status" className="callout">
                  No direct chapter for this node. Showing the guide instead.
                </p>
              )}
              <Chapter
                versions={versions}
                key={active.id}
                section={active}
                data={sectionsData}
                inspect={onSelectClaim}
                query={query}
                subject={subject}
              />
              <div className="chapter-links">
                {[-1, 1].map((step) => {
                  const next = sections[sections.indexOf(active) + step];
                  return (
                    next && (
                      <button
                        key={next.id}
                        type="button"
                        className={step < 0 ? 'previous' : 'next'}
                        onClick={() => open(next.stableKey)}
                      >
                        {step < 0 ? 'Previous' : 'Next'}
                        <strong>{next.title}</strong>
                      </button>
                    )
                  );
                })}
              </div>
            </div>
          </>
        ) : (
          <div className="empty docs-body">
            <h2>{query ? 'No chapters match this search' : 'No chapters for this audience yet'}</h2>
            <p>
              {query
                ? 'Try a module name, a route or a word from the text.'
                : 'Generate this guide from the current snapshot to read it here.'}
            </p>
          </div>
        ))}
      {!loading && !error && viewMode === 'claims' && (
        <div className="docs-body claims">
          <h2 className="title">Verify claims</h2>
          <p className="lead">
            Every statement in the guides is listed with its verification status. Open one to see the checks and the
            source it rests on.
          </p>
          <div className="section">
            {filteredClaims.length === 0 ? (
              <p className="quiet">No claims match the current filter.</p>
            ) : (
              <>
                <ul className="rows">
                  {listing.items.map((c) => (
                    <li key={c.id} className="row">
                      <div className="row-main">
                        <div className="claim-head">
                          <ClaimStatusBadge status={c.status} />
                          <span className="mono">{c.subjectId}</span>
                        </div>
                        <p>{c.statement}</p>
                      </div>
                      <button type="button" onClick={() => onSelectClaim(c.id)} className="btn sm">
                        Inspect evidence
                      </button>
                    </li>
                  ))}
                </ul>
                {listing.controls}
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}
