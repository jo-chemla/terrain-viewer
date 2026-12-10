// An ArcGIS FeatureServer layer read whole as GeoJSON, page after page: a
// `query?...&f=geojson` address answers at most the layer's maxRecordCount
// features (2,000 on ArcGIS Online, whatever resultRecordCount asks) and says
// `exceededTransferLimit: true` when more remain; the next page is the same
// query with `resultOffset` moved past what came. The vector overlays'
// `format: "arcgis"`. No Library entry uses it since 2026-12-10 (the English
// and Irish heritage registers it was written for were removed; their entries
// are in lib/fixtures/retired-heritage-sources.json): kept, small and tested,
// for the next FeatureServer-only source. Bounded by `maxPages` so a register of
// 150,000 records is never pulled whole by mistake.

import type { Feature, FeatureCollection } from "geojson"

type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>

export const ARCGIS_MAX_PAGES = 16

/** The page address: the query with `f=geojson` and `resultOffset`. */
export function arcgisPageUrl(url: string, offset: number): string {
  const u = new URL(url)
  u.searchParams.set("f", "geojson")
  if (offset > 0) u.searchParams.set("resultOffset", String(offset))
  else u.searchParams.delete("resultOffset")
  return u.toString()
}

/** Every feature of the query, in one collection. Throws on an HTTP or
 *  ArcGIS error (`{ error: { message } }` comes with status 200). */
export async function fetchArcgisGeoJSON(url: string, opts: { fetchFn?: FetchLike; maxPages?: number; signal?: AbortSignal } = {}): Promise<FeatureCollection> {
  const fetchFn: FetchLike = opts.fetchFn ?? ((u, init) => fetch(u, init))
  const maxPages = opts.maxPages ?? ARCGIS_MAX_PAGES
  const features: Feature[] = []
  for (let page = 0; page < maxPages; page++) {
    const res = await fetchFn(arcgisPageUrl(url, features.length), { signal: opts.signal })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const body = (await res.json()) as { features?: unknown; properties?: { exceededTransferLimit?: boolean }; exceededTransferLimit?: boolean; error?: { message?: string } } | null
    if (body?.error) throw new Error(`ArcGIS: ${body.error.message ?? "error"}`)
    const got = Array.isArray(body?.features) ? (body.features as Feature[]) : []
    features.push(...got)
    const more = body?.properties?.exceededTransferLimit ?? body?.exceededTransferLimit ?? false
    if (!more || !got.length) break
  }
  return { type: "FeatureCollection", features }
}
