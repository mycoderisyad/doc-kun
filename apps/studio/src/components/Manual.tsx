import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import type { ManualPreview } from '@doc-kun/contracts';
import { api } from '../api';

export function Manual({ snapshotId }: { snapshotId: string }) {
  const [book, setBook] = useState<ManualPreview>();
  const [failed, setFailed] = useState(false);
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
