import { gsdFromGcps } from "./allmaps-gsd"
import { derivedManifestUrl, iiifThumbUrl } from "./iiif-date"
import { bboxKey, createQueryCache, type Bbox4 } from "./query-cache"
import { atom } from "jotai"
import { createParser } from "nuqs"
import type { FeatureCollection, Feature, Polygon, Position } from "geojson"
import customSources from "./custom-sources.json"
import { coverageVisibleAtom, type CustomTerrainSource, type CustomBasemapSource } from "./settings-atoms"
import { loadEliCoverageFeatures } from "./eli-geometry"
import { hasHostedOutline } from "./hosted-terrain"
import { QMS_API, QMS_SUPPORTED_TYPES, parseQmsExtent, type QmsSearchResult } from "./qms"

/**
 * Coverage overlays (Source Info section): vector footprints of where a
 * source has data, drawn on the map so a blank area can be told apart from a
 * slow one. Independent of what is loaded in the BYOD lists - the whole
 * library and the whole Editor Layer Index are offered, as a tree:
 *
 *   mapterhorn   - Mapterhorn's own coverage vector tiles
 *                  (single-archive-tiles.mapterhorn.com/coverage/{z}/{x}/{y}.mvt,
 *                  layer "coverage", property "source": a national source id,
 *                  or "glo30" for the Copernicus fallback). Rendered straight
 *                  from the tiles, not from GeoJSON.
 *   lib:<id>     - a terrain library entry's declared bounds (whether or not
 *                  it is loaded).
 *   blib:<id>    - a basemap library entry's declared bounds.
 *   eli:<id>     - an OSM Editor Layer Index layer's real coverage polygon
 *                  (loaded from the ELI package). Offered for the layers
 *                  covering the current view when the picker opens.
 *   terrain:<id> / basemap:<id> - a loaded custom source that is not a
 *                  library entry, from its declared bounds (or the ELI polygon
 *                  for a basemap added from the index).
 *
 * The selection is shared state (parseAsCoverageOverlays below). GeoJSON
 * feature properties are flat so the map layer can read them: overlay, label,
 * detail, color, hollow, url.
 */
export const coverageOverlaysAtom = atom<string[]>([])
/** Coverage leaves whose footprints are being fetched (a per-view query or
 *  a file), for the spinners of the Sources Coverage and catalog trees;
 *  set by CoverageOverlayLayer. */
export const coverageLoadingAtom = atom<Record<string, boolean>>({})
/** Each coverage leaf's footprint count as drawn, for the item counts of the Sources Coverage
 *  headers (lib/catalog-progress.ts); set by CoverageOverlayLayer. A leaf
 *  drawn from vector tiles (Mapterhorn) has none. */
export const coverageCountsAtom = atom<Record<string, number>>({})

/** True when `next` holds an id `prev` does not: a write that switches a
 *  footprint on. */
export function coverageGainsIds(prev: readonly string[], next: readonly string[]): boolean {
  const had = new Set(prev)
  return next.some((id) => !had.has(id))
}

/** A user tick in the coverage tree (a leaf, a group, a section): writes the
 *  selection and, when it switches a footprint on while the master switch
 *  (coverageVisibleAtom) is off, turns the master on too, or the tick would
 *  draw nothing. Unticking never touches the master. The automatic writes
 *  (the URL mirror, the active sources' extents) go to coverageOverlaysAtom
 *  directly and leave the master as the user set it. */
export const tickCoverageOverlaysAtom = atom(null, (get, set, update: (prev: string[]) => string[]) => {
  const prev = get(coverageOverlaysAtom)
  const next = update(prev)
  if (next === prev) return
  set(coverageOverlaysAtom, next)
  if (coverageGainsIds(prev, next) && !get(coverageVisibleAtom)) set(coverageVisibleAtom, true)
})

export const MAPTERHORN_COVERAGE_TILES = "https://single-archive-tiles.mapterhorn.com/coverage/{z}/{x}/{y}.mvt"
export const MAPTERHORN_COVERAGE_LAYER = "coverage"

export interface MapterhornSourceMeta { source: string; name: string; producer: string; resolution: number; website?: string }
/** The coverages drawn straight from vector tiles, not from GeoJSON: Mapterhorn's elevation and,
 *  since its tiles list their sources (2026-12-18: Sentinel-2, SWISSIMAGE, Blue Marble under
 *  them), Mapterhorn Imagery, which is the basemap library entry's own leaf. `fallback` is the
 *  source under all the others, drawn hollow. */
export interface TileCoverage { id: string; tiles: string; meta: string; fallback: string; fallbackDetail: string; label: string; color: string; useAs: "terrain" | "basemap"; group: { key: string; label: string }; url: (source: string) => string }
export const TILE_COVERAGES: TileCoverage[] = [
  { id: "mapterhorn", tiles: MAPTERHORN_COVERAGE_TILES, meta: "https://download.mapterhorn.com/attribution.json", fallback: "glo30", fallbackDetail: "Copernicus GLO-30 fallback (30 m)",
    label: "Mapterhorn", color: "#8b5cf6", useAs: "terrain", group: { key: "mapterhorn", label: "Mapterhorn" }, url: (src) => `https://mapterhorn.com/attribution/#${src}` },
  { id: "blib:mapterhorn-imagery", tiles: "https://single-archive-tiles.mapterhorn.com/imagery/coverage/{z}/{x}/{y}.mvt", meta: "https://download.mapterhorn.com/imagery/attribution.json", fallback: "zzbluemarble", fallbackDetail: "Blue Marble fallback (500 m)",
    label: "Mapterhorn Imagery", color: "#f59e0b", useAs: "basemap", group: { key: "basemapLibrary", label: "Basemap library" }, url: () => "https://mapterhorn.com/attribution/" },
]
export const isTileCoverage = (id: string): boolean => TILE_COVERAGES.some((c) => c.id === id)
const mapterhornMetas = new Map<string, Promise<Record<string, MapterhornSourceMeta>>>()
/** Mapterhorn's source catalog (download.mapterhorn.com/attribution.json):
 *  per-source grid resolution, product name and producer, keyed by the
 *  "source" id the coverage tiles carry. Fetched once, on first use. */
export function getMapterhornSourceMeta(url = "https://download.mapterhorn.com/attribution.json"): Promise<Record<string, MapterhornSourceMeta>> {
  let meta = mapterhornMetas.get(url)
  if (!meta) {
    meta = fetch(url).then((r) => r.json()).then((rows: MapterhornSourceMeta[]) =>
      Object.fromEntries(rows.map((r) => [r.source, r]))).catch((e) => { mapterhornMetas.delete(url); throw e })
    mapterhornMetas.set(url, meta)
  }
  return meta
}

export interface CoverageLeaf { id: string; label: string; color: string; detail?: string; /** The dataset's own page (the label links there). */ url?: string; /** [west, south, east, north], for the zoom-to-fit button. */ bounds?: [number, number, number, number]; /** Left off when its group or section is ticked: only its own box turns it on (the 3DTiled large footprints and by-set leaves). */ optIn?: boolean }
export interface CoverageGroup { key: string; label: string; color: string; leaves: CoverageLeaf[]; note?: string; section: "Terrain" | "Basemaps"; parent?: string }

export const OVERLAY_COLORS = { qms: "#0891b2", allmaps: "#d946ef", mapterhorn: "#8b5cf6", library: "#10b981", basemapLibrary: "#f59e0b", eli: "#0ea5e9", yours: "#ec4899", yourBasemaps: "#ef4444", bing3d: "#6366f1", google3d: "#f43f5e", flai: "#14b8a6", esri3d: "#a855f7", otRaster: "#84cc16", otPointCloud: "#eab308", gliht: "#f97316", brazilLidar: "#65a30d", tiled3d: "#0d9488" }

/** National LiDAR programmes (scripts/build-national-lidar-coverage.mjs ->
 *  public/coverage/national-lidar.geojson): one leaf per programme, the
 *  file's `source` property. Drawn as outlines: they are country-wide and
 *  would tint whole countries over the 3D footprints. */
export const NATIONAL_LIDAR_LEAVES: { id: string; source: string; label: string; detail: string; color: string; url: string }[] = [
  { id: "natl-ign-lidarhd", source: "ign-lidarhd", label: "France: IGN LiDAR HD", detail: "classified clouds, 50 cm DTM and DSM", color: "#2563eb", url: "https://geoservices.ign.fr/lidarhd" },
  { id: "natl-ahn", source: "ahn", label: "Netherlands: AHN", detail: "0.5 m DTM and DSM, point clouds", color: "#ea580c", url: "https://www.ahn.nl/" },
  { id: "natl-swisssurface3d", source: "swisssurface3d", label: "Switzerland: swissSURFACE3D", detail: "point cloud, 0.5 m DSM", color: "#854d0e", url: "https://www.swisstopo.admin.ch/en/height-model-swisssurface3d" },
  { id: "natl-ea-nlp", source: "ea-nlp", label: "England: EA National LIDAR Programme", detail: "1 m DTM and DSM, point clouds", color: "#16a34a", url: "https://environment.data.gov.uk/DefraDataDownload/?Mode=survey" },
  { id: "natl-usgs-3dep", source: "usgs-3dep", label: "United States: USGS 3DEP", detail: "public point clouds (EPT)", color: "#7c3aed", url: "https://www.usgs.gov/3d-elevation-program" },
]

/** The sets of the 3DTiled aggregates (jo-chemla/3dtiled-to-3dtiles,
 *  packages/tile-server/aggregate-sets/<set>.json), as the 3DTiled build tags
 *  each footprint (`set`), with the counts of its last run (2026-12-27) for
 *  the leaf details. The same footprints as the format groups, cut the other
 *  way: these leaves are opt-in (a group or section tick leaves them off) so
 *  nothing is drawn twice. A `rule` set is not a list of its own but a rule
 *  over the others (open and regional lidar, non-commercial licences, no
 *  licence stated): the build lists them on each footprint (`in`). The US
 *  regional lidar (lidar-usa, lidar-usa-regional) is outside "world" since
 *  2026-12-26: the build tags it `extra`, the format-and-size leaves leave it
 *  out, and it shows under its own set and under "open-regional". vexcel is
 *  not in the server's index (its tiles need a key); neither is flai since
 *  2026-12-08 (FLAI has its own leaf, "FLAI open LiDAR"), and a
 *  `3dtiled-set-flai` id left in a link loads nothing. The 3 built-in
 *  RESOURCES.md demos are tagged set "world" and have no leaf here. */
export const TILED3D_SETS: { set: string; label: string; count: number; color: string; rule?: boolean }[] = [
  { set: "open-regional", label: "Open data with regional lidar", count: 5067, color: "#059669", rule: true },
  { set: "licence-unknown", label: "Licence not stated", count: 4542, color: "#6b7280", rule: true },
  { set: "open-nc", label: "Open, non-commercial (CC NC/ND)", count: 442, color: "#db2777", rule: true },
  { set: "esri-sites", label: "Esri scene layers of sites", count: 2609, color: "#2563eb" },
  { set: "lidar-usa-regional", label: "US regional lidar (state and region wide)", count: 2236, color: "#15803d" },
  { set: "photomeshes-world", label: "City photomeshes worldwide", count: 1184, color: "#e11d48" },
  { set: "esri-pointclouds", label: "Esri point-cloud layers", count: 965, color: "#0369a1" },
  { set: "lidar-usa", label: "US city and county lidar", count: 841, color: "#4d7c0f" },
  { set: "vendor-meshes", label: "Vendor demo meshes (not open)", count: 768, color: "#ea580c" },
  { set: "openheritage3d", label: "Open Heritage 3D", count: 441, color: "#be185d" },
  { set: "esri-pointclouds-intensity", label: "Esri point clouds, intensity only", count: 407, color: "#0e7490" },
  { set: "vendor-scans", label: "Vendor scans (not open)", count: 360, color: "#c2410c" },
  { set: "plateau", label: "PLATEAU (Japan 3D city models)", count: 315, color: "#dc2626" },
  { set: "small-scans", label: "Small scans (interiors, objects, under 20 m)", count: 264, color: "#ca8a04" },
  { set: "restricted-meshes", label: "Restricted meshes (not open)", count: 244, color: "#78716c" },
  { set: "disasters", label: "Disaster flights (FEMA, Civil Air Patrol)", count: 234, color: "#b91c1c" },
  { set: "pointclouds-world", label: "Colour point clouds worldwide", count: 216, color: "#0284c7" },
  { set: "splats-world", label: "Gaussian-splat tilesets", count: 148, color: "#7c3aed" },
  { set: "japan-pointclouds", label: "Japan colour point clouds", count: 109, color: "#16a34a" },
  { set: "buildings-3d", label: "Open 3D buildings (LoD1, LoD2)", count: 75, color: "#64748b" },
  { set: "cities", label: "Open city and national photomeshes", count: 57, color: "#f59e0b" },
  { set: "heritage-meshes", label: "Heritage meshes", count: 35, color: "#a16207" },
  { set: "aerometrex", label: "Aerometrex (not open)", count: 11, color: "#0891b2" },
  { set: "esri-3d", label: "Esri Living Atlas meshes", count: 2, color: "#9333ea" },
  { set: "funes", label: "funes.world splats", count: 2, color: "#c026d3" },
]

/** NextGIS QMS: the services whose declared extent intersects the view, from
 *  the list endpoint's `intersects_extent` filter (the view as a WKT
 *  polygon), working TMS and WMS only. Sized to the zoom like the Allmaps
 *  outlines: services much smaller than the view are left out when zoomed
 *  out, continental and worldwide ones when zoomed in (a national basemap
 *  stays listed over a city). */
export async function loadQmsCoverage(bounds: { getWest(): number; getSouth(): number; getEast(): number; getNorth(): number }, signal?: AbortSignal): Promise<FeatureCollection> {
  const w = Math.max(-180, bounds.getWest()), e = Math.min(180, bounds.getEast())
  const s = Math.max(-85, bounds.getSouth()), n = Math.min(85, bounds.getNorth())
  const areaM2 = (ws: number, ss: number, es: number, ns: number) => Math.abs((es - ws) * 111320 * Math.cos(((ss + ns) / 2) * Math.PI / 180) * (ns - ss) * 110540)
  const viewM2 = areaM2(w, s, e, n)
  const minM2 = viewM2 / 2000, maxM2 = Math.max(viewM2 * 50, 2e12)
  const poly = `POLYGON((${w} ${s},${e} ${s},${e} ${n},${w} ${n},${w} ${s}))`
  const features: Feature[] = []
  let url: string | null = `${QMS_API}?intersects_extent=${encodeURIComponent(poly)}&cumulative_status=works&limit=100`
  for (let page = 0; url && page < 3 && features.length < 150; page++) {
    const res: Response = await fetch(url, { signal })
    if (!res.ok) throw new Error(`QMS ${res.status}`)
    const data = await res.json() as { next?: string | null; results?: QmsSearchResult[] }
    for (const r of data.results ?? []) {
      if (!QMS_SUPPORTED_TYPES.has(r.type)) continue
      const polys = parseQmsExtent(r.extent)
      if (!polys?.length) continue
      const xs = polys.flat(2).map((c) => c[0]), ys = polys.flat(2).map((c) => c[1])
      const a = areaM2(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys))
      if (a < minM2 || a > maxM2) continue
      const km2 = a / 1e6
      features.push({
        type: "Feature",
        geometry: polys.length === 1 ? { type: "Polygon", coordinates: polys[0] } : { type: "MultiPolygon", coordinates: polys },
        properties: {
          overlay: `qms:${r.id}`, color: OVERLAY_COLORS.qms, hollow: true, noFill: true, lineWidth: 1, lineOpacity: 0.6,
          label: r.name, detail: `${r.type.toUpperCase()} · ${km2 >= 100 ? `${Math.round(km2).toLocaleString()} km²` : `${km2.toFixed(1)} km²`} · NextGIS QMS`,
          url: `https://qms.nextgis.com/geoservices/${r.id}/`, role: "basemap",
        },
      })
    }
    url = data.next ?? null
  }
  return { type: "FeatureCollection", features }
}

/** Coverage leaves drawn from a per-view query, refetched on moveend
 *  (CoverageOverlayLayer). */
type ViewBounds = { getWest(): number; getSouth(): number; getEast(): number; getNorth(): number }
/** The per-view answers, kept 10 minutes per leaf and rounded view
 *  (lib/query-cache.ts): panning back or switching a leaf off and on again
 *  asks no server again, and a query running for the same view is shared. */
const viewLeafCache = createQueryCache<FeatureCollection>({ ttlMs: 10 * 60_000 })
const cachedViewLeaf = (id: string, load: (b: ViewBounds, sig: AbortSignal) => Promise<FeatureCollection>) => (b: ViewBounds, signal?: AbortSignal): Promise<FeatureCollection> => {
  const bbox: Bbox4 = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]
  // A snapshot of the bounds: the map's own object moves on.
  const frozen: ViewBounds = { getWest: () => bbox[0], getSouth: () => bbox[1], getEast: () => bbox[2], getNorth: () => bbox[3] }
  return viewLeafCache.get(`${id}|${bboxKey(bbox)}`, (sig) => load(frozen, sig), signal)
}
export const VIEW_COVERAGE_LEAVES: Record<string, (bounds: ViewBounds, signal?: AbortSignal) => Promise<FeatureCollection>> = {
  allmapsAll: cachedViewLeaf("allmapsAll", (b, sig) => loadAllmapsCoverage("allmapsAll", b, sig)),
  allmapsRumsey: cachedViewLeaf("allmapsRumsey", (b, sig) => loadAllmapsCoverage("allmapsRumsey", b, sig)),
  qmsAll: cachedViewLeaf("qmsAll", (b, sig) => loadQmsCoverage(b, sig)),
}

const ELI_ID_RE = /OSM Editor Layer Index id (\S+)/
type Bounded = { id: string; name: string; bounds?: number[]; type?: string; resolutionM?: number; maxzoom?: number; infoUrl?: string }
const TERRAIN_LIB = customSources.SAMPLE_TERRAIN_SOURCES as Bounded[]
const BASEMAP_LIB = customSources.SAMPLE_BASEMAPS_SOURCES as Bounded[]

export interface EliLike { id: string; name: string; category?: string; countryCodes: string[]; infoUrl?: string }

/** Allmaps (annotations.allmaps.org): one endpoint, /maps.geojson, returns
 *  the warped outline of every georeferenced map intersecting a bbox, at most
 *  50 per call (the view's quarters are asked too when it is full), filterable by the IIIF image host (David Rumsey's maps are
 *  in there, imported from his Georeferencer data). The two Allmaps leaves
 *  are drawn from it for the current view (CoverageOverlayLayer refetches on
 *  moveend), not one entry per map. */
export const ALLMAPS_API = "https://annotations.allmaps.org"
/** The most maps one maps.geojson call returns, whatever `limit` asks. */
export const ALLMAPS_PAGE_CAP = 50
export const ALLMAPS_VIEW_LEAVES: Record<string, { domain?: string }> = {
  allmapsAll: {},
  allmapsRumsey: { domain: "www.davidrumsey.com" },
}
export interface AllmapsLike { id: string; label: string; detail: string; annotationUrl: string; pageUrl: string; /** Metres per pixel, from the control points. */ gsd?: number; /** The sheet's IIIF thumbnail. */ thumb?: string; bounds?: [number, number, number, number]; /** The IIIF canvas or manifest label. */ title?: string; /** The IIIF manifest it comes from. */ manifest?: string; providerLabel?: string; /** A year in the title. */ year?: number }
const allmapsMetaCache = new Map<string, AllmapsLike>()
export function allmapsMeta(id: string): AllmapsLike | undefined { return allmapsMetaCache.get(id) }
const RUMSEY_IIIF_RE = /davidrumsey\.com\/luna\/servlet\/iiif\/([^/]+)/
/** A IIIF resource reference: a canvas, a manifest, what it is part of. */
interface IiifRef { id?: string; type?: string; label?: unknown; partOf?: IiifRef[] }
/** What is read of an Allmaps map record (maps.geojson properties): untrusted
 *  JSON, every field optional. */
interface AllmapsMapRecord {
  id?: unknown; gcps?: unknown; modified?: unknown; created?: unknown
  _allmaps?: { scale?: unknown; area?: unknown }
  resource?: { id?: string; provider?: { label?: unknown }[]; partOf?: IiifRef[] }
}
/** A IIIF label (a language map, or a plain string): its first value. */
const firstLabel = (l: unknown): string | undefined => (l && typeof l === "object" ? (Object.values(l as Record<string, string[]>)[0] ?? [])[0] : typeof l === "string" ? l : undefined)
/** Coordinates at any depth (a ring, a polygon, a multipolygon). */
type NestedPositions = Position | NestedPositions[]
function allmapsLikeOf(p: AllmapsMapRecord): AllmapsLike {
  const id = String(p.id ?? "").split("/").pop() ?? ""
  // Metres per pixel from the control points; the API's _allmaps.scale
  // (pixels per metre) when they are not in the record.
  const gsd = Array.isArray(p.gcps) && p.gcps.length >= 2 ? gsdFromGcps(p.gcps) : (Number(p._allmaps?.scale) > 0 ? 1 / Number(p._allmaps?.scale) : undefined)
  const provider = p.resource?.provider?.[0]
  const providerLabel: string | undefined = provider?.label ? (Object.values(provider.label as Record<string, string[]>)[0] ?? [])[0] : undefined
  const resourceId: string = p.resource?.id ?? ""
  const segs = resourceId.split("/").filter(Boolean)
  const last = decodeURIComponent(segs.pop() ?? id)
  // "f1", "default"... say nothing on their own: keep the segment before.
  const imageName = last.length <= 4 && segs.length ? `${decodeURIComponent(segs.pop()!)}/${last}` : last
  const label = providerLabel ? `${providerLabel} · ${imageName}` : imageName
  const areaKm2 = Number(p._allmaps?.area) / 1e6
  const area = Number.isFinite(areaKm2) ? (areaKm2 >= 100 ? `${Math.round(areaKm2).toLocaleString()} km²` : `${areaKm2.toFixed(1)} km²`) : ""
  const detail = [area, `georeferenced ${String(p.modified ?? p.created ?? "").slice(0, 10)}`].filter(Boolean).join(" · ")
  const annotationUrl = `${ALLMAPS_API}/maps/${id}`
  // The holding institution's own page when its pattern is known (David
  // Rumsey's LUNA detail page), otherwise the map in the Allmaps viewer.
  const rumsey = resourceId.match(RUMSEY_IIIF_RE)
  const pageUrl = rumsey ? `https://www.davidrumsey.com/luna/servlet/detail/${rumsey[1]}` : `https://viewer.allmaps.org/?url=${encodeURIComponent(annotationUrl)}`
  // The canvas and the manifest the image belongs to: a title, and where a date may be.
  const canvas = p.resource?.partOf?.[0]
  const manifestEntry = canvas?.type === "Manifest" ? canvas : canvas?.partOf?.find?.((x) => x?.type === "Manifest")
  const title = firstLabel(canvas?.label) ?? firstLabel(manifestEntry?.label)
  // Not linked in the record (David Rumsey's maps, some Gallica and
  // CONTENTdm ones): derived from the image address when the archive's
  // pattern is fixed (lib/iiif-date.ts).
  const manifest: string | undefined = manifestEntry?.id ?? (resourceId ? derivedManifestUrl(resourceId) : undefined)
  const now = new Date().getUTCFullYear()
  const ym = title ? /\b(1[4-9]\d\d|20\d\d)\b/.exec(title) : null
  const year = ym && Number(ym[1]) <= now ? Number(ym[1]) : undefined
  // The sheet, 256 px: IIIF Image API 2 and 3 both take `!w,h`.
  const thumb = resourceId ? iiifThumbUrl(resourceId) : undefined
  return { id, label: title ? (providerLabel ? `${providerLabel} · ${title}` : title) : label, detail, annotationUrl, pageUrl, title, manifest, providerLabel, year, gsd, thumb }
}
/** Every map outline in the view, as coverage features. The area window
 *  keeps the ones that matter at this scale: city plans when zoomed in,
 *  regional maps when zoomed out, and no world map tinting a street view.
 *  The upper bound never drops below 2,000 km²: zoomed into a street, the
 *  city plans (Paris is 105 km²) must stay. */
export async function loadAllmapsCoverage(leafId: string, bounds: { getWest(): number; getSouth(): number; getEast(): number; getNorth(): number }, signal?: AbortSignal): Promise<FeatureCollection> {
  const w = Math.max(-180, bounds.getWest()), e = Math.min(180, bounds.getEast())
  const s = Math.max(-85, bounds.getSouth()), n = Math.min(85, bounds.getNorth())
  const midLat = ((s + n) / 2) * Math.PI / 180
  const viewM2 = Math.abs((e - w) * 111320 * Math.cos(midLat) * (n - s) * 110540)
  // Latitude first: the API reads the box as minLat,minLng,maxLat,maxLng (a
  // longitude-first box lands somewhere else entirely and returns only the
  // world maps that happen to cover both places).
  const domain = ALLMAPS_VIEW_LEAVES[leafId]?.domain
  const ask = async (box: [number, number, number, number]): Promise<Feature[]> => {
    const q = new URLSearchParams({ intersects: box.map((v) => v.toFixed(4)).join(","), limit: String(ALLMAPS_PAGE_CAP), minArea: String(Math.round(viewM2 / 500)), maxArea: String(Math.round(Math.max(viewM2 * 200, 2e9))) })
    if (domain) q.set("imageServiceDomain", domain)
    const res = await fetch(`${ALLMAPS_API}/maps.geojson?${q}`, { signal })
    if (!res.ok) throw new Error(`Allmaps ${res.status}`)
    return ((await res.json()) as FeatureCollection).features ?? []
  }
  // The API answers at most 50 maps a call whatever `limit` says (measured
  // 2026-12-09: limit=200, 500, 5000 all give 50) and has no paging. A full
  // answer is asked again for the view's four quarters (same area window),
  // so a busy city gets up to 250 maps, not the first 50.
  let found = await ask([s, w, n, e])
  if (found.length >= ALLMAPS_PAGE_CAP) {
    const ms = (s + n) / 2, mw = (w + e) / 2
    const quarters = await Promise.all(([[s, w, ms, mw], [s, mw, ms, e], [ms, w, n, mw], [ms, mw, n, e]] as [number, number, number, number][]).map((b) => ask(b).catch((err) => { if (signal?.aborted) throw err; return [] as Feature[] })))
    found = [...found, ...quarters.flat()]
  }
  const features: Feature[] = []
  const seenIds = new Set<string>()
  for (const f of found) {
    const meta = allmapsLikeOf(f.properties ?? {})
    if (!meta.id || !f.geometry || seenIds.has(meta.id)) continue
    seenIds.add(meta.id)
    const pts: [number, number][] = []
    const walk = (c: NestedPositions) => { if (typeof c[0] === "number") pts.push(c as [number, number]); else (c as NestedPositions[]).forEach(walk) }
    if ("coordinates" in f.geometry) walk(f.geometry.coordinates)
    if (pts.length) meta.bounds = [Math.min(...pts.map((q) => q[0])), Math.min(...pts.map((q) => q[1])), Math.max(...pts.map((q) => q[0])), Math.max(...pts.map((q) => q[1]))]
    allmapsMetaCache.set(meta.id, meta)
    features.push({ type: "Feature", geometry: f.geometry, properties: {
      // Outlines only: a city has hundreds of overlapping maps, and filled
      // they stacked into one opaque sheet hiding the map underneath.
      overlay: `allmaps:${meta.id}`, color: OVERLAY_COLORS.allmaps, hollow: true, noFill: true, lineWidth: 1, lineOpacity: 0.45,
      label: meta.label, detail: `${meta.detail} · Allmaps`, url: meta.pageUrl, role: "overlay", ...(meta.thumb ? { thumb: meta.thumb } : {}), ...(meta.year ? { year: meta.year } : {}),
    } })
  }
  return { type: "FeatureCollection", features }
}


/** The 3DTiled format families, as the build tags them (`kind`), with the
 *  counts of its last run (2026-12-27, world aggregate: 8 440 footprints) for
 *  the leaf details. Rerun docs/scripts/build-3dtiled-coverage.mjs and copy
 *  its per-kind table here. */
export const TILED3D_KINDS: { kind: string; label: string; color: string; note: string; counts: { small: number; large: number } }[] = [
  { kind: "3dtiles", label: "3D Tiles", color: "#0d9488", counts: { small: 1132, large: 46 }, note: "OGC 3D Tiles: photomeshes, city models (PLATEAU, CityGML), Japanese point clouds, vendor demos. Splats published as 3D Tiles are under Gaussian splats." },
  { kind: "i3s", label: "I3S (Esri scene layers)", color: "#0284c7", counts: { small: 6564, large: 53 }, note: "Esri I3S scene layers: integrated meshes and point-cloud layers found on ArcGIS Online, streamed through the 3DTiled server." },
  { kind: "copc", label: "COPC", color: "#65a30d", counts: { small: 2, large: 0 }, note: "Cloud Optimized Point Clouds. The FLAI national LiDAR surveys are not in the world aggregate: see FLAI open LiDAR under 3D and point-cloud sources." },
  { kind: "ept", label: "EPT (Entwine)", color: "#4d7c0f", counts: { small: 1, large: 2 }, note: "Entwine Point Tiles point clouds." },
  { kind: "potree", label: "Potree", color: "#ca8a04", counts: { small: 488, large: 2 }, note: "Potree point clouds: OpenHeritage3D scans and other heritage sites." },
  { kind: "splat", label: "Gaussian splats", color: "#be185d", counts: { small: 150, large: 0 }, note: "Tiled Gaussian splats: 3D Tiles with splat content (Esri's splat scenes and others) and SOG." },
]
const TILED3D_CITIES_COUNT = 57
const TILED3D_SIZES = ["small", "large"] as const
/** Every format-and-size leaf, size first as the tree lists them. */
const TILED3D_LEAVES = TILED3D_SIZES.flatMap((size) => TILED3D_KINDS.map((k) => `3dtiled-${k.kind}-${size}`))

/** Overlay ids that were leaves or groups once and are kept valid in links:
 *  `3dtiled` was the whole "open" aggregate until 2026-12-07, and now stands
 *  for the small footprints of every format (the large ones stay off unless
 *  asked for); `tiled3d-<kind>` were the format groups (format first, then
 *  size) live on 2026-12-07 before the tree went size first, and stand for
 *  both sizes of that format. Read on the way in only, never written. */
export const COVERAGE_ID_ALIASES: Record<string, string[]> = {
  "3dtiled": TILED3D_KINDS.map((k) => `3dtiled-${k.kind}-small`),
  ...Object.fromEntries(TILED3D_KINDS.map((k) => [`tiled3d-${k.kind}`, TILED3D_SIZES.map((size) => `3dtiled-${k.kind}-${size}`)])),
}

export function coverageGroups(ctx: { terrains: CustomTerrainSource[]; basemaps: CustomBasemapSource[]; eliInView: EliLike[] }): CoverageGroup[] {
  const yourTerrain: CoverageLeaf[] = []
  const yourBasemaps: CoverageLeaf[] = []
  // Loaded library entries are listed here as well (they are the user's
  // sources now); the library groups keep listing them whether loaded or not.
  for (const t of ctx.terrains) if (t.bounds) yourTerrain.push({ id: `terrain:${t.id}`, label: t.name, color: OVERLAY_COLORS.yours, url: t.infoUrl, bounds: t.bounds })
  for (const b of ctx.basemaps) {
    if (b.transient) continue
    const eli = b.provider === "eli" && ELI_ID_RE.test(b.description ?? "")
    if (b.bounds || eli) yourBasemaps.push({ id: `basemap:${b.id}`, label: b.name, color: eli ? OVERLAY_COLORS.eli : OVERLAY_COLORS.yourBasemaps, url: b.infoUrl, bounds: b.bounds })
  }
  const groups: CoverageGroup[] = [
    { section: "Terrain", key: "mapterhorn", label: "Mapterhorn", color: OVERLAY_COLORS.mapterhorn, note: "Mapterhorn's own coverage tiles: which national source covers each area, hollow where it falls back to Copernicus GLO-30.",
      leaves: [{ id: "mapterhorn", label: "Mapterhorn coverage", color: OVERLAY_COLORS.mapterhorn, url: "https://mapterhorn.com/" }] },
    // One group, because they answer one question: "is there something better
    // than a global DEM here, and of what kind?" Three very different reads
    // underneath - Bing's own availability bitstream, Google's published
    // coverage layer decoded, and each FLAI survey's COPC octree - but a user
    // comparing them wants them on one switch, not three.
    { section: "Terrain", key: "sources3d", label: "3D and LiDAR coverage", color: OVERLAY_COLORS.bing3d,
      note: "Where somebody has photogrammetry, mesh or a point cloud, as opposed to a gridded DEM. Bing and Google are city-scale photorealistic 3D, Esri's are Integrated Mesh scene layers published one service per capture - a city, a district or a single drone flight - FLAI is open airborne LiDAR, G-LiHT is NASA Goddard's airborne LiDAR (download only: no CORS, gzip archives) and Sustainable Landscapes Brazil is NASA and Embrapa's LiDAR over Amazon forest plots (download only, with an Earthdata login). Only Esri publishes a list; the rest are read from the provider's own data.",
      leaves: [
        { id: "bing3d", label: "Bing Maps 3D", color: OVERLAY_COLORS.bing3d, detail: "photogrammetry mesh, ~2.4 km" },
        { id: "google3d", label: "Google photorealistic 3D", color: OVERLAY_COLORS.google3d, detail: "decoded from Google's layer" },
        { id: "esri3d", label: "Esri Integrated Mesh", color: OVERLAY_COLORS.esri3d, detail: "open I3S, \u2265 5 km\u00b2" },
        { id: "flai", label: "FLAI open LiDAR", color: OVERLAY_COLORS.flai, detail: "114 open COPC surveys" },
        { id: "gliht", label: "NASA G-LiHT airborne LiDAR", color: OVERLAY_COLORS.gliht, detail: "1 521 campaigns 2011-2026; DTM KMZ as an overlay", url: "https://glihtdata.gsfc.nasa.gov/" },
        { id: "brazilLidar", label: "NASA Sustainable Landscapes Brazil LiDAR", color: OVERLAY_COLORS.brazilLidar, detail: "111 surveys 2008-2018; Earthdata login download", url: "https://doi.org/10.3334/ORNLDAAC/1644" },
      ] },
    // The 3DTiled "world" aggregate (jo-chemla/3dtiled-to-3dtiles): public 3D
    // Tiles, I3S, COPC, EPT, Potree and splat tilesets gathered into one
    // mosaic, open data plus vendor demos and viewing-only meshes. Two size
    // groups under it, each with one leaf per format family (TILED3D_KINDS): the
    // footprints are root volumes, not data extents, and the large ones tile
    // a continent with rectangles. "cities" is the national and city
    // photomeshes set, kept as a leaf of its own. Footprints are the root
    // volume's ground outline, a bounding circle where there is none
    // (docs/scripts/build-3dtiled-coverage.mjs); a click opens that one
    // tileset in the 3DTiled viewer.
    { section: "Terrain", key: "tiled3d", parent: "sources3d", label: "3DTiled aggregates", color: OVERLAY_COLORS.tiled3d,
      note: "Public 3D tilesets gathered by 3DTiled (photomeshes, 3D buildings, heritage scans, LiDAR point clouds, splats), from its server's \"world\" aggregate index: open data, plus vendor demos and meshes published for viewing only (the popup gives each one's licence). Split at 50 km first (Small, Large), then one switch per format (3D Tiles, I3S, COPC, EPT, Potree, splats): a footprint is the ground outline of the tileset's root bounding volume (or the circle of its bounding sphere), larger than the data, and the large ones are whole countries or oversized root boxes. Click one to open that tileset alone in the 3DTiled viewer.",
      leaves: [
        { id: "3dtiledCities", label: "3DTiled cities", color: OVERLAY_COLORS.tiled3d, detail: `${TILED3D_CITIES_COUNT} national and city photomeshes`, url: "https://demo.3dtiled.iconem.com/" },
      ] },
    // Size first, then format: the large footprints are what buries the map,
    // so one box switches all of them off. Large is opt-in leaf by leaf (a
    // tick on the aggregate or the section leaves it off), but its own group
    // box turns every format on: autoLeaves falls back to all leaves when
    // every leaf is opt-in.
    ...TILED3D_SIZES.map((size): CoverageGroup => ({ section: "Terrain", key: `tiled3d-${size}`, parent: "tiled3d",
      label: size === "small" ? "Small (< 50 km)" : "Large (≥ 50 km)", color: OVERLAY_COLORS.tiled3d,
      note: size === "small"
        ? "Footprints whose bounding box is under 50 km on its longer side, one switch per format: cities, districts, sites and single scans."
        : "Footprints 50 km or more across, one switch per format: national surveys and datasets whose root boxes span a country, drawn hollow. Off unless asked for: ticking 3DTiled aggregates or the section leaves them unticked, this box turns them all on.",
      leaves: TILED3D_KINDS.map((k) => ({ id: `3dtiled-${k.kind}-${size}`, optIn: size === "large", label: k.label, color: k.color,
        detail: k.counts[size] ? `${k.counts[size].toLocaleString("en-US").replace(/,/g, " ")} tilesets` : "none in the last build" })) })),
    { section: "Terrain", key: "tiled3d-sets", parent: "tiled3d", label: "By set", color: OVERLAY_COLORS.tiled3d,
      note: "The same footprints, one switch per 3DTiled set (each set's large ones drawn hollow). The first three are rules over the other sets, not lists of their own: every open dataset plus the US regional lidar, datasets under a non-commercial licence, and datasets whose source states no licence. The US regional lidar shows only here, not under the format switches. Opt-in: ticking 3DTiled aggregates or a section leaves these off, so nothing is drawn twice.",
      leaves: TILED3D_SETS.map((s) => ({ id: `3dtiled-set-${s.set}`, label: s.label, color: s.color, optIn: true,
        detail: `${s.count.toLocaleString("en-US").replace(/,/g, " ")} tilesets`, url: "https://github.com/jo-chemla/3dtiled-to-3dtiles" })) },
    { section: "Terrain", key: "opentopo", parent: "sources3d", label: "OpenTopography", color: OVERLAY_COLORS.otRaster,
      note: "Datasets hosted on OpenTopography (opentopography.org): gridded DEMs, and the LiDAR point clouds many were made from. Global rasters (SRTM, GLO-30, ALOS...) are left out, continental ones drawn hollow. Click a footprint for the dataset page and its DOI.",
      leaves: [
        { id: "otRaster", label: "Rasters (DEMs)", color: OVERLAY_COLORS.otRaster, detail: "hosted, ~675 datasets" },
        { id: "otPointCloud", label: "Point clouds", color: OVERLAY_COLORS.otPointCloud, detail: "hosted LiDAR, 841 datasets" },
      ] },
    { section: "Terrain", key: "nationalLidar", label: "National LiDAR programmes", color: NATIONAL_LIDAR_LEAVES[0].color,
      note: "Where a national mapping agency has published airborne LiDAR, from its own tile index: coarser than the footprints above (cells of 1 to 5 km, dissolved and simplified) and drawn as outlines. Click an outline for the programme's page.",
      leaves: NATIONAL_LIDAR_LEAVES.map(({ id, label, detail, color, url }) => ({ id, label, detail, color, url })) },
    { section: "Terrain", key: "library", label: "Terrain library", color: OVERLAY_COLORS.library, note: "Declared bounds of every library dataset, loaded or not.",
      leaves: TERRAIN_LIB.filter((s) => s.bounds).map((s) => ({ id: `lib:${s.id}`, label: s.name, color: OVERLAY_COLORS.library, url: s.infoUrl, bounds: s.bounds as [number, number, number, number] })) },
    { section: "Terrain", key: "yourTerrain", label: "Your terrain sources", color: OVERLAY_COLORS.yours, note: "Every loaded terrain source that declares bounds, library entries included.", leaves: yourTerrain },
    { section: "Basemaps", key: "eli", label: "ELI coverage (footprints)", color: OVERLAY_COLORS.eli, note: "Layers whose index footprint touches the current view (worldwide layers have no footprint and are left out). The index's dated layers, NextGIS QMS and ArcGIS Online are the Community indexes of the historical tree.",
      leaves: ctx.eliInView.filter((l) => l.countryCodes.length > 0).map((l) => ({ id: `eli:${l.id}`, label: l.name, color: OVERLAY_COLORS.eli, detail: l.category, url: l.infoUrl })) },
    { section: "Basemaps", key: "qms", label: "NextGIS QMS", color: OVERLAY_COLORS.qms,
      note: "Services from NextGIS Quick Map Services whose declared extent touches the view (working TMS and WMS only), from the catalog's intersects query, sized to the zoom: tiny services are left out when zoomed out, continental and worldwide ones when zoomed in. Click an outline for its catalog page and to use it as the basemap.",
      leaves: [{ id: "qmsAll", label: "QMS services in view", color: OVERLAY_COLORS.qms, detail: "TMS and WMS, sized to the zoom", url: "https://qms.nextgis.com/" }] },
    { section: "Basemaps", key: "allmaps", label: "Old maps (Allmaps)", color: OVERLAY_COLORS.allmaps,
      note: "Georeferenced historical maps from the Allmaps annotations API: every map whose outline touches the view, up to 250 (the API gives 50 a call: the view, then its four quarters), sized to the zoom. David Rumsey's collection is in there too. Click an outline for its page and to drape it as an overlay.",
      leaves: [
        { id: "allmapsAll", label: "All georeferenced maps", color: OVERLAY_COLORS.allmaps, detail: "every collection, per view", url: "https://allmaps.org/" },
        { id: "allmapsRumsey", label: "David Rumsey Map Collection", color: OVERLAY_COLORS.allmaps, detail: "its maps in Allmaps", url: "https://www.davidrumsey.com/" },
      ] },
    { section: "Basemaps", key: "yourBasemaps", label: "Your basemaps", color: OVERLAY_COLORS.yourBasemaps, note: "Every loaded basemap that declares bounds or came from the index, library entries included.", leaves: yourBasemaps },
    { section: "Basemaps", key: "basemapLibrary", label: "Basemap library", color: OVERLAY_COLORS.basemapLibrary,
      leaves: BASEMAP_LIB.filter((s) => s.bounds).map((s) => ({ id: `blib:${s.id}`, label: s.name, color: OVERLAY_COLORS.basemapLibrary, url: s.infoUrl, bounds: s.bounds as [number, number, number, number] })) },
  ]
  // "Your …" groups stay listed even when empty (the tree shows "None").
  // The ELI group stays listed empty: its leaves only load once it is opened.
  return groups.filter((g) => g.leaves.length > 0 || g.key.startsWith("your") || g.key === "eli")
}

/** The groups whose membership is fixed at build time, so a pure parser can
 *  fold them: these are the two that would otherwise bury a link, the terrain
 *  library being 45 footprints and 1.3 kB of ids on its own. Must stay in step
 *  with the leaf ids coverageGroups() builds for the same two groups. The
 *  other three groups (eli, yourTerrain, yourBasemaps) name sources that only
 *  exist in this session, so there is nothing stable to fold them into and
 *  their leaf ids are what a link has to carry; TerrainViewer's arrival effect
 *  still accepts their group keys on the way in, where the runtime list is
 *  known. */
const STATIC_GROUP_LEAVES: Record<string, string[]> = {
  library: TERRAIN_LIB.filter((s) => s.bounds).map((s) => `lib:${s.id}`),
  basemapLibrary: BASEMAP_LIB.filter((s) => s.bounds).map((s) => `blib:${s.id}`),
  // opentopo and the 3DTiled size groups before their parents: serialize folds in this order,
  // so a wholly selected parent wins over the child key inside it. The former
  // format groups (tiled3d-<kind>) are COVERAGE_ID_ALIASES: parsed, never written.
  opentopo: ["otRaster", "otPointCloud"],
  ...Object.fromEntries(TILED3D_SIZES.map((size) => [`tiled3d-${size}`, TILED3D_KINDS.map((k) => `3dtiled-${k.kind}-${size}`)])),
  tiled3d: ["3dtiledCities", ...TILED3D_LEAVES],
  sources3d: ["bing3d", "google3d", "esri3d", "flai", "gliht", "brazilLidar", "otRaster", "otPointCloud", "3dtiledCities", ...TILED3D_LEAVES],
  nationalLidar: NATIONAL_LIDAR_LEAVES.map((l) => l.id),
}

/** Coverage overlays in the URL, folded to group keys wherever a group is
 *  wholly selected: ?coverageOverlays=mapterhorn,library rather than the 45
 *  lib: ids it stands for. Round-trips - ticking the Terrain library's own
 *  checkbox puts `library` in the link, unticking one entry spills the other
 *  44 out - so a hand-written link and one the app produced read the same. */
export const parseAsCoverageOverlays = createParser<string[]>({
  parse(value) {
    const out: string[] = []
    for (const token of value.split(",").map((t) => t.trim()).filter(Boolean)) {
      for (const id of STATIC_GROUP_LEAVES[token] ?? COVERAGE_ID_ALIASES[token] ?? [token]) if (!out.includes(id)) out.push(id)
    }
    return out
  },
  serialize(ids) {
    const have = new Set(ids)
    // leaf id -> the group key standing in for it. A group key takes the
    // position of the group's first leaf rather than being hoisted to the
    // front, so parse(serialize(x)) is x itself and not a reordering of it -
    // otherwise nuqs's eq sees a change on every round trip through the URL.
    const folded = new Map<string, string>()
    for (const [key, leaves] of Object.entries(STATIC_GROUP_LEAVES)) {
      if (leaves.length && leaves.every((l) => have.has(l))) for (const l of leaves) folded.set(l, key)
    }
    const out: string[] = []
    for (const id of ids) {
      const key = folded.get(id)
      if (!key) out.push(id)
      else if (!out.includes(key)) out.push(key)
    }
    return out.join(",")
  },
  // Arrays are rebuilt on every parse, so nuqs's default identity check would
  // see every read as a change and loop against the mirror in
  // TerrainControlPanel.
  eq: (a, b) => a.length === b.length && a.every((v, i) => v === b[i]),
}).withDefault([])

const rect = (b: number[]): Polygon => ({
  type: "Polygon",
  coordinates: [[[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]], [b[0], b[1]]]],
})

const cache = new Map<string, Promise<FeatureCollection>>()

/** A coverage file several leaves read (national-lidar),
 *  fetched once per session and filtered per leaf; null when it is missing
 *  (a clone that has not pulled it, or a release without it yet). */
const sharedFiles = new Map<string, Promise<FeatureCollection | null>>()
function sharedCoverageFile(name: string): Promise<FeatureCollection | null> {
  let p = sharedFiles.get(name)
  if (!p) {
    p = fetch(`${import.meta.env.BASE_URL}coverage/${name}.geojson`, { cache: "no-cache" })
      .then((res) => (res.ok ? (res.json() as Promise<FeatureCollection>) : null))
      .catch(() => null)
      .then((fc) => { if (!fc) sharedFiles.delete(name); return fc })
    sharedFiles.set(name, p)
  }
  return p
}

/** Ground sample distance in metres, for ordering (coverageGsd below is the
 *  label): declared resolution, else one pixel at the max zoom. */
export function coverageGsdMeters(p: { resolutionM?: number; maxzoom?: number; tileSize?: number }, lat: number): number | null {
  if (typeof p.resolutionM === "number") return p.resolutionM
  if (typeof p.maxzoom !== "number") return null
  return 40075016.686 * Math.cos((lat * Math.PI) / 180) / ((p.tileSize || 256) * 2 ** p.maxzoom)
}

/** "0.5 m" from a native grid, or the ground size of one pixel at the
 *  source's max zoom at this latitude ("z19 ≈ 30 cm/px") - the only GSD a
 *  tile service or an ELI entry can offer. */
export function coverageGsd(p: { resolutionM?: number; maxzoom?: number; tileSize?: number }, lat: number): string | null {
  if (typeof p.resolutionM === "number") return `${p.resolutionM} m`
  if (typeof p.maxzoom !== "number") return null
  const m = 40075016.686 * Math.cos((lat * Math.PI) / 180) / ((p.tileSize || 256) * 2 ** p.maxzoom)
  return `z${p.maxzoom} ≈ ${m < 1 ? `${Math.round(m * 100)} cm` : `${m.toFixed(m < 10 ? 1 : 0)} m`}/px`
}

/** Features for one overlay id (never "mapterhorn": that one is vector
 *  tiles); cached per session, keyed on the bounds so an edit refreshes. */
export function loadCoverageFeatures(id: string, ctx: { terrains: CustomTerrainSource[]; basemaps: CustomBasemapSource[] }): Promise<FeatureCollection> {
  const own = id.startsWith("terrain:") ? ctx.terrains.find((s) => `terrain:${s.id}` === id)?.bounds
    : id.startsWith("basemap:") ? ctx.basemaps.find((s) => `basemap:${s.id}` === id)?.bounds : null
  const key = `${id}:${JSON.stringify(own ?? null)}`
  let p = cache.get(key)
  if (!p) {
    p = build(id, ctx).catch((e) => { cache.delete(key); throw e })
    cache.set(key, p)
  }
  return p
}

const one = (id: string, geometry: Polygon, props: Record<string, unknown>): FeatureCollection =>
  ({ type: "FeatureCollection", features: [{ type: "Feature", geometry, properties: { overlay: id, hollow: false, ...props } }] })

async function eliFeatures(id: string, layerId: string, label: string, url: string): Promise<FeatureCollection | null> {
  try {
    const eli = await import("@osm-editor-kit/maplibre-editor-layer-index")
    const layer = eli.getLayer(layerId)
    if (!layer) return null
    const fc = await loadEliCoverageFeatures([layer])
    const features: Feature[] = fc.features.map((f) => ({ ...f, properties: { ...f.properties,
      overlay: id, eliId: layerId, color: OVERLAY_COLORS.eli, hollow: false, opacity: 0.07, label, detail: "OSM Editor Layer Index footprint", url,
      maxzoom: layer.maxzoom, tileSize: layer.tileSize || 256,
      role: layer.overlay ? "overlay" : "basemap", needsKey: layer.requiresKeys.length > 0 } }))
    return features.length ? { type: "FeatureCollection", features } : null
  } catch { return null }
}

async function build(id: string, ctx: { terrains: CustomTerrainSource[]; basemaps: CustomBasemapSource[] }): Promise<FeatureCollection> {
  const empty: FeatureCollection = { type: "FeatureCollection", features: [] }
  const [kind, ...rest] = id.split(":")
  const key = rest.join(":")
  if (kind === "lib" || kind === "blib") {
    const s = (kind === "lib" ? TERRAIN_LIB : BASEMAP_LIB).find((x) => x.id === key)
    if (!s?.bounds) return empty
    // An archive we host: the outline of its data, not the box around it
    // (scripts/build-hosted-terrain-coverage.mjs). The box if the file fails.
    if (kind === "lib" && hasHostedOutline((s as CustomTerrainSource).url)) {
      try {
        const res = await fetch(`${import.meta.env.BASE_URL}coverage/hosted-terrain.geojson`, { cache: "no-cache" })
        const features = res.ok ? ((await res.json()) as FeatureCollection).features.filter((f) => f.properties?.library === key) : []
        if (features.length) return { type: "FeatureCollection", features: features.map((f) => ({ ...f, properties: { ...f.properties,
          overlay: id, hollow: false, color: OVERLAY_COLORS.library, label: f.properties?.wreck ? `${f.properties.name} · INFOMAR survey grid` : s.name,
          detail: f.properties?.wreck ? `Survey ${f.properties.survey}, ${f.properties.resolution} grid · 600 m square` : `Terrain library (${s.type}) · outline of the data · ${f.properties?.km2} km²`, url: s.infoUrl ?? "", resolutionM: s.resolutionM, maxzoom: s.maxzoom } })) }
      } catch { /* the box below */ }
    }
    return one(id, rect(s.bounds), { color: kind === "lib" ? OVERLAY_COLORS.library : OVERLAY_COLORS.basemapLibrary, label: s.name,
      detail: `${kind === "lib" ? "Terrain library" : "Basemap library"} (${s.type}) · declared bounds`, url: s.infoUrl ?? "",
      resolutionM: s.resolutionM, maxzoom: s.maxzoom })
  }
  // Every static coverage file is fetched with cache: "no-cache" - it costs
  // one conditional request per toggle, and it is what stopped a regenerated
  // file from showing last week's polygons until a hard reload.
  if (kind === "bing3d") {
    // A static file built by docs/scripts/build-bing-3d-coverage.mjs: 2 857
    // merged rectangles (0.5 MB) from 161 276 level-13 content tiles. Fetched
    // relative to BASE_URL so the /terrain-viewer/ subpath deploy finds it.
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}coverage/bing-3d.geojson`, { cache: "no-cache" })
      if (!res.ok) return empty
      const fc = (await res.json()) as FeatureCollection
      const features: Feature[] = fc.features.map((f) => ({ ...f, properties: { ...f.properties,
        overlay: id, color: OVERLAY_COLORS.bing3d, hollow: false, opacity: 0.12,
        label: "Bing Maps 3D", detail: "photogrammetry mesh (tf=3dv4) · from the tileset's subtree availability, level 13 · click to open Bing's own 3D view here",
        urlTemplate: "https://www.bing.com/maps?cp={lat}~{lng}&lvl={zoom}&style=3d&eh={eh}&pi={pitch}&dir={bearing}" } }))
      return { type: "FeatureCollection", features }
    } catch { return empty }
  }
  if (kind === "google3d") {
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}coverage/google-3d.geojson`, { cache: "no-cache" })
      if (!res.ok) return empty
      const fc = (await res.json()) as FeatureCollection
      const features: Feature[] = fc.features.map((f) => ({ ...f, properties: { ...f.properties,
        overlay: id, color: OVERLAY_COLORS.google3d, hollow: false, opacity: 0.12,
        label: "Google 3D", detail: "photorealistic mesh · decoded from Google's own coverage layer, unioned across three zooms, ~500 m · click to open Google Earth here",
        urlTemplate: "https://earth.google.com/web/@{lat},{lng},0a,{gealt}d,35y,{bearing}h,{pitch}t,0r" } }))
      return { type: "FeatureCollection", features }
    } catch { return empty }
  }
  if (kind === "flai") {
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}coverage/flai-open-lidar.geojson`, { cache: "no-cache" })
      if (!res.ok) return empty
      const fc = (await res.json()) as FeatureCollection
      const features: Feature[] = fc.features.map((f) => {
        const p = (f.properties ?? {}) as {
          name?: string; datasetId?: string; year?: string; endYear?: string
          density?: number; areaKm2?: number; approximate?: boolean; licence?: string
        }
        const years = p.year && p.endYear && p.endYear !== p.year ? `${p.year}–${p.endYear}` : p.year
        const bits = [
          years,
          p.density ? `${p.density} pts/m²` : null,
          p.areaKm2 ? `${p.areaKm2.toLocaleString()} km²` : null,
          p.approximate ? "bounding box only" : null,
        ].filter(Boolean).join(" · ")
        return { ...f, properties: { ...f.properties,
          overlay: id, color: OVERLAY_COLORS.flai, hollow: false, opacity: 0.15,
          label: p.name ?? "FLAI open LiDAR",
          detail: `open LiDAR point cloud (COPC)${bits ? ` · ${bits}` : ""} · click to open it in FLAI Hub here`,
          // hub.flai.ai reads its camera from ?c=<mercator x>,<mercator y>&z=,
          // so the deep link lands on the same view rather than the dataset's
          // default framing.
          urlTemplate: p.datasetId
            ? `https://hub.flai.ai/dataset/${p.datasetId}?c={mercX},{mercY}&z={zoom}`
            : "https://hub.flai.ai/" } }
      })
      return { type: "FeatureCollection", features }
    } catch { return empty }
  }
  // NASA G-LiHT (scripts/build-gliht-coverage.mjs): every campaign's cells
  // from the G-LiHT webmap's own index. Nothing there can be streamed - the
  // host sends no CORS header and the elevation is in gzip archives - so the
  // popup says what exists and opens the campaign's folder; the 2013 Yucatan
  // transects OpenTopography re-hosts say so and name the library entries.
  if (kind === "gliht") {
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}coverage/gliht.geojson`, { cache: "no-cache" })
      if (!res.ok) return empty
      const fc = (await res.json()) as FeatureCollection
      const features: Feature[] = fc.features.map((f) => {
        const p = (f.properties ?? {}) as {
          id?: string; date?: string; cells?: number; km2?: number; layout?: string
          dtmMB?: number; chmMB?: number; dtmKmzMB?: number; archive?: string; ot?: boolean
        }
        const sizes = [p.dtmMB ? `DTM ${p.dtmMB} MB` : null, p.chmMB ? `CHM ${p.chmMB} MB` : null].filter(Boolean).join(", ")
        // "Use as overlay" draws the campaign's DTM KMZ through gliht://
        // (lib/gliht-protocol.ts): its id, layout (one KMZ per cell for the
        // tar.gz campaigns) and extent ride in the overlay id.
        let b: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity]
        const walk = (c: unknown): void => { if (Array.isArray(c) && typeof c[0] === "number") { b = [Math.min(b[0], c[0]), Math.min(b[1], c[1] as number), Math.max(b[2], c[0]), Math.max(b[3], c[1] as number)] } else if (Array.isArray(c)) c.forEach(walk) }
        walk((f.geometry as { coordinates?: unknown }).coordinates)
        const useId = p.id && p.dtmKmzMB !== undefined && Number.isFinite(b[0]) ? `gliht:${p.id}:${p.archive === "tar.gz" ? 1 : 0}:${b.map((v) => v.toFixed(3)).join(",")}` : undefined
        const bits = [
          p.date,
          p.layout === "block" ? "wall-to-wall block" : "strips",
          p.km2 ? `${p.km2.toLocaleString()} km²` : null,
          sizes ? `1 m GeoTIFF in .${p.archive ?? "tar.gz"} (${sizes})` : null,
          p.ot ? "streamable: OpenTopography re-hosts this DTM at 0.5 m (library: MEX - G-LiHT 2013 Yucatan)" : null,
        ].filter(Boolean).join(" · ")
        return { ...f, properties: { ...f.properties,
          overlay: useId ?? id, ...(useId ? { role: "overlay" } : {}), color: OVERLAY_COLORS.gliht, hollow: false, opacity: p.ot ? 0.35 : 0.2,
          label: `G-LiHT ${p.id ?? ""}`.trim(),
          detail: `NASA airborne LiDAR${bits ? ` · ${bits}` : ""}${useId ? " · Use as overlay draws its 1 m DTM KMZ (greyscale elevation; needs a CORS extension or the G-LiHT proxy setting)" : ""} · click to open the campaign's download folder`,
          url: p.id ? `https://glihtdata.gsfc.nasa.gov/files/G-LiHT/${p.id}/` : "https://glihtdata.gsfc.nasa.gov/" } }
      })
      return { type: "FeatureCollection", features }
    } catch { return empty }
  }
  // NASA Sustainable Landscapes Brazil (scripts/build-brazil-lidar-coverage.mjs):
  // one footprint per survey area and year, from the CMR boxes of its LAZ
  // tiles. Every file is behind the Earthdata login (no CORS, no DTM in this
  // dataset), so the popup says so and opens the dataset page.
  if (kind === "brazilLidar") {
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}coverage/brazil-lidar.geojson`, { cache: "no-cache" })
      if (!res.ok) return empty
      const fc = (await res.json()) as FeatureCollection
      const features: Feature[] = fc.features.map((f) => {
        const p = (f.properties ?? {}) as { id?: string; area?: string; year?: string; tiles?: number; km2?: number }
        const bits = [p.year, p.tiles ? `${p.tiles} LAZ tiles` : null, p.km2 ? `${p.km2.toLocaleString()} km²` : null].filter(Boolean).join(" · ")
        return { ...f, properties: { ...f.properties,
          overlay: id, color: OVERLAY_COLORS.brazilLidar, hollow: false, opacity: 0.3,
          label: `Sustainable Landscapes Brazil ${p.area ?? ""}`.trim(),
          detail: `NASA / Embrapa airborne LiDAR point clouds (ORNL DAAC 1644)${bits ? ` · ${bits}` : ""} · download only, with an Earthdata login (not streamable) · click to list its tiles in Earthdata Search`,
          url: p.id ? `https://search.earthdata.nasa.gov/search/granules?p=C2398128915-ORNL_CLOUD&pg[0][id]=*${encodeURIComponent(p.id)}*` : "https://doi.org/10.3334/ORNLDAAC/1644" } }
      })
      return { type: "FeatureCollection", features }
    } catch { return empty }
  }
  // OpenTopography's hosted catalog (scripts/build-opentopo-coverage.mjs):
  // rasters are the gridded DEMs a BYOD entry could point at (many are the
  // library's own sources), point clouds the LiDAR they were made from.
  // The popup opens the dataset page, where the tiles and the DOI are.
  if (kind === "otRaster" || kind === "otPointCloud") {
    const raster = kind === "otRaster"
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}coverage/${raster ? "opentopo-raster" : "opentopo-pointcloud"}.geojson`, { cache: "no-cache" })
      if (!res.ok) return empty
      const fc = (await res.json()) as FeatureCollection
      // Footprint size decides the drawing: the global rasters (SRTM, GLO-30,
      // ALOS World 3D, GEBCO...) would tint the whole map and are dropped,
      // continental ones (a whole country's LiDAR) are outlined only, the
      // rest filled faintly. The DOI is the link - it lands on the dataset
      // page for rasters and point clouds alike, where the
      // datasetMetadata?otCollectionID= form only knows rasters.
      const span = (g: Feature["geometry"]): number => {
        let w = -Infinity, e = Infinity, sN = -Infinity, sS = Infinity
        const walk = (c: unknown) => {
          if (typeof (c as number[])[0] === "number") { const [x, y] = c as number[]; w = Math.max(w, x); e = Math.min(e, x); sN = Math.max(sN, y); sS = Math.min(sS, y) }
          else for (const k of c as unknown[]) walk(k)
        }
        walk((g as Polygon).coordinates)
        return Math.max(w - e, sN - sS)
      }
      const features: Feature[] = fc.features.flatMap((f) => {
        const p = (f.properties ?? {}) as { name?: string; otId?: string; short?: string; doi?: string; created?: string; temporal?: string; keywords?: string }
        const extent = span(f.geometry)
        if (raster && extent >= 300) return []
        const continental = extent > 25
        const bits = [p.temporal ?? p.created, p.keywords].filter(Boolean).join(" · ")
        return [{ ...f, properties: { ...f.properties,
          overlay: id, color: raster ? OVERLAY_COLORS.otRaster : OVERLAY_COLORS.otPointCloud, hollow: !raster || continental, opacity: raster ? 0.08 : 0.35,
          label: p.name ?? (raster ? "OpenTopography raster" : "OpenTopography point cloud"),
          detail: `${raster ? "hosted DEM" : "hosted point cloud"}${p.short ? ` (${p.short})` : ""}${bits ? ` · ${bits}` : ""} · click to open the dataset on OpenTopography`,
          url: p.doi ?? (p.otId ? `https://portal.opentopography.org/datasetMetadata?otCollectionID=${p.otId}` : "https://portal.opentopography.org/dataCatalog") } }]
      })
      return { type: "FeatureCollection", features }
    } catch { return empty }
  }
  // The 3DTiled aggregate: one file for every leaf, a format-and-size leaf
  // (3dtiled-<kind>-<size>) keeping the features its build tagged with that
  // kind and size, "cities" the ones it tagged as in that set. The link opens the tileset in
  // the 3DTiled viewer with ?load= (and &type= for point clouds and splats,
  // which it reads to pick the renderer); the tileset URL is the index's, already wrapped in the
  // server's /stream for I3S, COPC and Potree.
  if (kind === "3dtiledCities" || kind.startsWith("3dtiled-")) {
    const wantSet = kind.startsWith("3dtiled-set-") ? kind.slice("3dtiled-set-".length) : null
    const [, wantKind, wantSize] = wantSet ? [] : kind.split("-")
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}coverage/3dtiled.geojson`, { cache: "no-cache" })
      if (!res.ok) return empty
      const fc = (await res.json()) as FeatureCollection
      const formatLabel: Record<string, string> = { "3dtiles": "3D Tiles", i3s: "I3S", copc: "COPC", ept: "EPT", potree: "Potree", sog: "splats (SOG)" }
      const colorOf = Object.fromEntries(TILED3D_KINDS.map((k) => [k.kind, k.color]))
      const features: Feature[] = fc.features.flatMap((f) => {
        const p = (f.properties ?? {}) as { name?: string; set?: string; cities?: boolean; in?: string[]; extra?: boolean; format?: string; kind?: string; size?: string; sizeKm?: number; tileset?: string; provider?: string; date?: string; licence?: string; country?: string; radiusM?: number }
        if (kind === "3dtiledCities" && !p.cities) return []
        const large = p.size ? p.size === "large" : (p.radiusM ?? 0) > 35000
        if (wantKind && (p.extra || p.kind !== wantKind || (wantSize === "large") !== large)) return []
        if (wantSet && !(TILED3D_SETS.find((t) => t.set === wantSet)?.rule ? p.in?.includes(wantSet) : p.set === wantSet)) return []
        // &type= only where the format says it: a 3D Tiles set may hold a point
        // cloud, and without it the viewer decides from the tileset itself.
        const type = p.format === "copc" || p.format === "potree" || p.format === "ept" ? "&type=pointcloud" : p.format === "sog" ? "&type=splat" : ""
        const bits = [
          p.kind === "splat" && p.format === "3dtiles" ? "Gaussian splats (3D Tiles)" : formatLabel[p.format ?? ""] ?? p.format, p.provider, p.date, p.country,
          p.sizeKm !== undefined ? `root volume ${p.sizeKm} km across` : null,
          p.licence && p.licence.length <= 80 ? p.licence : null,
          p.set ? `set ${p.set}` : null,
        ].filter(Boolean).join(" · ")
        return [{ ...f, properties: { ...f.properties,
          overlay: id, color: (wantSet && TILED3D_SETS.find((s) => s.set === wantSet)?.color) || colorOf[p.kind ?? ""] || OVERLAY_COLORS.tiled3d, hollow: large, opacity: large ? 0.4 : 0.25,
          label: p.name ?? "3DTiled tileset",
          detail: `${bits} · click to open it in the 3DTiled viewer`,
          url: p.tileset ? `https://demo.3dtiled.iconem.com/?load=${encodeURIComponent(p.tileset)}${type}` : "https://demo.3dtiled.iconem.com/" } }]
      })
      return { type: "FeatureCollection", features }
    } catch { return empty }
  }
  if (kind === "esri3d") {
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}coverage/esri-3d.geojson`, { cache: "no-cache" })
      if (!res.ok) return empty
      const fc = (await res.json()) as FeatureCollection
      const features: Feature[] = fc.features.map((f) => {
        const p = (f.properties ?? {}) as { name?: string; owner?: string; modified?: string; id?: string; service?: string }
        return { ...f, properties: { ...f.properties,
          overlay: id, color: OVERLAY_COLORS.esri3d, hollow: true, opacity: 0.4,
          label: p.name ?? "Esri Integrated Mesh",
          detail: `photogrammetric mesh (I3S)${p.owner ? ` \u00b7 ${p.owner}` : ""}${p.modified ? ` \u00b7 ${p.modified}` : ""} \u00b7 not renderable here, click to open it in Esri's Scene Viewer`,
          // ?url=<service> opens that ONE service in a scene of its own -
          // documented, and the reason to prefer it over the item page or
          // over ?layers=<itemid>: the scene then holds the mesh and nothing
          // else, so Esri's own 3D Buildings basemap layer is not there to
          // z-fight with the photogrammetry. Scene Viewer has no URL
          // parameter that would switch that layer off had it been present.
          // viewpoint=cam: is the CAMERA position and an absolute height -
          // {esriX}/{esriY}/{esriZ} back it off from the clicked point along
          // the reverse heading (see esriCamera in CoverageOverlayLayer.tsx).
          urlTemplate: p.service
            ? `https://www.arcgis.com/home/webscene/viewer.html?url=${encodeURIComponent(p.service)}&viewpoint=cam:{esriX},{esriY},{esriZ};{bearing},{pitch}`
            : p.id
              ? `https://www.arcgis.com/home/item.html?id=${p.id}`
              : "https://www.arcgis.com/" } }
      })
      return { type: "FeatureCollection", features }
    } catch { return empty }
  }
  // National LiDAR programmes: one file, one leaf per `source`.
  const natl = NATIONAL_LIDAR_LEAVES.find((l) => l.id === id)
  if (natl) {
    const fc = await sharedCoverageFile("national-lidar")
    if (!fc) return empty
    const features: Feature[] = fc.features.filter((f) => f.properties?.source === natl.source).map((f) => {
      const p = (f.properties ?? {}) as { name?: string; products?: string; licence?: string; years?: string; tiles?: number; projects?: number; url?: string }
      const bits = [p.products, p.years, p.tiles ? `${p.tiles.toLocaleString()} index tiles` : p.projects ? `${p.projects.toLocaleString()} projects` : null, p.licence].filter(Boolean).join(" · ")
      return { ...f, properties: { ...f.properties, overlay: id, color: natl.color, hollow: true, opacity: 0.6,
        label: p.name ?? natl.label, detail: `national LiDAR${bits ? ` · ${bits}` : ""} · footprint from the agency's tile index, dissolved · click for the programme's page`,
        url: p.url ?? natl.url } }
    })
    return { type: "FeatureCollection", features }
  }
  if (kind === "eli") {
    const eli = await import("@osm-editor-kit/maplibre-editor-layer-index")
    const layer = eli.getLayer(key)
    return (layer && await eliFeatures(id, key, layer.name, "https://osm-editor-kit.github.io/maplibre-editor-layer-index/")) ?? empty
  }
  if (kind === "terrain") {
    const t = ctx.terrains.find((s) => s.id === key)
    if (!t?.bounds) return empty
    return one(id, rect(t.bounds), { color: OVERLAY_COLORS.yours, label: t.name,
      detail: `Terrain source (${t.type}) · declared bounds`, url: t.infoUrl ?? "", resolutionM: t.resolutionM, maxzoom: t.maxzoom })
  }
  if (kind === "basemap") {
    const b = ctx.basemaps.find((s) => s.id === key)
    if (!b) return empty
    const eliId = b.provider === "eli" ? ELI_ID_RE.exec(b.description ?? "")?.[1] : undefined
    if (eliId) {
      const fc = await eliFeatures(id, eliId, b.name, b.infoUrl ?? "")
      if (fc) return fc
    }
    if (!b.bounds) return empty
    return one(id, rect(b.bounds), { color: OVERLAY_COLORS.yourBasemaps, label: b.name, detail: `${b.role === "overlay" ? "Overlay" : "Basemap"} (${b.type}) · declared bounds`, url: b.infoUrl ?? "", maxzoom: b.maxzoom, role: b.role ?? "basemap" })
  }
  return empty
}
