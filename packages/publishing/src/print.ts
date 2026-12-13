import { dataUri, type Images } from './assets.js';
import { fontFaces } from './fonts.js';
import { escape, hash } from './html.js';
import type { Block, Diagram, Reference, View } from './model.js';
import { proseHtml } from './prose.js';

type Asset = Extract<Block, { kind: 'asset' }>;
type Note = { limitations: string[]; refs: Reference[] };

const copy = (id: boolean) =>
  id
    ? {
        contents: 'Daftar isi',
        scope: 'Cakupan dan batasan',
        reading: 'Cara membaca panduan ini',
        notes: 'Angka kecil di akhir kalimat merujuk ke daftar sumber di akhir setiap bab.',
        inferred: 'Tanda bintang (*) menandai pernyataan yang disimpulkan dari teks sumber atau pengujian, bukan dari perilaku yang dijalankan.',
        sources: 'Sumber dan batasan',
        version: 'Versi',
        commit: 'Commit',
        date: 'Dibuat',
        client: 'Klien',
        status: 'Status',
        from: 'Dari',
        relation: 'Hubungan',
        to: 'Ke',
        node: 'Simpul',
        source: 'Sumber',
      }
    : {
        contents: 'Contents',
        scope: 'Scope and limitations',
        reading: 'How to read this guide',
        notes: 'Small numbers at the end of a statement point to the source list that closes each chapter.',
        inferred: 'An asterisk (*) marks a statement inferred from source or test text rather than from executed behavior.',
        sources: 'Sources and limitations',
        version: 'Version',
        commit: 'Commit',
        date: 'Generated',
        client: 'Client',
        status: 'Status',
        from: 'From',
        relation: 'Relationship',
        to: 'To',
        node: 'Node',
        source: 'Source',
      };

/** A CSS string literal. Everything outside a small safe set becomes a hex escape. */
export const cssString = (text: string) =>
  '"' +
  Array.from(text, (c) => (/[A-Za-z0-9 .,_-]/.test(c) ? c : '\\' + c.codePointAt(0)!.toString(16) + ' ')).join('') +
  '"';

function longDate(iso: string, locale: string) {
  try {
    return new Intl.DateTimeFormat(locale.replace(/_/g, '-'), { dateStyle: 'long', timeZone: 'UTC' }).format(
      new Date(iso),
    );
  } catch {
    return iso.slice(0, 10);
  }
}

const sheet = `
:root{--ink:#131211;--copy:#34322f;--muted:#6b6864;--rule:#e4e2de;--rule-strong:#cfccc7;--wash:#f6f5f3;--paper:#fff;--warn:#8a4b00}
*{box-sizing:border-box}
html{print-color-adjust:exact;-webkit-print-color-adjust:exact}
body{margin:0;background:var(--paper);color:var(--copy);font:400 10.5pt/1.6 Geist,system-ui,sans-serif;overflow-wrap:anywhere}
h1,h2,h3{color:var(--ink);margin:0;text-wrap:balance}
p{margin:0 0 3mm;max-width:128mm;widows:3;orphans:3}
a{color:inherit;text-decoration:none}
code,pre,.mono{font-family:"Geist Mono",ui-monospace,monospace}
p code,li code{font-size:.88em;background:var(--wash);border-radius:3pt;padding:.6pt 2.6pt}
img{max-width:100%}
.draft{display:inline-block;font:600 7.5pt/1.5 Geist,sans-serif;letter-spacing:0;color:var(--warn);border:1px solid currentColor;border-radius:3pt;padding:0 1.8mm;vertical-align:middle}

.cover{height:248mm;display:flex;flex-direction:column;break-after:page}
.cover-top{display:flex;align-items:center;justify-content:space-between;gap:8mm;min-height:18mm;font:500 11pt/1.3 Geist,sans-serif;color:var(--ink)}
.cover-top img{max-height:18mm;max-width:60mm}
.cover-main{margin-top:44mm}
.cover-main::before{content:"";display:block;width:14mm;border-top:1.6mm solid var(--accent);margin-bottom:9mm}
.cover h1{font:600 34pt/1.1 Geist,sans-serif;letter-spacing:-.022em;max-width:150mm;white-space:pre-wrap}
.cover h1 span{color:var(--muted)}
.cover dl{display:flex;flex-wrap:wrap;gap:5mm 16mm;margin:auto 0 0;padding-top:6mm;border-top:1px solid var(--rule-strong)}
.cover dt{font-size:8pt;color:var(--muted)}
.cover dd{margin:0;font:500 10.5pt/1.4 Geist,sans-serif;color:var(--ink);font-variant-numeric:tabular-nums}

.front{break-after:page}
.front h2,article>h2{font:600 20pt/1.2 Geist,sans-serif;letter-spacing:-.015em}
.front h2{margin-bottom:6mm}
.toc{list-style:none;margin:0;padding:0;border-top:1px solid var(--rule)}
.toc li{break-inside:avoid;border-bottom:1px solid var(--rule)}
.toc a{display:grid;grid-template-columns:9mm 1fr 10mm;align-items:baseline;gap:2mm;padding:1.5mm 0;font-size:10pt;line-height:1.45;color:var(--ink)}
.toc .n,.toc .pg{color:var(--muted);font-variant-numeric:tabular-nums}
.toc .pg{text-align:right}
.about{margin-top:12mm;font-size:10pt;line-height:1.55;break-inside:avoid}
.about h3{font:600 13pt/1.3 Geist,sans-serif;letter-spacing:-.008em;margin:8mm 0 2.5mm}
.about h3:first-child{margin-top:0}
.about p{margin-bottom:1.8mm}

/* A chapter that fits what is left of the page follows the previous one; any other opens a page. */
article{break-inside:avoid;margin-top:15mm}
article:first-child{margin-top:0}
article>h2{display:grid;grid-template-columns:auto minmax(0,1fr);column-gap:4mm;padding-bottom:5mm;margin-bottom:7mm;border-bottom:1px solid var(--rule);break-after:avoid}
article>h2::before{content:attr(data-n);color:var(--muted);font-weight:500;font-variant-numeric:tabular-nums}
article>h2 .draft{margin-left:3mm}
article h3{font:600 12pt/1.3 Geist,sans-serif;margin:8mm 0 2.5mm;break-after:avoid}
article>h2+h3{margin-top:0}
sup{font:500 7pt/0 Geist,sans-serif;color:var(--muted);margin-left:.8pt;font-variant-numeric:tabular-nums}
.limit{font-size:8.5pt;color:var(--muted)}

.code,.graph{margin:5mm 0;border:1px solid var(--rule);border-radius:6pt;overflow:hidden;-webkit-box-decoration-break:clone;box-decoration-break:clone}
.code figcaption{font:400 7.5pt/1.4 "Geist Mono",monospace;color:var(--muted);padding:1.8mm 3.5mm;background:var(--wash);border-bottom:1px solid var(--rule);break-after:avoid}
.code pre{margin:0;padding:3.5mm;font-size:8pt;line-height:1.5;color:var(--ink);white-space:pre-wrap;overflow-wrap:anywhere;tab-size:2}
.code .l{display:block}
.cmd{margin:2.5mm 0 5mm;padding:3mm 3.5mm;border:1px solid var(--rule);border-radius:6pt;background:var(--wash);font-size:8.5pt;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere;break-inside:avoid}
article ul,article ol:not(.steps){margin:2mm 0 4mm;padding-left:5mm}
article li{margin:1mm 0}
.table{margin:4mm 0 5mm;border:1px solid var(--rule);border-radius:6pt;overflow:hidden}
.table table{width:100%;border-collapse:collapse;font-size:8.5pt;line-height:1.45}
.table th{text-align:left;font-weight:600;background:var(--wash);padding:1.8mm 3mm;border-bottom:1px solid var(--rule)}
.table td{padding:1.8mm 3mm;border-bottom:1px solid var(--rule);vertical-align:top}
.table tr{break-inside:avoid}
.table tr:last-child td{border-bottom:0}

.graph{font-size:8.5pt;line-height:1.45}
.graph table{width:100%;border-collapse:collapse;table-layout:fixed}
.graph+.graph{margin-top:-1mm}
.graph th{text-align:left;font:500 7.5pt/1.4 Geist,sans-serif;color:var(--muted);background:var(--wash);padding:1.6mm 3.5mm;border-bottom:1px solid var(--rule)}
.graph td{padding:1.7mm 3.5mm;border-bottom:1px solid var(--rule);vertical-align:top;color:var(--ink)}
.graph tr{break-inside:avoid}
.graph tr:last-child td{border-bottom:0}
.graph .mono{font-size:7.5pt;color:var(--muted)}
.graph .st{color:var(--muted);white-space:nowrap}
.graph .st::before{content:"";display:inline-block;width:6mm;margin:0 2mm .9mm 2.5mm;border-top:1.1pt solid currentColor;vertical-align:middle}
.graph .inferred::before{border-top-style:dashed}
.graph .unverified::before{border-top-style:dotted}

.steps{list-style:none;counter-reset:step;margin:2mm 0 6mm;padding:0}
.steps>li{counter-increment:step;display:grid;grid-template-columns:10mm minmax(0,1fr);padding:3mm 0;border-bottom:1px solid var(--rule);break-inside:avoid}
.steps>li:first-child{padding-top:0}
.steps>li:last-child{border-bottom:0}
.steps>li::before{content:counter(step);width:6mm;height:6mm;border-radius:50%;background:var(--ink);color:var(--paper);font:600 8pt/6mm Geist,sans-serif;text-align:center;font-variant-numeric:tabular-nums}
.steps p{margin:0;color:var(--ink);break-after:avoid}
.steps .shot{margin:3.5mm 0 1mm}
.steps .shot img{max-height:84mm}
.shot{margin:6mm 0;break-inside:avoid}
.shot img{display:block;max-height:150mm;border:1px solid var(--rule);border-radius:4pt}
.shot figcaption{margin-top:2mm;font-size:8.5pt;line-height:1.45;color:var(--copy)}
.shot figcaption small{display:block;font-size:7.5pt;color:var(--muted)}

.notes{margin-top:9mm;padding-top:4.5mm;border-top:1px solid var(--rule)}
.notes h3{font:600 9pt/1.3 Geist,sans-serif;margin:0 0 3mm}
.notes ol,.notes p{font-size:8pt;line-height:1.45}
.notes p{display:grid;grid-template-columns:7mm minmax(0,1fr);max-width:none;margin:0 0 1.4mm}
/* Two columns read across, so a page break never reorders the list. An entry is one line of inline boxes, which cannot split. */
.notes ol{list-style:none;margin:3mm 0 0;padding:0;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));column-gap:9mm}
.notes h3+ol{margin-top:0}
.notes ol.one{grid-template-columns:minmax(0,1fr)}
.notes li{margin-bottom:1.8mm}
.notes li>*{display:inline-block;vertical-align:top}
.notes li>.k{width:7mm}
.notes li>div{width:calc(100% - 7mm)}
.notes .k{color:var(--muted);font-variant-numeric:tabular-nums}
.notes li div span{display:block}
.notes .mono{font-size:7.5pt;color:var(--muted)}
.notes .k i{font-style:normal;font-size:.82em;vertical-align:super;line-height:0;margin-left:.6pt}
.end{margin-top:11mm;padding-top:4.5mm;border-top:1px solid var(--rule);font-size:8.5pt;color:var(--muted)}
.end p{margin-bottom:1.5mm}
`;

/** A wrapped code line continues two characters past its own indentation, up to this depth. */
const maxIndent = 24;
const indents = Array.from(
  { length: maxIndent + 1 },
  (_, n) => `.in${n}{padding-left:${n + 2}ch;text-indent:-${n + 2}ch}`,
).join('');

/** The guide name without the project it starts with, or nothing when the title is not built that way. */
const guideName = (v: View) =>
  v.title.startsWith(v.projectName + ' ') && v.title.length > v.projectName.length + 1
    ? v.title.slice(v.projectName.length + 1)
    : '';

/**
 * Page geometry and the running header and footer, drawn in the page margin boxes.
 * Every page keeps the same margins: a first page with its own margins makes Chromium
 * write the next heading twice into the tagged structure, and so into the bookmarks.
 */
function pageRules(v: View) {
  const box = (content: string, extra = '') => `{content:${content};font:400 7.5pt/1.3 Geist,sans-serif;color:#6b6864;${extra}}`;
  const boxes = ['top-left', 'top-center', 'top-right', 'bottom-left', 'bottom-right'];
  const none = boxes.map((b) => `@${b}{content:none}`).join('');
  const head = 'vertical-align:bottom;padding-bottom:9mm';
  const guide = guideName(v);
  return `@page{size:A4;margin:25mm 24mm 23mm;
@top-left${box(cssString(guide ? v.projectName : v.title), head)}
@top-center${box(v.draft ? cssString('DRAFT') : '""', head + ';font-weight:600;color:#8a4b00')}
@top-right${box(cssString(guide), head)}
@bottom-left${box(cssString(v.footerText ?? v.version), 'vertical-align:top;padding-top:8mm')}
@bottom-right${box('counter(page) " / " counter(pages)', 'vertical-align:top;padding-top:8mm;font-variant-numeric:tabular-nums')}}
@page:first{${none}}
`;
}

/** The print document: cover, contents with page slots, chapters, closing notes. Light only. */
export function printHtml(v: View, images: Images) {
  const id = v.locale.startsWith('id');
  const t = copy(id);
  const draft = '<span class="draft">DRAFT</span>';
  const image = (name: string, alt: string) => `<img src="${dataUri(name, images.get(name)!)}" alt="${escape(alt)}">`;
  const prose = (text: string) => escape(text).replace(/`([^`]+)`/g, '<code>$1</code>');

  const figure = (b: Asset, attached = false) => {
    // Beside its step the caption would repeat the instruction, so only a result is named.
    const caption = attached && !b.result ? '' : escape(b.caption);
    return `<figure class="shot">${image(b.name, b.alt)}<figcaption>${caption}<small>${escape(b.label)}</small></figcaption></figure>`;
  };

  function graph(g: Diagram) {
    const row = (cells: string[]) => '<tr>' + cells.map((c) => '<td>' + c + '</td>').join('') + '</tr>';
    const head = (cells: string[]) => '<thead><tr>' + cells.map((c) => '<th>' + c + '</th>').join('') + '</tr></thead>';
    const label = (i: number) => escape(g.nodes[i]!.label);
    const nodes = g.nodes.map((n) =>
      row([escape(n.label), ...(v.developer ? ['<span class="mono">' + escape(n.refs[0]?.text ?? '') + '</span>'] : [])]),
    );
    const edges = g.edges.map((e) =>
      row([
        label(e.from),
        escape(e.relation.replace(/_/g, ' ')) + `<span class="st ${e.status}">${e.status}</span>`,
        label(e.to),
      ]),
    );
    const table = (columns: string[], rows: string[]) =>
      '<figure class="graph"><table>' + head(columns) + '<tbody>' + rows.join('') + '</tbody></table></figure>';
    return (
      table([t.node, ...(v.developer ? [t.source] : [])], nodes) +
      (edges.length ? table([t.from, t.relation, t.to], edges) : '')
    );
  }

  // Each source line is its own block so a wrapped line hangs under its own indentation.
  const codeLines = (text: string) =>
    text
      .replace(/\n$/, '')
      .split('\n')
      .map((line) => {
        const depth = Math.min(maxIndent, /^[ \t]*/.exec(line)![0].replace(/\t/g, '  ').length);
        return `<span class="l in${depth}">${escape(line) || ' '}</span>`;
      })
      .join('');

  /** a, b … z, aa, ab … */
  const letter = (n: number): string => (n < 26 ? '' : letter(Math.floor(n / 26) - 1)) + String.fromCharCode(97 + (n % 26));

  function chapterBody(blocks: Block[]) {
    const notes = new Map<string, { n: number; note: Note }>();
    const mark = (note: Note, inferred: boolean) => {
      const key = [...note.limitations, ...note.refs.map((r) => r.text)].join(' · ');
      if (!key) return inferred ? '<sup>*</sup>' : '';
      if (!notes.has(key)) notes.set(key, { n: notes.size + 1, note });
      return '<sup>' + notes.get(key)!.n + (inferred ? '*' : '') + '</sup>';
    };
    let body = '';
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i]!;
      switch (b.kind) {
        case 'paragraph': {
          if (b.heading) body += '<h3>' + escape(b.heading) + '</h3>';
          if (v.developer) body += proseHtml(b.text, { tail: mark(b, b.inferred), codeClass: 'cmd' });
          else
            body +=
              proseHtml(b.text, { codeClass: 'cmd' }) + b.limitations.map((l) => '<p class="limit">' + escape(l) + '</p>').join('');
          break;
        }
        case 'code': {
          const source = b.refs.map((r) => escape(r.text)).join(' · ');
          if (b.heading) body += '<h3>' + escape(b.heading) + '</h3>';
          body += `<figure class="code">${source ? '<figcaption>' + source + '</figcaption>' : ''}<pre><code>${codeLines(b.text)}</code></pre></figure>`;
          break;
        }
        case 'steps': {
          // Captures that follow a step list and name one of its steps are set beside that step.
          const shots = new Map<number, Asset[]>();
          for (let next = blocks[i + 1]; next?.kind === 'asset' && next.step && b.numbers.includes(next.step); next = blocks[i + 1]) {
            shots.set(next.step, [...(shots.get(next.step) ?? []), next]);
            i++;
          }
          body +=
            '<ol class="steps">' +
            b.items
              .map(
                (text, at) =>
                  '<li><div><p>' +
                  prose(text) +
                  '</p>' +
                  (shots.get(b.numbers[at]!) ?? []).map((s) => figure(s, true)).join('') +
                  '</div></li>',
              )
              .join('') +
            '</ol>';
          break;
        }
        case 'graph':
          body += graph(b);
          break;
        case 'asset':
          body += figure(b);
          break;
      }
    }
    if (!notes.size) return body;
    // A limitation shared by many sources is printed once and cited by letter.
    const limits = new Map<string, string>();
    for (const { note } of notes.values())
      for (const l of note.limitations) if (!limits.has(l)) limits.set(l, letter(limits.size));
    return (
      body +
      `<section class="notes"><h3>${t.sources}</h3>` +
      [...limits].map(([text, key]) => `<p><span class="k">${key}</span><span>${escape(text)}</span></p>`).join('') +
      // A short list keeps one column so a source line is not wrapped for nothing.
      (notes.size < 4 ? '<ol class="one">' : '<ol>') +
      [...notes.values()]
        .map(
          ({ n, note }) =>
            `<li><span class="k">${n}${note.limitations.length ? '<i>' + note.limitations.map((l) => limits.get(l)).join(',') + '</i>' : ''}</span><div>` +
            note.refs.map((r) => '<span class="mono">' + escape(r.text) + '</span>').join('') +
            '</div></li>',
        )
        .join('') +
      '</ol></section>'
    );
  }

  const chapters = v.chapters
    .map(
      (c, i) =>
        `<article id="${c.anchor}"><h2 data-n="${i + 1}"><span>${escape(c.title)}${c.draft ? ' ' + draft : ''}</span></h2>${chapterBody(c.blocks)}</article>`,
    )
    .join('');

  const guide = guideName(v);
  const title = guide ? '<span>' + escape(v.projectName) + ' </span><br>' + escape(guide) : escape(v.title);
  const split = Boolean(guide);
  const meta = [
    [t.version, v.version],
    ...(v.commit ? [[t.commit, v.commit]] : []),
    [t.date, longDate(v.generatedAt, v.locale)],
    ...(v.clientName ? [[t.client, v.clientName]] : []),
    ...(v.draft ? [[t.status, 'DRAFT']] : []),
  ]
    .map(([k, value]) => `<div><dt>${k}</dt><dd>${escape(value!)}</dd></div>`)
    .join('');
  const cover =
    '<section class="cover"><div class="cover-top">' +
    (v.logo ? image(v.logo, v.projectName) : '') +
    (split && v.logo ? '' : '<span>' + (split ? '' : escape(v.projectName)) + '</span>') +
    '</div><div class="cover-main"><h1>' +
    title +
    '</h1></div><dl>' +
    meta +
    '</dl></section>';

  const toc =
    v.chapters.length > 1
      ? `<h2>${t.contents}</h2><ol class="toc">` +
        v.chapters
          .map(
            (c, i) =>
              `<li><a href="#${c.anchor}"><span class="n">${i + 1}</span><span>${escape(c.title)}</span><span class="pg" data-page="${c.anchor}"></span></a></li>`,
          )
          .join('') +
        '</ol>'
      : '';
  const about = v.developer
    ? '<section class="about">' +
      (v.limitations.length
        ? `<h3>${t.scope}</h3>` + v.limitations.map((l) => '<p>' + escape(l) + '</p>').join('')
        : '') +
      `<h3>${t.reading}</h3><p>${t.notes}</p><p>${t.inferred}</p></section>`
    : '';
  const front = toc || about ? '<section class="front">' + toc + about + '</section>' : '';
  const end = [...(v.developer ? [] : v.limitations), v.supportContact, v.footerText]
    .filter(Boolean)
    .map((line) => '<p>' + escape(line!) + '</p>')
    .join('');

  const styles = `:root{--accent:${v.accentColor ?? '#131211'}}\n` + fontFaces() + pageRules(v) + sheet + indents;
  const csp = `default-src 'none'; base-uri 'none'; form-action 'none'; img-src data:; font-src data:; style-src ${hash(styles)}; script-src 'none'`;
  return `<!doctype html><html lang="${escape(v.locale)}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<title>${escape(v.title)}</title><style>${styles}</style></head>
<body>${cover}${front}<main>${chapters}${end ? '<footer class="end">' + end + '</footer>' : ''}</main></body></html>`;
}
