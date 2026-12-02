// Settings > Tile service: the tile addresses that draw what the app shows,
// for QGIS, Cesium, a desktop 3D app or any XYZ client. The app has no
// server; the tile service (tile-server/) reads the app's own link at
// /view?url=... and answers the templates (tiles.terrain: the active modes
// stacked; tiles.basemap: the imagery as the app draws it). From that answer
// this file lists the terrain, the quantized mesh, the stack, one row per
// active mode, the basemap, the old maps' own tile servers, each raster
// source retiled by the service (/raster-tiles), and the addresses QGIS
// opens itself (COG, VRT, WMS, WCS, PMTiles, ArcGIS...).

/** What the tile service's /view answers (tile-server/server.mjs). */
export interface TileServiceView {
  active?: string[]
  params?: Record<string, string>
  basemap?: Record<string, string>
  tiles?: { terrain?: string; basemap?: string }
}

export interface TileServiceRow {
  id: string
  label: string
  /** The template, or null when the tile service does not serve it. */
  template: string | null
  /** xyz: a raster tile ({z}/{x}/{y}); mvt: a vector tile; qm: a Cesium
   *  layer.json; direct: an address of another server (no tile service);
   *  native: a source's own address for QGIS to open itself (`qgis` names
   *  the layer type). */
  kind: "xyz" | "mvt" | "qm" | "direct" | "native"
  note?: string
  /** kind "native": the QGIS layer type that opens `template`. */
  qgis?: string
  /** A separator line above this row. */
  separatorBefore?: boolean
}

/** A source on the map, for the rows after the tile service's own: the old
 *  maps' own tile servers and the addresses QGIS opens directly. */
export interface MapSourceRef {
  source: { id: string; name?: string; type: string; url: string; scheme?: "xyz" | "tms"; oldMap?: boolean; provider?: string }
  kind: "terrain" | "raster" | "vector"
  /** Where it is on the map, e.g. "View B overlay"; prefixed to the label. */
  prefix?: string
}

/** How QGIS opens a source by its own address: the layer type and what to
 *  paste, or null when QGIS has no provider for it (a file picked in the
 *  browser, one of the app's own prefixes, a TileJSON...). */
export function qgisNative(src: MapSourceRef["source"], kind: MapSourceRef["kind"]): { layer: string; address: string; note?: string } | null {
  const url = (src.url ?? "").trim()
  if (!url || url.startsWith("local://")) return null
  const pm = /^pmtiles:\/\/(https?:\/\/.+)$/.exec(url)
  if (pm || src.type === "pmtiles") {
    const u = pm ? pm[1] : url
    if (!/^https?:\/\//.test(u)) return null
    return kind === "vector"
      ? { layer: "Vector tiles (PMTiles)", address: u, note: "Add Vector Tile Layer: a new generic connection with this URL (QGIS 3.32 or later)" }
      : { layer: "Raster layer (GDAL)", address: `/vsicurl/${u}`, note: "Add Raster Layer: paste as the source (GDAL's PMTiles driver)" }
  }
  if (!/^https?:\/\//.test(url)) return null
  const t = src.type
  const hasXyz = /\{z\}/.test(url) && /\{x\}/.test(url) && /\{-?y\}/.test(url)
  if (t === "cog" || t === "vrt") {
    return { layer: "Raster layer (GDAL)", address: `/vsicurl/${url}`, note: "Add Raster Layer: paste as the source (Range reads, nothing downloaded first)" }
  }
  if (t === "wms" || t === "wms-raw" || t === "wmts") {
    let u: URL
    try { u = new URL(url.replace(/\{[^}]+\}/g, "0")) } catch { return null }
    const q = new Map([...u.searchParams].map(([k, v]) => [k.toUpperCase(), v]))
    const base = `${u.origin}${u.pathname}`
    const arcgis = /\/(ImageServer|MapServer)(\/|$)/i.exec(u.pathname)
    if (arcgis) {
      const root = base.slice(0, base.search(/\/(ImageServer|MapServer)/i) + arcgis[1].length + 1)
      return { layer: "ArcGIS REST Server layer", address: root, note: "Data Source Manager › ArcGIS REST Server: a new connection with this URL" }
    }
    const service = (q.get("SERVICE") ?? (t === "wmts" ? "WMTS" : "WMS")).toUpperCase()
    if (service === "WCS") {
      const coverage = q.get("COVERAGEID") ?? q.get("COVERAGE") ?? q.get("IDENTIFIER")
      return { layer: "WCS layer", address: base, note: `Data Source Manager › WCS: a new connection with this URL${coverage ? `, then the coverage ${coverage}` : ""}` }
    }
    if (t === "wmts" && hasXyz) return { layer: "XYZ Tiles", address: url }
    const layers = q.get("LAYERS") ?? q.get("LAYER")
    return { layer: "WMS/WMTS layer", address: base, note: `Data Source Manager › WMS/WMTS: a new connection with this URL${layers ? `, then the layer ${layers}` : ""}` }
  }
  if (kind === "vector") {
    if (t === "mvt" && hasXyz) return { layer: "Vector tiles (XYZ)", address: url, note: "Add Vector Tile Layer: a new generic connection with this template" }
    if (t === "geojson") return { layer: "Vector layer (OGR)", address: url, note: "Add Vector Layer, Protocol: HTTP(S)" }
    return null
  }
  if (kind === "raster" && t === "tms" && hasXyz) {
    return { layer: "XYZ Tiles", address: src.scheme === "tms" ? url.replace("{y}", "{-y}") : url, ...(/\{API_KEY\}/.test(url) ? { note: "Replace {API_KEY} with your own key" } : {}) }
  }
  return null
}

/** The modes the service also serves as vector tiles (.pbf). */
const VECTOR_MODES = new Set(["contours", "isoline", "moundDetector", "graticules"])

const MODE_LABELS: Record<string, string> = {
  hillshade: "Hillshade", colorRelief: "Color relief", contours: "Contours", slope: "Slope", aspect: "Aspect",
  curvature: "Curvature", tpi: "TPI", roughness: "Roughness", tri: "TRI", shapeIndex: "Shape index",
  blobness: "Blobness", eigenRatio: "Eigen ratio", orientation: "Orientation", lrm: "Local relief model",
  ndsm: "nDSM", svf: "Sky-view factor", openness: "Openness", localDominance: "Local dominance",
  phong: "Phong", matcap: "MatCap", shadows: "Shadows", buildingShadows: "Building shadows",
  moundDetector: "Mound candidates", isoline: "Iso-line", graticules: "Graticule", planeSlicer: "Plane slicer",
}
export const modeLabel = (m: string) => MODE_LABELS[m] ?? m

/** Allmaps' tile server for a Georeference Annotation (warped and cached
 *  by Allmaps). */
export const allmapsTileUrl = (annotationUrl: string) => `https://allmaps.xyz/{z}/{x}/{y}.png?url=${encodeURIComponent(annotationUrl)}`

/** A template's query edited, its path (with the {z}/{x}/{y} braces) kept as
 *  written. */
function editTemplate(template: string, edit: (q: URLSearchParams) => void, path?: (p: string) => string): string {
  const at = template.indexOf("?")
  let head = at < 0 ? template : template.slice(0, at)
  const q = new URLSearchParams(at < 0 ? "" : template.slice(at + 1))
  edit(q)
  if (path) head = path(head)
  const qs = q.toString().replace(/%2C/g, ",")
  return qs ? `${head}?${qs}` : head
}

/** The raster transports the tile service retiles itself (tile-server/
 *  raster.mjs, /raster-tiles): COG (and VRT), WMS (with ArcGIS exports and
 *  WCS), WMTS in any matrix set, XYZ / TMS (with PMTiles and the app's
 *  epsg3395:// and epsg4326:// grids), TileJSON, and a georeferenced IIIF
 *  map from its Georeference Annotation (tile-server/iiif.mjs). */
const RETILED = new Set(["cog", "wms", "wmts", "tms", "tilejson", "iiif"])

/** A raster source as the tile service's Web Mercator PNG tiles, or null
 *  when the service cannot read it (a local file, a picture placed by its
 *  corners, one of the app's own schemes). */
export function retiledTemplate(base: string, src: MapSourceRef["source"]): string | null {
  const url = (src.url ?? "").trim()
  if (!RETILED.has(src.type) || !/^((pmtiles|epsg3395|epsg4326):\/\/)?https?:\/\//.test(url)) return null
  const q = new URLSearchParams({ url, type: src.type })
  if (src.scheme === "tms") q.set("scheme", "tms")
  return `${base.replace(/\/+$/, "")}/raster-tiles/custom/{z}/{x}/{y}.png?${q.toString()}`
}

/** The rows for an answer of /view, in this order: the terrain (its
 *  elevation, Terrarium-packed), the quantized mesh, all modes blended, a
 *  separator, each mode on its own, then the basemap and the sources on the
 *  map (old maps' own tile servers, addresses QGIS opens directly). `base`
 *  is the service's address. */
export function tileServiceRows(base: string, view: TileServiceView, sources: MapSourceRef[] = []): TileServiceRow[] {
  const rows: TileServiceRow[] = []
  const root = base.replace(/\/+$/, "")
  const terrain = view.tiles?.terrain
  const modes = (view.active ?? []).filter((m) => m !== "basemap")
  if (terrain) {
    rows.push({
      id: "terrain", label: "Terrain (elevation, Terrarium PNG)", kind: "xyz",
      template: editTemplate(terrain, (q) => { q.set("modes", "elevation"); q.set("encoding", "terrarium") }),
      note: "Heights packed as Terrarium, for a raster-dem or a 3D app; .tif instead of .png (and no encoding) gives Float32 GeoTIFF tiles",
    })
    // The terrain as Cesium quantized mesh: a library id in the tile path,
    // or the source in the query (`custom`).
    const byId = terrain.match(/\/terrain-tiles\/([^/{]+)\/\{z\}/)
    const src = view.params?.terrainSource
    const qm = byId
      ? `${root}/quantized-mesh/${byId[1]}/layer.json`
      : src ? `${root}/quantized-mesh/custom/layer.json?terrainSource=${encodeURIComponent(src)}` : null
    rows.push({ id: "qm", label: "Quantized mesh (Cesium layer.json)", kind: "qm", template: qm, ...(qm ? {} : { note: "No terrain source in the view" }) })
  }
  if (terrain && modes.length) {
    if (modes.length > 1) rows.push({ id: "stack", label: `All modes, blended (${modes.length})`, kind: "xyz", template: terrain, note: "Stacked as the map stacks them, with each mode's opacity" })
    let first = true
    for (const m of modes) {
      rows.push({ id: `mode-${m}`, label: modeLabel(m), kind: "xyz", template: editTemplate(terrain, (q) => q.set("modes", m)), ...(first ? { separatorBefore: true } : {}) })
      first = false
      if (VECTOR_MODES.has(m)) {
        rows.push({
          id: `mvt-${m}`, label: `${modeLabel(m)} (vector tiles)`, kind: "mvt",
          template: editTemplate(terrain, (q) => q.set("modes", m), (p) => p.replace(/\.png$/, ".pbf")),
        })
      }
    }
  }
  if (view.tiles?.basemap) {
    rows.push({ id: "basemap", label: "Basemap and overlays, as the app draws them", kind: "xyz", template: view.tiles.basemap, note: "View A's basemap and overlays, drawn by the service's browser engine (seconds per new tile)", separatorBefore: true })
  }
  let needSeparator = rows.length > 0 && !view.tiles?.basemap
  for (const ref of sources) {
    const s = ref.source
    const name = `${ref.prefix ? `${ref.prefix}: ` : ""}${s.name || s.id}`
    const key = `${ref.kind}-${ref.prefix ?? ""}-${s.id}`
    const isOld = ref.kind === "raster" && (!!s.oldMap || s.type === "iiif" || s.provider === "allmaps")
    let row: TileServiceRow | null = null
    if (s.type === "iiif") {
      // A georeferenced IIIF map: warped by the service (iiif.mjs), then by
      // Allmaps' own tile server.
      const retiled = retiledTemplate(root, s)
      if (retiled) {
        const tileRow: TileServiceRow = { id: `retiled-${key}`, label: `${name} (tile service)`, kind: "xyz", template: retiled, note: "The IIIF map warped by the service from its Georeference Annotation, as Web Mercator PNG" }
        if (needSeparator) { tileRow.separatorBefore = true; needSeparator = false }
        rows.push(tileRow)
      }
      if (/allmaps/i.test(s.url)) row = { id: `old-${key}`, label: `${name} (Allmaps tile server)`, kind: "direct", template: allmapsTileUrl(s.url), note: "Not the tile service: Allmaps' own warped tiles" }
    } else if (isOld && s.type === "tms" && /\{z\}/.test(s.url) && /\{x\}/.test(s.url) && /\{-?y\}/.test(s.url)) {
      row = { id: `old-${key}`, label: `${name} (its own tiles)`, kind: "direct", template: s.url, note: s.scheme === "tms" ? "TMS rows (origin bottom left)" : "Not the tile service: the map's own address" }
    } else {
      // The service's own tiles first (any XYZ client), the source's own
      // address for QGIS second: a native QGIS layer is often better (its
      // own resampling, the source's CRS, no service in between).
      const retiled = ref.kind === "raster" ? retiledTemplate(root, s) : null
      if (retiled) {
        const tileRow: TileServiceRow = { id: `retiled-${key}`, label: `${name} (tile service)`, kind: "xyz", template: retiled, note: "The source retiled by the service as Web Mercator PNG (.jpg or .webp also), without the browser" }
        if (needSeparator) { tileRow.separatorBefore = true; needSeparator = false }
        rows.push(tileRow)
      }
      const native = qgisNative(s, ref.kind)
      if (native) row = { id: `native-${key}`, label: retiled ? `${name} (QGIS native)` : name, kind: "native", template: native.address, qgis: native.layer, ...(native.note ? { note: native.note } : {}) }
      else if (isOld && !retiled) row = { id: `old-${key}`, label: name, kind: "direct", template: null, note: "Not served as a template here; it is in the basemap row above when view A shows it" }
    }
    if (!row) continue
    if (needSeparator) { row.separatorBefore = true; needSeparator = false }
    rows.push(row)
  }
  return rows
}

/** The 256 px Web Mercator tile under a place. MapLibre's zoom counts 512 px
 *  tiles, so a 256 px tile one level deeper covers the same ground. */
export function tileAt(lat: number, lng: number, mapZoom: number, maxZoom = 18): { z: number; x: number; y: number } {
  const z = Math.max(0, Math.min(maxZoom, Math.round(mapZoom) + 1))
  const n = 2 ** z
  const clampedLat = Math.max(-85.0511, Math.min(85.0511, lat))
  const x = Math.min(n - 1, Math.max(0, Math.floor(((lng + 180) / 360) * n)))
  const r = (clampedLat * Math.PI) / 180
  const y = Math.min(n - 1, Math.max(0, Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)))
  return { z, x, y }
}

/** A template filled for one tile (a layer.json is fetched as is). */
export const fillTemplate = (template: string, t: { z: number; x: number; y: number }) =>
  template.replace("{z}", String(t.z)).replace("{x}", String(t.x)).replace("{-y}", String(2 ** t.z - 1 - t.y)).replace("{y}", String(t.y))
