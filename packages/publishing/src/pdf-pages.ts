// Chromium writes every in-document link target as a named destination:
//   /Dests N 0 R  ->  << /section-1 [14 0 R /XYZ 0 829 0] ... >>
// Resolving those against the page tree gives the printed page of each chapter,
// which the contents page needs and CSS cannot supply (no target-counter()).

const name = (raw: string) => raw.replace(/#([0-9a-fA-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));

/** One-based page number of every named destination in a Chromium PDF. */
export function destinationPages(bytes: Buffer): Map<string, number> {
  const pages = new Map<string, number>();
  const raw = bytes.toString('latin1').replace(/stream\r?\n[\s\S]*?endstream/g, '');
  const objects = new Map<number, string>();
  for (const item of raw.matchAll(/(\d+) 0 obj\b([\s\S]*?)endobj/g)) objects.set(Number(item[1]), item[2]!);
  const catalog = objects.get(Number(/\/Root\s+(\d+) 0 R/.exec(raw)?.[1]));
  const root = Number(catalog?.match(/\/Pages\s+(\d+) 0 R/)?.[1]);
  if (!catalog || !Number.isInteger(root)) return pages;

  const order = new Map<number, number>();
  const seen = new Set<number>();
  const walk = (id: number) => {
    if (seen.has(id)) return;
    seen.add(id);
    const body = objects.get(id);
    if (!body) return;
    const kids = /\/Kids\s*\[([^\]]*)\]/.exec(body)?.[1];
    if (kids === undefined) {
      if (/\/Type\s*\/Page\b/.test(body)) order.set(id, order.size + 1);
      return;
    }
    for (const kid of kids.matchAll(/(\d+) 0 R/g)) walk(Number(kid[1]));
  };
  walk(root);

  const ref = /\/Dests\s+(\d+) 0 R/.exec(catalog)?.[1];
  const dests = ref ? objects.get(Number(ref)) : /\/Dests\s*<<([\s\S]*?)>>/.exec(catalog)?.[1];
  for (const item of dests?.matchAll(/\/([^\s/[\]<>()]+)\s*\[\s*(\d+) 0 R/g) ?? []) {
    const page = order.get(Number(item[2]));
    if (page) pages.set(name(item[1]!), page);
  }
  return pages;
}
