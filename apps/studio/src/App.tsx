import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { BrowserRouter, Link, NavLink, Route, Routes } from 'react-router';
import { api, ApiError, type OverviewResponse } from './api';
import { EvidenceDrawer } from './components/EvidenceDrawer';
import { Icon } from './components/Icon';
import { JobsPanel } from './components/JobsPanel';
import { GeneratePage } from './pages/GeneratePage';
import { DocsPage } from './pages/DocsPage';
import { ExportsUpdatesPage } from './pages/ExportsUpdatesPage';
import { OverviewPage } from './pages/OverviewPage';
import { ScanConsentPage } from './pages/ScanConsentPage';
import { VisualsPage } from './pages/VisualsPage';

import { HistoryPage } from './pages/HistoryPage';
const GraphPage = lazy(async () => ({ default: (await import('./pages/GraphPage')).GraphPage }));

const NAV_GROUPS = [
  {
    label: 'Workspace',
    items: [
      { to: '/', label: 'Overview', end: true },
      { to: '/scan', label: 'Scan & Consent', end: false },
      { to: '/generate', label: 'Generate guides', end: false },
    ],
  },
  {
    label: 'Library',
    items: [
      { to: '/docs', label: 'Documentation', end: false },
      { to: '/visuals', label: 'Visual Guides', end: false },
      { to: '/exports', label: 'Exports & Updates', end: false },
    ],
  },
  {
    label: 'Explore',
    items: [
      { to: '/graph', label: 'Graph Explorer', end: false },
      { to: '/history', label: 'History', end: false },
    ],
  },
];

export function App() {
  const [dark,setDark]=useState(()=> (localStorage.getItem('doc-kun-theme') ?? (matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'))==='dark');
  useEffect(()=>{
    document.documentElement.dataset.theme=dark?'dark':'light';
    localStorage.setItem('doc-kun-theme',dark?'dark':'light');
  },[dark]);
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [selectedSnapshotId, setSelectedSnapshotId] = useState<string | null>(()=>new URLSearchParams(window.location.search).get('snapshot'));
  const [selectedClaimId, setSelectedClaimId] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [jobsOpen, setJobsOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarSlot, setSidebarSlot] = useState<HTMLElement | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const closeSidebar = useCallback(() => setSidebarOpen(false), []);

  const loadOverview = useCallback(() => {
    api
      .fetchOverview()
      .then((res) => {
        setOverview(res);
        setSelectedSnapshotId((prev) => {
          if (prev && res.snapshots.some((s) => s.snapshot.id === prev)) return prev;
          return res.latestSnapshotId;
        });
        setError(null);
      })
      .catch((err) => {
        setError(err instanceof ApiError ? err.structured.message : String(err));
      });
  }, []);

  useEffect(() => {
    loadOverview();
  }, [loadOverview, refreshKey]);

  const selectedSnapshot = useMemo(
    () => overview?.snapshots.find((s) => s.snapshot.id === selectedSnapshotId) ?? null,
    [overview, selectedSnapshotId],
  );

  const handleJobStarted = useCallback((id: string) => {
    setJobId(id);
    setJobsOpen(true);
    setRefreshKey((k) => k + 1);
  }, []);

  const handleJobSettled = useCallback(() => {
    setRefreshKey((k) => k + 1);
  }, []);

  return (
    <BrowserRouter>
      <header className="topbar">
        <div className="topbar-start">
          <button
            type="button"
            onClick={() => setSidebarOpen((s) => !s)}
            aria-label="Toggle navigation menu"
            aria-expanded={sidebarOpen}
            className="icon-btn nav-toggle"
          >
            <Icon name={sidebarOpen ? 'close' : 'menu'} />
          </button>
          <Link to="/" className="brand" onClick={closeSidebar}>
            <svg viewBox="0 0 256 256" aria-hidden="true">
              <rect className="brand-tile" width="256" height="256" rx="70" />
              <g transform="translate(38.4 33.4) scale(0.7)">
                <path className="brand-lines" d="M24 36H232V76H24Z M24 102H184V142H24Z M24 168H104V208H24Z" />
                <path className="brand-evidence" d="M104 174H170V202H104Z M164 188A32 32 0 1 0 228 188A32 32 0 1 0 164 188Z" />
              </g>
            </svg>
            doc-kun
          </Link>
          {overview && (
            <span className="crumb">
              <span>{overview.project.name}</span>
            </span>
          )}
        </div>

        <div className="topbar-end">
          {overview && overview.snapshots.length > 0 && (
            <select
              aria-label="Active snapshot"
              title="Active snapshot"
              value={selectedSnapshotId ?? ''}
              onChange={(e) => {
                setSelectedClaimId(null);
                setSelectedSnapshotId(e.target.value);
              }}
              className="select sm snapshot-pick"
            >
              {overview.snapshots.map((item) => (
                <option key={item.snapshot.id} value={item.snapshot.id}>
                  {item.snapshot.ref ?? 'Local'} · {item.snapshot.commitSha?.slice(0, 8) ?? item.snapshot.id.slice(5, 13)}
                  {item.snapshot.dirty && ' · working tree'}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            className="icon-btn"
            onClick={() => setDark(!dark)}
            aria-label="Toggle dark mode"
            aria-pressed={dark}
            title={dark ? 'Switch to light' : 'Switch to dark'}
          >
            <Icon name={dark ? 'sun' : 'moon'} />
          </button>
          <button type="button" onClick={() => setJobsOpen((o) => !o)} aria-expanded={jobsOpen} className="btn sm">
            Jobs
          </button>
        </div>
      </header>

      <div className="frame">
        <aside className={sidebarOpen ? 'sidebar open' : 'sidebar'}>
          <nav aria-label="Primary navigation">
            {NAV_GROUPS.map((group) => (
              <div className="nav-group" key={group.label}>
                <p className="nav-label">{group.label}</p>
                <ul>
                  {group.items.map((item) => (
                    <li key={item.to}>
                      <NavLink
                        to={item.to}
                        end={item.end}
                        onClick={closeSidebar}
                        className={({ isActive }) => (isActive ? 'nav-link active' : 'nav-link')}
                      >
                        {item.label}
                      </NavLink>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
          <div className="sidebar-slot" ref={setSidebarSlot} />
        </aside>

        <main className="main">
          {error && (
            <div className="page">
              <div role="alert" className="callout bad">
                <strong>Could not load the workspace.</strong> {error}
              </div>
            </div>
          )}

          {!overview ? (
            !error && (
              <div className="page">
                <p role="status" className="loading">
                  Connecting to the local doc-kun server…
                </p>
              </div>
            )
          ) : (
            <Routes>
              <Route
                path="/"
                element={
                  <OverviewPage
                    overview={overview}
                    selectedSnapshot={selectedSnapshot}
                    onSelectSnapshot={setSelectedSnapshotId}
                  />
                }
              />
              <Route
                path="/scan"
                element={
                  <ScanConsentPage
                    overview={overview}
                    onScanned={(id) => {
                      setSelectedSnapshotId(id);
                      setJobsOpen(false);
                      loadOverview();
                    }}
                    onJobStarted={handleJobStarted}
                  />
                }
              />
              <Route
                path="/generate"
                element={
                  <GeneratePage
                    onRead={() => {
                      setJobsOpen(false);
                      loadOverview();
                    }}
                    key={selectedSnapshotId}
                    overview={overview}
                    current={selectedSnapshot}
                    onJobStarted={handleJobStarted}
                  />
                }
              />
              <Route
                path="/docs"
                element={
                  <DocsPage
                    versions={overview.snapshots}
                    key={selectedSnapshotId + String(refreshKey)}
                    snapshotId={selectedSnapshotId}
                    onSelectClaim={setSelectedClaimId}
                    sidebarSlot={sidebarSlot}
                    onNavigate={closeSidebar}
                  />
                }
              />
              <Route
                path="/graph"
                element={
                  <Suspense
                    fallback={
                      <div className="page wide">
                        <p role="status" className="loading">
                          Loading graph…
                        </p>
                      </div>
                    }
                  >
                    <GraphPage key={selectedSnapshotId} snapshotId={selectedSnapshotId} onSelectClaim={setSelectedClaimId} />
                  </Suspense>
                }
              />
              <Route path="/history" element={<HistoryPage key={selectedSnapshotId} current={selectedSnapshot} />} />
              <Route
                path="/visuals"
                element={<VisualsPage key={selectedSnapshotId + String(refreshKey)} snapshotId={selectedSnapshotId} />}
              />
              <Route
                path="/exports"
                element={
                  <ExportsUpdatesPage
                    overview={overview}
                    selectedSnapshotId={selectedSnapshotId}
                    refreshKey={refreshKey}
                    onJobStarted={handleJobStarted}
                  />
                }
              />
            </Routes>
          )}
        </main>
      </div>

      <EvidenceDrawer
        key={'claim:' + selectedClaimId}
        snapshotId={selectedSnapshotId}
        claimId={selectedClaimId}
        onClose={() => setSelectedClaimId(null)}
      />
      <JobsPanel
        key={'job:' + jobId}
        initialId={jobId}
        open={jobsOpen}
        onClose={() => setJobsOpen(false)}
        onJobSettled={handleJobSettled}
        refreshKey={refreshKey}
      />
    </BrowserRouter>
  );
}
