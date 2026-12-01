// Settings > Tile service: the tile addresses that draw what the app shows,
// for QGIS, Cesium, a desktop 3D app or any XYZ client. The app has no
// server; the tile service (tile-server/) reads the app's own link at
// /view?url=... and answers the templates (tiles.terrain: the active modes
// stacked; tiles.basemap: the imagery as the app draws it). From that answer
// this file lists one row per active mode, the stack, the quantized-mesh
// terrain, the basemap and the old maps' own tile servers.

import type { RasterSourceEntry } from "./source-schema"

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
   *  layer.json; direct: an address of another server (no tile service). */
  kind: "xyz" | "mvt" | "qm" | "direct"
  note?: string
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

/** The rows for an answer of /view. `base` is the service's address;
 *  `oldMaps` are the raster sources on the map (basemap and overlays) that
 *  are scanned maps or Allmaps maps. */
export function tileServiceRows(base: string, view: TileServiceView, oldMaps: RasterSourceEntry[] = []): TileServiceRow[] {
  const rows: TileServiceRow[] = []
  const root = base.replace(/\/+$/, "")
  const terrain = view.tiles?.terrain
  const modes = (view.active ?? []).filter((m) => m !== "basemap")
  if (terrain && modes.length) {
    for (const m of modes) {
      rows.push({ id: `mode-${m}`, label: modeLabel(m), kind: "xyz", template: editTemplate(terrain, (q) => q.set("modes", m)) })
      if (VECTOR_MODES.has(m)) {
        rows.push({
          id: `mvt-${m}`, label: `${modeLabel(m)} (vector tiles)`, kind: "mvt",
          template: editTemplate(terrain, (q) => q.set("modes", m), (p) => p.replace(/\.png$/, ".pbf")),
        })
      }
    }
    if (modes.length > 1) rows.push({ id: "stack", label: `All modes, blended (${modes.length})`, kind: "xyz", template: terrain, note: "Stacked as the map stacks them, with each mode's opacity" })
  }
  // The terrain as Cesium quantized mesh: a library id in the tile path, or
  // the source in the query (`custom`).
  if (terrain) {
    const byId = terrain.match(/\/terrain-tiles\/([^/{]+)\/\{z\}/)
    const src = view.params?.terrainSource
    const qm = byId
      ? `${root}/quantized-mesh/${byId[1]}/layer.json`
      : src ? `${root}/quantized-mesh/custom/layer.json?terrainSource=${encodeURIComponent(src)}` : null
    rows.push({ id: "qm", label: "Terrain, quantized mesh (Cesium layer.json)", kind: "qm", template: qm, ...(qm ? {} : { note: "No terrain source in the view" }) })
  }
  if (view.tiles?.basemap) {
    rows.push({ id: "basemap", label: "Basemap and overlays, as the app draws them", kind: "xyz", template: view.tiles.basemap, note: "Drawn by the service's browser engine (seconds per new tile)" })
  }
  for (const s of oldMaps) {
    const name = s.name || s.id
    if (s.type === "iiif" && /allmaps/i.test(s.url)) {
      rows.push({ id: `old-${s.id}`, label: `${name} (Allmaps tile server)`, kind: "direct", template: allmapsTileUrl(s.url), note: "Not the tile service: Allmaps' own warped tiles" })
    } else if (s.type === "tms" && /\{z\}/.test(s.url) && /\{x\}/.test(s.url) && /\{-?y\}/.test(s.url)) {
      rows.push({ id: `old-${s.id}`, label: `${name} (its own tiles)`, kind: "direct", template: s.url, note: s.scheme === "tms" ? "TMS rows (origin bottom left)" : "Not the tile service: the map's own address" })
    } else {
      rows.push({ id: `old-${s.id}`, label: name, kind: "direct", template: null, note: "Not served as a template here; it is in the basemap row above when the view shows the basemap" })
    }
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
