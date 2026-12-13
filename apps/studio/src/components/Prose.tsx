import type { ReactNode } from 'react';
import { parseProse, type Inline } from '@doc-kun/contracts/prose';

function InlineParts({ parts }: { parts: Inline[] }) {
  return (
    <>
      {parts.map((p, i) => {
        switch (p.kind) {
          case 'text':
            return <span key={i}>{p.text}</span>;
          case 'code':
            return <code key={i}>{p.text}</code>;
          case 'strong':
            return <strong key={i}>{p.text}</strong>;
          case 'link':
            return (
              <a key={i} className="prose-link" href={p.href} target="_blank" rel="noopener noreferrer">
                {p.text}
              </a>
            );
        }
      })}
    </>
  );
}

/**
 * A documentation paragraph as the exports print it: links open in a new tab, a sentence that
 * introduces a command shows the command in a code box, lists and tables keep their shape.
 * `tail` (the evidence button) follows the last line of text.
 */
export function Prose({ text, tail }: { text: string; tail?: ReactNode }) {
  const blocks = parseProse(text);
  return (
    <>
      {blocks.map((b, i) => {
        const end = i === blocks.length - 1 ? tail : null;
        switch (b.kind) {
          case 'paragraph':
            return (
              <p key={i}>
                <InlineParts parts={b.inline} />
                {end && <> {end}</>}
              </p>
            );
          case 'command':
            return (
              <div key={i}>
                <p>
                  <InlineParts parts={b.lead} />
                  {end && <> {end}</>}
                </p>
                <div className="code">
                  <pre>{b.command}</pre>
                </div>
              </div>
            );
          case 'list': {
            const items = b.items.map((item, j) => (
              <li key={j}>
                <InlineParts parts={item} />
                {j === b.items.length - 1 && end && <> {end}</>}
              </li>
            ));
            return b.ordered ? <ol key={i}>{items}</ol> : <ul key={i}>{items}</ul>;
          }
          case 'table':
            return (
              <div key={i}>
                <div className="prose-table">
                  <table>
                    <thead>
                      <tr>
                        {b.head.map((cell, j) => (
                          <th key={j}>
                            <InlineParts parts={cell} />
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {b.rows.map((row, r) => (
                        <tr key={r}>
                          {row.map((cell, j) => (
                            <td key={j}>
                              <InlineParts parts={cell} />
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {end && <p className="prose-note">{end}</p>}
              </div>
            );
        }
      })}
    </>
  );
}
