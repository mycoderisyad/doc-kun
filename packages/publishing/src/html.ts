import { createHash } from 'node:crypto';
import { proseText } from '@doc-kun/contracts';
import type { Block, Diagram, Reference, View } from './model.js';
import { fontFaces } from './fonts.js';
import { proseHtml } from './prose.js';
import { siteCss, script, themeCss } from './site.js';

export const escape = (s: string) =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
export const hash = (s: string) => "'sha256-" + createHash('sha256').update(s).digest('base64') + "'";

const ICONS = {
  menu: 'M2.5 4.5h11M2.5 8h11M2.5 11.5h11',
  sun: 'M8 1.5v1.25M8 13.25v1.25M1.5 8h1.25M13.25 8h1.25M3.4 3.4l.9.9M11.7 11.7l.9.9M12.6 3.4l-.9.9M4.3 11.7l-.9.9M10.75 8a2.75 2.75 0 1 1-5.5 0 2.75 2.75 0 0 1 5.5 0Z',
  moon: 'M13.5 9.6A5.75 5.75 0 0 1 6.4 2.5a5.75 5.75 0 1 0 7.1 7.1Z',
  search: 'M7 12a5 5 0 1 0 0-10 5 5 0 0 0 0 10ZM14 14l-3.4-3.4',
} as const;
/** doc-kun's mark (same file as Studio's favicon), inlined because the site is a single offline file. */
const FAVICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><rect width="256" height="256" rx="56" fill="#0A0A0B"/><g transform="translate(38.4 33.4) scale(0.7)"><path fill="#F5F5F4" d="M24 36H232V76H24Z M24 102H184V142H24Z M24 168H104V208H24Z"/><path fill="#3DDC84" d="M104 174H170V202H104Z"/><path fill="#3DDC84" d="M164 188A32 32 0 1 0 228 188A32 32 0 1 0 164 188Z"/></g></svg>';
const FAVICON_HREF = 'data:image/svg+xml,' + encodeURIComponent(FAVICON_SVG);

const icon = (name: keyof typeof ICONS, cls = '') =>
  `<svg class="icon${cls ? ' ' + cls : ''}" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="${ICONS[name]}"/></svg>`;

/** Sources and limitations of one statement, shown in the evidence panel like Studio's drawer. */
function evidence(refs: Reference[], limitations: string[], inferred: boolean, id: boolean) {
  const status = inferred
    ? `<p class="evidence-status">${id ? 'Interpretasi: rujukan dan literal diperiksa, makna tidak dibuktikan mesin.' : 'Interpretation: references and literals checked, meaning not machine-proven.'}</p>`
    : `<p class="evidence-status">${id ? 'Teramati langsung dari sumber.' : 'Observed directly in the source.'}</p>`;
  const notes = limitations.map((t) => '<p class="evidence-limit">' + escape(t) + '</p>').join('');
  const sources = refs
    .map(
      (r) =>
        `<div class="code"><div class="code-head">${escape(r.text)}</div>${r.excerpt ? '<pre>' + escape(r.excerpt) + '</pre>' : ''}</div>`,
    )
    .join('');
  return status + notes + sources;
}

function graph(g: Diagram, v: View) {
  const node = (n: Diagram['nodes'][number], key: number) =>
    `<a data-node="${key}" href="#${n.target}">${escape(n.label)}</a>`;
  const panels = !v.developer
    ? ''
    : g.nodes
        .map((n, i) => `<template data-panel="${i}"><strong class="rail-title">${escape(n.label)}</strong>${evidence(n.refs, [], false, v.locale.startsWith('id'))}</template>`)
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

/**
 * The offline HTML site. It uses Studio's own stylesheets and markup (top bar, grouped sidebar,
 * one chapter at a time with an "On this page" rail), so a published guide reads like Studio.
 * Print has its own document in print.ts.
 */
export function html(v: View) {
  const id = v.locale.startsWith('id');
  const t = (en: string, ind: string) => (id ? ind : en);
  const image = (name: string, alt: string) =>
    `<img src="${name.split('/').map(encodeURIComponent).join('/')}" alt="${escape(alt)}" loading="lazy">`;

  function chapterBody(anchor: string, blocks: Block[]) {
    const headings: Array<{ id: string; title: string }> = [];
    let n = 0;
    const heading = (title: string | undefined) => {
      if (!title) return '';
      const hid = anchor + '-h' + (headings.length + 1);
      headings.push({ id: hid, title });
      return `<h3 id="${hid}">${escape(title)}</h3>`;
    };
    let body = '';
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i]!;
      switch (b.kind) {
        case 'paragraph': {
          let tail = '';
          if (v.developer && (b.refs.length || b.limitations.length || b.inferred)) {
            n++;
            const note = anchor + '-n' + n;
            tail =
              `<button type="button" class="note-link" data-note="${note}" aria-label="${t('Inspect evidence', 'Periksa bukti')} ${n}">${n}${b.inferred ? '*' : ''}</button>` +
              `<template id="${note}">${evidence(b.refs, b.limitations, b.inferred, id)}</template>`;
          }
          body += heading(b.heading) + proseHtml(b.text, { tail });
          if (!v.developer) body += b.limitations.map((l) => '<p class="limit">' + escape(l) + '</p>').join('');
          break;
        }
        case 'code': {
          const head = [b.language, ...b.refs.map((r) => r.text)].filter(Boolean).map(escape).join(' · ');
          body += heading(b.heading) + `<div class="code"><div class="code-head">${head}</div><pre><code>${escape(b.text)}</code></pre></div>`;
          break;
        }
        case 'steps': {
          // Captures that follow a step list and name one of its steps sit inside that step, as in Studio.
          const shots = new Map<number, string[]>();
          for (let next = blocks[i + 1]; next?.kind === 'asset' && next.step && b.numbers.includes(next.step); next = blocks[i + 1]) {
            shots.set(next.step, [...(shots.get(next.step) ?? []), figure(next)]);
            i++;
          }
          body +=
            '<ol>' +
            b.items.map((text, at) => '<li>' + proseHtml(text) + (shots.get(b.numbers[at]!) ?? []).join('') + '</li>').join('') +
            '</ol>';
          break;
        }
        case 'graph':
          body += graph(b, v);
          break;
        case 'asset':
          body += figure(b);
          break;
      }
    }
    return { body, headings, notes: n };
  }
  function figure(b: Extract<Block, { kind: 'asset' }>) {
    return `<figure>${image(b.name, b.alt)}<figcaption>${escape(b.caption)} · ${escape(b.label)}</figcaption></figure>`;
  }

  const styles = fontFaces() + themeCss() + siteCss + (v.accentColor ? `:root{--accent:${v.accentColor}}` : '');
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
  const csp = `default-src 'none'; base-uri 'none'; form-action 'none'; img-src 'self' data:; font-src data:; style-src ${hash(styles)}; script-src ${hash(js)}`;
  const title = escape(v.title);
  const version = escape(v.version);

  // The current version is the entry that links to this page; older bundles marked it by label.
  const current = (v.versions.find((o) => o.href === 'index.html') ?? v.versions.find((o) => o.label === v.version))?.href;
  const options = v.versions
    .map((o) => `<option value="${escape(o.href)}"${o.href === current ? ' selected' : ''}>${escape(o.label)}</option>`)
    .join('');
  const select = options
    ? `<select class="select sm snapshot-pick" aria-label="${t('Version', 'Versi')}">${current !== undefined ? '' : '<option value="">' + version + '</option>'}${options}</select>`
    : `<span class="topbar-version">${version}</span>`;

  const rendered = v.chapters.map((c) => ({ c, ...chapterBody(c.anchor, c.blocks) }));
  const groups: Array<{ label: string; items: typeof rendered }> = [];
  for (const r of rendered) {
    const g = groups.find((x) => x.label === r.c.group);
    if (g) g.items.push(r);
    else groups.push({ label: r.c.group, items: [r] });
  }
  const shortTitle = (s: string) => s.replace(/^(Feature: |Module |Example · )/, '');
  const nav = groups
    .map(
      (g) =>
        `<div class="nav-group"><h2 class="nav-label">${escape(g.label)}</h2>${g.items
          .map((r) => `<a class="nav-link" href="#${r.c.anchor}" title="${escape(r.c.title)}">${escape(shortTitle(r.c.title))}</a>`)
          .join('')}</div>`,
    )
    .join('');
  const search = `<label class="search">${icon('search')}<input type="search" class="input sm" aria-label="${t('Search this guide', 'Cari di panduan ini')}" placeholder="${t('Search this guide', 'Cari di panduan ini')}"><kbd>Ctrl K</kbd></label>`;

  const reader = v.developer ? 'reader' : 'reader manual';
  const chapters = rendered
    .map(({ c, body, notes }, i) => {
      const prev = rendered[i - 1]?.c;
      const next = rendered[i + 1]?.c;
      const links =
        prev || next
          ? '<nav class="chapter-links">' +
            (prev ? `<a class="previous" href="#${prev.anchor}">${t('Previous', 'Sebelumnya')}<strong>${escape(prev.title)}</strong></a>` : '') +
            (next ? `<a class="next" href="#${next.anchor}">${t('Next', 'Berikutnya')}<strong>${escape(next.title)}</strong></a>` : '') +
            '</nav>'
          : '';
      const meta = c.draft
        ? '<span class="tag warn">Draft</span>'
        : notes
          ? `<span class="num">${notes} ${notes === 1 ? t('reference', 'rujukan') : t('references', 'rujukan')}</span>`
          : '';
      const interpretive = c.blocks.some((b) => b.kind === 'paragraph' && b.inferred)
        ? `<div class="callout interpretation"><p>${t('An asterisk (*) marks an interpretation. Select a reference number to check the source.', 'Tanda bintang (*) menandai interpretasi. Pilih nomor rujukan untuk memeriksa sumbernya.')}</p></div>`
        : '';
      return `<article id="${c.anchor}" class="${reader}${c.group === 'Guide' ? ' guide-body' : ''}" tabindex="-1"${i ? ' hidden' : ''}><header><h2>${escape(c.title)}</h2>${meta ? '<div class="reader-meta">' + meta + '</div>' : ''}</header>${interpretive}${body}${links}</article>`;
    })
    .join('');
  const rail = rendered
    .map(({ c, headings }, i) =>
      headings.length > 1
        ? `<div class="rail-links" data-for="${c.anchor}"${i ? ' hidden' : ''}><strong class="rail-title">${t('On this page', 'Di halaman ini')}</strong>${headings
            .map((h) => `<a href="#${h.id}">${escape(h.title)}</a>`)
            .join('')}</div>`
        : '',
    )
    .join('');
  const footer = [...v.limitations, v.supportContact, v.footerText]
    .filter(Boolean)
    .map((x) => '<p>' + escape(x!) + '</p>')
    .join('');
  const brand = v.logo
    ? `<span class="brand">${image(v.logo, v.projectName)}${escape(v.projectName)}</span>`
    : `<span class="brand"><svg viewBox="0 0 256 256" aria-hidden="true"><rect class="brand-tile" width="256" height="256" rx="70"/><g transform="translate(38.4 33.4) scale(0.7)"><path class="brand-lines" d="M24 36H232V76H24Z M24 102H184V142H24Z M24 168H104V208H24Z"/><path class="brand-evidence" d="M104 174H170V202H104Z M164 188A32 32 0 1 0 228 188A32 32 0 1 0 164 188Z"/></g></svg>${escape(v.projectName)}</span>`;
  const generated = escape(v.generatedAt.slice(0, 10));

  return `<!doctype html><html lang="${escape(v.locale)}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="icon" ${v.logo ? `href="${escape(v.logo.split('/').map(encodeURIComponent).join('/'))}"` : `type="image/svg+xml" href="${FAVICON_HREF}"`}>
<title>${title}</title><style>${styles}</style></head>
<body class="docs-site">
<header class="topbar"><div class="topbar-start"><button type="button" class="icon-btn nav-toggle" aria-label="${t('Open navigation', 'Buka navigasi')}" aria-expanded="false">${icon('menu')}</button>${brand}<span class="crumb"><h1>${title}</h1></span></div>
<div class="topbar-end">${v.draft ? '<span class="tag warn">Draft</span>' : ''}${select}<button type="button" class="icon-btn" id="theme" aria-label="${t('Switch theme', 'Ganti tema')}" title="${t('Switch theme', 'Ganti tema')}">${icon('moon', 'theme-dark')}${icon('sun', 'theme-light')}</button></div></header>
<div class="frame"><aside class="sidebar" aria-label="${t('Chapters', 'Bab')}">${search}<nav aria-label="${t('Documentation sections', 'Bagian dokumentasi')}">${nav}</nav><p class="sidebar-meta">${version}${v.commit ? ' · ' + escape(v.commit) : ''} · ${generated}${v.clientName ? '<br>' + escape(v.clientName) : ''}</p></aside>
<main class="main"><div class="page documentation"><div class="reading"><div class="chapters"><p id="empty" class="empty" role="status" hidden>${t('No chapters match this search.', 'Tidak ada bab yang cocok.')}</p>${chapters}</div>
<aside class="rail" aria-label="${t('Chapter tools', 'Alat bab')}">${rail}${v.developer ? `<div id="evidence" class="rail-block evidence" aria-live="polite" hidden></div>` : ''}</aside></div>
${footer ? '<footer class="site-footer">' + footer + '</footer>' : ''}</div></main></div>
<script>${js}</script></body></html>`;
}
