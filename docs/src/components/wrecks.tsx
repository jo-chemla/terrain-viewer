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
import { VIEWS, hrefOf } from '../../scripts/shipwreck-views.mjs';
import { infomarRecord, pelagosRecord, WreckLinks, type InfomarWreck } from './wreck-links';

type View = { slug: string; ref?: number; pelagos?: string; lat: number; lng: number; zoom: number; source?: string };

export function WreckCards({ children }: { children: ReactNode }) {
  return <div className="not-prose grid grid-cols-1 gap-4 sm:grid-cols-2">{children}</div>;
}

export function WreckCard({ slug, tag, title, place, children }: { slug: string; tag: string; title: string; place: string; children: ReactNode }) {
  const view = (VIEWS as View[]).find((v) => v.slug === slug);
  if (!view) throw new Error(`No view named ${slug} in docs/scripts/shipwreck-views.mjs`);
  const wreck = (data.wrecks as InfomarWreck[]).find((w) => w.ref === view.ref);
  const href = hrefOf(view);
  const pelagos = view.pelagos ?? wreck?.pelagos?.id;
  return (
    <div className="flex min-w-0 flex-col overflow-hidden rounded-lg border bg-fd-card">
      <a href={href} target="_blank" rel="noopener nofollow" title={`Open ${title} in Terrain Viewer`} className="bg-black">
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
          app={href} pelagos={pelagos ? pelagosRecord(pelagos) : undefined}
          infomar={wreck ? infomarRecord(wreck.ref) : undefined} model={wreck?.model} pdf={wreck?.pdf} image={wreck?.image}
        />
      </div>
    </div>
  );
}
