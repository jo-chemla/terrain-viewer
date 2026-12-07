#!/usr/bin/env node
// NASA's Sustainable Landscapes Brazil airborne LiDAR (ORNL DAAC dataset
// 1644, "LiDAR Surveys over Selected Forest Research Sites, Brazilian Amazon,
// 2008-2018", https://doi.org/10.3334/ORNLDAAC/1644) as a coverage overlay
// (Source Info > Coverage > 3D and LiDAR coverage): one MultiPolygon per
// survey area and year (TAP_A04 2008, ...), dissolved from the bounding boxes
// of its 1 km point-cloud tiles.
//
//   node scripts/build-brazil-lidar-coverage.mjs
//   pnpm datasets:push public/coverage/brazil-lidar.geojson   # then commit the lock
//
// Read from NASA's Common Metadata Repository (CMR), the public catalog
// behind Earthdata Search: one granule per LAZ tile, each with its bounding
// box ("S W N E"), paged with CMR-Search-After. No key, no login.
//
// Why only a footprint: every file of the dataset (the LAZ tiles and the tile
// inventory CSV and KMZ) is under data.ornldaac.earthdata.nasa.gov/protected/,
// which answers 303 to the Earthdata login (checked 2026-12-08); 1644 has no
// DTM at all, and the DTMs of the sister datasets (1302 Paragominas, 1514
// Tapajós, 1515 Manaus) are protected the same way. ORNL serves no WMS,
// OPeNDAP or THREDDS for them, and Embrapa's own copies (Redape dataverse,
// doi:10.48432/…) are open but packed as .tar.xz archives (CC BY-NC 4.0).
// Nothing a browser can stream, so the popup links to the dataset.
import { writeFileSync, mkdirSync } from "node:fs"
import { join, dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { cellsToFeatures, rasterizeLonLat, keysToCells } from "./coverage-grid.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const out = join(here, "..", "public", "coverage")
export const COLLECTION = "C2398128915-ORNL_CLOUD"
const CMR = `https://cmr.earthdata.nasa.gov/search/granules.json?collection_concept_id=${COLLECTION}&page_size=2000`
// 0.0025° (~280 m) cells: a 1 km tile is 16 of them a side; finer only adds
// vertices to a footprint drawn at survey scale.
const STEP = 0.0025

/** The survey area and year of a granule title: "…TAP_A04_2008_laz_0.laz" ->
 *  { site: "TAP", area: "TAP_A04", year: "2008" }; the 2008 Antimary tiles
 *  ("ANTL5780C8971_cleaned.laz") have no year in the name and take their
 *  start date's. Null for the inventory CSV and KMZ. */
export function surveyOf(title, timeStart) {
  const t = String(title).replace(/^LiDAR_Forest_Inventory_Brazil\./, "")
  const m = /^([A-Z0-9]{3})_(A\d+[a-z]?)_(\d{4})/.exec(t)
  if (m) return { site: m[1], area: `${m[1]}_${m[2]}`, year: m[3] }
  const a = /^([A-Z]{3,4})\d+C\d+.*\.la[sz]$/i.exec(t)
  if (a) return { site: a[1].slice(0, 3), area: a[1], year: String(timeStart ?? "").slice(0, 4) || "?" }
  return null
}

/** "S W N E" -> a closed lon/lat ring, or null for a degenerate box. */
export function boxRing(box) {
  const [s, w, n, e] = String(box).trim().split(/\s+/).map(Number)
  if (![s, w, n, e].every(Number.isFinite) || n <= s || e <= w) return null
  return [[w, s], [e, s], [e, n], [w, n], [w, s]]
}

/** A granule given as points ("lat lon lat lon ..."; one tile of PRG_A01
 *  2013) as its "S W N E" box. */
export function pointsBox(points) {
  const v = String(points?.[0] ?? "").trim().split(/\s+/).map(Number)
  if (v.length < 2 || !v.every(Number.isFinite)) return null
  const lat = v.filter((_, i) => i % 2 === 0), lon = v.filter((_, i) => i % 2 === 1)
  return `${Math.min(...lat)} ${Math.min(...lon)} ${Math.max(...lat)} ${Math.max(...lon)}`
}

async function granules() {
  const all = []
  let after = null
  for (;;) {
    const res = await fetch(CMR, { headers: after ? { "CMR-Search-After": after } : {}, signal: AbortSignal.timeout(120_000) })
    if (!res.ok) throw new Error(`CMR: HTTP ${res.status}`)
    const entries = (await res.json()).feed?.entry ?? []
    all.push(...entries)
    after = res.headers.get("CMR-Search-After")
    if (!entries.length || !after) break
  }
  return all
}

async function main() {
  const entries = await granules()
  // (CMR's dates are the year only, 01-01 to 12-31, so the year is kept.)
  const groups = new Map() // "area year" -> { site, area, year, rings[], tiles }
  for (const g of entries) {
    const s = surveyOf(g.title, g.time_start)
    const ring = boxRing(g.boxes?.[0] ?? pointsBox(g.points))
    if (!s || !ring) continue
    const key = `${s.area} ${s.year}`
    const grp = groups.get(key) ?? { ...s, rings: [], tiles: 0 }
    grp.rings.push([ring])
    grp.tiles++
    groups.set(key, grp)
  }
  const toLonLat = ([ix, iy]) => [ix * STEP - 180, iy * STEP - 90]
  const features = []
  let km2 = 0
  for (const grp of [...groups.values()].sort((a, b) => a.area.localeCompare(b.area) || a.year.localeCompare(b.year))) {
    const keys = rasterizeLonLat(grp.rings, STEP)
    const cells = keysToCells(keys)
    // Area of the cells (each 0.0025° square, shrunk east-west by latitude).
    const area = cells.reduce((a, [, iy]) => a + (STEP * 111.32) ** 2 * Math.cos(((iy + 0.5) * STEP - 90) * Math.PI / 180), 0)
    const parts = cellsToFeatures(cells, toLonLat, { tolerance: 0.001, precision: 4 })
    if (!parts.length) continue
    km2 += area
    features.push({ type: "Feature", geometry: { type: "MultiPolygon", coordinates: parts.map((p) => p.geometry.coordinates) }, properties: {
      id: `${grp.area}_${grp.year}`, site: grp.site, area: grp.area, year: grp.year,
      tiles: grp.tiles, km2: Math.round(area * 10) / 10,
    } })
  }
  mkdirSync(out, { recursive: true })
  const json = JSON.stringify({ type: "FeatureCollection", features })
  writeFileSync(join(out, "brazil-lidar.geojson"), json)
  const sites = new Set(features.map((f) => f.properties.site)).size
  console.log(`brazil-lidar.geojson: ${features.length} surveys (area and year) at ${sites} sites, ${entries.length} granules read, ${features.reduce((a, f) => a + f.properties.tiles, 0)} tiles, about ${Math.round(km2)} km2, ${(json.length / 1024).toFixed(0)} KB`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(`build-brazil-lidar-coverage: ${e.message}`); process.exit(1) })
