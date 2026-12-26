#!/usr/bin/env node
// Screens a forest for earthworks, sheet by sheet, with the tile service.
//
// The method starts from the one of Beneath the Trees (docs:
// features/beneath-the-trees): cut the area in 1 km sheets, measure each
// (canopy, slope, built-up ground, water), and draw the sheets in the views
// that show low earthworks, for a person to read. Since 2026-12-25 no sheet
// is dropped on one criterion: each criterion feeds a score, measured on a
// 4 x 4 grid of cells (250 m) so that a sheet with one gentle wooded corner
// beside a cliff still ranks. Only a sheet that can hold nothing is excluded
// (no data, all water, all built). Every sheet stays in the output with its
// numbers and the reason it ranks where it does. Nothing here decides what
// is a site: the output is a contact sheet of pictures in rank order, with
// the listed monuments (Mérimée) of each sheet named so that a known site is
// not taken for a new one.
//
//   node scripts/screen-forest.mjs --bbox 6.10,48.60,6.19,48.66 --out .cache/forest-haye
//   node scripts/screen-forest.mjs --polygon forest.geojson --out out/ --service http://localhost:3400
//
// Options (defaults in brackets):
//   --bbox w,s,e,n | --polygon file.geojson   the area (WGS84); a polygon keeps the sheets it touches
//   --out dir                                 output folder (index.html, sheets.geojson, sheets/)
//   --terrain id [custom-ign-lidarhd-dtm-wms-raw]   bare-earth source (a Library id or an address)
//   --surface id|none [custom-ign-lidarhd-dsm-wms-raw]   surface source, for the canopy height (surface minus
//                             terrain); none: the canopy is unknown and counts as neutral
//   --grid auto|l93|utm       the grid the sheets are cells of [auto: Lambert-93 in France, else the UTM zone of the area]
//   --sheet-m 1000            side of a sheet, metres
//   --cells 4                 a sheet is measured on cells x cells parts
//   --canopy-height 3         a pixel is canopy above this height, metres
//   --min-canopy 0.55         a cell counts as fully wooded at this canopy share (less: a lower score, never zero)
//   --max-slope 7.5           a cell counts as gentle up to this median slope, degrees (more: a lower score, down to 25 degrees)
//   --min-score 0.4           a sheet is drawn at this score or above (0: every sheet that is not excluded)
//   --pictures n              draw the n best sheets only
//   --landuse osm|none        built-up ground and water from OpenStreetMap (OpenFreeMap's vector tiles) [osm]
//   --detect rings,rectangles look for closed banks and ditches in each drawn sheet (scripts/earthwork-detectors.mjs);
//                             candidates.geojson, each with a score, best first (off by default)
//   --detect-height 0.07      how far a bank or a ditch must stand out, metres
//   --detect-score 0.7        a shape is kept as a candidate at this score or above (0: every closed track;
//                             on the labelled places, 0.7 keeps most known works and a tenth of the other shapes)
//   --detect-max-size 200     the widest work looked for, metres (above 140 m the sheet is read at half its resolution)
//   --stats-resolution 2      metres per pixel of the measures
//   --resolution 1            metres per pixel of the pictures
//   --scales 8,18,35 --weights 0.45,0.35,0.2   the metric local relief model
//   --service url             a running tile service; without it one is started (tile-server/, built) and stopped
//   --port 3477               port of the service started here
//   --monuments file          Mérimée layer [public/vector/merimee-monuments-historiques.geojson]
//   --monument-margin 300     a monument this close to a sheet, metres, is listed with it
//   --app url                 the app the contact sheet links to [https://terrain-viewer.iconem.com]
//   --limit n                 stop after n sheets (a trial)
//
// Two passes. The first measures every sheet (two grids at 2 m and the land
// use), the second draws them best first, so a run that is stopped has drawn
// the best ones. One request at a time: IGN's WMS fails under parallel load.
// A grid with holes is asked again (three times), then the sheet is recorded
// as incomplete. Resumable: a sheet's record is written to sheets/<id>.json
// when it is measured and again when it is drawn, and a second run skips
// what is done. Delete a record to redo its sheet.
import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const require = createRequire(join(ROOT, "package.json"))
const L93 = "+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +units=m +no_defs"
const EARTH = 40075016.686
const UA = "terrain-viewer-screen-forest/1.0"

export const DEFAULTS = {
  terrain: "custom-ign-lidarhd-dtm-wms-raw", surface: "custom-ign-lidarhd-dsm-wms-raw", "sheet-m": 1000, cells: 4, "canopy-height": 3, "min-canopy": 0.55, "max-slope": 7.5, "min-score": 0.4, grid: "auto", landuse: "osm", "detect-height": 0.07, "detect-score": 0.7, "detect-max-size": 200,
  "stats-resolution": 2, resolution: 1, "monument-margin": 300, scales: "8,18,35", weights: "0.45,0.35,0.2", port: 3477, app: "https://terrain-viewer.iconem.com",
  monuments: join(ROOT, "public", "vector", "merimee-monuments-historiques.geojson"),
}

export function parseArgs(argv) {
  const o = { ...DEFAULTS }
  for (let i = 0; i < argv.length; i++) {
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(argv[i])
    if (!m) throw new Error(`unexpected argument ${argv[i]}`)
    o[m[1]] = m[2] ?? argv[++i]
  }
  for (const k of ["monument-margin", "sheet-m", "cells", "canopy-height", "min-canopy", "max-slope", "min-score", "pictures", "detect-height", "detect-score", "detect-max-size", "stats-resolution", "resolution", "port", "limit"]) if (o[k] !== undefined) { o[k] = Number(o[k]); if (!Number.isFinite(o[k])) throw new Error(`--${k} is not a number`) }
  if (!o.out) throw new Error("--out <folder> is required")
  if (!["auto", "l93", "utm"].includes(o.grid)) throw new Error("--grid is auto, l93 or utm")
  if (!["osm", "none"].includes(o.landuse)) throw new Error("--landuse is osm or none")
  if (!(o.cells >= 1 && o.cells <= 10 && Number.isInteger(o.cells))) throw new Error("--cells is a whole number from 1 to 10")
  o.detect = String(o.detect ?? "").split(",").map((d) => d.trim()).filter(Boolean)
  for (const d of o.detect) if (d !== "rings" && d !== "rectangles") throw new Error("--detect takes rings, rectangles or both")
  if (!o.bbox && !o.polygon) throw new Error("--bbox w,s,e,n or --polygon file.geojson is required")
  return o
}

// --- Geometry -------------------------------------------------------------

/** Rings ([[lng, lat], …]) of every polygon of a GeoJSON object. */
export function ringsOf(geojson) {
  const out = []
  const walk = (g) => {
    if (!g) return
    if (g.type === "FeatureCollection") g.features.forEach((f) => walk(f.geometry))
    else if (g.type === "Feature") walk(g.geometry)
    else if (g.type === "Polygon") out.push(g.coordinates)
    else if (g.type === "MultiPolygon") out.push(...g.coordinates)
    else if (g.type === "GeometryCollection") g.geometries.forEach(walk)
  }
  walk(geojson)
  return out
}
const inRing = (x, y, ring) => {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j]
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}
/** Whether a point is in a polygon (outer ring minus holes) of the list. */
export const inPolygons = (x, y, polygons) => polygons.some((p) => inRing(x, y, p[0]) && !p.slice(1).some((h) => inRing(x, y, h)))

/** The grid the sheets are cells of: Lambert-93 in mainland France, else the
 *  UTM zone of the point. `prefix` starts the sheet ids outside Lambert-93.
 *  @param {number} lng @param {number} lat @param {string} [grid] */
export function gridFor(lng, lat, grid = "auto") {
  const inFrance = lng > -5.5 && lng < 9.8 && lat > 41.2 && lat < 51.2
  if (grid === "l93" || (grid === "auto" && inFrance)) return { name: "Lambert-93", crs: L93, prefix: "" }
  const zone = Math.min(60, Math.max(1, Math.floor((lng + 180) / 6) + 1)), south = lat < 0
  return { name: `UTM ${zone}${south ? "S" : "N"}`, crs: `+proj=utm +zone=${zone}${south ? " +south" : ""} +datum=WGS84 +units=m +no_defs`, prefix: `${zone}${south ? "S" : "N"}_` }
}

/** The sheets of an area: cells of a metric grid (Lambert-93 unless `grid`
 *  says otherwise; side `sheetM`), each with its id (the kilometres of its
 *  north-west corner), its corners and its lon/lat bounding box. A polygon
 *  keeps the cells it touches (a corner or the centre of the cell inside it,
 *  or a vertex of it in the cell).
 *  @param {{ bbox?: number[] | null, polygons?: number[][][][] | null, sheetM?: number, grid?: { crs: string, prefix: string } }} area
 *  @param {any} proj4 */
export function sheetsOf({ bbox, polygons, sheetM = 1000, grid = { crs: L93, prefix: "" } }, proj4) {
  const fwd = (lng, lat) => proj4("WGS84", grid.crs, [lng, lat]), inv = (x, y) => proj4(grid.crs, "WGS84", [x, y])
  if (!bbox) {
    const pts = polygons.flatMap((p) => p[0])
    bbox = [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))]
  }
  const [w, s, e, n] = bbox
  const corners = [fwd(w, s), fwd(e, s), fwd(e, n), fwd(w, n)]
  const x0 = Math.floor(Math.min(...corners.map((c) => c[0])) / sheetM), x1 = Math.ceil(Math.max(...corners.map((c) => c[0])) / sheetM)
  const y0 = Math.floor(Math.min(...corners.map((c) => c[1])) / sheetM), y1 = Math.ceil(Math.max(...corners.map((c) => c[1])) / sheetM)
  const vertices = polygons ? polygons.flatMap((p) => p[0]).map(([lng, lat]) => fwd(lng, lat)) : null
  const sheets = []
  for (let iy = y1 - 1; iy >= y0; iy--) for (let ix = x0; ix < x1; ix++) {
    const X = ix * sheetM, Y = iy * sheetM
    const ring = [[X, Y], [X + sheetM, Y], [X + sheetM, Y + sheetM], [X, Y + sheetM]].map(([x, y]) => inv(x, y))
    const centre = inv(X + sheetM / 2, Y + sheetM / 2)
    if (!polygons && (centre[0] < w || centre[0] > e || centre[1] < s || centre[1] > n)) continue
    if (polygons && ![...ring, centre].some(([lng, lat]) => inPolygons(lng, lat, polygons)) && !vertices.some(([x, y]) => x >= X && x <= X + sheetM && y >= Y && y <= Y + sheetM)) continue
    const lngs = ring.map((c) => c[0]), lats = ring.map((c) => c[1])
    const r6 = (v) => Math.round(v * 1e6) / 1e6
    const km = (v) => (sheetM % 1000 === 0 ? String(v / 1000).padStart(4, "0") : String(v))
    sheets.push({ id: `${grid.prefix}${km(X)}_${km(Y + sheetM)}`, l93: [X, Y, X + sheetM, Y + sheetM], ring: ring.map(([a, b]) => [r6(a), r6(b)]), bbox: [Math.min(...lngs), Math.min(...lats), Math.max(...lngs), Math.max(...lats)].map(r6), centre: centre.map(r6) })
  }
  return sheets
}

/** Width and height in pixels of a lon/lat box at `resolution` metres per pixel (Web Mercator rows).
 *  @param {number[]} box @param {number} resolution */
export function boxSize([w, s, e, n], resolution) {
  const fx = (e - w) / 360, fy = mercY(s) - mercY(n)
  const width = Math.round((fx * EARTH * Math.cos((((s + n) / 2) * Math.PI) / 180)) / resolution)
  return { width, height: Math.round((width * fy) / fx) }
}

/** The filter of the first version (and of Beneath the Trees): forested and
 *  gentle, on the whole sheet. Kept for comparison only: the records carry
 *  what it would have said. */
export function keepSheet({ canopyShare, slopeMedian }, { minCanopy = 0.55, maxSlope = 7.5 } = {}) {
  if (!(canopyShare >= minCanopy)) return { kept: false, reason: `canopy ${(canopyShare * 100).toFixed(0)}% under ${(minCanopy * 100).toFixed(0)}%` }
  if (!(slopeMedian <= maxSlope)) return { kept: false, reason: `median slope ${slopeMedian.toFixed(1)}° over ${maxSlope}°` }
  return { kept: true, reason: "forested and gentle" }
}

// --- Measures and score ------------------------------------------------------

const medianOf = (values) => { if (!values.length) return NaN; const a = Float32Array.from(values).sort(); return a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2 }

/** The measures of a sheet from its grids (one size): slope in degrees,
 *  height above ground in metres (or null: canopy unknown), built-up and
 *  water masks (or null: unknown). The whole sheet, then each cell of a
 *  `cells` x `cells` grid (rows from the north).
 *  @param {{ slope: Float32Array, canopyHeight?: Float32Array | null, built?: Uint8Array | null, water?: Uint8Array | null, width: number, height: number }} grids
 *  @param {{ cells?: number, canopyHeightM?: number }} [options] */
export function measureGrids({ slope, canopyHeight = null, built = null, water = null, width, height }, { cells = 4, canopyHeightM = 3 } = {}) {
  const part = (x0, y0, x1, y1) => {
    const slopes = []
    let n = 0, valid = 0, canopy = 0, canopyN = 0, b = 0, w = 0, flat = 0, sum = 0
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const k = y * width + x
      n++
      if (built?.[k]) b++
      if (water?.[k]) w++
      const s = slope[k]
      if (!Number.isFinite(s)) continue
      valid++; sum += s; slopes.push(s)
      if (s < 0.01) flat++
      if (canopyHeight && Number.isFinite(canopyHeight[k])) { canopyN++; if (canopyHeight[k] > canopyHeightM) canopy++ }
    }
    return { valid: n ? valid / n : 0, canopy: canopyHeight && canopyN ? canopy / canopyN : null, slope: medianOf(slopes), slopeMean: valid ? sum / valid : NaN, flat: valid ? flat / valid : 0, built: built ? b / n : null, water: water ? w / n : null }
  }
  const all = part(0, 0, width, height)
  const list = []
  for (let cy = 0; cy < cells; cy++) for (let cx = 0; cx < cells; cx++) {
    const { slopeMean: _mean, ...c } = part(Math.round((cx * width) / cells), Math.round((cy * height) / cells), Math.round(((cx + 1) * width) / cells), Math.round(((cy + 1) * height) / cells))
    list.push(c)
  }
  return { validShare: all.valid, canopyShare: all.canopy, slopeMedian: all.slope, slopeMean: all.slopeMean, flatShare: all.flat, builtShare: all.built, waterShare: all.water, cells: list }
}

/** How much a canopy share and a median slope count, 0.1 to 1: never zero,
 *  so one criterion lowers a rank and does not remove a sheet. An unknown
 *  canopy counts 0.6. */
export const canopyFactor = (share, minCanopy = 0.55) => (share == null || !Number.isFinite(share) ? 0.6 : 0.1 + 0.9 * Math.min(1, share / minCanopy))
export const slopeFactor = (slope, maxSlope = 7.5, steep = 25) => (!Number.isFinite(slope) ? 0.1 : slope <= maxSlope ? 1 : Math.max(0.1, 1 - (0.9 * (slope - maxSlope)) / (steep - maxSlope)))

/** The score of a sheet, 0 to 1, from its measures. Each cell counts
 *  canopy x slope x (1 - built) x (1 - water); the sheet is half its best
 *  cell and half the mean of its cells, so one gentle wooded cell is enough
 *  to rank in the upper half. `excluded` only when the sheet cannot hold
 *  anything. `reasons` says each criterion in words; `low` names the ones
 *  that pull the score down.
 *  @param {ReturnType<typeof measureGrids>} m
 *  @param {{ minCanopy?: number, maxSlope?: number }} [options] */
export function scoreSheet(m, { minCanopy = 0.55, maxSlope = 7.5 } = {}) {
  const pct = (v) => `${(v * 100).toFixed(0)}%`
  const cells = m.cells.filter((c) => c.valid >= 0.5)
  const q = cells.map((c) => canopyFactor(c.canopy, minCanopy) * slopeFactor(c.slope, maxSlope) * (1 - (c.built ?? 0)) * (1 - (c.water ?? 0)))
  const good = cells.filter((c) => (c.canopy == null || c.canopy >= minCanopy) && c.slope <= maxSlope && (c.built ?? 0) < 0.25 && (c.water ?? 0) < 0.25).length
  let excluded
  if (!(m.validShare >= 0.05) || !cells.length) excluded = "no data"
  else if (m.flatShare >= 0.98) excluded = "no data or open water (the ground is a flat zero)"
  // Every cell, not the mean: a wood of one cell in a town or by a lake keeps its sheet.
  else if (cells.every((c) => (c.water ?? 0) >= 0.95)) excluded = "all water"
  else if (cells.every((c) => (c.built ?? 0) >= 0.9)) excluded = "all built"
  const score = excluded || !q.length ? 0 : 0.5 * Math.max(...q) + 0.5 * (q.reduce((a, b) => a + b, 0) / q.length)
  const mostCanopy = Math.max(...cells.map((c) => c.canopy ?? -1))
  const reasons = []
  if (m.canopyShare == null) reasons.push("canopy unknown (no surface source)")
  else reasons.push(`canopy ${pct(m.canopyShare)}${mostCanopy >= 0 ? `, up to ${pct(mostCanopy)} in a cell` : ""}`)
  reasons.push(`median slope ${Number.isFinite(m.slopeMedian) ? m.slopeMedian.toFixed(1) : "?"}°, ${cells.filter((c) => c.slope <= maxSlope).length} of ${m.cells.length} cells at ${maxSlope}° or less`)
  reasons.push(m.builtShare == null ? "built-up ground unknown" : `built-up ${pct(m.builtShare)}`)
  reasons.push(m.waterShare == null ? "water unknown" : `water ${pct(m.waterShare)}`)
  reasons.push(`${good} of ${m.cells.length} cells wooded and gentle`)
  if (m.validShare < 0.98) reasons.push(`data on ${pct(m.validShare)} of the sheet`)
  const low = []
  if (!excluded) {
    if (m.canopyShare != null && canopyFactor(m.canopyShare, minCanopy) < 0.75) low.push("little canopy")
    if (slopeFactor(m.slopeMedian, maxSlope) < 0.75) low.push("steep")
    if ((m.builtShare ?? 0) > 0.25) low.push("built-up")
    if ((m.waterShare ?? 0) > 0.25) low.push("water")
  }
  return { score: Math.round(score * 1000) / 1000, goodCells: good, ...(excluded ? { excluded } : {}), reasons, low }
}

/** Ranks the records, best first (excluded last), and says which are drawn:
 *  those at `minScore` or above, or the `pictures` best. Sets `rank` and `kept`.
 *  @param {any[]} records
 *  @param {{ minScore?: number, pictures?: number }} [options] */
export function rankSheets(records, { minScore = DEFAULTS["min-score"], pictures } = {}) {
  const ranked = [...records].sort((a, b) => (a.excluded ? 1 : 0) - (b.excluded ? 1 : 0) || b.score - a.score || (a.id < b.id ? -1 : 1))
  ranked.forEach((r, i) => { r.rank = i + 1; r.kept = !r.excluded && (pictures != null ? i < pictures : r.score >= minScore) })
  return ranked
}

// --- Land use (OpenStreetMap through OpenFreeMap's vector tiles) -------------

const mercY = (la) => (1 - Math.asinh(Math.tan((la * Math.PI) / 180)) / Math.PI) / 2
const BUILT_LANDUSE = new Set(["residential", "commercial", "industrial", "retail", "railway", "garages", "school", "university", "college", "hospital", "stadium", "military", "quarry", "cemetery"])

/** SVG paths (one string per kind) of the built-up ground and the water of
 *  decoded vector tiles, in the pixels of a lon/lat box drawn `width` wide.
 *  `tiles`: [{ z, x, y, layers: { building, landuse, water } }] where a layer
 *  is a list of { class, rings: [[[px, py], …]], extent }. */
export function landUsePaths(tiles, [w, s, e, n], width, height) {
  const fx0 = (w + 180) / 360, fx1 = (e + 180) / 360, fy0 = mercY(n), fy1 = mercY(s)
  const out = { built: [], water: [] }
  for (const t of tiles) {
    const scale = 2 ** t.z
    const path = (f) => f.rings.map((ring) => "M" + ring.map(([px, py]) => `${((((t.x + px / f.extent) / scale - fx0) / (fx1 - fx0)) * width).toFixed(1)} ${((((t.y + py / f.extent) / scale - fy0) / (fy1 - fy0)) * height).toFixed(1)}`).join("L") + "Z").join("")
    for (const f of t.layers.building ?? []) out.built.push(path(f))
    for (const f of t.layers.landuse ?? []) if (BUILT_LANDUSE.has(f.class)) out.built.push(path(f))
    for (const f of t.layers.water ?? []) out.water.push(path(f))
  }
  return { built: out.built.join(""), water: out.water.join("") }
}

/** Built-up and water masks of a box (1 where covered), from OpenFreeMap's z14 tiles. */
async function landUseOfBox(bbox, size, ctx) {
  const land = (ctx.land ??= { tiles: new Map() })
  if (!land.template) land.template = (await (await ask("https://tiles.openfreemap.org/planet")).json()).tiles[0]
  if (!land.lib) land.lib = { VectorTile: (await import("@mapbox/vector-tile")).VectorTile, Pbf: (await import("pbf")).default }
  const z = 14, scale = 2 ** z, [w, s, e, n] = bbox
  const tiles = []
  for (let x = Math.floor(((w + 180) / 360) * scale); x <= Math.floor(((e + 180) / 360) * scale); x++) for (let y = Math.floor(mercY(n) * scale); y <= Math.floor(mercY(s) * scale); y++) {
    const key = `${x}/${y}`
    if (!land.tiles.has(key)) {
      const res = await ask(land.template.replace("{z}", z).replace("{x}", x).replace("{y}", y))
      const vt = new land.lib.VectorTile(new land.lib.Pbf(new Uint8Array(await res.arrayBuffer())))
      const layers = {}
      for (const name of ["building", "landuse", "water"]) {
        const layer = vt.layers[name]
        layers[name] = []
        for (let i = 0; layer && i < layer.length; i++) { const f = layer.feature(i); if (f.type === 3) layers[name].push({ class: f.properties.class, extent: layer.extent, rings: f.loadGeometry().map((r) => r.map((p) => [p.x, p.y])) }) }
      }
      if (land.tiles.size > 64) land.tiles.delete(land.tiles.keys().next().value)
      land.tiles.set(key, { z, x, y, layers })
    }
    tiles.push(land.tiles.get(key))
  }
  const paths = landUsePaths(tiles, bbox, size.width, size.height)
  const mask = async (d) => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size.width}" height="${size.height}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#000"/><path d="${d}" fill="#fff" fill-rule="evenodd"/></svg>`
    const raw = await ctx.sharp(Buffer.from(svg)).resize(size.width, size.height, { fit: "fill" }).greyscale().raw().toBuffer()
    const out = new Uint8Array(size.width * size.height)
    const channels = raw.length / out.length
    for (let k = 0; k < out.length; k++) out[k] = raw[k * channels] > 127 ? 1 : 0
    return out
  }
  return { built: await mask(paths.built), water: await mask(paths.water) }
}

// --- Pictures -------------------------------------------------------------

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v)

/** Hillshade (Horn's gradient), 0 to 1, of a grid of heights with square pixels of `pixelM` metres. */
export function hillshade(h, width, height, pixelM, { azimuth = 315, altitude = 35 } = {}) {
  const out = new Float32Array(width * height)
  const zen = ((90 - altitude) * Math.PI) / 180, az = (azimuth * Math.PI) / 180
  const lx = Math.sin(az) * Math.sin(zen), ly = Math.cos(az) * Math.sin(zen), lz = Math.cos(zen)
  const at = (x, y) => h[Math.min(height - 1, Math.max(0, y)) * width + Math.min(width - 1, Math.max(0, x))]
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const a = at(x - 1, y - 1), b = at(x, y - 1), c = at(x + 1, y - 1), d = at(x - 1, y), f = at(x + 1, y), g = at(x - 1, y + 1), i = at(x, y + 1), j = at(x + 1, y + 1)
    const dzdx = (c + 2 * f + j - (a + 2 * d + g)) / (8 * pixelM)   // rises to the east
    const dzdn = (a + 2 * b + c - (g + 2 * i + j)) / (8 * pixelM)   // rises to the north
    // Surface normal (-dz/dx, -dz/dn, 1), lit from (lx, ly, lz).
    const v = (-dzdx * lx - dzdn * ly + lz) / Math.sqrt(dzdx * dzdx + dzdn * dzdn + 1)
    out[y * width + x] = Number.isFinite(v) ? clamp01(v) : NaN
  }
  return out
}

/** The archaeology blend (VAT, "general" preset of Kokalj and Somrak 2019,
 *  https://doi.org/10.3390/rs11070747), in the published order: hillshade;
 *  slope 0-50° in white to black at 50% (luminosity); positive openness
 *  68-93° at 50% (overlay); sky view factor 0.65-1 at 25% (multiply).
 *  Inputs: grids of one size; output 0 to 1. */
export function vatBlend({ hillshade: hs, slope, openness, svf }) {
  const out = new Float32Array(hs.length)
  for (let k = 0; k < hs.length; k++) {
    const h = hs[k], s = slope[k], o = openness[k], v = svf[k]
    if (!Number.isFinite(h) || !Number.isFinite(s) || !Number.isFinite(o) || !Number.isFinite(v)) { out[k] = NaN; continue }
    let x = h
    x = 0.5 * x + 0.5 * (1 - clamp01(s / 50))
    const op = clamp01((o - 68) / 25)
    x = 0.5 * x + 0.5 * (x < 0.5 ? 2 * x * op : 1 - 2 * (1 - x) * (1 - op))
    x = 0.75 * x + 0.25 * x * clamp01((v - 0.65) / 0.35)
    out[k] = x
  }
  return out
}

/** Grey bytes of a 0-1 grid (holes in a flat grey). */
const greyBytes = (g) => { const o = new Uint8Array(g.length); for (let k = 0; k < g.length; k++) o[k] = Number.isFinite(g[k]) ? Math.round(clamp01(g[k]) * 255) : 128; return o }

/** Panels side by side with a white gutter: one grey JPEG. */
async function writePanels(file, panels, width, height, sharp, gutter = 6) {
  const W = panels.length * width + (panels.length - 1) * gutter
  const buf = Buffer.alloc(W * height, 255)
  panels.forEach((p, i) => { const b = greyBytes(p); for (let y = 0; y < height; y++) buf.set(b.subarray(y * width, (y + 1) * width), y * W + i * (width + gutter)) })
  await sharp(buf, { raw: { width: W, height, channels: 1 } }).jpeg({ quality: 84 }).toFile(file)
  return { width: W, height, panel: width, gutter }
}

// --- The service ----------------------------------------------------------

async function startService(port, cacheDir) {
  const dir = join(ROOT, "tile-server")
  if (!existsSync(join(dir, "generated", "app-lib.mjs"))) throw new Error("the tile service is not built: run `pnpm install` and `pnpm build` in tile-server/ first")
  const child = spawn(process.execPath, ["server.mjs"], { cwd: dir, env: { ...process.env, PORT: String(port), TV_EXIT_WITH_STDIN: "1", TILE_CACHE_DIR: cacheDir, TV_QUEUE_TIMEOUT: "900" }, stdio: ["pipe", "ignore", "inherit"] })
  const url = `http://localhost:${port}`
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) throw new Error(`the tile service stopped (exit ${child.exitCode}); is port ${port} taken?`)
    try { if ((await fetch(`${url}/health`)).ok) return { url, stop: () => { child.stdin.end(); child.kill() } } } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500))
  }
  child.kill()
  throw new Error("the tile service did not start in 60 s")
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const query = (o) => Object.entries(o).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&")

/** One answer of the service, with retries on a network or server error. */
async function ask(url, tries = 3) {
  let last
  for (let t = 0; t < tries; t++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(15 * 60 * 1000) })
      if (res.ok) return res
      last = new Error(`${res.status} ${(await res.text()).slice(0, 200)}`)
      if (res.status === 400 || res.status === 404) break
    } catch (e) { last = e }
    await sleep(5000 * (t + 1))
  }
  throw new Error(`${url.replace(/^https?:\/\/[^/]+/, "")}: ${last?.message ?? last}`)
}

/** Statistics of a box; asked again while the answer has holes (the service does not keep such an answer). */
async function statsOfBox(service, bbox, params, minValid = 0.98) {
  let best
  for (let t = 0; t < 3; t++) {
    const s = await (await ask(`${service}/bbox/${bbox.join(",")}/stats.json?${query(params)}`)).json()
    if (!best || s.validShare > best.validShare) best = s
    if (best.validShare >= minValid) break
    await sleep(8000)
  }
  return best
}

/** One mode's values over a box as a Float32 grid. A grid with holes is
 *  asked again one pixel wider: the service keeps what it answered, holes
 *  included, under the size asked. */
async function valuesOfBox(service, bbox, size, params, GeoTIFF, minValid = 0.98) {
  let best
  for (let t = 0; t < 3; t++) {
    const res = await ask(`${service}/bbox/${bbox.join(",")}/${size.width + t}x${size.height}.tif?${query(params)}`)
    const image = await (await GeoTIFF.fromArrayBuffer(await res.arrayBuffer())).getImage()
    const nodata = image.getGDALNoData()
    const [band] = await image.readRasters({ width: size.width, height: size.height, resampleMethod: "nearest" })
    const data = Float32Array.from(band)
    let valid = 0
    for (let k = 0; k < data.length; k++) { if (!Number.isFinite(data[k]) || data[k] === nodata) data[k] = NaN; else valid++ }
    const got = { data, validShare: valid / data.length }
    if (!best || got.validShare > best.validShare) best = got
    if (best.validShare >= minValid) break
    await sleep(8000)
  }
  return best
}

// --- The run --------------------------------------------------------------

/** The monuments of the Mérimée layer (compact GeoJSON) as plain records. */
export function monumentsOf(collection) {
  const keys = collection.keys ?? {}
  return (collection.features ?? []).filter((f) => f.geometry?.type === "Point").map((f) => {
    const p = {}
    for (const [k, v] of Object.entries(f.properties ?? {})) p[keys[k] ?? k] = v
    return { ...p, lng: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] }
  })
}
/** The monuments of a sheet: those inside it, and those within `marginM`
 *  metres of it, marked `near` (a register places a large site by one point,
 *  which often falls in the next sheet). */
export function monumentsIn(monuments, sheet, marginM = 300) {
  const dLat = marginM / 111320, dLng = dLat / Math.cos((sheet.centre[1] * Math.PI) / 180)
  const out = []
  for (const m of monuments) {
    if (m.lng < sheet.bbox[0] - dLng || m.lng > sheet.bbox[2] + dLng || m.lat < sheet.bbox[1] - dLat || m.lat > sheet.bbox[3] + dLat) continue
    const { ref, name, kind, commune, protection, lng, lat } = m
    out.push(inRing(lng, lat, sheet.ring) ? { ref, name, kind, commune, protection, lng, lat } : { ref, name, kind, commune, protection, lng, lat, near: true })
  }
  return out
}

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c])
const pct = (v) => (v == null || !Number.isFinite(v) ? "" : `${(v * 100).toFixed(0)}%`)

/** The contact sheet: every drawn sheet, best first, with its picture, its score, its reasons and its listed monuments; then the table of all sheets. */
export function contactSheetHtml(records, o) {
  const ranked = [...records].sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9))
  const drawn = ranked.filter((r) => r.picture)
  const excluded = ranked.filter((r) => r.excluded)
  const appLink = (r) => `${o.app}/?${query({ lat: r.centre[1].toFixed(5), lng: r.centre[0].toFixed(5), zoom: 15.6, viewMode: "2d", terrainSourceA: o.terrain, showReliefVisualization: true, showLrm: true, lrmMethod: "gaussian", lrmScalesM: o.scales, lrmScaleWeights: o.weights, lrmMin: -1, lrmMax: 1, vectorOverlayIds: "merimee-monuments-historiques" })}`
  const at = (r, lng, lat) => {
    const fx = (lng - r.bbox[0]) / (r.bbox[2] - r.bbox[0]), fy = (mercY(lat) - mercY(r.bbox[3])) / (mercY(r.bbox[1]) - mercY(r.bbox[3]))
    const { width: W, panel, gutter } = r.picture
    return [0, 1, 2].map((i) => `left:${(((i * (panel + gutter) + fx * panel) / W) * 100).toFixed(2)}%;top:${(fy * 100).toFixed(2)}%`)
  }
  const marks = (r) => (r.monuments ?? []).filter((m) => !m.near).map((m) => at(r, m.lng, m.lat).map((pos) => `<i class="mh" title="${esc(m.name)}" style="${pos}"></i>`).join("")).join("")
    + (r.candidates ?? []).map((c) => { const size = ((c.sizeM / (o["sheet-m"] * 1.04)) * 100 * r.picture.panel) / r.picture.width; return at(r, c.lng, c.lat).slice(0, 1).map((pos) => `<i class="cand ${c.kind}" title="${c.kind}, ${c.sizeM.toFixed(0)} m, score ${c.score.toFixed(2)}" style="${pos};width:${size.toFixed(2)}%;aspect-ratio:1"></i>`).join("") }).join("")
  const cellGrid = (r) => `<span class="cells" style="grid-template-columns:repeat(${Math.round(Math.sqrt(r.cells.length))},9px)" title="Cells from the north-west: green is wooded and gentle, yellow steep, grey open, red built, blue water">${r.cells.map((c) => `<i class="${c.valid < 0.5 ? "x" : (c.water ?? 0) >= 0.25 ? "w" : (c.built ?? 0) >= 0.25 ? "b" : c.slope > o["max-slope"] ? "s" : c.canopy != null && c.canopy < o["min-canopy"] ? "o" : "g"}"></i>`).join("")}</span>`
  const card = (r) => `<section id="s${r.id}"><h2>${r.rank}. Sheet ${r.id} ${cellGrid(r)} <small>score ${r.score.toFixed(2)} · ${esc(r.reasons.join("; "))}${r.incomplete ? "; incomplete data" : ""} · <a href="${esc(appLink(r))}">open in the app</a></small></h2>
<div class="pic"><img loading="lazy" src="sheets/${r.id}.jpg" alt="Sheet ${r.id}: local relief, sky view, archaeology blend">${marks(r)}</div>
${(r.candidates ?? []).length ? `<p class="cand-note">${r.candidates.length} shape${r.candidates.length > 1 ? "s" : ""} outlined on the first view by the detector (${[...new Set(r.candidates.map((c) => c.kind))].join(", ")}): candidates to look at, most are not sites.</p>` : ""}
${(r.monuments ?? []).length ? `<p class="known">Listed here or within ${o["monument-margin"]} m (Monuments historiques): ${r.monuments.map((m) => `<a href="https://www.pop.culture.gouv.fr/notice/merimee/${esc(m.ref)}">${esc(m.name)}</a> (${esc(m.commune)}, ${esc(m.protection ?? "")}${m.near ? ", point in a neighbouring sheet" : ""})`).join("; ")}</p>` : `<p class="none">No listed monument in this sheet or within ${o["monument-margin"]} m.</p>`}</section>`
  const row = (r) => `<tr class="${r.excluded ? "x" : r.kept ? "k" : ""}"><td>${r.rank ?? ""}</td><td>${r.picture ? `<a href="#s${r.id}">${r.id}</a>` : r.id}</td><td>${r.score.toFixed(2)}</td><td>${pct(r.canopyShare)}</td><td>${Number.isFinite(r.slopeMedian) ? r.slopeMedian.toFixed(1) + "°" : ""}</td><td>${pct(r.builtShare)}</td><td>${pct(r.waterShare)}</td><td>${r.goodCells}/${r.cells.length}</td><td>${esc(r.excluded ? `excluded: ${r.excluded}` : r.kept ? (r.picture ? "drawn" : "to draw") : `not drawn (score under ${o["min-score"]}${r.low.length ? `: ${r.low.join(", ")}` : ""})`)}</td><td>${esc(r.firstFilter?.kept ? "kept" : r.firstFilter?.reason ?? "")}</td><td>${(r.monuments ?? []).length || ""}</td><td>${(r.seconds ?? 0) + (r.pictureSeconds ?? 0)}</td></tr>`
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>Forest screening: ${drawn.length} of ${records.length} sheets drawn</title>
<style>body{font:14px/1.45 system-ui,sans-serif;margin:24px;max-width:1500px;color:#111}h1{font-size:20px}h2{font-size:15px;margin:28px 0 6px}h2 small{font-weight:400;color:#555}
.pic{position:relative;line-height:0}.pic img{width:100%;height:auto}.mh{position:absolute;width:14px;height:14px;margin:-9px 0 0 -9px;border:2px solid #dc2626;border-radius:50%}
.cand{position:absolute;transform:translate(-50%,-50%);border:2px solid #2563eb;border-radius:50%}.cand.rectangle{border-radius:0;border-color:#9333ea}.cand-note{color:#1d4ed8}
.cells{display:inline-grid;gap:1px;vertical-align:middle;margin:0 6px}.cells i{width:9px;height:9px;background:#d4d4d4}.cells .g{background:#16a34a}.cells .s{background:#eab308}.cells .b{background:#dc2626}.cells .w{background:#3b82f6}.cells .x{background:#fff;outline:1px solid #ccc}
.note{background:#fef3c7;border:1px solid #f59e0b;padding:10px 14px;max-width:900px}.known{color:#b45309}.none{color:#666}
table{border-collapse:collapse;margin-top:8px}td,th{border:1px solid #ddd;padding:2px 8px;text-align:right}td:nth-child(9),td:nth-child(10){text-align:left}tr.k td{background:#ecfdf5}tr.x td{color:#999}</style>
<h1>Forest screening: ${drawn.length} of ${records.length} sheets drawn, ${excluded.length} excluded</h1>
<p>Terrain ${esc(o.terrain)}, surface ${esc(o.surface)}. Sheets are ranked, not filtered: each of the ${o.cells * o.cells} cells of a sheet counts its canopy (above ${o["canopy-height"]} m; full at ${(o["min-canopy"] * 100).toFixed(0)}%), its median slope (full up to ${o["max-slope"]}°), its built-up ground and its water; the score is half the best cell and half the mean. A sheet is excluded only with no data, all water or all built. Sheets at ${o["min-score"]} or above are drawn${o.pictures != null ? ` (the ${o.pictures} best)` : ""}, best first.
Each picture is one sheet of ${o["sheet-m"]} m, north up, at ${o.resolution} m per pixel, in three views: local relief in metres (Gaussian, ${esc(o.scales)} m; white is ±1 m above its surroundings, black below), sky view factor (0.65 to 1), archaeology blend (VAT). A red ring is where the register places a listed monument.</p>
<p class="note"><b>A shape is a candidate, not a discovery.</b> Most shapes turn out to be known sites, old field boundaries, quarries, tracks, charcoal platforms or modern works. Check the registers and the old maps first. Do not publish the position of a shape nobody has recorded: send it to the regional archaeology service (SRA of the DRAC), which decides what to do with it.</p>
${drawn.map(card).join("\n")}
<h2>All sheets</h2><table><tr><th>Rank</th><th>Sheet</th><th>Score</th><th>Canopy</th><th>Median slope</th><th>Built</th><th>Water</th><th>Good cells</th><th>Decision</th><th>First version's filter</th><th>Listed</th><th>Seconds</th></tr>${ranked.map(row).join("")}</table></html>`
}

/** Longitude and latitude of a pixel centre of a box drawn `width` by `height`. */
export function pixelToLngLat([w, s, e, n], width, height, x, y) {
  const my = mercY(n) + ((y + 0.5) / height) * (mercY(s) - mercY(n))
  return [w + ((x + 0.5) / width) * (e - w), (Math.atan(Math.sinh(Math.PI * (1 - 2 * my))) * 180) / Math.PI]
}

/** Median slope of a grid within `radius` pixels of a point (every other pixel). */
export function medianSlopeAround(slope, width, height, x, y, radius) {
  const values = []
  const r = Math.max(2, Math.round(radius))
  for (let j = Math.max(0, Math.round(y) - r); j <= Math.min(height - 1, Math.round(y) + r); j += 2) for (let i = Math.max(0, Math.round(x) - r); i <= Math.min(width - 1, Math.round(x) + r); i += 2) {
    const v = slope[j * width + i]
    if (Number.isFinite(v) && (i - x) ** 2 + (j - y) ** 2 <= r * r) values.push(v)
  }
  return medianOf(values)
}

/** What the candidates of a record were made with: a run with other settings makes them again. */
const detectKey = (o) => `${o.detect.join(",")}@${o["detect-height"]}/${o["detect-score"]}/${o["detect-max-size"]}/v2`

/** First pass: the measures and the score of a sheet. */
async function measureSheet(sheet, o, ctx) {
  const t0 = Date.now()
  const rec = { v: 2, id: sheet.id, bbox: sheet.bbox, ring: sheet.ring, centre: sheet.centre, l93: sheet.l93 }
  const size = boxSize(sheet.bbox, o["stats-resolution"])
  const slope = await valuesOfBox(ctx.service, sheet.bbox, size, { terrainSource: o.terrain, modes: "slope" }, ctx.GeoTIFF)
  // A source with no data here answers a flat zero: nothing more to ask.
  const nothing = slope.validShare < 0.05 || slope.data.every((v) => !(v >= 0.01))
  const canopy = o.surface === "none" || nothing ? null : await valuesOfBox(ctx.service, sheet.bbox, size, { terrainSource: o.surface, modes: "ndsm", ndsmSubtrahend: o.terrain }, ctx.GeoTIFF)
  let land = null
  if (o.landuse === "osm" && !nothing) try { land = await landUseOfBox(sheet.bbox, size, ctx) } catch (e) { rec.landUseError = String(e.message ?? e).slice(0, 200) }
  const m = measureGrids({ slope: slope.data, canopyHeight: canopy?.data, built: land?.built, water: land?.water, ...size }, { cells: o.cells, canopyHeightM: o["canopy-height"] })
  Object.assign(rec, m, scoreSheet(m, { minCanopy: o["min-canopy"], maxSlope: o["max-slope"] }))
  if (!rec.excluded && Math.min(slope.validShare, canopy?.validShare ?? 1) < 0.98) rec.incomplete = true
  rec.firstFilter = keepSheet({ canopyShare: m.canopyShare ?? NaN, slopeMedian: m.slopeMedian }, { minCanopy: o["min-canopy"], maxSlope: o["max-slope"] })
  rec.monuments = monumentsIn(ctx.monuments, sheet, o["monument-margin"])
  rec.seconds = Math.round((Date.now() - t0) / 1000)
  return rec
}

/** Second pass: the picture of a sheet (and its candidates, when asked). */
async function drawSheet(rec, o, ctx) {
  const t0 = Date.now()
  const size = boxSize(rec.bbox, o.resolution)
  const get = (params) => valuesOfBox(ctx.service, rec.bbox, size, { terrainSource: o.terrain, ...params }, ctx.GeoTIFF)
  const elevation = await get({ modes: "elevation" })
  const lrm = await get({ modes: "lrm", lrmMethod: "gaussian", lrmScalesM: o.scales, lrmScaleWeights: o.weights })
  const slopeV = await get({ modes: "slope" })
  const svf = await get({ modes: "svf", svfRadius: 10 })
  const openness = await get({ modes: "openness", opennessMode: "positive", opennessRadius: 10 })
  const valid = Math.min(elevation.validShare, lrm.validShare, slopeV.validShare, svf.validShare, openness.validShare)
  if (valid < 0.98) rec.incomplete = true
  rec.pictureValidShare = valid
  const n = size.width * size.height
  const lrmGrey = new Float32Array(n), svfGrey = new Float32Array(n)
  for (let k = 0; k < n; k++) { lrmGrey[k] = 0.5 + lrm.data[k] / 2; svfGrey[k] = (svf.data[k] - 0.65) / 0.35 }
  const vat = vatBlend({ hillshade: hillshade(elevation.data, size.width, size.height, o.resolution), slope: slopeV.data, openness: openness.data, svf: svf.data })
  rec.picture = await writePanels(join(o.out, "sheets", `${rec.id}.jpg`), [lrmGrey, svfGrey, vat], size.width, size.height, ctx.sharp)
  if (o.detect.length) {
    const { detectEarthworks } = await import("./earthwork-detectors.mjs")
    // The score already reads the slope under the shape (gullies and scarps draw closed ridges too).
    rec.candidates = detectEarthworks(elevation.data, size.width, size.height, o.resolution, { kinds: o.detect, minHeightM: o["detect-height"], minScore: o["detect-score"], maxSizeM: o["detect-max-size"] }).map(({ x, y, ...c }) => {
      const [lng, lat] = pixelToLngLat(rec.bbox, size.width, size.height, x, y)
      return { ...c, lng: Math.round(lng * 1e6) / 1e6, lat: Math.round(lat * 1e6) / 1e6 }
    })
    rec.detected = detectKey(o)
  }
  rec.pictureSeconds = Math.round((Date.now() - t0) / 1000)
  return rec
}

export async function writeIndex(o, sheets) {
  const records = []
  for (const s of sheets) { const f = join(o.out, "sheets", `${s.id}.json`); if (existsSync(f)) { const r = JSON.parse(await readFile(f, "utf8")); if (r.v === 2) records.push(r) } }
  rankSheets(records, { minScore: o["min-score"], pictures: o.pictures })
  await writeFile(join(o.out, "index.html"), contactSheetHtml(records, o))
  const features = records.map(({ ring, cells, candidates, ...p }) => ({ type: "Feature", properties: { ...p, bbox: undefined, firstFilter: p.firstFilter?.kept ? "kept" : p.firstFilter?.reason, reasons: p.reasons.join("; "), low: p.low.join(", ") || undefined, candidates: candidates?.length, picture: p.picture ? `sheets/${p.id}.jpg` : undefined, monuments: (p.monuments ?? []).map((m) => `${m.ref} ${m.name}`).join("; ") || undefined }, geometry: { type: "Polygon", coordinates: [[...ring, ring[0]]] } }))
  await writeFile(join(o.out, "sheets.geojson"), JSON.stringify({ type: "FeatureCollection", features }))
  if (records.some((r) => r.candidates)) {
    const points = records.flatMap((r) => (r.candidates ?? []).map(({ lng, lat, ...c }) => ({ type: "Feature", properties: { ...c, sheet: r.id, sheetRank: r.rank }, geometry: { type: "Point", coordinates: [lng, lat] } }))).sort((a, b) => b.properties.score - a.properties.score)
    await writeFile(join(o.out, "candidates.geojson"), JSON.stringify({ type: "FeatureCollection", features: points }))
  }
  return records
}

async function main() {
  const o = parseArgs(process.argv.slice(2))
  o.out = resolve(o.out)
  const proj4 = require("proj4"), sharp = require("sharp"), GeoTIFF = require("geotiff")
  const polygons = o.polygon ? ringsOf(JSON.parse(await readFile(o.polygon, "utf8"))) : null
  if (o.polygon && !polygons.length) throw new Error(`${o.polygon} holds no polygon`)
  const bbox = o.bbox ? o.bbox.split(",").map(Number) : null
  if (bbox && (bbox.length !== 4 || bbox.some((v) => !Number.isFinite(v)))) throw new Error("--bbox is w,s,e,n in degrees")
  const corner = bbox ?? polygons[0][0][0]
  const grid = gridFor(bbox ? (bbox[0] + bbox[2]) / 2 : corner[0], bbox ? (bbox[1] + bbox[3]) / 2 : corner[1], o.grid)
  let sheets = sheetsOf({ bbox, polygons, sheetM: o["sheet-m"], grid }, proj4)
  if (o.limit) sheets = sheets.slice(0, o.limit)
  if (!sheets.length) throw new Error("the area holds no sheet")
  await mkdir(join(o.out, "sheets"), { recursive: true })
  const monuments = existsSync(o.monuments) ? monumentsOf(JSON.parse(await readFile(o.monuments, "utf8"))) : []
  if (!monuments.length) console.warn(`no monuments file at ${o.monuments}: the sheets will list none (node scripts/dataset-assets.mjs pull fetches it)`)
  const file = (id) => join(o.out, "sheets", `${id}.json`)
  const read = async (id) => { try { const r = JSON.parse(await readFile(file(id), "utf8")); return r.v === 2 ? r : null } catch { return null } }
  const records = new Map()
  for (const s of sheets) {
    const rec = await read(s.id)
    // The monuments of a measured sheet are read again (the register changes, the margin may).
    // and its score is computed again from its measures (the options may have changed).
    if (rec) { rec.monuments = monumentsIn(monuments, s, o["monument-margin"]); Object.assign(rec, { excluded: undefined }, scoreSheet(rec, { minCanopy: o["min-canopy"], maxSlope: o["max-slope"] })); records.set(s.id, rec); await writeFile(file(s.id), JSON.stringify(rec)) }
  }
  const todo = sheets.filter((s) => !records.has(s.id))
  console.log(`${sheets.length} sheets of ${o["sheet-m"]} m on the ${grid.name} grid (${((sheets.length * o["sheet-m"] ** 2) / 1e6).toFixed(0)} km²), ${sheets.length - todo.length} already measured`)
  const started = Date.now()
  const needsDrawing = (r) => r.kept && (!r.picture || !existsSync(join(o.out, "sheets", `${r.id}.jpg`)) || (o.detect.length > 0 && r.detected !== detectKey(o)))
  const ranked = () => rankSheets([...records.values()], { minScore: o["min-score"], pictures: o.pictures })
  if (todo.length || ranked().some(needsDrawing)) {
    const own = o.service ? null : await startService(o.port, join(o.out, ".tile-cache"))
    const ctx = { service: (o.service ?? own.url).replace(/\/$/, ""), monuments, sharp, GeoTIFF }
    try {
      let i = 0
      for (const sheet of todo) {
        i++
        let rec
        try { rec = await measureSheet(sheet, o, ctx) }
        catch (e) { console.warn(`  ${sheet.id}: ${e.message} (not recorded: the next run tries it again)`); continue }
        records.set(sheet.id, rec)
        await writeFile(file(sheet.id), JSON.stringify(rec))
        console.log(`  measured ${i}/${todo.length} ${sheet.id}: score ${rec.score.toFixed(2)}${rec.excluded ? ` (excluded: ${rec.excluded})` : ""}, ${rec.reasons.join("; ")}${rec.incomplete ? " (incomplete)" : ""}, ${rec.seconds} s`)
      }
      const measuredS = Math.round((Date.now() - started) / 1000)
      const draw = ranked().filter(needsDrawing)
      console.log(`measured in ${measuredS} s; ${draw.length} sheets to draw, best first`)
      await writeIndex(o, sheets)   // the table of all sheets is there before the first picture
      i = 0
      for (const rec of draw) {
        i++
        try { await drawSheet(rec, o, ctx) }
        catch (e) { console.warn(`  ${rec.id}: ${e.message} (not drawn: the next run tries it again)`); continue }
        await writeFile(file(rec.id), JSON.stringify(rec))
        console.log(`  drawn ${i}/${draw.length} ${rec.id} (rank ${rec.rank}, score ${rec.score.toFixed(2)})${rec.candidates ? `, ${rec.candidates.length} candidates` : ""}${rec.incomplete ? " (incomplete)" : ""}, ${rec.pictureSeconds} s`)
        if (i % 5 === 0) await writeIndex(o, sheets)
      }
    } finally { own?.stop() }
  }
  const all = await writeIndex(o, sheets)
  const first = all.filter((r) => r.firstFilter?.kept).length
  console.log(`${all.filter((r) => r.picture).length} of ${all.length} sheets drawn, ${all.filter((r) => r.excluded).length} excluded, ${all.filter((r) => !r.excluded && !r.kept).length} ranked too low to be drawn (${sheets.length - all.length} failed), ${all.filter((r) => r.incomplete).length} incomplete; the first version's filter would have kept ${first}`)
  console.log(`${Math.round((Date.now() - started) / 1000)} s this run, ${all.reduce((a, r) => a + (r.seconds ?? 0) + (r.pictureSeconds ?? 0), 0)} s in all`)
  console.log(`${join(o.out, "index.html")}`)
}

// Run as a script only (a test bundles this file under another name).
if (/screen-forest\.mjs$/.test(process.argv[1] ?? "") && import.meta.url === pathToFileURL(process.argv[1]).href) await main().catch((e) => { console.error(e.message); process.exit(1) })
