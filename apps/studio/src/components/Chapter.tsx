import { useState } from 'react';
import { Link } from 'react-router';
import type { Claim, DocSection } from '@doc-kun/contracts';
import { CompareChapter } from './CompareChapter';
import { Icon } from './Icon';
import type { SectionsResponse, SnapshotOverview } from '../api';
import { StateBadge } from './StatusBadge';
import { usePage } from './Pager';
import { Prose } from './Prose';

export function chapterFor(sections: DocSection[], subject: string) {
  const key = subject.startsWith('symbol:') ? 'module:' + subject.slice(7).split('#')[0] : subject;
  const exact = sections.find((s) => s.stableKey === 'dev:' + key);
  if (exact) return exact;
  const matches = sections.filter((s) => s.dependencyIds.includes(subject));
  return matches.find((s) => ['dev:history', 'dev:ui', 'dev:tests'].includes(s.stableKey)) ?? matches[0];
}

function category(c: Claim) {
  if (c.subjectId === 'path:README.md')
    return c.statement.includes('README shows') ? 'Run locally' : 'About this project';
  if (c.subjectId === 'path:package.json')
    return c.statement.includes('script') ? 'Project commands' : 'Project requirements';
  if (c.status === 'inferred' && c.localId.startsWith('setup-')) return 'Set up the project';
  if (c.status === 'inferred' && c.localId.startsWith('intro-')) return 'What you can do';
  if (c.status === 'inferred' && c.localId.startsWith('example-')) return 'Example';
  if (c.status === 'inferred' && c.localId.startsWith('check-')) return 'Verify the result';
  if (c.status === 'inferred' && c.localId.startsWith('flow-')) return 'How it works';
  if (c.status === 'inferred') return 'Analysis';
  if (c.category === 'historical') return 'Version history';
  if (c.subjectId.startsWith('route:')) return 'Routes';
  if (c.subjectId.startsWith('ui:')) return 'Interface controls';
  if (c.subjectId.startsWith('test:')) return 'Test cases';
  if (c.subjectId.startsWith('module:')) return 'Module dependencies';
  if (c.subjectId.startsWith('symbol:')) return 'Functions and symbols';
  return 'Project details';
}

export function Chapter({
  versions,
  section,
  data,
  inspect,
  query,
  subject,
}: {
  versions: SnapshotOverview[];
  section: DocSection;
  data: SectionsResponse;
  inspect: (id: string) => void;
  query: string;
  subject: string | null;
}) {
  const [copy, setCopy] = useState('Copy chapter');
  const agent = section.audience === 'agent';
  const source = section.blocks.filter((b) => b.kind === 'code');
  const graph = section.blocks.find((b) => b.kind === 'graph');
  const node = data.nodeIds[section.stableKey.slice(4)] ?? graph?.nodeIds[0];
  const claims = section.claimIds.flatMap((id) => data.claimsById[id] ?? []);
  const focused = claims.filter((c) => c.subjectId === subject);
  const matching = query ? claims.filter((c) => c.statement.toLowerCase().includes(query)) : [];
  const rows = matching.length
    ? matching
    : focused.length
      ? [...focused, ...claims.filter((c) => c.subjectId !== subject)]
      : claims;
  const page = usePage(rows, 'Section pages', JSON.stringify([section.id, query, subject]), 12);
  async function copyChapter() {
    try {
      await navigator.clipboard.writeText([section.title, ...claims.map((c) => c.statement)].join('\n\n'));
      setCopy('Chapter copied');
    } catch {
      setCopy('Copy failed. Select the text to copy.');
    }
  }
  const guide = section.stableKey.startsWith('dev:guide:');
  const outline = guide ? [] : page.items.filter((c, i) => !i || category(page.items[i - 1]!) !== category(c));
  const guideOutline = guide
    ? section.blocks.flatMap((b, i) =>
        (b.kind === 'paragraph' || b.kind === 'code') && b.heading ? [{ id: 'block-' + section.id + '-' + i, title: b.heading }] : [],
      )
    : [];
  const note = (claim: Claim, origin: string | undefined) => (
    <button
      type="button"
      className="note-link"
      aria-label={'Inspect evidence for claim ' + claim.id + ' · ' + claim.status + ' · ' + (origin ?? 'Source')}
      title={claim.status + ' · ' + (origin ?? 'View evidence')}
      onClick={() => inspect(claim.id)}
    >
      {section.claimIds.indexOf(claim.id) + 1}
      {claim.status === 'inferred' ? '*' : ''}
    </button>
  );
  return (
    <div className="reading">
      <article className="reader">
        <header>
          <h2>{section.title}</h2>
          <div className="reader-meta">
            {section.publicationState !== 'verified' ? (
              <StateBadge state={section.publicationState} />
            ) : (
              <span className="num">
                {claims.length} {claims.length === 1 ? 'reference' : 'references'}
              </span>
            )}
            {agent && (
              <button type="button" className="btn sm" onClick={() => void copyChapter()}>
                {copy}
              </button>
            )}
          </div>
        </header>
        {!claims.length && graph && (
          <p>Only relationships are available for this chapter. Open the graph to inspect the linked nodes.</p>
        )}
        {page.items.some((c) => c.status === 'inferred') && (
          <div className="callout interpretation">
            <p>An asterisk (*) marks an interpretation. Select a reference number to check the source.</p>
          </div>
        )}
        {guide && (
          <div className="guide-body">
            {section.blocks.map((b, i) => {
              const heading = (b.kind === 'paragraph' || b.kind === 'code') && b.heading ? (
                <h3 id={'block-' + section.id + '-' + i}>{b.heading}</h3>
              ) : null;
              if (b.kind === 'code') {
                const ev = data.evidenceById[b.evidenceId];
                return (
                  ev && (
                    <div key={i}>
                      {heading}
                      <div className="code">
                        <div className="code-head">{b.language}</div>
                        <pre>{ev.excerpt}</pre>
                      </div>
                    </div>
                  )
                );
              }
              if (b.kind !== 'paragraph') return null;
              const claim = data.claimsById[b.claimIds[0] ?? ''];
              if (!claim) return null;
              const locator = data.evidenceById[claim.evidenceIds[0] ?? '']?.locator;
              const origin = locator?.path ? locator.path + (locator.lineStart ? ':' + locator.lineStart : '') : undefined;
              return (
                <div key={i}>
                  {heading}
                  <Prose text={claim.statement} tail={note(claim, origin)} />
                </div>
              );
            })}
          </div>
        )}
        {!guide && page.items.map((claim, i) => {
          const prior = page.items[i - 1];
          const locator = data.evidenceById[claim.evidenceIds[0] ?? '']?.locator;
          const origin = locator?.path
            ? locator.path + (locator.lineStart ? ':' + locator.lineStart : '')
            : locator?.commitSha?.slice(0, 12);

          return (
            <div key={claim.id}>
              {(!prior || category(prior) !== category(claim)) && <h3 id={'topic-' + claim.id}>{category(claim)}</h3>}
              <Prose text={claim.statement} tail={note(claim, origin)} />
            </div>
          );
        })}
        {!guide && page.controls}
        {!guide && !!source.length && (
          <details open={section.stableKey.startsWith('dev:03-example-')}>
            <summary>Source excerpts ({source.length})</summary>
            {source.map((b) => {
              const ev = data.evidenceById[b.evidenceId];
              return (
                ev && (
                  <div key={b.evidenceId} className="code">
                    <div className="code-head">
                      {ev.locator.path} · {ev.locator.lineStart}–{ev.locator.lineEnd}
                    </div>
                    <pre>{ev.excerpt}</pre>
                  </div>
                )
              );
            })}
          </details>
        )}
      </article>
      <aside className="rail" aria-label="Chapter tools">
        {guideOutline.length > 1 && (
          <div className="rail-links">
            <strong className="rail-title">On this page</strong>
            {guideOutline.map((h) => (
              <button key={h.id} type="button" onClick={() => document.getElementById(h.id)?.scrollIntoView({ block: 'start' })}>
                {h.title}
              </button>
            ))}
          </div>
        )}
        {outline.length > 1 && (
          <div className="rail-links">
            <strong className="rail-title">On this page</strong>
            {outline.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => document.getElementById('topic-' + c.id)?.scrollIntoView({ block: 'start' })}
              >
                {category(c)}
              </button>
            ))}
          </div>
        )}
        <CompareChapter versions={versions} section={section} current={data} />
        {!agent && node && (
          <div className="rail-block">
            <Link className="link rail-action" to={'/graph?snapshot=' + data.snapshotId + '&node=' + encodeURIComponent(node)}>
              Explore connections <Icon name="out" />
            </Link>
          </div>
        )}
      </aside>
    </div>
  );
}
