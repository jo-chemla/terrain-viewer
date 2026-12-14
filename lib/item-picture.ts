// An item's picture, one rule for every place that shows one: the timeline's
// tick card and the Sources Coverage click card (until 2026-12-14 the click
// card found pictures the tick card did not: the ELI layers' tile stand-ins).
//
// In order: the catalog's own thumbnail (with its larger preview when it has
// one); for an OSM Editor Layer Index layer, the layer's own tile under the
// point (lib/eli-thumb.ts); for a catalog item drawn from a tile template
// (a Map Warper or Wikimaps map, a national series' layer), its tile under
// the point, or at its centre when the point is outside it. Nothing for the
// rest (a COG with no thumbnail asset).
import { eliThumbsAt, eliTileThumb } from "./eli-thumb"
import { catalogBasemap } from "./timeline-catalogs"

export interface PictureOf {
  thumb?: string
  preview?: string
  /** An ELI layer id (a coverage leaf's footprint, a tick of the ELI catalog). */
  eliId?: string
  /** A catalog item's ref (its registered basemap). */
  ref?: string
}
export interface Picture { thumb: string; preview?: string }
/** Where the picture is asked: the point (a click, the view's centre) and the map's zoom. */
export interface PictureAt { lng: number; lat: number; zoom: number }

/** The picture a catalog item's tile template gives at `at` (or at its centre). */
function templatePicture(ref: string, at: PictureAt): string | undefined {
  const src = catalogBasemap(ref)
  if (!src?.url || !/\{z\}/.test(src.url) || src.type === "iiif" || src.type === "cog") return undefined
  const b = src.bounds
  const inside = !b || (at.lng >= b[0] && at.lng <= b[2] && at.lat >= b[1] && at.lat <= b[3])
  const [lng, lat] = inside ? [at.lng, at.lat] : [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]
  return eliTileThumb({ tiles: [src.url], minzoom: src.minzoom, maxzoom: src.maxzoom }, lng, lat, at.zoom)
}

/** The picture known at once (the catalog's own, a tile template's), or null. */
export function itemPictureNow(it: PictureOf, at: PictureAt): Picture | null {
  if (it.thumb) return { thumb: it.thumb, preview: it.preview }
  const t = it.ref ? templatePicture(it.ref, at) : undefined
  return t ? { thumb: t } : null
}

/** The pictures of several items: those known at once, then the ELI layers'
 *  tiles (one index read for all of them). Items with no picture are absent. */
export async function itemPictures<T>(items: readonly T[], of: (t: T) => PictureOf, at: PictureAt): Promise<Map<T, Picture>> {
  const out = new Map<T, Picture>()
  const eli: T[] = []
  for (const t of items) {
    const p = of(t)
    const now = itemPictureNow(p, at)
    if (now) out.set(t, now)
    else if (p.eliId) eli.push(t)
  }
  if (eli.length) {
    const thumbs = await eliThumbsAt([...new Set(eli.map((t) => of(t).eliId!))], at.lng, at.lat, at.zoom)
    for (const t of eli) { const u = thumbs.get(of(t).eliId!); if (u) out.set(t, { thumb: u }) }
  }
  return out
}
