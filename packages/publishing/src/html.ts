import { createHash } from 'node:crypto';
import type { Block, Diagram, Reference, View } from './model.js';
import { css, script } from './site.js';
import { proseHtml } from './prose.js';
import { proseText } from '@doc-kun/contracts';

export const escape = (s: string) =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
export const hash = (s: string) => "'sha256-" + createHash('sha256').update(s).digest('base64') + "'";
const draft = '<mark>DRAFT</mark>';

function sources(refs: Reference[], inspect = false) {
  return refs
    .map((r) => {
      const text = escape(r.text);
      const ref =
        !inspect && r.excerpt ? `<details><summary>${text}</summary><pre>${escape(r.excerpt)}</pre></details>` : text;
      return `<div class="refs">${ref}</div>${inspect && r.excerpt ? '<pre>' + escape(r.excerpt) + '</pre>' : ''}`;
    })
    .join('');
}
function graph(g: Diagram, v: View) {
  const node = (n: Diagram['nodes'][number], key: number) =>
    `<a data-node="${key}" href="#${n.target}">${escape(n.label)}</a>`;
  const panels = !v.developer
    ? ''
    : g.nodes
        .map((n, i) => `<template data-panel="${i}"><h3>${escape(n.label)}</h3>${sources(n.refs, true)}</template>`)
        .join('');
  const endpoint = (i: number) => node(g.nodes[i]!, i);
  const links = g.edges
    .map(
      (e) =>
        `<div class="edge ${e.status}">${endpoint(e.from)}<small>${escape(e.relation)} · ${e.status} →</small>${endpoint(e.to)}</div>`,
    )
    .join('');
  const list = `<details><summary>${v.locale.startsWith('id') ? 'Daftar simpul' : 'Node list'}</summary><ul>${g.nodes.map((n, i) => '<li>' + node(n, i) + '</li>').join('')}</ul></details>`;
  return `<figure class="graph"><div class="nodes">${g.nodes.map(node).join('')}</div>${links}${list}${panels}</figure>`;
}

/** The offline HTML site. Print has its own document in print.ts. */
export function html(v: View) {
  const id = v.locale.startsWith('id');
  const image = (name: string, alt: string) =>
    `<img src="${name.split('/').map(encodeURIComponent).join('/')}" alt="${escape(alt)}">`;
  function render(b: Block) {
    switch (b.kind) {
      case 'paragraph': {

        const notes = b.limitations.map((t) => '<small>' + escape(t) + '</small>').join(' ') + sources(b.refs);
        const detail = !notes
          ? notes
          : '<details class="source"><summary>' +
              (id ? 'Sumber dan batasan' : 'Sources and limitations') +
              '</summary>' +
              notes +
              '</details>';
        return (
          (b.heading ? '<h3>' + escape(b.heading) + '</h3>' : '') +
          proseHtml(b.text, { lead: b.inferred ? '<strong>Inferred</strong> · ' : '' }) +
          detail
        );
      }
      case 'code':
        return `${b.heading ? '<h3>' + escape(b.heading) + '</h3>' : ''}<pre data-language="${escape(b.language)}"><code>${escape(b.text)}</code></pre>${sources(b.refs)}`;
      case 'steps':
        return '<ol>' + b.items.map((t) => '<li>' + escape(t) + '</li>').join('') + '</ol>';
      case 'graph':
        return graph(b, v);
      case 'asset':
        return `<figure>${image(b.name, b.alt)}<figcaption>${escape(b.caption)} · ${escape(b.label)}</figcaption></figure>`;
    }
  }
  const styles = `:root{--accent:${v.accentColor ?? '#09786c'}}
` + css;
  // Only include selected text. Inline JSON avoids file:// fetches and never includes raw records.
  const index = v.chapters.map((c) =>
    [
      c.title,
      ...c.blocks.flatMap((b) => {
        switch (b.kind) {
          case 'code':
            return [b.heading ?? '', b.text];
          case 'paragraph':
            return [b.heading ?? '', proseText(b.text)];
          case 'steps':
            return b.items;
          case 'asset':
            return [b.alt, b.caption, b.label];
          case 'graph':
            return b.nodes.map((n) => n.label);
        }
      }),
    ]
      .join(' ')
      .toLowerCase(),
  );
  const js =
    'const index = ' +
    JSON.stringify(index).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e').replaceAll('&', '\\u0026') +
    ';' +
    script;
  const csp = `default-src 'none'; base-uri 'none'; form-action 'none'; img-src 'self'; style-src ${hash(styles)}; script-src ${hash(js)}`;
  const title = escape(v.title),
    brand = escape(v.projectName);
  const version = escape(v.version);
  const options = v.versions
    .map(
      (o) => `<option value="${escape(o.href)}"${o.label === v.version ? ' selected' : ''}>${escape(o.label)}</option>`,
    )
    .join('');
  const select = options
    ? `<label>${id ? 'Versi' : 'Version'}<select>${v.versions.some((o) => o.label === v.version) ? '' : '<option value="">' + version + '</option>'}${options}</select></label>`
    : '';
  const nav = v.chapters.map((c) => `<a href="#${c.anchor}">${escape(c.title)}</a>`).join('');
  const sidebar = `<aside><button type="button" id="theme">${id ? 'Ganti tema' : 'Switch theme'}</button>${select}<label>${id ? 'Cari' : 'Search'}<input type="search"></label><nav>${nav}</nav>${v.developer ? '<div id="evidence" aria-live="polite" hidden></div>' : ''}</aside>`;
  const chapters = v.chapters
    .map(
      (c) =>
        `<article id="${c.anchor}" tabindex="-1"><h2>${c.draft ? draft + ' ' : ''}${escape(c.title)}</h2>${c.blocks.map(render).join('')}</article>`,
    )
    .join('');
  const footer = [...v.limitations, v.supportContact, v.footerText]
    .filter(Boolean)
    .map((t) => '<p>' + escape(t!) + '</p>')
    .join('');
  return `<!doctype html><html lang="${escape(v.locale)}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><style>${styles}</style></head>
<body><header id="top">${v.logo ? image(v.logo, v.projectName) : ''}
<div><a href="#top">${brand}</a><span id="current"></span></div>
<h1>${title}</h1>${v.draft ? draft : ''}
${v.clientName ? '<p>' + escape(v.clientName) + '</p>' : ''}
<p>${version} · ${escape(v.generatedAt.slice(0, 10))}</p></header>
<div class="layout">${sidebar}<main>
<p id="empty" role="status" hidden>${id ? 'Tidak ada hasil' : 'No results'}</p>${chapters}${footer ? '<footer>'+footer+'</footer>' : ''}
</main></div><script>${js}</script></body></html>`;
}
