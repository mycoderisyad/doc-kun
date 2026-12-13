import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import type { DocSection } from '@doc-kun/contracts';
import { api, type SectionsResponse, type SnapshotOverview } from '../api';
import { usePage } from './Pager';

function statements(section: DocSection, data: SectionsResponse) {
  return section.claimIds.flatMap((id) => {
    const claim = data.claimsById[id];
    if (!claim) return [];
    const first = data.evidenceById[claim.evidenceIds[0] ?? '']?.locator;
    const ref = first?.path
      ? first.path + (first.lineStart ? ':' + first.lineStart : '')
      : first?.commitSha?.slice(0, 10);
    return [{ key: JSON.stringify([claim.subjectId, claim.statement, claim.status]), claim, ref }];
  });
}

export function CompareChapter({
  section,
  current,
  versions,
}: {
  section: DocSection;
  current: SectionsResponse;
  versions: SnapshotOverview[];
}) {
  const [baseline, setBaseline] = useState('');
  const [data, setData] = useState<SectionsResponse>();
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!baseline) return;
    let live = true;
    void api
      .fetchSections(baseline, section.audience)
      .then((res) => {
        if (live) setData(res);
      })
      .catch(() => {
        if (live) setError(true);
      });
    return () => {
      live = false;
    };
  }, [baseline, section.audience]);
  const prior = data?.sections.find((s) => s.stableKey === section.stableKey);
  const before = prior && data ? statements(prior, data) : [];
  const after = prior ? statements(section, current) : [];
  const beforeKeys = new Set(before.map((row) => row.key));
  const afterKeys = new Set(after.map((row) => row.key));
  const changes = [
    ...before.filter((row) => !afterKeys.has(row.key)).map((row) => ({ ...row, label: 'Comparison only' })),
    ...after.filter((row) => !beforeKeys.has(row.key)).map((row) => ({ ...row, label: 'Current only' })),
  ];
  const page = usePage(changes, 'Chapter changes', baseline, 5);
  if (versions.length < 2) return null;
  return (
    <div className="compare rail-block">
      <label className="field">
        Compare chapter
        <select
          className="select sm"
          value={baseline}
          onChange={(e) => {
            setData(undefined);
            setError(false);
            setBaseline(e.target.value);
          }}
        >
          <option value="">Choose a version</option>
          {versions
            .filter((v) => v.snapshot.id !== current.snapshotId)
            .map(({ snapshot: s }) => (
              <option key={s.id} value={s.id}>
                {s.ref ?? 'Local'} · {s.commitSha?.slice(0, 8) ?? s.id.slice(5, 13)}
                {s.dirty && ' · working tree'}
              </option>
            ))}
        </select>
      </label>
      {baseline &&
        (error ? (
          <p role="alert" className="callout bad">
            Could not read the comparison snapshot.
          </p>
        ) : !data ? (
          <p role="status">Reading chapter…</p>
        ) : !prior ? (
          <p>No matching chapter in this version. It may have been renamed or omitted.</p>
        ) : (
          <>
            <p>
              {changes.length
                ? 'Differences in documented statements and verification status.'
                : 'No differences in documented statements or verification status.'}{' '}
              <Link className="link" to="/exports">
                Review change impact
              </Link>
            </p>
            {page.items.map(({ label, claim, ref }) => (
              <p key={label + claim.id}>
                <strong>{label}</strong> · {claim.status} {ref && ' · ' + ref}
                <br />
                {claim.statement}
              </p>
            ))}
            {page.controls}
          </>
        ))}
    </div>
  );
}
