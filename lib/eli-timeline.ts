// The OSM Editor Layer Index on the historical timeline: about 1,300 ELI
// layers carry a capture date (startDate, often an endDate), from 1840s
// historical maps to recent orthophotos. The "OSM ELI" timeline pill puts a
// tick at each dated layer covering the view; picking one makes that layer
// the view's basemap (the same conversion the coverage modal's "Use as
// basemap" does), under an id with a fixed prefix so the timeline still
// knows the view is on a dated ELI layer and keeps its handle.
import type { CustomBasemapSource } from "./settings-atoms"
import { loadEliCoverageFeatures } from "./eli-geometry"
import { ELI_BASEMAP_PREFIX } from "./catalog-item-ref"
import { captureOutline, type Outline } from "./item-footprint"
import type { Feature, Geometry, GeometryCollection } from "geojson"

/** A coverage feature's layer id (the shard's properties.id). */
const featureId = (f: Feature) => String((f.properties as { id?: unknown } | null)?.id)
/** Nested coordinate arrays of any geometry but a collection. */
type Coords = number | Coords[]
const coordsOf = (g: Geometry): Coords => (g as Exclude<Geometry, GeometryCollection>).coordinates as Coords

export { ELI_BASEMAP_PREFIX }
export const isEliBasemapId = (id: string | undefined | null): boolean => !!id && id.startsWith(ELI_BASEMAP_PREFIX)
export const eliLayerIdOf = (basemapId: string): string => basemapId.slice(ELI_BASEMAP_PREFIX.length)

/** "2014" -> 1 January 2014; "2014-06" -> 1 June; "2014-06-12" -> that day.
 *  A year alone sits at the start of the year, not mid-year. */
export function eliDateMs(s?: string | null): number | null {
  if (!s) return null
  const m = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/.exec(s.trim())
  if (!m) return null
  const y = Number(m[1]), mo = m[2] ? Number(m[2]) - 1 : 0, d = m[3] ? Number(m[3]) : 1
  const t = Date.UTC(y, mo, d)
  return Number.isFinite(t) ? t : null
}

/** The day an ELI layer was captured on, for the source made of it: only a
 *  start date with its day and no other end (most layers give a year). */
export const eliCaptureDate = (l: { startDate?: string | null; endDate?: string | null }): string | undefined =>
  l.startDate && /^\d{4}-\d{2}-\d{2}$/.test(l.startDate) && !l.startDate.endsWith("-01-01") && (!l.endDate || l.endDate === l.startDate) ? l.startDate : undefined

export interface EliTick { source: "eli"; key: number; dateMs: number; label: string; ref: string; meta?: { gsd?: number; provider?: string; url?: string; licence?: string; date?: string; bounds?: [number, number, number, number]; footprint?: Outline } }

type DatedLayer = { id: string; name: string; category?: string; requiresKeys: string[]; tiles?: string[]; startDate?: string; endDate?: string; maxzoom?: number; attributionUrl?: string; url?: string; licenseUrl?: string; bounds?: [number, number, number, number]; footprint?: Outline }

/** Imagery and maps only (not QA or OSM-derived styles), keyless, with a
 *  tile URL and a start date. Ticks keep a unique key: several layers can
 *  share a date, and the key is the list's React key. */
export function eliLayersToTicks(layers: DatedLayer[]): EliTick[] {
  const keep = new Set<string | undefined>(["photo", "historicphoto", "map", "historicmap", undefined])
  const rows: EliTick[] = []
  const used = new Set<number>()
  for (const l of layers) {
    if (!keep.has(l.category) || l.requiresKeys.length || !l.tiles?.length) continue
    const dateMs = eliDateMs(l.startDate)
    if (dateMs === null) continue
    let key = dateMs
    while (used.has(key)) key += 1
    used.add(key)
    const span = l.endDate && l.endDate !== l.startDate ? `${l.startDate}–${l.endDate}` : l.startDate
    // One pixel at the layer's max zoom (equator; a per-layer latitude
    // would need its polygon), the only resolution the index carries.
    const gsd = l.maxzoom ? 40075016.686 / (256 * 2 ** l.maxzoom) : undefined
    rows.push({ source: "eli", key, dateMs, label: `${l.name} · ${span}`, ref: l.id, meta: { gsd, provider: "OSM Editor Layer Index", url: l.attributionUrl || l.url || undefined, licence: l.licenseUrl || undefined, date: l.startDate || undefined, bounds: l.bounds, footprint: l.footprint } })
  }
  return rows.sort((a, b) => a.dateMs - b.dateMs)
}

/** The dated ELI layers whose real coverage polygon touches the view. The
 *  index's own viewport query matches bounding boxes, which overshoot: a
 *  national layer with overseas territories (IGN's BD Ortho) has a box that
 *  reaches New York. Undated layers are dropped before any polygon loads. */
export async function datedEliLayersInView(bbox: [number, number, number, number]): Promise<DatedLayer[]> {
  const eli = await import("@osm-editor-kit/maplibre-editor-layer-index")
  const layers = (await eli.loadLayersInViewport(bbox, { includeWorldwide: false })).filter((l) => !!l.startDate)
  if (!layers.length) return []
  const [{ booleanIntersects, bboxPolygon }, fc] = await Promise.all([import("@turf/turf"), loadEliCoverageFeatures(layers)])
  const view = bboxPolygon(bbox)
  const touching = new Set<string>()
  for (const f of fc.features) {
    if (!f.geometry) continue
    try { if (booleanIntersects(f as Feature<Geometry>, view)) touching.add(featureId(f)) } catch { touching.add(featureId(f)) }
  }
  // A layer with no polygon at all (none in the shard) keeps its box match.
  const withPolygon = new Set(fc.features.map(featureId))
  // Each layer's polygon box: its footprint on the map and its extent in the lists.
  const shapes = new Map<string, Feature[]>()
  const boxes = new Map<string, [number, number, number, number]>()
  for (const f of fc.features) {
    if (!f.geometry) continue
    const id = featureId(f)
    shapes.set(id, [...(shapes.get(id) ?? []), f])
    const b = boxes.get(id) ?? [Infinity, Infinity, -Infinity, -Infinity]
    const walk = (c: Coords): void => { if (!Array.isArray(c)) return; if (typeof c[0] === "number") { const [x, y] = c as number[]; if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y } else c.forEach(walk) }
    walk(coordsOf(f.geometry))
    boxes.set(id, b)
  }
  return layers.filter((l) => touching.has(l.id) || !withPolygon.has(l.id)).map((l) => ({ ...l, bounds: boxes.get(l.id), footprint: captureOutline(shapes.get(l.id) ?? []) }))
}

/** One ELI layer as a basemap source (the coverage modal's "Use as
 *  basemap", the timeline's ELI ticks). */
export async function eliLayerAsBasemap(layerId: string): Promise<CustomBasemapSource> {
  const eli = await import("@osm-editor-kit/maplibre-editor-layer-index")
  const layer = await eli.getLayerHydrated(layerId)
  if (!layer) throw new Error(`ELI layer ${layerId}: tile URLs could not be loaded`)
  if (layer.requiresKeys.length > 0) throw new Error(`ELI layer ${layerId} needs an API key (${layer.requiresKeys.join(", ")})`)
  const spec = eli.getRasterSourceSpec(layer)
  if (!spec.tiles.length) throw new Error(`ELI layer ${layerId} has no tile URL`)
  const dates = layer.startDate ? ` · ${layer.endDate && layer.endDate !== layer.startDate ? `${layer.startDate}–${layer.endDate}` : layer.startDate}` : ""
  // Its coverage polygon's box, for the coverage tree's zoom-to-fit.
  let bounds: [number, number, number, number] | undefined
  try {
    const fc = await loadEliCoverageFeatures([layer])
    const pts: [number, number][] = []
    const walk = (c: Coords): void => { if (!Array.isArray(c)) return; if (typeof c[0] === "number") pts.push(c as [number, number]); else c.forEach(walk) }
    for (const f of fc.features) if (f.geometry) walk(coordsOf(f.geometry))
    if (pts.length) bounds = [Math.min(...pts.map((q) => q[0])), Math.min(...pts.map((q) => q[1])), Math.max(...pts.map((q) => q[0])), Math.max(...pts.map((q) => q[1]))]
  } catch { /* worldwide or no polygon */ }
  return {
    bounds, captureDate: eliCaptureDate(layer),
    id: `${ELI_BASEMAP_PREFIX}${layerId}`, name: layer.name, url: spec.tiles[0], type: "tms", scheme: spec.scheme ?? "xyz",
    minzoom: spec.minzoom, maxzoom: spec.maxzoom, role: layer.overlay ? "overlay" : "basemap",
    description: `OSM Editor Layer Index id ${layer.id}${dates}`,
    attribution: layer.attributionText || undefined, licenseUrl: layer.licenseUrl || undefined,
    infoUrl: layer.attributionUrl || "https://osm-editor-kit.github.io/maplibre-editor-layer-index/", provider: "eli",
  }
}
