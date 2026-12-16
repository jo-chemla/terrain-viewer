// The Attribution page's sections, as the app's Library has them: terrain,
// raster, vector. Shared by the table (attribution-table.tsx, a client
// component) and by the page's table of contents ([...slug]/page.tsx).
export const ATTRIBUTION_GROUPS: { id: string; label: string; kinds: [kind: string, label: string][] }[] = [
  { id: "terrain-sources", label: "Terrain", kinds: [["terrain", "Terrain"]] },
  { id: "raster-sources", label: "Raster", kinds: [["imagery", "Imagery and basemaps"], ["historical", "Historical imagery and old maps"], ["weather", "Snow and weather"]] },
  { id: "vector-sources", label: "Vector", kinds: [["vector", "Vector overlays"]] },
];

export const kindHeading = (kind: string) => `credits-${kind}`;

type TocItem = { title: React.ReactNode; url: string; depth: number };

/** The sections under "The credit of every source", which the table renders. */
export function withAttributionToc<T extends TocItem>(toc: T[]): TocItem[] {
  return toc.flatMap((item): TocItem[] => item.url !== "#the-credit-of-every-source" ? [item] : [item, ...ATTRIBUTION_GROUPS.flatMap((g) => [
    { title: g.label, url: `#${g.id}`, depth: 3 },
    ...(g.kinds.length > 1 ? g.kinds.map(([k, label]) => ({ title: label, url: `#${kindHeading(k)}`, depth: 4 })) : []),
  ])]);
}
