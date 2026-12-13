import {
  Document,
  Packer,
  Paragraph,
  HeadingLevel,
  TextRun,
  Table,
  TableCell,
  TableRow,
  ImageRun,
  TableOfContents,
  PageBreak,
  WidthType,
  LevelFormat,
  Footer,
  PageNumber,
  ExternalHyperlink,
  type FileChild,
} from 'docx';
import type { Images } from './assets.js';
import type { Guide, Reference } from './model.js';
import { parseProse, type Inline } from '@doc-kun/contracts';

function runs(parts: Inline[]) {
  return parts.map((p) =>
    p.kind === 'link'
      ? new ExternalHyperlink({ link: p.href, children: [new TextRun({ text: p.text, style: 'Hyperlink' })] })
      : new TextRun({ text: p.text, ...(p.kind === 'code' ? { font: 'Consolas' } : {}), ...(p.kind === 'strong' ? { bold: true } : {}) }),
  );
}

/** Paragraphs for one documentation paragraph: links stay links, a command gets its own monospace line. */
function prose(text: string, lead: TextRun[] = []) {
  const out: Paragraph[] = [];
  for (const b of parseProse(text)) {
    const first = out.length ? [] : lead;
    switch (b.kind) {
      case 'paragraph':
        out.push(new Paragraph({ children: [...first, ...runs(b.inline)] }));
        break;
      case 'command':
        out.push(
          new Paragraph({ children: [...first, ...runs(b.lead)], keepNext: true }),
          new Paragraph({ children: [new TextRun({ text: b.command, font: 'Consolas' })], indent: { left: 360 } }),
        );
        break;
      case 'list':
        b.items.forEach((item, i) =>
          out.push(new Paragraph({ children: [...(i ? [] : first), new TextRun(b.ordered ? i + 1 + '. ' : '• '), ...runs(item)], indent: { left: 360 } })),
        );
        break;
      case 'table':
        for (const row of [b.head, ...b.rows])
          out.push(new Paragraph({ children: row.flatMap((cell, i) => [...(i ? [new TextRun(' · ')] : []), ...runs(cell)]) }));
        break;
    }
  }
  return out;
}

function refs(items: Reference[]) {
  return items.map(
    (r) =>
      new Paragraph({
        children: [
          r.link
            ? new ExternalHyperlink({ link: r.link, children: [new TextRun({ text: r.text, style: 'Hyperlink' })] })
            : new TextRun({ text: r.text, size: 18 }),
        ],
      }),
  );
}

export async function word(guide: Guide, images: Images) {
  const { view: v } = guide;
  const body: FileChild[] = [];
  const text = (s: string) => new Paragraph({ text: s });
  const id = v.locale.startsWith('id');
  const banner = () =>
    new Paragraph({ children: [new TextRun({ text: 'DRAFT', bold: true, color: '963500', size: 30 })] });
  function picture(name: string, alt: string, caption: string) {
    const asset = guide.assets.find((a) => a.outputName === name)!;
    const scale = Math.min(1, 600 / asset.width, 780 / asset.height);
    return new Paragraph({
      keepNext: true,
      children: [
        new ImageRun({
          type: 'png',
          data: images.get(name)!,
          altText: { name: alt, title: caption, description: alt },
          transformation: {
            width: Math.max(1, Math.round(asset.width * scale)),
            height: Math.max(1, Math.round(asset.height * scale)),
          },
        }),
      ],
    });
  }
  if (v.logo) body.push(picture(v.logo, v.projectName, v.projectName));
  body.push(new Paragraph({ text: v.title, heading: HeadingLevel.TITLE }));
  if (v.draft) body.push(banner());
  const rows = [
    [id ? 'Proyek' : 'Project', v.projectName],
    [id ? 'Klien' : 'Client', v.clientName],
    [id ? 'Versi' : 'Version', v.version],
    [id ? 'Tanggal' : 'Generated', v.generatedAt],
  ];
  body.push(
    new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      rows: rows
        .filter((row) => row[1])
        .map(
          (row) =>
            new TableRow({
              children: row.map(
                (value, i) =>
                  new TableCell({
                    children: [new Paragraph({ children: [new TextRun({ text: value!, bold: i === 0 })] })],
                  }),
              ),
            }),
        ),
    }),
  );
  body.push(new TableOfContents(id ? 'Daftar isi' : 'Contents', { hyperlink: true, headingStyleRange: '1-3' }));
  body.push(new Paragraph({ children: [new PageBreak()] }));
  let instance = 0;
  for (const chapter of v.chapters) {
    body.push(new Paragraph({ text: chapter.title, heading: HeadingLevel.HEADING_1, keepNext: true }));
    if (chapter.draft) body.push(banner());
    for (const block of chapter.blocks) {
      switch (block.kind) {
        case 'paragraph':
          if(block.heading)body.push(new Paragraph({text:block.heading,heading:HeadingLevel.HEADING_2,keepNext:true}));
          body.push(
            ...prose(block.text, block.inferred ? [new TextRun({ text: 'Inferred · ', bold: true })] : []),
            ...block.limitations.map(text),
            ...refs(block.refs),
          );
          break;
        case 'code':
          if (block.heading) body.push(new Paragraph({ text: block.heading, heading: HeadingLevel.HEADING_2, keepNext: true }));
          body.push(
            ...block.text
              .split(/\r?\n/)
              .map((line) => new Paragraph({ children: [new TextRun({ text: line, font: 'Consolas' })] })),
            ...refs(block.refs),
          );
          break;
        case 'steps':
          instance++;
          body.push(
            ...block.items.map(
              (item) =>
                new Paragraph({ text: item, numbering: { reference: 'steps', level: 0, instance }, keepLines: true }),
            ),
          );
          break;
        case 'asset':
          body.push(
            picture(block.name, block.alt, block.caption),
            new Paragraph({ style: 'GuideCaption', text: block.caption + ' · ' + block.label, keepLines: true }),
          );
          break;
        case 'graph':
          for (const node of block.nodes) body.push(text(node.label), ...refs(node.refs));
          for (const edge of block.edges)
            body.push(
              text(
                `${block.nodes[edge.from]!.label} → ${block.nodes[edge.to]!.label} · ${edge.relation} (${edge.status})`,
              ),
            );
          break;
      }
    }
  }
  body.push(...v.limitations.map(text));
  if (v.supportContact) body.push(text(v.supportContact));
  const doc = new Document({
    title: v.title,
    creator: v.projectName,
    features: { updateFields: true },
    styles: {
      default: {
        document: { run: { font: 'Arial', size: 22 }, paragraph: { spacing: { after: 140 } } },
        heading1: { run: { size: 36, bold: true, color: v.accentColor?.slice(1) ?? '124957' } },
      },
      paragraphStyles: [
        { id: 'GuideCaption', name: 'Guide caption', basedOn: 'Normal', run: { italics: true, size: 19 } },
      ],
    },
    numbering: {
      config: [
        {
          reference: 'steps',
          levels: [
            {
              level: 0,
              format: LevelFormat.DECIMAL,
              text: '%1.',
              start: 1,
              style: { paragraph: { indent: { left: 600, hanging: 360 } } },
            },
          ],
        },
      ],
    },
    sections: [
      {
        properties: {
          page: { size: { width: 11906, height: 16838 }, margin: { left: 1320, right: 1320, top: 1200, bottom: 1200 } },
        },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                children: [
                  new TextRun({
                    children: [
                      v.draft ? 'DRAFT · ' : '',
                      v.footerText ? v.footerText + ' · ' : '',
                      PageNumber.CURRENT,
                      ' / ',
                      PageNumber.TOTAL_PAGES,
                    ],
                  }),
                ],
              }),
            ],
          }),
        },
        children: body,
      },
    ],
  });
  guide.warnings.push('Refresh the table of contents (TOC) in Word after opening or editing.');
  return Packer.toBuffer(doc);
}
