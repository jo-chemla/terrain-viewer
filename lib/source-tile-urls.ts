// The tile addresses of one source, for its info dialog (source-metadata.tsx)
// and Source info's basemap rows: the source's own address (an XYZ template,
// a WMS GetMap, a WMTS, a COG, a PMTiles archive...) and the tile service's
// equivalent (/raster-tiles/{id}, /terrain-tiles/{id}, /basemap-tiles/{id},
// with imageryDate for a dated source). Every kind of source the app shows
// answers both rows; where there is no public address (a key, a signed URL,
// one of the app's own schemes, a file on this computer) the row says why
// instead of being left out (Jonathan, 2026-12-03). What a dialog SHOWS is
// shownTileUrls: the tile service's row is left out when the source's own
// address is already a tile address a map client reads (an XYZ, TMS or WMTS
// template, a WMS GetMap with {bbox-epsg-3857}), where it would only repeat
// the row above through a detour (Jonathan, 2026-12-04), and for a terrain
// WMS of raw heights (wms-raw), which QGIS ingests natively (2026-12-06).
import customSources from "./custom-sources.json"
import { BUILTIN_TERRAIN_SOURCES } from "./terrain-sources"
import { builtinBasemap } from "./basemap-sources"
import { findDatedImagery } from "./dated-imagery"
import { planetTileUrl } from "./planet"
import { allmapsTileUrl } from "./tile-service-urls"

/** The address used when Settings > Tile service is empty: the service on
 *  this computer (the desktop app's or the QGIS plugin's). */
export const DEFAULT_TILE_SERVICE = "http://localhost:3400"

export interface TileUrlRow {
  /** "own": the source's own address; "service": the tile service's. */
  id: "own" | "service"
  label: string
  /** The address to copy, or null when there is none (`note` says why). */
  value: string | null
  note: string
}

export type SourceLike = { id?: string; type?: string; url?: string; scheme?: string; apiKey?: string; domainLocked?: boolean }

export type TileUrlRef =
  | { kind: "raster" | "terrain" | "vector"; source: SourceLike }
  /** A dated source (Wayback, HLS, Google Earth historical, Planet, EOX,
   *  Bing, a national series, a STAC catalog) at a date (UTC ms). */
  | { kind: "dated"; id: string; dateMs?: number | null }
  /** A built-in basemap with a fixed address (Google, Esri, Mapbox...). */
  | { kind: "basemap"; id: string }

const LIBRARY_RASTER = new Map((customSources.SAMPLE_BASEMAPS_SOURCES as SourceLike[]).map((s) => [s.id!, s.url]))
const SERVICE_TERRAIN = new Map([...BUILTIN_TERRAIN_SOURCES, ...(customSources.SAMPLE_TERRAIN_SOURCES as SourceLike[])].map((s) => [s.id!, s.url]))

const APP_ORIGIN = "https://terrain-viewer.iconem.com"
const WAYBACK_TEMPLATE = "https://wayback.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/WMTS/1.0.0/default028mm/MapServer/tile/{release}/{z}/{y}/{x}"
const KEYED = /\{API_KEY\}|\{key\}|\$\{/

/** What each of the app's own schemes is, for a row that has no address. */
const APP_SCHEMES: Record<string, string> = {
  gem15: "GEM-15 cells read from Google Cloud Storage by the app (gem15://): no tile URL",
  openbuildings: "Open Buildings 2.5D manifests routed per tile by the app (openbuildings://): no tile URL",
  metachm: "Meta's canopy height cells routed per tile by the app (metachm://): no tile URL",
  diff: "A difference of two terrains computed in the browser (diff://): no tile URL; each terrain has its own",
  gliht: "G-LiHT campaign tiles assembled by the app (gliht://): no tile URL; the tile service serves it",
  pcmosaic: "A Planetary Computer mosaic, signed per request (pcmosaic://): no public tile URL; the tile service serves it",
  stacday: "A STAC day's items mosaicked by the app (stacday://): each item is a COG, no single tile URL",
  gehist: "Google Earth's own quadtree packets, decoded by the app (gehist://): no XYZ address",
  gtimelapse: "Google Earth Timelapse frames decoded by the app (gtimelapse://): no tile URL",
  planet: "Planet's tiles through the app's key (planet://)",
  ion: "Cesium ion, signed per session with your ion token: no public tile URL",
  rainviewer: "RainViewer's latest radar frame, read by the app from its frame list every few minutes (rainviewer://): each frame has its own address, no fixed tile URL",
}

const schemeOf = (url: string) => /^([a-z][a-z0-9+.-]*):\/\//i.exec(url)?.[1].toLowerCase() ?? null
/** A Library address may leave out https:// (the terrain WMS entries do). */
const withHttps = (url: string) => (/^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?\//i.test(url) ? `https://${url}` : url)
const isTemplate = (u: string) => /\{z\}/.test(u) && /\{x\}/.test(u) && /\{-?y\}/.test(u)
const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10)
const keyNote = (url: string) => (KEYED.test(url) ? " Keyed: replace {API_KEY} with your own key." : "")

/** A source's own address: what QGIS, GDAL or another viewer opens. */
export function ownTileUrl(src: SourceLike, kind: "raster" | "terrain" | "vector"): { value: string | null; note: string } {
  const raw = String(src.url ?? "").trim()
  const type = src.type ?? ""
  if (!raw) return { value: null, note: "This source has no address" }
  if (raw.startsWith("local://") || type === "cog-local" || type === "image-local") return { value: null, note: "A file on this computer: no public tile URL" }
  if (raw.startsWith("data:") || raw.startsWith("blob:")) return { value: null, note: "Data held in the browser: no public tile URL" }
  if (raw === "ion/1" || raw.startsWith("ion/")) return { value: null, note: APP_SCHEMES.ion }
  if (src.domainLocked) {
    const own = ownTileUrl({ ...src, domainLocked: false }, kind)
    return { value: own.value, note: `${own.note.replace(/\.$/, "")}. Domain-locked: the provider answers the app's own sites only (401 in QGIS or elsewhere without your own key).` }
  }
  if (type === "iiif" && /^https?:\/\//.test(raw)) return { value: allmapsTileUrl(raw), note: "Allmaps' tile server: the map warped and cached as 256 px XYZ tiles (what 3D views drape)" }
  // A file the app serves itself (a vector overlay's GeoJSON, a style).
  if (raw.startsWith("/") && !raw.startsWith("//") && !raw.startsWith("/vsicurl/")) {
    const origin = (globalThis as { location?: { origin?: string } }).location?.origin
    return { value: `${origin && /^https?:/.test(origin) ? origin : APP_ORIGIN}${raw}`, note: "A file served by the app itself" }
  }
  const scheme = schemeOf(raw)
  if (scheme === "pmtiles" || type === "pmtiles") {
    const u = raw.replace(/^pmtiles:\/\//i, "")
    return { value: u, note: kind === "vector" ? "PMTiles archive: QGIS (Vector Tile Layer) and MapLibre (pmtiles protocol) read it directly" : "PMTiles archive: QGIS and GDAL read it directly (/vsicurl/)" }
  }
  if (scheme === "epsg3395") return { value: raw.slice(11), note: "XYZ tiles in the World Mercator grid (EPSG:3395), not Web Mercator" }
  if (scheme === "epsg4326") return { value: raw.slice(11), note: "XYZ tiles in the geographic grid (EPSG:4326, two tiles at zoom 0), not Web Mercator" }
  if (scheme === "vrt") return { value: raw.replace(/^vrt:\/\/(\/vsicurl\/)?/i, ""), note: "A GDAL VRT: GDAL and QGIS read it as /vsicurl/<address>" }
  if (scheme && scheme !== "http" && scheme !== "https") return { value: null, note: APP_SCHEMES[scheme] ?? `Drawn by the app's own scheme (${scheme}://): no public tile URL` }
  const url = withHttps(raw.replace(/^\/vsicurl\//i, ""))
  if (!/^https?:\/\//.test(url)) return { value: null, note: "Not a web address: no public tile URL" }
  if (kind === "vector") {
    const what: Record<string, string> = { mvt: "Vector tiles (XYZ template)", tilejson: "TileJSON of vector tiles", style: "A MapLibre style", geojson: "A GeoJSON file", cityjson: "A CityJSON file" }
    return { value: url, note: what[type] ?? "The source's address" }
  }
  if (type === "image") return { value: url, note: "A picture placed by its four corners, not tiles" }
  if (type === "cog" || type === "vrt" || /\.tiff?(\?|$)/i.test(url)) return { value: url, note: `${/\.vrt(\?|$)/i.test(url) || type === "vrt" ? "A GDAL VRT" : "A Cloud Optimized GeoTIFF"}: GDAL and QGIS read it as /vsicurl/<address>, titiler as url=` }
  if (/\/(ImageServer|MapServer)(\/|$)/i.test(url) && /\bbbox=/i.test(url)) return { value: url, note: "An ArcGIS export with {bbox-epsg-3857}: QGIS opens the server as an ArcGIS REST connection" }
  if (/[?&]service=wcs\b|[?&]request=getcoverage\b/i.test(url)) return { value: url, note: "A WCS GetCoverage with {bbox-epsg-3857}: QGIS opens the base address as a WCS connection" }
  if (type === "wmts" || /[?&]service=wmts\b|WMTSCapabilities/i.test(url)) return { value: url, note: `${isTemplate(url) ? "A WMTS tile template" : "A WMTS"}: QGIS opens the base address as a WMS/WMTS connection.${keyNote(url)}` }
  if (type === "wms" || type === "wms-raw" || /\{bbox-epsg-3857\}/.test(url)) return { value: url, note: `A WMS GetMap with {bbox-epsg-3857}: QGIS opens the base address as a WMS connection.${keyNote(url)}` }
  if (type === "tilejson" || type === "stac" || type === "mosaicjson") return { value: url, note: type === "tilejson" ? "A TileJSON: its tiles field holds the template" : type === "stac" ? "A STAC item or collection" : "A MosaicJSON" }
  if (/\{quadkey\}/.test(url)) return { value: url, note: `Bing quadkeys ({quadkey}), not z/x/y: QGIS takes {q}.${keyNote(url)}` }
  if (isTemplate(url)) {
    const tms = src.scheme === "tms"
    const enc = type === "terrarium" ? " Elevation as Terrarium RGB." : type === "terrainrgb" ? " Elevation as Mapbox Terrain-RGB." : type === "lerc" ? " Elevation as LERC tiles." : type === "quantized-mesh" ? " Cesium quantized mesh." : ""
    return { value: tms ? url.replace("{y}", "{-y}") : url, note: `XYZ tile template${tms ? " (TMS rows, {-y})" : ""}.${enc}${keyNote(url)}` }
  }
  return { value: url, note: "The source's address" }
}

/** A raster source retiled by the tile service: by Library id, or the
 *  address in the query (`custom`). */
function serviceRaster(src: SourceLike, root: string): { value: string | null; note: string } {
  const url = String(src.url ?? "").trim()
  const type = src.type ?? ""
  if (!url || url.startsWith("local://") || type === "cog-local" || type === "image-local") return { value: null, note: "The tile service cannot read a file on this computer" }
  if (type === "image") return { value: null, note: "A picture placed by its corners is drawn by the app alone" }
  if (KEYED.test(url) || src.apiKey) return { value: null, note: "Needs your key: the tile service holds none" }
  if (src.domainLocked) return { value: null, note: "Domain-locked: the provider answers the app's own sites only, not the tile service" }
  if (src.id && LIBRARY_RASTER.get(src.id) === url) return { value: `${root}/raster-tiles/${encodeURIComponent(src.id)}/{z}/{x}/{y}.png`, note: "The Library source retiled by the service as Web Mercator PNG (.jpg or .webp also)" }
  const scheme = schemeOf(url)
  const bare = withHttps(url)
  const t = scheme === "gliht" || scheme === "pcmosaic" || scheme === "stacday" ? scheme : type === "tms" ? (scheme === "pmtiles" ? "pmtiles" : "xyz") : type
  const readable = /^https?:\/\//.test(bare) || ["pmtiles", "epsg3395", "epsg4326", "vrt", "gliht", "pcmosaic", "stacday"].includes(scheme ?? "")
  if (!readable || !["cog", "vrt", "wms", "wmts", "xyz", "pmtiles", "tilejson", "iiif", "gliht", "pcmosaic", "stacday"].includes(t)) return { value: null, note: "The tile service cannot read this source" }
  const q = new URLSearchParams({ url: bare, type: t })
  if (src.scheme === "tms") q.set("scheme", "tms")
  return { value: `${root}/raster-tiles/custom/{z}/{x}/{y}.png?${q.toString()}`, note: "The source retiled by the service as Web Mercator PNG (.jpg or .webp also), without the browser" }
}

/** A terrain source's elevation from the tile service, Terrarium-packed. */
function serviceTerrain(src: SourceLike, root: string): { value: string | null; note: string } {
  const url = String(src.url ?? "").trim()
  const q = "modes=elevation&encoding=terrarium"
  const keyed = KEYED.test(url) || !!src.apiKey
  const keyText = keyed ? ` Needs your key in the query (${src.apiKey ?? "the source's key"}).` : ""
  if (src.id && SERVICE_TERRAIN.has(src.id) && SERVICE_TERRAIN.get(src.id) === src.url) {
    return { value: `${root}/terrain-tiles/${encodeURIComponent(src.id)}/{z}/{x}/{y}.png?${q}`, note: `Heights as Terrarium PNG (.tif: Float32 GeoTIFF tiles); add modes= for a visualization.${keyText}` }
  }
  if (!url || url.startsWith("local://") || src.type === "cog-local") return { value: null, note: "The tile service cannot read a file on this computer" }
  if (url.startsWith("diff://")) return { value: null, note: "A difference of two of your sources: the service reads each by its own address" }
  const scheme = schemeOf(url)
  if (scheme && scheme !== "http" && scheme !== "https" && scheme !== "vrt") return { value: null, note: APP_SCHEMES[scheme] ?? "The tile service cannot read this source" }
  const source = JSON.stringify({ url: withHttps(url.replace(/^vrt:\/\/(\/vsicurl\/)?/i, "")), type: src.type })
  return { value: `${root}/terrain-tiles/custom/{z}/{x}/{y}.png?${q}&terrainSource=${encodeURIComponent(source)}`, note: `Heights as Terrarium PNG, the source given in the query.${keyText}` }
}

/** A dated source's own tiles at a date. */
function ownDated(id: string, dateMs: number): { value: string | null; note: string } {
  const src = findDatedImagery(id)
  if (!src) return { value: null, note: "Unknown dated source" }
  if (id === "wayback") return { value: WAYBACK_TEMPLATE, note: "Esri Wayback's WMTS: {release} is the release that holds the date at the place (the tile service resolves it from imageryDate)" }
  if (id === "ge-historical") return { value: null, note: APP_SCHEMES.gehist }
  if (id === "planet") return { value: planetTileUrl(dateMs || Date.now(), "{PLANET_API_KEY}"), note: "Keyed: replace {PLANET_API_KEY} with your Planet key" }
  if (src.section === "catalog") return { value: null, note: APP_SCHEMES.stacday }
  const t = src.tiles({ dateMs }, { keys: {} })
  const url = t?.quadkeyUrlTemplate ?? t?.tiles?.[0]
  if (!url) return { value: null, note: "The layer of this date is named once the timeline has listed the dates here" }
  const own = ownTileUrl({ url, type: /\{bbox-epsg-3857\}/.test(url) ? "wms" : "tms" }, "raster")
  return own.value ? { value: own.value, note: `${own.note.replace(/\.$/, "")}${src.granularity === "current" ? "" : `, the imagery of ${ymd(dateMs)}`}.` } : own
}

/** A dated source from the tile service at a date. */
function serviceDated(id: string, dateMs: number, root: string): { value: string | null; note: string } {
  const src = findDatedImagery(id)
  if (!src) return { value: null, note: "Unknown dated source" }
  if (src.apiKey) return { value: null, note: `${src.shortName ?? src.name} needs your key: the tile service holds none` }
  const date = src.granularity === "current" ? "" : `?imageryDate=${dateMs ? ymd(dateMs) : "YYYY-MM-DD"}`
  if (id === "ge-historical") return { value: `${root}/basemap-tiles/ge-historical/{z}/{x}/{y}.jpg${date}`, note: "Built by the service from Google Earth's own tiles: the newest capture on or before imageryDate" }
  if (id === "cat-nat-gtimelapse") return { value: null, note: "Google Earth Timelapse is drawn by the app's own scheme: the tile service does not serve it" }
  if (id === "bing") return { value: `${root}/raster-tiles/bing/{z}/{x}/{y}.png`, note: "Bing's current mosaic retiled by the service" }
  return { value: `${root}/raster-tiles/${encodeURIComponent(id)}/{z}/{x}/{y}.png${date}`, note: `Retiled by the service at imageryDate (/imagery-dates/${id} lists the dates at a place)` }
}

/** Placeholders a map client fills by itself (MapLibre, QGIS, Leaflet) or
 *  that stand for the reader's own key. Any other one ({release}, {time}...)
 *  needs something resolved first, which is what the tile service does. */
const CLIENT_PLACEHOLDERS = /\{(z|x|-?y|s|r|ratio|quadkey|bbox-epsg-3857|API_KEY|key|PLANET_API_KEY)\}/g
/** Types whose address is not tiles a map client draws, whatever it looks
 *  like: a file to read by ranges, a record to resolve, heights in an
 *  encoding MapLibre and QGIS have no decoder for. */
const NOT_TILES = new Set(["cog", "cog-local", "vrt", "image", "image-local", "pmtiles", "tilejson", "stac", "mosaicjson", "lerc", "quantized-mesh", "wms-raw", "geojson", "cityjson", "style"])

/** True when `own` (a row's address) is already a plain tile address: an
 *  XYZ, TMS, quadkey or WMTS template in the Web Mercator grid, or a WMS
 *  GetMap or ArcGIS export taking {bbox-epsg-3857}. `raw` and `type` are the
 *  source's own: a template in another grid (epsg3395://, epsg4326://), a
 *  COG, a VRT, a PMTiles archive, a WCS coverage, a cell-routed or computed
 *  source and a template with a placeholder of its own are not. */
export function isPlainTileAddress(own: string | null, raw: string = own ?? "", type: string = ""): boolean {
  if (!own || !/^https?:\/\//.test(own)) return false
  if (NOT_TILES.has(type)) return false
  const scheme = schemeOf(raw.trim())
  if (scheme && scheme !== "http" && scheme !== "https") return false
  if (/\.(tiff?|vrt|pmtiles)(\?|$)/i.test(own)) return false
  if (/[?&]service=wcs\b|[?&]request=getcoverage\b/i.test(own)) return false
  if (/\{[^{}]*\}/.test(own.replace(CLIENT_PLACEHOLDERS, ""))) return false
  return isTemplate(own) || /\{quadkey\}/.test(own) || /\{bbox-epsg-3857\}/.test(own)
}

/** The source's address and type behind a reference, as the app holds
 *  them, for isPlainTileAddress. A dated source's are its tiles' own. */
function rawOf(ref: TileUrlRef): { url: string; type: string } {
  if (ref.kind === "dated") return { url: "", type: "" }
  if (ref.kind === "basemap") { const b = builtinBasemap(ref.id); return { url: String(b?.url ?? ""), type: String(b?.type ?? "") } }
  return { url: String(ref.source.url ?? ""), type: ref.source.type ?? "" }
}

/** The rows a dialog shows: the source's own tile URL, and the tile
 *  service's only when the source is not already a plain tile address
 *  (isPlainTileAddress) nor a terrain WMS of raw heights (wms-raw, which
 *  QGIS reads natively). An IIIF map keeps the rule of its Allmaps
 *  template, which is one. */
export function shownTileUrls(ref: TileUrlRef, base: string = DEFAULT_TILE_SERVICE): TileUrlRow[] {
  const rows = sourceTileUrls(ref, base)
  const own = rows.find((r) => r.id === "own")
  const { url, type } = rawOf(ref)
  const plain = type === "iiif" ? isPlainTileAddress(own?.value ?? null) : isPlainTileAddress(own?.value ?? null, url || undefined, type)
  // A terrain WMS returning raw heights (wms-raw): not tiles MapLibre draws,
  // but QGIS opens the base address as a WMS connection by itself, so the
  // tile service's row would only be a detour (Jonathan, 2026-12-06).
  const rawWms = type === "wms-raw" && /^https?:\/\//.test(own?.value ?? "")
  return plain || rawWms ? rows.filter((r) => r.id !== "service") : rows
}

/** The two rows: the source's own tile URL and the tile service's. */
export function sourceTileUrls(ref: TileUrlRef, base: string = DEFAULT_TILE_SERVICE): TileUrlRow[] {
  const root = (base || DEFAULT_TILE_SERVICE).replace(/\/+$/, "")
  const row = (id: TileUrlRow["id"], r: { value: string | null; note: string }): TileUrlRow => ({ id, label: id === "own" ? "Tile URL" : "Tile service", ...r })
  if (ref.kind === "dated") {
    const dateMs = ref.dateMs ?? 0
    return [row("own", ownDated(ref.id, dateMs)), row("service", serviceDated(ref.id, dateMs, root))]
  }
  if (ref.kind === "basemap") {
    const b = builtinBasemap(ref.id)
    if (!b) return [row("own", { value: null, note: "Unknown basemap" }), row("service", { value: null, note: "Unknown basemap" })]
    const keyed = !!b.apiKey || KEYED.test(b.url)
    return [
      row("own", ownTileUrl(b, "raster")),
      row("service", { value: `${root}/basemap-tiles/${encodeURIComponent(b.id)}/{z}/{x}/{y}.jpg`, note: `Drawn by the service's browser engine (seconds per new tile).${keyed ? ` Needs your key in the query (${b.apiKey}).` : ""}` }),
    ]
  }
  const own = row("own", ownTileUrl(ref.source, ref.kind))
  if (ref.kind === "vector") return [own, row("service", { value: null, note: "The tile service does not serve vector overlays: open the source's own address" })]
  return [own, row("service", ref.kind === "terrain" ? serviceTerrain(ref.source, root) : serviceRaster(ref.source, root))]
}
