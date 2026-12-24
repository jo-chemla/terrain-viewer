#!/usr/bin/env node
// Screens a forest for earthworks, sheet by sheet, with the tile service.
//
// The method is the one of Beneath the Trees (docs: features/beneath-the-trees):
// cut the area in 1 km sheets, keep the sheets that are forested and gentle
// (canopy on 55% of the sheet or more, median slope of 7.5 degrees or less),
// and draw each kept sheet in the views that show low earthworks, for a
// person to read. Nothing here decides what is a site: the output is a
// contact sheet of pictures, with the listed monuments (Mérimée) of each
// sheet named so that a known site is not taken for a new one.
//
//   node scripts/screen-forest.mjs --bbox 6.10,48.60,6.19,48.66 --out .cache/forest-haye
//   node scripts/screen-forest.mjs --polygon forest.geojson --out out/ --service http://localhost:3400
//
// Options (defaults in brackets):
//   --bbox w,s,e,n | --polygon file.geojson   the area (WGS84); a polygon keeps the sheets it touches
//   --out dir                                 output folder (index.html, sheets.geojson, sheets/)
//   --terrain id [custom-ign-lidarhd-dtm-wms-raw]   bare-earth source (a Library id or an address)
//   --surface id [custom-ign-lidarhd-dsm-wms-raw]   surface source, for the canopy height (surface minus terrain)
//   --sheet-m 1000            side of a sheet, metres (cells of the Lambert-93 grid, read as their lon/lat box)
//   --canopy-height 3         a pixel is canopy above this height, metres
//   --min-canopy 0.55         kept: canopy share at or above
//   --max-slope 7.5           kept: median slope at or below, degrees
//   --stats-resolution 2      metres per pixel of the statistics
//   --resolution 1            metres per pixel of the pictures
//   --scales 8,18,35 --weights 0.45,0.35,0.2   the metric local relief model
//   --service url             a running tile service; without it one is started (tile-server/, built) and stopped
//   --port 3477               port of the service started here
//   --monuments file          Mérimée layer [public/vector/merimee-monuments-historiques.geojson]
//   --monument-margin 300     a monument this close to a sheet, metres, is listed with it
//   --app url                 the app the contact sheet links to [https://terrain-viewer.iconem.com]
//   --limit n                 stop after n sheets (a trial)
//
// One request at a time: IGN's WMS fails under parallel load. A sheet whose
// answer has holes is asked again (three times), then recorded as incomplete.
// Resumable: each sheet's record is written to sheets/<id>.json when it is
// done, and a second run skips it. Delete a record to redo its sheet.
import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const require = createRequire(join(ROOT, "package.json"))
const L93 = "+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +units=m +no_defs"
const EARTH = 40075016.686
const UA = "terrain-viewer-screen-forest/1.0"

export const DEFAULTS = {
  terrain: "custom-ign-lidarhd-dtm-wms-raw", surface: "custom-ign-lidarhd-dsm-wms-raw", "sheet-m": 1000, "canopy-height": 3, "min-canopy": 0.55, "max-slope": 7.5,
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
  for (const k of ["monument-margin", "sheet-m", "canopy-height", "min-canopy", "max-slope", "stats-resolution", "resolution", "port", "limit"]) if (o[k] !== undefined) { o[k] = Number(o[k]); if (!Number.isFinite(o[k])) throw new Error(`--${k} is not a number`) }
  if (!o.out) throw new Error("--out <folder> is required")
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

/** The sheets of an area: cells of the Lambert-93 grid (side `sheetM`),
 *  each with its id (the kilometres of its south-west corner), its corners
 *  and its lon/lat bounding box. A polygon keeps the cells it touches (a
 *  corner or the centre of the cell inside it, or a vertex of it in the cell).
 *  @param {{ bbox?: number[] | null, polygons?: number[][][][] | null, sheetM?: number }} area
 *  @param {any} proj4 */
export function sheetsOf({ bbox, polygons, sheetM = 1000 }, proj4) {
  const fwd = (lng, lat) => proj4("WGS84", L93, [lng, lat]), inv = (x, y) => proj4(L93, "WGS84", [x, y])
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
    if (centre[0] < w || centre[0] > e || centre[1] < s || centre[1] > n) continue
    if (polygons && ![...ring, centre].some(([lng, lat]) => inPolygons(lng, lat, polygons)) && !vertices.some(([x, y]) => x >= X && x <= X + sheetM && y >= Y && y <= Y + sheetM)) continue
    const lngs = ring.map((c) => c[0]), lats = ring.map((c) => c[1])
    const r6 = (v) => Math.round(v * 1e6) / 1e6
    const km = (v) => (sheetM % 1000 === 0 ? String(v / 1000).padStart(4, "0") : String(v))
    sheets.push({ id: `${km(X)}_${km(Y + sheetM)}`, l93: [X, Y, X + sheetM, Y + sheetM], ring: ring.map(([a, b]) => [r6(a), r6(b)]), bbox: [Math.min(...lngs), Math.min(...lats), Math.max(...lngs), Math.max(...lats)].map(r6), centre: centre.map(r6) })
  }
  return sheets
}

/** Width and height in pixels of a lon/lat box at `resolution` metres per pixel (Web Mercator rows).
 *  @param {number[]} box @param {number} resolution */
export function boxSize([w, s, e, n], resolution) {
  const my = (la) => (1 - Math.asinh(Math.tan((la * Math.PI) / 180)) / Math.PI) / 2
  const fx = (e - w) / 360, fy = my(s) - my(n)
  const width = Math.round((fx * EARTH * Math.cos((((s + n) / 2) * Math.PI) / 180)) / resolution)
  return { width, height: Math.round((width * fy) / fx) }
}

/** The Beneath the Trees filter: forested and gentle. */
export function keepSheet({ canopyShare, slopeMedian }, { minCanopy = 0.55, maxSlope = 7.5 } = {}) {
  if (!(canopyShare >= minCanopy)) return { kept: false, reason: `canopy ${(canopyShare * 100).toFixed(0)}% under ${(minCanopy * 100).toFixed(0)}%` }
  if (!(slopeMedian <= maxSlope)) return { kept: false, reason: `median slope ${slopeMedian.toFixed(1)}° over ${maxSlope}°` }
  return { kept: true, reason: "forested and gentle" }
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

/** The contact sheet: every kept sheet with its picture, numbers and listed monuments; then the table of all sheets. */
export function contactSheetHtml(records, o) {
  const kept = records.filter((r) => r.kept && r.picture)
  const appLink = (r) => `${o.app}/?${query({ lat: r.centre[1].toFixed(5), lng: r.centre[0].toFixed(5), zoom: 15.6, viewMode: "2d", terrainSourceA: o.terrain, showReliefVisualization: true, showLrm: true, lrmMethod: "gaussian", lrmScalesM: o.scales, lrmScaleWeights: o.weights, lrmMin: -1, lrmMax: 1, vectorOverlayIds: "merimee-monuments-historiques" })}`
  const marks = (r) => (r.monuments ?? []).filter((m) => !m.near).map((m) => {
    const fx = (m.lng - r.bbox[0]) / (r.bbox[2] - r.bbox[0]), fy = (r.bbox[3] - m.lat) / (r.bbox[3] - r.bbox[1])
    const { width: W, panel, gutter } = r.picture
    return [0, 1, 2].map((i) => `<i class="mh" title="${esc(m.name)}" style="left:${(((i * (panel + gutter) + fx * panel) / W) * 100).toFixed(2)}%;top:${(fy * 100).toFixed(2)}%"></i>`).join("")
  }).join("")
  const card = (r) => `<section id="s${r.id}"><h2>Sheet ${r.id} <small>canopy ${(r.canopyShare * 100).toFixed(0)}%, median slope ${r.slopeMedian.toFixed(1)}°, mean ${r.slopeMean.toFixed(1)}°${r.incomplete ? ", incomplete data" : ""} · <a href="${esc(appLink(r))}">open in the app</a></small></h2>
<div class="pic"><img loading="lazy" src="sheets/${r.id}.jpg" alt="Sheet ${r.id}: local relief, sky view, archaeology blend">${marks(r)}</div>
${(r.monuments ?? []).length ? `<p class="known">Listed here or within ${o["monument-margin"]} m (Monuments historiques): ${r.monuments.map((m) => `<a href="https://www.pop.culture.gouv.fr/notice/merimee/${esc(m.ref)}">${esc(m.name)}</a> (${esc(m.commune)}, ${esc(m.protection ?? "")}${m.near ? ", point in a neighbouring sheet" : ""})`).join("; ")}</p>` : `<p class="none">No listed monument in this sheet or within ${o["monument-margin"]} m.</p>`}</section>`
  const row = (r) => `<tr class="${r.kept ? "k" : ""}"><td>${r.kept && r.picture ? `<a href="#s${r.id}">${r.id}</a>` : r.id}</td><td>${r.error ? "" : (r.canopyShare * 100).toFixed(0) + "%"}</td><td>${r.error ? "" : r.slopeMedian.toFixed(1) + "°"}</td><td>${r.error ? "" : r.slopeMean.toFixed(1) + "°"}</td><td>${esc(r.error ? "error: " + r.error : r.reason)}</td><td>${(r.monuments ?? []).length || ""}</td><td>${r.seconds ?? ""}</td></tr>`
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>Forest screening: ${kept.length} of ${records.length} sheets</title>
<style>body{font:14px/1.45 system-ui,sans-serif;margin:24px;max-width:1500px;color:#111}h1{font-size:20px}h2{font-size:15px;margin:28px 0 6px}h2 small{font-weight:400;color:#555}
.pic{position:relative;line-height:0}.pic img{width:100%;height:auto}.mh{position:absolute;width:14px;height:14px;margin:-9px 0 0 -9px;border:2px solid #dc2626;border-radius:50%}
.note{background:#fef3c7;border:1px solid #f59e0b;padding:10px 14px;max-width:900px}.known{color:#b45309}.none{color:#666}
table{border-collapse:collapse;margin-top:8px}td,th{border:1px solid #ddd;padding:2px 8px;text-align:right}td:nth-child(5){text-align:left}tr.k td{background:#ecfdf5}</style>
<h1>Forest screening: ${kept.length} of ${records.length} sheets kept</h1>
<p>Terrain ${esc(o.terrain)}, surface ${esc(o.surface)}. Kept: canopy (above ${o["canopy-height"]} m) on ${(o["min-canopy"] * 100).toFixed(0)}% of the sheet or more, and a median slope of ${o["max-slope"]}° or less.
Each picture is one sheet of ${o["sheet-m"]} m, north up, at ${o.resolution} m per pixel, in three views: local relief in metres (Gaussian, ${esc(o.scales)} m; white is ±1 m above its surroundings, black below), sky view factor (0.65 to 1), archaeology blend (VAT). A red ring is where the register places a listed monument.</p>
<p class="note"><b>A shape is a candidate, not a discovery.</b> Most shapes turn out to be known sites, old field boundaries, quarries, tracks, charcoal platforms or modern works. Check the registers and the old maps first. Do not publish the position of a shape nobody has recorded: send it to the regional archaeology service (SRA of the DRAC), which decides what to do with it.</p>
${kept.map(card).join("\n")}
<h2>All sheets</h2><table><tr><th>Sheet</th><th>Canopy</th><th>Median slope</th><th>Mean slope</th><th>Decision</th><th>Listed</th><th>Seconds</th></tr>${records.map(row).join("")}</table></html>`
}

async function screenSheet(sheet, o, ctx) {
  const t0 = Date.now()
  const rec = { id: sheet.id, bbox: sheet.bbox, ring: sheet.ring, centre: sheet.centre, l93: sheet.l93 }
  const canopy = await statsOfBox(ctx.service, sheet.bbox, { terrainSource: o.surface, modes: "ndsm", ndsmSubtrahend: o.terrain, resolution: o["stats-resolution"], above: o["canopy-height"], percentiles: "50,95", bins: 0 })
  const slope = await statsOfBox(ctx.service, sheet.bbox, { terrainSource: o.terrain, modes: "slope", resolution: o["stats-resolution"], percentiles: "25,50,75", bins: 0 })
  const share = canopy.above?.[0]?.share ?? NaN
  Object.assign(rec, { canopyShare: share, canopyMedianM: canopy.percentiles?.["50"], canopyP95M: canopy.percentiles?.["95"], slopeMedian: slope.percentiles?.["50"], slopeMean: slope.mean, validShare: Math.min(canopy.validShare, slope.validShare) })
  if (!(rec.validShare >= 0.98)) rec.incomplete = true
  Object.assign(rec, keepSheet(rec, { minCanopy: o["min-canopy"], maxSlope: o["max-slope"] }))
  rec.monuments = monumentsIn(ctx.monuments, sheet, o["monument-margin"])
  if (rec.kept) {
    const size = boxSize(sheet.bbox, o.resolution)
    const base = { terrainSource: o.terrain }
    const get = (params) => valuesOfBox(ctx.service, sheet.bbox, size, { ...base, ...params }, ctx.GeoTIFF)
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
    rec.picture = await writePanels(join(o.out, "sheets", `${sheet.id}.jpg`), [lrmGrey, svfGrey, vat], size.width, size.height, ctx.sharp)
  }
  rec.seconds = Math.round((Date.now() - t0) / 1000)
  return rec
}

export async function writeIndex(o, sheets) {
  const records = []
  for (const s of sheets) { const f = join(o.out, "sheets", `${s.id}.json`); if (existsSync(f)) records.push(JSON.parse(await readFile(f, "utf8"))) }
  await writeFile(join(o.out, "index.html"), contactSheetHtml(records, o))
  const features = records.map(({ ring, ...p }) => ({ type: "Feature", properties: { ...p, bbox: undefined, picture: p.picture ? `sheets/${p.id}.jpg` : undefined, monuments: (p.monuments ?? []).map((m) => `${m.ref} ${m.name}`).join("; ") || undefined }, geometry: { type: "Polygon", coordinates: [[...ring, ring[0]]] } }))
  await writeFile(join(o.out, "sheets.geojson"), JSON.stringify({ type: "FeatureCollection", features }))
  return records
}

async function main() {
  const o = parseArgs(process.argv.slice(2))
  o.out = resolve(o.out)
  const proj4 = require("proj4"), sharp = require("sharp"), GeoTIFF = require("geotiff")
  const polygons = o.polygon ? ringsOf(JSON.parse(await readFile(o.polygon, "utf8"))) : null
  const bbox = o.bbox ? o.bbox.split(",").map(Number) : null
  if (bbox && (bbox.length !== 4 || bbox.some((v) => !Number.isFinite(v)))) throw new Error("--bbox is w,s,e,n in degrees")
  let sheets = sheetsOf({ bbox, polygons, sheetM: o["sheet-m"] }, proj4)
  if (o.limit) sheets = sheets.slice(0, o.limit)
  if (!sheets.length) throw new Error("the area holds no sheet")
  await mkdir(join(o.out, "sheets"), { recursive: true })
  const monuments = existsSync(o.monuments) ? monumentsOf(JSON.parse(await readFile(o.monuments, "utf8"))) : []
  if (!monuments.length) console.warn(`no monuments file at ${o.monuments}: the sheets will list none (node scripts/dataset-assets.mjs pull fetches it)`)
  const done = new Set((await readdir(join(o.out, "sheets"))).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)))
  const todo = sheets.filter((s) => !done.has(s.id))
  // The monuments of a finished sheet are read again (the register changes, the margin may).
  for (const s of sheets.filter((x) => done.has(x.id))) {
    const f = join(o.out, "sheets", `${s.id}.json`), rec = JSON.parse(await readFile(f, "utf8"))
    await writeFile(f, JSON.stringify({ ...rec, monuments: monumentsIn(monuments, s, o["monument-margin"]) }))
  }
  console.log(`${sheets.length} sheets of ${o["sheet-m"]} m (${((sheets.length * o["sheet-m"] ** 2) / 1e6).toFixed(0)} km²), ${sheets.length - todo.length} already done`)
  const started = Date.now()
  if (todo.length) {
    const own = o.service ? null : await startService(o.port, join(o.out, ".tile-cache"))
    const ctx = { service: (o.service ?? own.url).replace(/\/$/, ""), monuments, sharp, GeoTIFF }
    try {
      let i = 0
      for (const sheet of todo) {
        i++
        let rec
        try { rec = await screenSheet(sheet, o, ctx) }
        catch (e) { console.warn(`  ${sheet.id}: ${e.message} (not recorded: the next run tries it again)`); continue }
        await writeFile(join(o.out, "sheets", `${sheet.id}.json`), JSON.stringify(rec))
        console.log(`  ${i}/${todo.length} ${sheet.id}: canopy ${(rec.canopyShare * 100).toFixed(0)}%, median slope ${rec.slopeMedian?.toFixed(1)}° -> ${rec.kept ? "kept" : "left out"}${rec.incomplete ? " (incomplete)" : ""}, ${rec.seconds} s`)
        if (i % 5 === 0) await writeIndex(o, sheets)
      }
    } finally { own?.stop() }
  }
  const records = await writeIndex(o, sheets)
  const kept = records.filter((r) => r.kept)
  console.log(`${kept.length} of ${records.length} sheets kept (${sheets.length - records.length} failed), ${records.filter((r) => r.incomplete).length} incomplete, ${Math.round((Date.now() - started) / 1000)} s this run, ${records.reduce((a, r) => a + (r.seconds ?? 0), 0)} s in all`)
  console.log(`${join(o.out, "index.html")}`)
}

// Run as a script only (a test bundles this file under another name).
if (/screen-forest\.mjs$/.test(process.argv[1] ?? "") && import.meta.url === pathToFileURL(process.argv[1]).href) await main().catch((e) => { console.error(e.message); process.exit(1) })
