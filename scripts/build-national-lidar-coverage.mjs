#!/usr/bin/env node
// Builds public/coverage/national-lidar.geojson: where five national mapping
// programmes have published airborne LiDAR, dissolved to a few polygons each,
// so a user can see at a glance what a country offers next to Google's and
// Bing's meshes. Each programme is read from its own public tile index; none
// needs a key.
//
//   ign-lidarhd    France, IGN LiDAR HD: classified point clouds (COPC) and the
//                  50 cm DTM, DSM and height model. WFS
//                  IGNF_LIDAR-HD_METADONNEE:metadata on data.geopf.fr, one row
//                  per 1 km tile (about 530 000), every row carrying all four
//                  products. Tile names give the NW corner in km, in Lambert-93
//                  for mainland France and in UTM for the overseas departments.
//                  Dissolved on a 2 km grid.
//   ahn            Netherlands, AHN (current release): the PDOK kaartbladindex of
//                  the 0.5 m DTM, 1 373 sheets of 5 x 6.25 km in RD New.
//   swisssurface3d Switzerland, swisstopo swissSURFACE3D: the STAC items of the
//                  collection, one per 1 km tile, named by their LV95 km corner.
//   ea-nlp         England, Environment Agency National LIDAR Programme: the
//                  5 km tile index (OGC API Features on environment.data.gov.uk).
//   usgs-3dep      United States, USGS 3DEP: the boundaries of the public EPT
//                  point clouds, hobuinc/usgs-lidar resources.geojson.
//
// A source that fails keeps its features from the previous file (when there
// is one), so one slow server does not wipe the others in the monthly rebuild
// (.github/scripts/coverage-rebuild.sh).
//
// Spain's PNOA LiDAR and Denmark's DHM were looked at and left out: PNOA
// publishes no tile index as a service (sheets are listed only in the CNIG
// download centre) and Dataforsyningen asks for a token.
//
//   node scripts/build-national-lidar-coverage.mjs [only-id,...]

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import proj4 from "proj4"
import { cellsToFeatures, rasterizeLonLat, keysToCells } from "./coverage-grid.mjs"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const OUT = join(ROOT, "public/coverage/national-lidar.geojson")
const only = process.argv[2]?.split(",")

proj4.defs("EPSG:2154", "+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs")
proj4.defs("EPSG:28992", "+proj=sterea +lat_0=52.1561605555556 +lon_0=5.38763888888889 +k=0.9999079 +x_0=155000 +y_0=463000 +ellps=bessel +towgs84=565.4171,50.3319,465.5524,1.9342,-1.6677,9.1019,4.0725 +units=m +no_defs")
proj4.defs("EPSG:2056", "+proj=somerc +lat_0=46.9524055555556 +lon_0=7.43958333333333 +k_0=1 +x_0=2600000 +y_0=1200000 +ellps=bessel +towgs84=674.374,15.056,405.346,0,0,0,0 +units=m +no_defs")

async function getJson(url, tries = 4) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(120_000) })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return await res.json()
    } catch (e) {
      if (i >= tries) throw new Error(`${url}: ${e.message}`)
      await new Promise((r) => setTimeout(r, 2000 * i))
    }
  }
}

// ── France, IGN LiDAR HD ─────────────────────────────────────────────────────
async function ignLidarHd() {
  const base = "https://data.geopf.fr/wfs/ows?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature&TYPENAMES=IGNF_LIDAR-HD_METADONNEE:metadata&OUTPUTFORMAT=application/json&PROPERTYNAME=coordonnees_nw,systeme_planimetrique,date_fin_acquisition&SORTBY=coordonnees_nw"
  const PAGE = 5000
  const bySystem = new Map() // system -> Map("x,y" -> year)
  let total = Infinity, years = [Infinity, -Infinity]
  for (let start = 0; start < total; start += PAGE) {
    const j = await getJson(`${base}&COUNT=${PAGE}&STARTINDEX=${start}`)
    total = j.numberMatched ?? j.totalFeatures ?? 0
    for (const f of j.features) {
      const p = f.properties, m = /^(\d+)-(\d+)$/.exec(p.coordonnees_nw ?? "")
      if (!m) continue
      if (!bySystem.has(p.systeme_planimetrique)) bySystem.set(p.systeme_planimetrique, new Set())
      // NW corner in km: the tile spans x..x+1, y-1..y. Kept on a 2 km grid.
      const x = Number(m[1]), y = Number(m[2]) - 1
      bySystem.get(p.systeme_planimetrique).add(`${Math.floor(x / 2)},${Math.floor(y / 2)}`)
      const yr = Number((p.date_fin_acquisition ?? "").slice(0, 4))
      if (yr) years = [Math.min(years[0], yr), Math.max(years[1], yr)]
    }
    if (start % 50000 === 0) console.log(`  ign-lidarhd: ${Math.min(start + PAGE, total)} / ${total}`)
  }
  const features = []
  for (const [system, keys] of bySystem) {
    let def
    if (system === "LAMB93") def = "EPSG:2154"
    else {
      const m = /U(?:TM)?(\d{1,2})([NS]?)$/i.exec(system ?? "")
      if (!m) { console.warn(`  ign-lidarhd: unknown system ${system}, ${keys.size} cells left out`); continue }
      def = `+proj=utm +zone=${m[1]}${m[2].toUpperCase() === "S" ? " +south" : ""} +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs`
    }
    const toLonLat = ([cx, cy]) => proj4(def, "WGS84", [cx * 2000, cy * 2000])
    features.push(...cellsToFeatures(keysToCells(keys), toLonLat, { tolerance: 0.004, properties: { system } }))
  }
  return { features, meta: { tiles: total, years: Number.isFinite(years[0]) ? `${years[0]}-${years[1]}` : undefined } }
}

// ── Netherlands, AHN ─────────────────────────────────────────────────────────
async function ahn() {
  const j = await getJson("https://service.pdok.nl/rws/actueel-hoogtebestand-nederland/atom/downloads/dtm_05m/kaartbladindex.json")
  // Sheets are 5 000 x 6 250 m on a grid anchored at 0, 0 of RD New.
  const cells = new Set()
  for (const f of j.features) {
    const ring = f.geometry.coordinates[0]
    const xs = ring.map((c) => c[0]), ys = ring.map((c) => c[1])
    const x0 = Math.min(...xs), y0 = Math.min(...ys), x1 = Math.max(...xs), y1 = Math.max(...ys)
    for (let x = x0; x < x1; x += 5000) for (let y = y0; y < y1; y += 6250) cells.add(`${Math.round(x / 5000)},${Math.round(y / 6250)}`)
  }
  const toLonLat = ([cx, cy]) => proj4("EPSG:28992", "WGS84", [cx * 5000, cy * 6250])
  return { features: cellsToFeatures(keysToCells(cells), toLonLat, { tolerance: 0.002 }), meta: { tiles: j.features.length } }
}

// ── Switzerland, swissSURFACE3D ─────────────────────────────────────────────
async function swissSurface3d() {
  let url = "https://data.geo.admin.ch/api/stac/v0.9/collections/ch.swisstopo.swisssurface3d/items?limit=100"
  const cells = new Set()
  let items = 0, years = [Infinity, -Infinity]
  while (url) {
    const j = await getJson(url)
    for (const f of j.features) {
      // swisssurface3d_<year>_<E km>-<N km>, the tile's SW corner in LV95
      const m = /_(\d{4})_(\d{4})-(\d{4})$/.exec(f.id)
      if (!m) continue
      items++
      cells.add(`${m[2]},${m[3]}`)
      years = [Math.min(years[0], +m[1]), Math.max(years[1], +m[1])]
    }
    url = j.links?.find((l) => l.rel === "next")?.href
    if (items % 10000 < 100) console.log(`  swisssurface3d: ${items} items`)
  }
  const toLonLat = ([cx, cy]) => proj4("EPSG:2056", "WGS84", [cx * 1000, cy * 1000])
  return { features: cellsToFeatures(keysToCells(cells), toLonLat, { tolerance: 0.002 }), meta: { tiles: cells.size, years: `${years[0]}-${years[1]}` } }
}

// ── England, EA National LIDAR Programme ────────────────────────────────────
async function eaNlp() {
  let url = "https://environment.data.gov.uk/spatialdata/survey-index-files/ogc/features/v1/collections/National_LIDAR_Programme_Index_Catalogue/items?f=json&limit=1000"
  const polys = []
  let years = [Infinity, -Infinity]
  while (url) {
    const j = await getJson(url)
    for (const f of j.features) {
      const g = f.geometry
      if (!g) continue
      if (g.type === "Polygon") polys.push(g.coordinates)
      else if (g.type === "MultiPolygon") polys.push(...g.coordinates)
      const yr = Number(String(f.properties?.sd_flown ?? "").slice(0, 4))
      if (yr) years = [Math.min(years[0], yr), Math.max(years[1], yr)]
    }
    url = j.features.length ? j.links?.find((l) => l.rel === "next")?.href : undefined
  }
  const STEP = 0.02
  const toLonLat = ([ix, iy]) => [ix * STEP - 180, iy * STEP - 90]
  return { features: cellsToFeatures(keysToCells(rasterizeLonLat(polys, STEP)), toLonLat, { tolerance: 0.01 }), meta: { tiles: polys.length, years: `${years[0]}-${years[1]}` } }
}

// ── United States, USGS 3DEP (public EPT) ───────────────────────────────────
async function usgs3dep() {
  const j = await getJson("https://raw.githubusercontent.com/hobuinc/usgs-lidar/master/boundaries/resources.geojson")
  const polys = []
  for (const f of j.features) {
    const g = f.geometry
    if (g?.type === "Polygon") polys.push(g.coordinates)
    else if (g?.type === "MultiPolygon") polys.push(...g.coordinates)
  }
  // 0.05 degrees (~5 km): a whole continent of projects, so the file stays
  // small; a project smaller than a cell can be missed.
  const STEP = 0.05
  const toLonLat = ([ix, iy]) => [ix * STEP - 180, iy * STEP - 90]
  return { features: cellsToFeatures(keysToCells(rasterizeLonLat(polys, STEP)), toLonLat, { tolerance: 0.03, precision: 3 }), meta: { projects: j.features.length } }
}

const SOURCES = [
  { id: "ign-lidarhd", country: "FRA", name: "IGN LiDAR HD", products: "classified point clouds (COPC), 50 cm DTM, DSM and height model", licence: "Licence Ouverte 2.0 (Etalab)", url: "https://geoservices.ign.fr/lidarhd", run: ignLidarHd },
  { id: "ahn", country: "NLD", name: "AHN (Actueel Hoogtebestand Nederland)", products: "point clouds, 0.5 m DTM and DSM", licence: "CC0", url: "https://www.ahn.nl/", run: ahn },
  { id: "swisssurface3d", country: "CHE", name: "swisstopo swissSURFACE3D", products: "classified point cloud, 0.5 m DSM (swissALTI3D: DTM)", licence: "swisstopo open data (free use, attribution)", url: "https://www.swisstopo.admin.ch/en/height-model-swisssurface3d", run: swissSurface3d },
  { id: "ea-nlp", country: "GBR", name: "Environment Agency National LIDAR Programme (England)", products: "point clouds, 1 m DTM and DSM", licence: "Open Government Licence v3", url: "https://environment.data.gov.uk/DefraDataDownload/?Mode=survey", run: eaNlp },
  { id: "usgs-3dep", country: "USA", name: "USGS 3D Elevation Program (3DEP)", products: "point clouds (public EPT on AWS), DEMs", licence: "Public domain", url: "https://www.usgs.gov/3d-elevation-program", run: usgs3dep },
]

const previous = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")).features : []
const features = []
for (const s of SOURCES) {
  const keep = () => previous.filter((f) => f.properties?.source === s.id)
  if (only && !only.includes(s.id)) { features.push(...keep()); continue }
  const t0 = Date.now()
  try {
    const { features: fs, meta } = await s.run()
    if (!fs.length) throw new Error("no features")
    const { run, id, ...props } = s
    for (const f of fs) f.properties = { source: s.id, ...props, ...meta, ...f.properties }
    features.push(...fs)
    console.log(`${s.id}: ${fs.length} polygons (${((Date.now() - t0) / 1000).toFixed(0)} s)`)
  } catch (e) {
    const old = keep()
    console.warn(`${s.id}: FAILED (${e.message}); ${old.length} polygons kept from the previous file`)
    features.push(...old)
  }
}
mkdirSync(dirname(OUT), { recursive: true })
writeFileSync(OUT, JSON.stringify({ type: "FeatureCollection", features }))
console.log(`wrote ${OUT}: ${features.length} polygons, ${(JSON.stringify({ features }).length / 1e3).toFixed(0)} kB`)
