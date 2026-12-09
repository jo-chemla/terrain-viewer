// Zoom to frames a vector overlay's whole dataset, as the raster "Fit to
// bounds" does: never only what the view happens to have drawn (Jonathan,
// 2026-12-09: "really frame the whole vector dataset or raster dataset, just
// auto fit zoomto simple"). The extent, first found wins:
//   1. the entry's `bounds` (the whole world for a worldwide one),
//   2. a GeoJSON file: the box of its features (or its own `bbox`),
//   3. a TileJSON: its `bounds`,
//   4. a PMTiles archive: its header's bounds,
//   5. a MapLibre style: the union of its sources' `bounds`.
// Each answer is asked once per address. An MVT template, a CityJSON set or
// a converted KML/GPX file has nothing to ask: the entry's sample place is
// the fallback when no extent is found at all, else the world.
//
//   node scripts/test-lib.mjs lib/dataset-extent.test.ts
import type { Geometry, Position } from "geojson"
import { PMTiles } from "pmtiles"
import type { VectorSourceEntry } from "./source-schema"

export type Bbox = [number, number, number, number]
/** The world as Web Mercator draws it. */
export const WORLD_BBOX: Bbox = [-180, -85.051129, 180, 85.051129]

export function isBbox(b: unknown): b is Bbox {
  return Array.isArray(b) && b.length >= 4 && b.slice(0, 4).every((v) => typeof v === "number" && Number.isFinite(v)) && b[0] <= b[2] && b[1] <= b[3]
}

/** Clamped to the Mercator world (a TileJSON or header may say ±90). */
const clampBbox = (b: number[]): Bbox => [Math.max(-180, b[0]), Math.max(WORLD_BBOX[1], b[1]), Math.min(180, b[2]), Math.min(WORLD_BBOX[3], b[3])]

/** The box around a set of GeoJSON geometries (null when there are none). */
export function geometriesBounds(geoms: readonly (Geometry | null | undefined)[]): Bbox | null {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity
  const add = (p: Position) => {
    const [x, y] = p
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    if (x < w) w = x
    if (x > e) e = x
    if (y < s) s = y
    if (y > n) n = y
  }
  const walk = (g: Geometry) => {
    switch (g.type) {
      case "Point": add(g.coordinates); break
      case "MultiPoint": case "LineString": g.coordinates.forEach(add); break
      case "MultiLineString": case "Polygon": g.coordinates.forEach((r) => r.forEach(add)); break
      case "MultiPolygon": g.coordinates.forEach((p) => p.forEach((r) => r.forEach(add))); break
      case "GeometryCollection": g.geometries.forEach(walk); break
    }
  }
  for (const g of geoms) if (g) walk(g)
  return w <= e && s <= n ? [w, s, e, n] : null
}

/** A GeoJSON document's extent: its own `bbox`, else its features' box. */
export function geojsonBounds(doc: unknown): Bbox | null {
  const d = doc as { type?: string; bbox?: unknown; features?: { geometry?: Geometry | null }[]; geometry?: Geometry | null } | null
  if (!d || typeof d !== "object") return null
  if (isBbox(d.bbox)) return [d.bbox[0], d.bbox[1], d.bbox[2], d.bbox[3]]
  if (Array.isArray(d.features)) return geometriesBounds(d.features.map((f) => f?.geometry))
  if (d.type === "Feature") return geometriesBounds([d.geometry])
  return d.type ? geometriesBounds([d as Geometry]) : null
}

/** The union of a style's sources' `bounds` (null when none states one). */
export function styleBounds(style: unknown): Bbox | null {
  const sources = (style as { sources?: Record<string, { bounds?: unknown }> } | null)?.sources
  let box: Bbox | null = null
  for (const s of Object.values(sources ?? {})) {
    if (!isBbox(s?.bounds)) continue
    const b = s.bounds
    box = box ? [Math.min(box[0], b[0]), Math.min(box[1], b[1]), Math.max(box[2], b[2]), Math.max(box[3], b[3])] : [b[0], b[1], b[2], b[3]]
  }
  return box
}

export type PmtilesBounds = (url: string) => Promise<Bbox | null>
const pmtilesHeaderBounds: PmtilesBounds = async (url) => {
  const h = await new PMTiles(url).getHeader()
  const b = [h.minLon, h.minLat, h.maxLon, h.maxLat]
  return isBbox(b) ? b : null
}

export interface ExtentOptions {
  fetcher?: typeof fetch
  pmtiles?: PmtilesBounds
  /** The entry's address, resolved (release filled, app files under the base path). */
  url?: string | null
}

const asked = new Map<string, Promise<Bbox | null>>()
/** For tests: forget the answers. */
export function resetDatasetExtents() { asked.clear() }

/** The dataset's whole extent, or null when none can be found. */
export function vectorDatasetExtent(entry: VectorSourceEntry, opts: ExtentOptions = {}): Promise<Bbox | null> {
  if (isBbox(entry.bounds)) return Promise.resolve(clampBbox(entry.bounds))
  const url = opts.url ?? entry.url
  const fetcher = opts.fetcher ?? fetch
  if (!url || url.includes("{release}")) return Promise.resolve(null)
  const json = async () => { const r = await fetcher(url); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json() as Promise<unknown> }
  let ask: (() => Promise<Bbox | null>) | null = null
  if (entry.type === "geojson" && entry.format !== "kml" && entry.format !== "gpx" && entry.format !== "arcgis") ask = async () => geojsonBounds(await json())
  else if (entry.type === "tilejson") ask = async () => { const b = (await json() as { bounds?: unknown })?.bounds; return isBbox(b) ? b : null }
  else if (entry.type === "pmtiles") ask = () => (opts.pmtiles ?? pmtilesHeaderBounds)(url.replace(/^pmtiles:\/\//i, ""))
  else if (entry.type === "style") ask = async () => styleBounds(await json())
  if (!ask) return Promise.resolve(null)
  const key = `${entry.type}|${url}`
  let p = asked.get(key)
  if (!p) {
    p = ask().then((b) => (b ? clampBbox(b) : null), (e) => { asked.delete(key); console.warn(`[zoom to] ${entry.id}: no extent (${e instanceof Error ? e.message : e})`); return null })
    asked.set(key, p)
  }
  return p
}

/** What Zoom to does with an entry: fit its extent; with none found, fly to
 *  its sample place; with no sample either, fit the world. */
export async function vectorZoomTarget(entry: VectorSourceEntry, opts: ExtentOptions = {}): Promise<{ bounds: Bbox } | { center: [number, number]; zoom: number }> {
  const bounds = await vectorDatasetExtent(entry, opts)
  if (bounds) return { bounds }
  const s = entry.sample
  if (s && Number.isFinite(s.lng) && Number.isFinite(s.lat)) return { center: [s.lng, s.lat], zoom: Math.max(s.zoom, entry.minzoom ?? 0) }
  return { bounds: WORLD_BBOX }
}
