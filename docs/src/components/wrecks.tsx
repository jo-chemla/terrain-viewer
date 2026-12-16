// The cards of the shipwreck galleries, for MDX:
//
//   <WreckCards>
//   <WreckCard slug="lusitania" tag="Already known" title="RMS Lusitania" place="...">Text</WreckCard>
//   </WreckCards>
//
// A card's link, picture and records come from docs/scripts/shipwreck-views.mjs
// and src/generated/infomar-wrecks.json, so they cannot drift from each other;
// the page writes the words only.
import type { ReactNode } from 'react';
import data from '@/generated/infomar-wrecks.json';
import fine from '../../scripts/fine-wrecks.json';
import { VIEWS, fineView, hrefOf } from '../../scripts/shipwreck-views.mjs';
import { fineLink, infomarRecord, pelagosRecord, WreckLinks, type InfomarWreck } from './wreck-links';

type View = { slug: string; ref?: number; pelagos?: string; lat: number; lng: number; zoom: number; source?: string };

export function WreckCards({ children }: { children: ReactNode }) {
  return <div className="not-prose grid grid-cols-1 gap-4 sm:grid-cols-2">{children}</div>;
}

export function WreckCard({ slug, tag, title, place, children }: { slug: string; tag: string; title: string; place: string; children: ReactNode }) {
  const view = (VIEWS as View[]).find((v) => v.slug === slug);
  if (!view) throw new Error(`No view named ${slug} in docs/scripts/shipwreck-views.mjs`);
  const wreck = (data.wrecks as InfomarWreck[]).find((w) => w.ref === view.ref);
  const href = hrefOf({ ...view, place: title });
  const pelagos = view.pelagos ?? wreck?.pelagos?.id;
  const fineGrid = fineLink(wreck, title);
  return (
    <div className="flex min-w-0 flex-col overflow-hidden rounded-lg border bg-fd-card">
      <a href={fineGrid?.href ?? href} target="_blank" rel="noopener nofollow" title={`Open ${title} in Terrain Viewer`} className="bg-black">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={wreck ? `/docs/screenshots/shipwrecks/infomar/${wreck.ref}.webp` : `/docs/screenshots/shipwrecks/${slug}.jpg`}
          alt={wreck ? `${title}: INFOMAR's multibeam sonar picture of the wreck` : `${title}: shaded and coloured bathymetry`}
          loading="lazy" className="aspect-[8/5] w-full object-contain"
        />
      </a>
      <div className="flex flex-1 flex-col gap-1 p-3 text-sm">
        <div className="text-xs font-medium uppercase text-fd-muted-foreground">{tag}</div>
        <div className="font-semibold">{title}</div>
        <div className="text-xs text-fd-muted-foreground">{place}</div>
        <div className="text-fd-muted-foreground [&_a]:underline [&_p]:m-0">{children}</div>
        <WreckLinks
          app={href} fine={fineGrid} pelagos={pelagos ? pelagosRecord(pelagos) : undefined}
          infomar={wreck ? infomarRecord(wreck.ref) : undefined} model={wreck?.model} pdf={wreck?.pdf} image={wreck?.image}
        />
      </div>
    </div>
  );
}

type FineWreck = {
  slug: string; tier: number; name: string; kind: string; lost: string | null; cause: string | null; sourceUrl: string | null;
  lat: number; lng: number; zoom: number; service: string; survey: string; measuredLengthM: number; resolutionM: number;
  depth: { wreckTop: number; seabed: number }; recordUrl: string | null; place?: string; text?: string;
};
const FINE = fine as FineWreck[];
const cell = (m: number) => (m < 1 ? `${Math.round(m * 20) * 5} cm` : `${m} m`);

/** The wrecks on grids of 25 cm to 2 m, sharpest first: docs/scripts/fine-wrecks.json. */
export function FineWreckCards() {
  return (
    <div className="not-prose grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {FINE.filter((w) => w.tier === 1).map((w) => {
        const href = hrefOf(fineView(w));
        const top = -w.depth.wreckTop, bed = -w.depth.seabed;
        const record = w.recordUrl && w.recordUrl !== w.sourceUrl ? w.recordUrl : null;
        return (
          <div key={w.slug} className="flex min-w-0 flex-col overflow-hidden rounded-lg border bg-fd-card">
            <a href={href} target="_blank" rel="noopener nofollow" title={`Open ${w.name} in Terrain Viewer`} className="bg-black">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`/docs/screenshots/shipwrecks/${w.slug}.jpg`} alt={`${w.name}: shaded and coloured bathymetry at ${cell(w.resolutionM)}`} loading="lazy" className="aspect-[8/5] w-full object-cover" />
            </a>
            <div className="flex flex-1 flex-col gap-1 p-3 text-sm">
              <div className="text-xs font-medium uppercase text-fd-muted-foreground">{cell(w.resolutionM)} grid · {w.service === 'noaa-bag' ? `NOAA survey ${w.survey}` : 'Rijkswaterstaat'}</div>
              <div className="font-semibold">{w.name}</div>
              <div className="text-xs text-fd-muted-foreground">{w.place} · {w.lat.toFixed(4)}, {w.lng.toFixed(4)}</div>
              <div className="text-fd-muted-foreground">
                {w.text!.split('**').map((t, i) => (i % 2 ? <strong key={i} className="text-fd-foreground">{t}</strong> : t))}
                {' '}Bed at about {Math.round(bed)} m, top of the wreck at {top < 0 ? 'the surface' : `${Math.round(top)} m`}.
              </div>
              <div className="mt-auto flex flex-wrap items-baseline gap-x-3 gap-y-1 pt-2 text-xs">
                <a href={href} target="_blank" rel="noopener nofollow" className="text-sm font-medium text-fd-primary">Open in Terrain Viewer ↗</a>
                {[[w.sourceUrl, 'Source'], [record, 'Wreck record']].map(([to, label]) => to ? <a key={label} href={to} target="_blank" rel="noopener noreferrer" className="text-fd-muted-foreground underline underline-offset-2 hover:text-fd-foreground">{label}</a> : null)}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** The others: readable, but broken, blocky or plain. */
export function FineWreckList() {
  return (
    <ul>
      {FINE.filter((w) => w.tier === 2).map((w) => (
        <li key={w.slug}>
          <a href={hrefOf(fineView(w))} target="_blank" rel="noopener nofollow">{w.name}</a>, {/^(Norwegian|British|German)/.test(w.kind) ? w.kind : w.kind.charAt(0).toLowerCase() + w.kind.slice(1)}, {w.lost?.slice(0, 4)}, {cell(w.resolutionM)} grid
          {w.sourceUrl ? <> (<a href={w.sourceUrl} target="_blank" rel="noopener noreferrer">source</a>)</> : null}
        </li>
      ))}
    </ul>
  );
}
