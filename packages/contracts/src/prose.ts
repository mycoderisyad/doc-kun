/**
 * The small Markdown subset a documentation paragraph may carry: inline code, bold, links, bullet
 * and numbered lists, pipe tables, and a sentence that introduces one command. Every renderer
 * (HTML site, print, Markdown, DOCX, Studio) reads paragraphs through this parser, so a link is
 * clickable and a command sits in its own code box everywhere.
 *
 * Only https links become links. Relative links, anchors and other schemes keep their text, since
 * a published guide cannot resolve them against the source repository.
 */

export type Inline =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'strong'; text: string }
  | { kind: 'link'; text: string; href: string };

export type ProseBlock =
  | { kind: 'paragraph'; inline: Inline[] }
  | { kind: 'list'; ordered: boolean; items: Inline[][] }
  | { kind: 'table'; head: Inline[][]; rows: Inline[][][] }
  /** A sentence ending in a colon, followed by the command it introduces. */
  | { kind: 'command'; lead: Inline[]; command: string };

const COMMAND = /^(?:pnpm|npm|npx|yarn|bun|node|deno|git|docker|doc-kun|curl|cargo|go|python3?|pip3?|uv|composer|php|make|dotnet|mvn|gradle|flutter|dart)\s\S/;

/** An https URL without credentials, or undefined. */
export function safeHref(href: string): string | undefined {
  if (!URL.canParse(href)) return undefined;
  const url = new URL(href);
  return url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined;
}

function trimUrl(raw: string): { url: string; rest: string } {
  // Sentence punctuation after a bare URL is not part of it.
  const m = /[.,;:!?)\]]+$/.exec(raw);
  return m ? { url: raw.slice(0, m.index), rest: m[0] } : { url: raw, rest: '' };
}

function plain(text: string, out: Inline[]) {
  let last = 0;
  for (const m of text.matchAll(/https:\/\/[^\s<>"'`]+/g)) {
    const { url, rest } = trimUrl(m[0]);
    const href = safeHref(url);
    if (!href) continue;
    if (m.index > last) out.push({ kind: 'text', text: text.slice(last, m.index) });
    out.push({ kind: 'link', text: url, href });
    if (rest) out.push({ kind: 'text', text: rest });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ kind: 'text', text: text.slice(last) });
}

/** Inline code, bold and links of one line of text. */
export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  const pattern = /`([^`\n]+)`|\*\*([^*\n]+?)\*\*|__([^_\n]+?)__|\[([^\]\n]+)\]\(([^)\s]*)\)/g;
  let last = 0;
  for (const m of text.matchAll(pattern)) {
    if (m.index > last) plain(text.slice(last, m.index), out);
    if (m[1] !== undefined) out.push({ kind: 'code', text: m[1] });
    else if (m[2] !== undefined || m[3] !== undefined) out.push({ kind: 'strong', text: (m[2] ?? m[3])! });
    else {
      const label = m[4]!.replace(/`/g, '');
      const href = safeHref(m[5] ?? '');
      out.push(href ? { kind: 'link', text: label, href } : { kind: 'text', text: label });
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) plain(text.slice(last), out);
  return out.filter((part) => part.text.length > 0);
}

/** Text of inline parts without markup, for search, alt text and plain-text exports. */
export function inlineText(parts: Inline[]): string {
  return parts.map((p) => p.text).join('');
}

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((c) => parseInline(c.trim().replace(/\\\|/g, '|')));

export function parseProse(text: string): ProseBlock[] {
  const lines = text.split(/\r?\n/).map((l) => l.trimEnd());
  const blocks: ProseBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    const bullet = /^\s*(?:[-*+]|(\d+)[.)])\s+(.*)$/.exec(line);
    if (bullet) {
      const ordered = bullet[1] !== undefined;
      const items: string[] = [];
      while (i < lines.length) {
        const item = /^\s*(?:[-*+]|(\d+)[.)])\s+(.*)$/.exec(lines[i]!);
        if (item && (item[1] !== undefined) === ordered) items.push(item[2]!);
        else if (items.length && /^\s{2,}\S/.test(lines[i]!)) items[items.length - 1] += ' ' + lines[i]!.trim();
        else break;
        i++;
      }
      blocks.push({ kind: 'list', ordered, items: items.map(parseInline) });
      continue;
    }
    if (line.trim().startsWith('|') && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1] ?? '')) {
      const head = cells(line);
      i += 2;
      const rows: Inline[][][] = [];
      while (i < lines.length && lines[i]!.trim().startsWith('|')) rows.push(cells(lines[i++]!));
      blocks.push({ kind: 'table', head, rows });
      continue;
    }
    const paragraph: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !/^\s*(?:[-*+]|\d+[.)])\s+/.test(lines[i]!)) {
      if (lines[i]!.trim().startsWith('|') && paragraph.length) break;
      paragraph.push(lines[i]!.trim());
      i++;
    }
    const joined = paragraph.join(' ');
    const command = /^(.*\S):\s*`([^`\n]+)`\.?$/s.exec(joined);
    if (command && COMMAND.test(command[2]!))
      blocks.push({ kind: 'command', lead: parseInline(command[1]! + ':'), command: command[2]! });
    else blocks.push({ kind: 'paragraph', inline: parseInline(joined) });
  }
  return blocks;
}

/** Plain text of a paragraph, markup removed. */
export function proseText(text: string): string {
  return parseProse(text)
    .map((b) => {
      switch (b.kind) {
        case 'paragraph':
          return inlineText(b.inline);
        case 'command':
          return inlineText(b.lead) + ' ' + b.command;
        case 'list':
          return b.items.map((item) => inlineText(item)).join(' ');
        case 'table':
          return [b.head, ...b.rows].map((row) => row.map(inlineText).join(' ')).join(' ');
      }
    })
    .join(' ');
}
