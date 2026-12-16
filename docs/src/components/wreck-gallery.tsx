'use client';

// Every wreck of INFOMAR's inventory, and the list of the Pelagos wrecks that
// are not in it, from src/generated/infomar-wrecks.json
// (docs/scripts/build-infomar-wrecks.mjs). `?q=` in the page's address fills
// the search box.
import { useEffect, useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import data from '@/generated/infomar-wrecks.json';
import { wreckHref } from '../../scripts/shipwreck-views.mjs';
import { fineLink, infomarRecord, PELAGOS, pelagosRecord, WreckLinks, type InfomarWreck, type PelagosElsewhere } from './wreck-links';
import { WRECK_SECTIONS } from './wreck-groups';

const WRECKS = data.wrecks as InfomarWreck[];
const ELSEWHERE = data.elsewhere as PelagosElsewhere[];
const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const textOf = (w: InfomarWreck) => fold([w.name, w.type, w.pelagos?.name, `GSI ${w.ref}`, `GSI_${w.ref}`, w.pelagos?.id, w.lost, w.pelagos?.batch ? `batch ${w.pelagos.batch}` : ''].filter(Boolean).join(' '));
const HAY = new Map(WRECKS.map((w) => [w.ref, textOf(w)]));
// The biggest hulls first: they read best on a 10 m grid.
const bySize = (a: InfomarWreck, b: InfomarWreck) => (b.length ?? 0) - (a.length ?? 0);
const tierText = (tier: number) => (tier ? `Pelagos Tier ${tier}` : 'Pelagos control');
const PAGE = 24;

function Card({ w }: { w: InfomarWreck }) {
  const p = w.pelagos;
  const known = !!w.name;
  const title = w.name ?? (p ? `${p.name.replace(/ \((Control|ROV)\)$/, '')}?` : `Wreck ${w.ref}`);
  const place = `${title}${w.name || p ? '' : ', INFOMAR'}`;
  const app = w.grid ? wreckHref({ lat: w.lat, lng: w.lng, zoom: 15, place }) : undefined;
  const fine = fineLink(w, place);
  const main = fine?.href ?? app;
  const picture = w.thumb
    // eslint-disable-next-line @next/next/no-img-element
    ? <img src={`/docs/screenshots/shipwrecks/infomar/${w.ref}.webp`} alt={`${title}: INFOMAR's sonar picture, wreck ${w.ref}`} loading="lazy" className="aspect-[4/3] w-full object-contain" />
    : <div className="flex aspect-[4/3] items-center justify-center text-xs text-neutral-400">No picture in the inventory</div>;
  const facts = [w.type, w.length ? `${Math.round(w.length)} m long` : null, w.depth ? `${w.depth} m deep` : null, w.lost ? `lost ${w.lost}` : null].filter(Boolean).join(' · ');
  return (
    <div className="flex min-w-0 flex-col overflow-hidden rounded-lg border bg-fd-card">
      {main ? <a href={main} target="_blank" rel="noopener nofollow" title={`Open ${title} in Terrain Viewer`} className="bg-black">{picture}</a> : <div className="bg-black">{picture}</div>}
      <div className="flex flex-1 flex-col gap-1 p-3 text-sm">
        <div className="break-words font-semibold">{title}</div>
        <div className="text-xs text-fd-muted-foreground">GSI {w.ref}{facts ? ` · ${facts}` : ''}</div>
        {p ? (
          <div className="text-xs text-fd-muted-foreground">
            {known ? `Pelagos says ${p.name} (${tierText(p.tier)})` : `${p.tier ? `Proposed, not verified · ${tierText(p.tier)}` : 'Confirmed according to Pelagos'} · ship lost ${p.lost}`}
          </div>
        ) : null}
        {w.grid ? null : <div className="text-xs text-fd-muted-foreground">Outside the streamed depth grids</div>}
        <WreckLinks app={app} fine={fine} pelagos={p ? pelagosRecord(p.id) : undefined} infomar={infomarRecord(w.ref)} model={w.model} pdf={w.pdf} image={w.image} />
      </div>
    </div>
  );
}

const GRID = 'grid grid-cols-1 gap-4 min-[480px]:grid-cols-2 lg:grid-cols-3';

function Section({ id, label, note, wrecks }: { id: string; label: string; note: string; wrecks: InfomarWreck[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? wrecks : wrecks.slice(0, PAGE);
  return (
    <section className="mt-8">
      <h3 id={id} className="scroll-mt-48 text-xl font-semibold">{label}</h3>
      <p className="mb-3 mt-1 text-sm text-fd-muted-foreground">{note}</p>
      <div className={GRID}>{shown.map((w) => <Card key={`${w.ref} ${w.lat}`} w={w} />)}</div>
      {shown.length < wrecks.length ? (
        <button type="button" onClick={() => setAll(true)} className="mt-4 w-full cursor-pointer rounded-lg border px-4 py-2.5 text-sm font-medium hover:bg-fd-accent">Show all {wrecks.length}</button>
      ) : null}
    </section>
  );
}

export function InfomarWreckGallery() {
  const [query, setQuery] = useState('');
  const [onlyModels, setOnlyModels] = useState(false);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('q');
    if (q) setQuery(q);
  }, []);
  const shown = useMemo(() => {
    const words = fold(query).split(/\s+/).filter(Boolean);
    return WRECKS.filter((w) => (!onlyModels || w.model) && words.every((x) => HAY.get(w.ref)!.includes(x))).sort(bySize);
  }, [query, onlyModels]);
  const named = shown.filter((w) => w.name);
  const proposed = shown.filter((w) => !w.name && w.pelagos);
  const unnamed = shown.filter((w) => !w.name && !w.pelagos);
  const batches = [...new Set(proposed.map((w) => w.pelagos!.batch ?? 99))].sort((a, b) => a - b);
  const [sNamed, sBatches, sUnnamed] = WRECK_SECTIONS;

  return (
    <div className="not-prose my-6">
      <div className="sticky top-(--fd-docs-row-1,0px) z-10 -mx-1 space-y-2 bg-fd-background px-1 py-2 md:top-(--fd-docs-row-2,0px)">
        <label className="flex items-center gap-2 rounded-lg border border-fd-border bg-fd-card px-3 py-2 focus-within:ring-2 focus-within:ring-fd-ring">
          <Search className="size-4 shrink-0 text-fd-muted-foreground" aria-hidden />
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search the wrecks" placeholder="Ship, type, number, year or batch" className="w-full min-w-0 bg-transparent text-base outline-none md:text-sm" />
        </label>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
          <label className="flex cursor-pointer items-center gap-1.5">
            <input type="checkbox" checked={onlyModels} onChange={(e) => setOnlyModels(e.target.checked)} className="cursor-pointer" />
            With a 3D model
          </label>
          <span aria-live="polite" className="text-xs text-fd-muted-foreground">{shown.length} of {WRECKS.length} wrecks</span>
        </div>
      </div>
      {shown.length ? null : <p className="py-6 text-sm text-fd-muted-foreground">No wreck matches.</p>}
      {named.length ? <Section id={sNamed.id} label={sNamed.label} note="The inventory's own names, longest wreck first. It marks some as possible." wrecks={named} /> : null}
      {proposed.length ? (
        <section className="mt-8">
          <h3 id={sBatches.id} className="scroll-mt-48 text-xl font-semibold">{sBatches.label}</h3>
          <p className="mb-3 mt-1 text-sm text-fd-muted-foreground">
            INFOMAR gives these wrecks no name. The names are Pelagos&apos;s proposals, not verified, in the order of its <a href={`${PELAGOS}index.html#plates`} target="_blank" rel="noopener noreferrer" className="underline">36 sonar batches</a>.
          </p>
          {batches.map((b) => (
            <div key={b} className="mt-5">
              <h4 className="mb-2 text-sm font-semibold text-fd-muted-foreground">{b === 99 ? 'Not in a batch (ADMIRALTY records)' : `Batch ${b}`}</h4>
              <div className={GRID}>{proposed.filter((w) => (w.pelagos!.batch ?? 99) === b).map((w) => <Card key={`${w.ref} ${w.lat}`} w={w} />)}</div>
            </div>
          ))}
        </section>
      ) : null}
      {unnamed.length ? <Section id={sUnnamed.id} label={sUnnamed.label} note="Neither INFOMAR nor Pelagos names them. Longest wreck first." wrecks={unnamed} /> : null}
    </div>
  );
}

export function PelagosElsewhereTable() {
  const theaters = [...new Set(ELSEWHERE.map((w) => w.theater))];
  return (
    <div className="not-prose my-6 rounded-lg border text-sm">
      {theaters.map((t) => {
        const rows = ELSEWHERE.filter((w) => w.theater === t);
        return (
          <details key={t} className="border-b last:border-b-0">
            <summary className="cursor-pointer px-3 py-2.5 font-medium">{t} <span className="font-normal text-fd-muted-foreground">({rows.length})</span></summary>
            <ul className="divide-y border-t">
              {rows.map((w) => (
                <li key={w.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-3 py-2">
                  <span className="min-w-0 break-words font-medium">{w.name}?</span>
                  <span className="text-xs text-fd-muted-foreground">{tierText(w.tier)} · lost {w.lost}{w.depth ? ` · ${Math.round(w.depth)} m deep` : ''} · ADMIRALTY wreck {w.id.replace('UKHO_', '')}</span>
                  <a href={pelagosRecord(w.id)} target="_blank" rel="noopener noreferrer" className="text-xs text-fd-muted-foreground underline underline-offset-2 hover:text-fd-foreground">Pelagos record</a>
                </li>
              ))}
            </ul>
          </details>
        );
      })}
    </div>
  );
}
