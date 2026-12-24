'use client';

// The 267 rows of the CHTHONOS catalogue, from
// src/generated/chthonos-catalog.json (docs/scripts/build-chthonos-catalog.mjs):
// a card per row that has fine lidar in the Library, with its picture and our
// reading, and a table of every row. `?q=` in the page's address fills the
// table's search box.
import { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, Search } from 'lucide-react';
import data from '@/generated/chthonos-catalog.json';
import { chthonosHref, chthonosPlate } from '../../scripts/chthonos-views.mjs';

type Verdict = 'clear' | 'simpler' | 'not-seen' | 'not-judged';
type Row = {
  id: string; tier: number; country: string; region: string; what: string; size: number[]; relief: number | null;
  data: string; lat: number; lng: number; p: number;
  src?: string; srcName?: string; valid?: number; box?: number; pic?: boolean; verdict?: Verdict; line?: string;
};

const ROWS = data.rows as unknown as Row[];
const VERDICTS: { key: Verdict; label: string; note: string }[] = [
  { key: 'clear', label: 'Clear', note: 'A built shape or a clear mound, as the author describes it. That says nothing about whether it is new.' },
  { key: 'simpler', label: 'A simpler reading exists', note: 'The shape is there, and something ordinary explains it as well.' },
  { key: 'not-seen', label: 'Not seen', note: 'We cannot find the shape the author describes in our three views.' },
  { key: 'not-judged', label: 'Not judged', note: 'The data did not let us say.' },
];
const verdictLabel = (v?: Verdict) => VERDICTS.find((x) => x.key === v)?.label ?? 'Not judged';
const sizeText = (r: Row) => (r.size.length ? `${r.size.join(' × ')} m` : '');
const position = (r: Row) => `${r.lat.toFixed(5)}, ${r.lng.toFixed(5)}`;
const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const HAY = new Map(ROWS.map((r) => [r.id, fold([r.id, r.country, r.region, r.what, r.data, r.srcName ?? 'world grid', verdictLabel(r.verdict), `tier ${r.tier}`].join(' '))]));
const LINK = 'inline-flex items-center gap-1 underline underline-offset-2 hover:text-fd-foreground';

function Links({ r }: { r: Row }) {
  return (
    <div className="mt-auto flex flex-wrap gap-x-4 gap-y-1 pt-2 text-xs text-fd-muted-foreground">
      <a href={chthonosHref(r)} target="_blank" rel="noopener nofollow" className={`${LINK} font-medium text-fd-foreground`}>Open in Terrain Viewer<ArrowUpRight className="size-3" /></a>
      <a href={chthonosPlate(r.id)} target="_blank" rel="noopener noreferrer" className={LINK}>The author&apos;s plate<ArrowUpRight className="size-3" /></a>
    </div>
  );
}

function Card({ r }: { r: Row }) {
  return (
    <div id={r.id} className="flex min-w-0 scroll-mt-24 flex-col overflow-hidden rounded-lg border bg-fd-card">
      <a href={chthonosHref(r)} target="_blank" rel="noopener nofollow" title={`Open ${r.id} in Terrain Viewer`} className="bg-black">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={`/docs/screenshots/chthonos/catalog/${r.id}.webp`} alt={`${r.id}, ${r.region}: hillshade with slope, local relief model and sky-view factor of the same ${r.box} m square`} loading="lazy" width={1268} height={442} className="h-auto w-full" />
      </a>
      <div className="flex flex-1 flex-col gap-1 p-3 text-sm">
        <div className="break-words font-semibold">{r.id} <span className="font-normal text-fd-muted-foreground">· {r.country}, {r.region}</span></div>
        <div className="text-xs text-fd-muted-foreground"><span className="font-medium text-fd-foreground">The author:</span> {r.what.toLowerCase()}{sizeText(r) ? `, ${sizeText(r)}` : ''}{r.relief ? `, relief ${r.relief} cm` : ''}. Tier {r.tier}, probability {r.p.toFixed(2)}.</div>
        <div className="text-xs"><span className="font-medium">Our reading: {verdictLabel(r.verdict).toLowerCase()}.</span> {r.line}</div>
        <div className="text-xs text-fd-muted-foreground">{position(r)} · {r.srcName}</div>
        <Links r={r} />
      </div>
    </div>
  );
}

/** One card per row with fine lidar, grouped by our reading. */
export function ChthonosLidarCards() {
  const withPicture = ROWS.filter((r) => r.pic);
  return (
    <div className="not-prose my-6">
      {VERDICTS.map((v) => {
        const rows = withPicture.filter((r) => (r.verdict ?? 'not-judged') === v.key);
        if (!rows.length) return null;
        return (
          <section key={v.key} className="mt-8 first:mt-0">
            <h3 id={`reading-${v.key}`} className="scroll-mt-24 text-xl font-semibold">{v.label} <span className="font-normal text-fd-muted-foreground">({rows.length})</span></h3>
            <p className="mb-3 mt-1 text-sm text-fd-muted-foreground">{v.note}</p>
            <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[repeat(2,minmax(0,1fr))]">{rows.map((r) => <Card key={r.id} r={r} />)}</div>
          </section>
        );
      })}
    </div>
  );
}

/** Every row of the catalogue. */
export function ChthonosTable() {
  const [query, setQuery] = useState('');
  const [onlyFine, setOnlyFine] = useState(false);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('q');
    if (q) setQuery(q);
  }, []);
  const shown = useMemo(() => {
    const words = fold(query).split(/\s+/).filter(Boolean);
    return ROWS.filter((r) => (!onlyFine || r.src) && words.every((w) => HAY.get(r.id)!.includes(w)));
  }, [query, onlyFine]);
  const th = 'sticky top-0 bg-fd-card px-2 py-2 text-left font-semibold';
  const td = 'px-2 py-1.5 align-top';
  return (
    <div className="not-prose my-6 min-w-0">
      <div className="space-y-2 py-2">
        <label className="flex items-center gap-2 rounded-lg border border-fd-border bg-fd-card px-3 py-2 focus-within:ring-2 focus-within:ring-fd-ring">
          <Search className="size-4 shrink-0 text-fd-muted-foreground" aria-hidden />
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search the catalogue" placeholder="Id, country, region, kind or source" className="w-full min-w-0 bg-transparent text-base outline-none md:text-sm" />
        </label>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
          <label className="flex cursor-pointer items-center gap-1.5">
            <input type="checkbox" checked={onlyFine} onChange={(e) => setOnlyFine(e.target.checked)} className="cursor-pointer" />
            With fine lidar in the app
          </label>
          <span aria-live="polite" className="text-xs text-fd-muted-foreground">{shown.length} of {ROWS.length} rows</span>
        </div>
      </div>
      <div className="max-h-[70vh] overflow-auto rounded-lg border">
        <table className="w-full min-w-[60rem] border-collapse text-xs">
          <thead>
            <tr className="border-b">
              <th className={th}>Id and plate</th><th className={th}>Tier</th><th className={th}>Country, region</th><th className={th}>The author says</th><th className={th}>His data</th><th className={th}>Terrain in the app</th><th className={th}>Position</th><th className={th}>Open</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {shown.map((r) => (
              <tr key={r.id}>
                <td className={`${td} whitespace-nowrap`}><a href={chthonosPlate(r.id)} target="_blank" rel="noopener noreferrer" className={LINK}>{r.id}</a></td>
                <td className={td}>{r.tier}</td>
                <td className={td}><span className="font-medium">{r.country}</span><br />{r.region.replace(/^Harrat al-Sham - /, '')}</td>
                <td className={td}>{r.what}{sizeText(r) ? `, ${sizeText(r)}` : ''}</td>
                <td className={td}>{r.data}</td>
                <td className={td}>{r.src ? <>{r.srcName}{r.pic ? <> · <a href={`#${r.id}`} className={LINK}>{verdictLabel(r.verdict).toLowerCase()}</a></> : null}</> : <span className="text-fd-muted-foreground">World grids only, 15 to 30 m</span>}</td>
                <td className={`${td} whitespace-nowrap tabular-nums`}>{position(r)}</td>
                <td className={`${td} whitespace-nowrap`}><a href={chthonosHref(r)} target="_blank" rel="noopener nofollow" className={`${LINK} font-medium`}>{r.src ? 'Lidar' : 'Imagery'}<ArrowUpRight className="size-3" /></a></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {shown.length ? null : <p className="py-6 text-sm text-fd-muted-foreground">No row matches.</p>}
    </div>
  );
}
