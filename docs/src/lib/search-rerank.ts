// Re-ranks the static search's results (fumadocs' orama-static client).
// The index orders its page groups by their best single BM25 hit, and the
// developer pages (tile service, QGIS plugin, renderers) carry far more text
// than the user pages: "building shadows" listed six dev pages before Sun
// Position, whose section is titled exactly that. Here a page group moves up
// when its title or one of its matched headings holds every query word
// (more when a heading is the query itself), and the user pages (features,
// sources, resources, overview) win a tie against /dev/ and the changelog.
// Within a tier the index's own order is kept. Pure, so it can be run on
// the exported index (/docs/api/search) outside the browser.

export type SearchItem = { id: string; type: string; content: unknown; url: string; [k: string]: unknown };

const words = (s: string) =>
  s
    .toLowerCase()
    .replace(/<[^>]+>/g, ' ')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map(stem);

// Enough of a stem for headings: shadows/shadow, buildings/building.
function stem(w: string) {
  if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith('es')) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s')) return w.slice(0, -1);
  return w;
}

const holdsAll = (text: string, terms: string[]) => {
  const have = new Set(words(text));
  return terms.every((t) => have.has(t));
};

const isDevPage = (url: string) => /^\/(docs\/)?(dev|changelog)(\/|#|$)/.test(url);

export function rerankSearch<T extends SearchItem>(items: T[], query: string): T[] {
  const terms = [...new Set(words(query))];
  if (terms.length === 0 || items.length === 0) return items;
  // Groups: a page item and the section hits after it.
  const groups: T[][] = [];
  for (const item of items) {
    if (item.type === 'page' || groups.length === 0) groups.push([item]);
    else groups[groups.length - 1].push(item);
  }
  const queryText = terms.join(' ');
  const scored = groups.map((g, index) => {
    const [page, ...hits] = g;
    let tier = 0;
    if (holdsAll(String(page.content ?? ''), terms)) tier += 2;
    const headings = hits.filter((h) => h.type === 'heading').map((h) => String(h.content ?? ''));
    if (headings.some((h) => holdsAll(h, terms))) tier += 2;
    if (headings.some((h) => words(h).join(' ') === queryText)) tier += 1;
    if (!isDevPage(page.url)) tier += 1;
    return { g, index, tier };
  });
  scored.sort((a, b) => b.tier - a.tier || a.index - b.index);
  return scored.flatMap((s) => s.g);
}
