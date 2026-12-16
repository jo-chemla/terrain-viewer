// The sections of the INFOMAR shipwrecks page, shared by the gallery (a client
// component) and the page's table of contents ([...slug]/page.tsx).
export const WRECK_SECTIONS = [
  { id: 'named-by-infomar', label: 'Named by INFOMAR' },
  { id: 'pelagos-batches', label: 'Names proposed by Pelagos, by sonar batch' },
  { id: 'no-name-yet', label: 'No name yet' },
] as const;

type TocItem = { title: React.ReactNode; url: string; depth: number };
export const withWreckToc = (toc: TocItem[]): TocItem[] =>
  toc.flatMap((item) => item.url === '#infomar-and-admiralty' ? [item, ...WRECK_SECTIONS.map((s) => ({ title: s.label, url: `#${s.id}`, depth: 3 }))] : [item]);
