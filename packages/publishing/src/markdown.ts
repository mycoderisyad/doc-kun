import { sha256 } from '@doc-kun/contracts';
import type { Block, Reference, View } from './model.js';
import { proseMarkdown } from './prose.js';

const md = (text: string) =>
  text
    .replace(/\s+/g, ' ')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replace(/([\\`*_[\]{}()#+!|~])/g, '\\$1');
const path = (name: string) => name.split('/').map(encodeURIComponent).join('/');
function sources(refs: Reference[]) {
  return refs.map((r) => (r.link ? `[${md(r.text)}](<${r.link}>)` : md(r.text))).join(' · ');
}
function render(block: Block, prefix: string) {
  switch (block.kind) {
    case 'paragraph':
      return [
        block.heading && '### ' + md(block.heading),
        proseMarkdown(block.text, { lead: block.inferred ? '**Inferred** · ' : '' }),
        ...block.limitations.map((t) => '> ' + md(t)),
        sources(block.refs),
      ]
        .filter(Boolean)
        .join('\n\n');
    case 'code': {
      const fence = '\x60'.repeat(Math.max(3, ...Array.from(block.text.matchAll(/`+/g), (m) => m[0].length + 1)));
      const code = [fence + block.language.replace(/[^\w+-]/g, ''), block.text, fence, '', sources(block.refs)].join('\n');
      return block.heading ? '### ' + md(block.heading) + '\n\n' + code : code;
    }
    case 'steps':
      return block.items.map((item, i) => `${i + 1}. ${md(item)}`).join('\n');
    case 'asset':
      return `![${md(block.alt)}](${prefix}${path(block.name)})\n\n${md(block.caption)} · _${md(block.label)}_`;
    case 'graph': {
      const nodes = block.nodes.map((node, i) => {
        const label = node.label.replace(/[^ \p{L}\p{N}._-]/gu, (c) => '#' + c.codePointAt(0) + ';');
        return `  n${i}["${label}"]`;
      });
      const edges = block.edges.map((e) => `  n${e.from} -->|${e.relation} · ${e.status}| n${e.to}`);
      const refs = block.nodes.flatMap((n) => (n.refs.length ? [md(n.label) + ' · ' + sources(n.refs)] : []));
      return ['\x60\x60\x60mermaid', 'flowchart LR', ...nodes, ...edges, '\x60\x60\x60', '', ...refs].join('\n');
    }
  }
}

export interface MarkdownGuide {
  index: string;
  pages: Map<string, string>;
}

const documentText = (lines: Array<string | false | undefined | null>) => lines.filter(Boolean).join('\n\n') + '\n';

export function markdown(v: View): MarkdownGuide {
  const pages = new Map<string, string>();
  const header = [
    v.logo && `![${md(v.projectName)}](${path(v.logo)})`,
    '# ' + md(v.title),
    v.draft && '**DRAFT**',
    [v.projectName, v.clientName, v.version, v.generatedAt]
      .filter(Boolean)
      .map((x) => md(x!))
      .join(' · '),
  ];
  const footer = [...v.limitations.map(md), v.supportContact && md(v.supportContact), v.footerText && md(v.footerText)];
  const titles = v.chapters.map((c) => (c.draft ? 'DRAFT · ' : '') + md(c.title));
  const chapters = v.chapters.map((chapter, i) => {
    const notes = new Map<string, number>();
    const blocks = chapter.blocks.map((block) => {
      if (chapter.blocks.length > 45 || block.kind !== 'paragraph') return render(block, '../');
      const note = [...block.limitations.map(md), sources(block.refs)].filter(Boolean).join(' · ');
      if (!note) return render(block, '../');
      if (!notes.has(note)) notes.set(note, notes.size + 1);
      const text = render({ ...block, refs: [], limitations: [] }, '../');
      // A note mark after a code fence, list or table would join its last line.
      const glue = /(?:\x60{3,}|\|)$|(?:^|\n)(?:- |\d+\. )[^\n]*$/.test(text) ? '\n\n' : ' ';
      return text + glue + '[' + notes.get(note) + ']';
    });
    if (notes.size)
      blocks.push('## Sources and limitations\n\n' + [...notes].map(([note, n]) => n + '. ' + note).join('\n'));
    const parts: string[][] = [[]];
    let lines = 0;
    for (const block of blocks) {
      const count = block.split('\n').length + 1;
      if (lines && lines + count > 400) {
        parts.push([]);
        lines = 0;
      }
      parts.at(-1)!.push(block);
      lines += count;
    }
    const slug = chapter.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, 64)
      .replace(/^-|-$/g, '');
    const stem = String(i + 1).padStart(3, '0') + '-' + (slug || 'section');
    return parts.map((part, j) => ({
      name: stem + (parts.length > 1 ? '-' + (j + 1) : '') + '.md',
      title: titles[i]! + (parts.length > 1 ? ` · ${j + 1}/${parts.length}` : ''),
      part,
    }));
  });
  if (v.chapters.filter((c) => c.blocks.length).length <= 1 && chapters.every((parts) => parts.length === 1)) {
    const body = v.chapters.flatMap((c, i) => ['## ' + titles[i], ...c.blocks.map((block) => render(block, ''))]);
    return { index: documentText([...header, ...body, ...footer]), pages };
  }

  const sections = chapters.flat();
  const links: string[] = [];
  for (const [i, section] of sections.entries()) {
    const previous = sections[i - 1];
    const next = sections[i + 1];
    const nav = [previous && `[Previous](${previous.name})`, '[Contents](../index.md)', next && `[Next](${next.name})`]
      .filter(Boolean)
      .join(' · ');
    const name = 'sections/' + section.name;
    links.push(`- [${section.title}](${name})`);
    pages.set(name, documentText([nav, '# ' + section.title, ...header.slice(2), ...section.part, ...footer, nav]));
  }
  // Export identity is the entry file hash. Bind it to every page, including body-only changes.
  const digest = sha256(JSON.stringify([...pages].map(([name, text]) => [name, sha256(text)])));
  const index = documentText([...header, '## Contents', links.join('\n'), ...footer, `<!-- sections: ${digest} -->`]);
  return { index, pages };
}
