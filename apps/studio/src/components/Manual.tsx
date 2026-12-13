import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import type { ExportRecord, ManualPreview } from '@doc-kun/contracts';
import { api } from '../api';

export function Manual({ snapshotId }: { snapshotId: string }) {
  const [book, setBook] = useState<ManualPreview>();
  const [failed, setFailed] = useState(false);
  const [files, setFiles] = useState<ExportRecord[]>([]);
  useEffect(() => {
    let live = true;
    void api
      .fetchExports(snapshotId)
      .then(({ exports }) => {
        if (!live) return;
        // Newest first: keep the latest published file per format.
        const latest = new Map<string, ExportRecord>();
        for (const e of exports)
          if (e.audience === 'user' && e.state === 'published' && (e.format === 'pdf' || e.format === 'docx') && !latest.has(e.format))
            latest.set(e.format, e);
        setFiles([...latest.values()]);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [snapshotId]);
  useEffect(() => {
    let live = true;
    void api
      .fetchManual(snapshotId)
      .then((result) => {
        if (live) setBook(result);
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [snapshotId]);
  if (failed)
    return (
      <p role="alert" className="callout bad">
        Manual unavailable. Check the capture and publication checks in{' '}
        <Link className="link" to="/visuals">
          Visual Guides
        </Link>
        .
      </p>
    );
  if (!book)
    return (
      <p role="status" className="loading">
        Checking walkthroughs…
      </p>
    );
  if (!book.chapters.length)
    return (
      <article className="reader">
        <h2>No verified walkthroughs for this version</h2>
        <p>
          Choose a walkthrough and approve a local capture. The manual includes steps only after the application passes
          the checks for this version and language.
        </p>
        <Link className="btn primary" to="/generate?audience=user">
          Set up a client manual
        </Link>
      </article>
    );
  return (
    <article className="reader manual">
      <header>
        <h2>{book.title}</h2>
        <div className="reader-meta">
          {book.draft && <span className="tag warn">Draft</span>}
          <span>
            {book.clientName && book.clientName + ' · '}
            {book.locale} · {book.version}
          </span>
          {files.map((f) => (
            <a key={f.id} className="btn sm" href={api.exportDownloadUrl(f.id)} download>
              Download {f.format.toUpperCase()}
            </a>
          ))}
        </div>
      </header>
      {book.chapters.map((chapter, i) => (
        <section key={i}>
          <h3>{chapter.title}</h3>
          <ol>
            {chapter.steps.map((step, j) => (
              <li key={j}>
                {step.text}
                {step.images.map((img) => (
                  <figure key={img.assetId}>
                    <img loading="lazy" src={'/api/assets/' + encodeURIComponent(img.assetId)} alt={img.alt} />
                    <figcaption>
                      {img.phase === 'before' ? 'Before the action' : 'After the action'} · {step.text}
                    </figcaption>
                  </figure>
                ))}
              </li>
            ))}
          </ol>
        </section>
      ))}
    </article>
  );
}
