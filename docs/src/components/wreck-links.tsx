// The row of links under a wreck's card, and the addresses of its records.
import cutouts from '@/generated/infomar-cutouts.json';
import { compareHref } from '../../scripts/shipwreck-views.mjs';

/** `at` and `length`: the hull as found in the grid, when it stands out (build-infomar-cutouts.py). */
const CUTOUTS = cutouts.wrecks as unknown as Record<string, { cell: number; survey: string; at?: [number, number]; length?: number }>;

export interface InfomarWreck {
  /** GSI number in INFOMAR's inventory. */
  ref: number; name?: string; type?: string; lost?: string; lat: number; lng: number;
  /** Metres, as the inventory gives them. */
  length?: number; depth?: number;
  /** The finest streamed grid with data there, metres. */
  grid?: number;
  image?: string; thumb?: boolean; model?: string; pdf?: string;
  pelagos?: PelagosProposal;
}
/** tier 0: one of Pelagos's three controls. */
export interface PelagosProposal { id: string; name: string; tier: number; lost: string; batch?: number }
export type PelagosElsewhere = PelagosProposal & { theater: string; page: string; lat: number; lng: number; depth?: number };

export const PELAGOS = 'https://mjsechrest2.github.io/pelagos-shipwreck-forensics/';
export const pelagosRecord = (id: string) => `${PELAGOS}?wreck=${id}`;
export const infomarRecord = (ref: number) =>
  `https://gsi.geodata.gov.ie/server/rest/services/Marine/IE_GSI_MI_Shipwrecks_IE_Waters_WGS84_LAT/FeatureServer/0/query?where=GSI_REF%3D${ref}&outFields=*&f=html`;

/** The split view of a wreck on the 10 m grid and on its survey's own, when we host that one: then the card's main link. */
export function fineLink(w: { ref: number; lat: number; lng: number; length?: number } | undefined, place: string) {
  const cut = w && CUTOUTS[w.ref];
  if (!cut) return undefined;
  const [lat, lng] = cut.at ?? [w.lat, w.lng];
  return { href: compareHref({ lat, lng, place, length: w.length ?? cut.length }), label: `Compare with the ${Math.round(cut.cell)} m grid` };
}

export function WreckLinks({ app, fine, pelagos, infomar, model, pdf, image }: { app?: string; fine?: { href: string; label: string }; pelagos?: string; infomar?: string; model?: string; pdf?: string; image?: string }) {
  const rest: [string | undefined, string][] = [[model, '3D model'], [pdf, 'Fact sheet (PDF)'], [image, 'Full picture'], [infomar, 'INFOMAR record'], [pelagos, 'Pelagos record']];
  return (
    <div className="mt-auto flex flex-wrap items-baseline gap-x-3 gap-y-1 pt-2 text-xs">
      {fine ? <a href={fine.href} target="_blank" rel="noopener nofollow" title="INFOMAR's 10 m grid on the left, its survey's own grid on the right" className="text-sm font-medium text-fd-primary">{fine.label} ↗</a> : null}
      {app ? <a href={app} target="_blank" rel="noopener nofollow" className={fine ? 'text-fd-muted-foreground underline underline-offset-2 hover:text-fd-foreground' : 'text-sm font-medium text-fd-primary'}>{fine ? '10 m grid only' : 'Open in Terrain Viewer ↗'}</a> : null}
      {rest.map(([href, label]) => href ? <a key={label} href={href} target="_blank" rel="noopener noreferrer" className="text-fd-muted-foreground underline underline-offset-2 hover:text-fd-foreground">{label}</a> : null)}
    </div>
  );
}
