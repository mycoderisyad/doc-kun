import { parseProse, type Inline } from '@doc-kun/contracts';

const escapeHtml = (s: string) =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

function inlineHtml(parts: Inline[]): string {
  return parts
    .map((p) => {
      switch (p.kind) {
        case 'text':
          return escapeHtml(p.text);
        case 'code':
          return '<code>' + escapeHtml(p.text) + '</code>';
        case 'strong':
          return '<strong>' + escapeHtml(p.text) + '</strong>';
        case 'link':
          return `<a href="${escapeHtml(p.href)}" rel="noopener noreferrer">${escapeHtml(p.text)}</a>`;
      }
    })
    .join('');
}

/**
 * HTML for a documentation paragraph. `lead` is placed before the first paragraph's text (an
 * "Inferred" label), `tail` after the last inline content (a footnote mark).
 */
export function proseHtml(text: string, opts: { lead?: string; tail?: string; codeClass?: string } = {}): string {
  const blocks = parseProse(text);
  const out: string[] = [];
  let lead = opts.lead ?? '';
  blocks.forEach((b, i) => {
    const tail = i === blocks.length - 1 ? (opts.tail ?? '') : '';
    switch (b.kind) {
      case 'paragraph':
        out.push('<p>' + lead + inlineHtml(b.inline) + tail + '</p>');
        break;
      case 'command':
        out.push(
          '<p>' + lead + inlineHtml(b.lead) + '</p>' +
            `<pre${opts.codeClass ? ' class="' + opts.codeClass + '"' : ''}><code>${escapeHtml(b.command)}</code></pre>` +
            (tail ? '<p>' + tail + '</p>' : ''),
        );
        break;
      case 'list': {
        const tag = b.ordered ? 'ol' : 'ul';
        const items = b.items.map((item, j) => '<li>' + (j === 0 ? lead : '') + inlineHtml(item) + (j === b.items.length - 1 ? tail : '') + '</li>');
        out.push(`<${tag}>${items.join('')}</${tag}>`);
        break;
      }
      case 'table': {
        const head = '<thead><tr>' + b.head.map((c) => '<th>' + inlineHtml(c) + '</th>').join('') + '</tr></thead>';
        const rows = b.rows.map((r) => '<tr>' + r.map((c) => '<td>' + inlineHtml(c) + '</td>').join('') + '</tr>').join('');
        out.push((lead ? '<p>' + lead + '</p>' : '') + `<div class="table"><table>${head}<tbody>${rows}</tbody></table></div>` + (tail ? '<p>' + tail + '</p>' : ''));
        break;
      }
    }
    lead = '';
  });
  return out.join('');
}

/** Markdown special characters outside code and links are escaped so text never becomes markup. */
const escapeMd = (text: string) =>
  text
    .replace(/\s+/g, ' ')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replace(/([\\`*_[\]{}()#+!|~])/g, '\\$1');

function fence(code: string, language = '') {
  const ticks = '\x60'.repeat(Math.max(3, ...Array.from(code.matchAll(/`+/g), (m) => m[0].length + 1)));
  return [ticks + language, code, ticks].join('\n');
}

function inlineMd(parts: Inline[], table = false): string {
  return parts
    .map((p) => {
      switch (p.kind) {
        case 'text':
          return escapeMd(p.text);
        case 'code': {
          const ticks = p.text.includes('`') ? '``' : '`';
          const code = table ? p.text.replaceAll('|', '\\|') : p.text;
          return ticks + (ticks.length > 1 ? ' ' + code + ' ' : code) + ticks;
        }
        case 'strong':
          return '**' + escapeMd(p.text) + '**';
        case 'link':
          return `[${escapeMd(p.text)}](<${p.href}>)`;
      }
    })
    .join('');
}

/** Markdown for a documentation paragraph, with code boxes for commands and real tables. */
export function proseMarkdown(text: string, opts: { lead?: string } = {}): string {
  let lead = opts.lead ?? '';
  const out = parseProse(text).map((b) => {
    const prefix = lead;
    lead = '';
    switch (b.kind) {
      case 'paragraph':
        return prefix + inlineMd(b.inline);
      case 'command':
        return prefix + inlineMd(b.lead) + '\n\n' + fence(b.command, 'shell');
      case 'list':
        return (prefix ? prefix + '\n\n' : '') + b.items.map((item, i) => (b.ordered ? `${i + 1}. ` : '- ') + inlineMd(item)).join('\n');
      case 'table': {
        const row = (cells: Inline[][]) => '| ' + cells.map((c) => inlineMd(c, true)).join(' | ') + ' |';
        return (prefix ? prefix + '\n\n' : '') + [row(b.head), '|' + b.head.map(() => ' --- |').join(''), ...b.rows.map(row)].join('\n');
      }
    }
  });
  return out.join('\n\n');
}

export { fence as markdownFence };
