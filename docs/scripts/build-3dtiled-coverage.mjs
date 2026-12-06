#!/usr/bin/env node
// Builds public/coverage/3dtiled.geojson: one footprint per tileset of the
// 3DTiled "open" aggregate (jo-chemla/3dtiled-to-3dtiles, served at
// 3dtiled.iconem.com), tagged with the sets it comes from, "cities" included.
//
// ## Where the list comes from
//
// The 3DTiled tile server assembles mosaics ("aggregates") out of named sets:
// committed manifests in packages/tile-server/aggregate-sets/*.json (cities,
// photomeshes-world, buildings-3d, esri-3d, heritage-meshes, openheritage3d,
// funes, vendor-meshes, aerometrex, flai, vexcel...) plus the 3D Tiles spec's
// RESOURCES.md open data. The "open" set is every one of them that is open or
// evaluation data from outside Iconem (DEMO_SETS.open in aggregate-live.js);
// "cities" (national and city photomeshes) is one of the sets it includes.
// The server answers /aggregate/index.json?set=<name> with every placed
// dataset: name, format, source URL, provider, licence, date, country, and the
// centre (lon, lat) and radius of its bounding sphere. That index is what the
// 3DTiled viewer's own picker draws its circles from, and what this reads -
// the live server, not the repository, so datasets the server could not place
// are left out the same way they are left out of the mosaic.
//
// ## Footprints are bounding circles
//
// The manifests only carry ECEF bounding spheres (scripts/aggregate-bake-bounds.mjs
// in 3dtiled bakes `bounds.sphere`), no regions, so a footprint is the circle
// of the sphere's radius around its centre: an over-estimate (a flat square
// city mesh gets a circle through its corners), never an under-estimate. A
// few spheres are unusable (an I3S root a thousand times the Earth, a whole
// country's COPC whose sphere spans a continent, and then its centre is off
// too: Estonia's FLAI survey centred in Siberia, a Catalan one in Algeria on
// 2026-12-06): above MAX_RADIUS_M the dataset is left out and named in the log,
// a 3DTiled bounds bug to report rather than a place to draw.
//
//   node docs/scripts/build-3dtiled-coverage.mjs [out.geojson] [--server=https://3dtiled.iconem.com]
//
// Then: pnpm datasets:push public/coverage/3dtiled.geojson, commit datasets.lock.json.
import { writeFileSync, mkdirSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const HERE = dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const OUT = resolve(args.find((a) => !a.startsWith("--")) ?? resolve(HERE, "../../public/coverage/3dtiled.geojson"))
const SERVER = (args.find((a) => a.startsWith("--server="))?.slice(9) ?? "https://3dtiled.iconem.com").replace(/\/$/, "")
const SETS = ["open", "cities"]
const MAX_RADIUS_M = 1_500_000
const MIN_RADIUS_M = 50
const SEGMENTS = 24

async function index(set) {
  const res = await fetch(`${SERVER}/aggregate/index.json?set=${set}`, { headers: { "user-agent": "terrain-viewer coverage build" } })
  if (!res.ok) throw new Error(`${set}: HTTP ${res.status}`)
  const j = await res.json()
  if (!Array.isArray(j.datasets)) throw new Error(`${set}: no datasets in the index`)
  return j
}

/** A circle of radius r metres around lon/lat, as a closed ring (great-circle destinations). */
function circle(lon, lat, r) {
  const R = 6371008.8, d = r / R, φ1 = lat * Math.PI / 180, λ1 = lon * Math.PI / 180
  const ring = []
  for (let i = 0; i <= SEGMENTS; i++) {
    const θ = (i % SEGMENTS) / SEGMENTS * 2 * Math.PI
    const φ2 = Math.asin(Math.sin(φ1) * Math.cos(d) + Math.cos(φ1) * Math.sin(d) * Math.cos(θ))
    const λ2 = λ1 + Math.atan2(Math.sin(θ) * Math.sin(d) * Math.cos(φ1), Math.cos(d) - Math.sin(φ1) * Math.sin(φ2))
    let x = λ2 * 180 / Math.PI
    // keep the ring on the centre's side of the antimeridian (MapLibre draws past ±180)
    while (x - lon > 180) x -= 360
    while (x - lon < -180) x += 360
    ring.push([+x.toFixed(5), +Math.max(-85, Math.min(85, φ2 * 180 / Math.PI)).toFixed(5)])
  }
  return ring
}

const [open, cities] = await Promise.all(SETS.map(index))
const inCities = new Set(cities.datasets.map((d) => d.url))
const byUrl = new Map()
for (const d of [...open.datasets, ...cities.datasets]) if (!byUrl.has(d.url)) byUrl.set(d.url, d)

const features = [], skipped = []
for (const d of byUrl.values()) {
  if (!Number.isFinite(d.lon) || !Number.isFinite(d.lat) || !(d.radius >= 0) || d.radius > MAX_RADIUS_M) {
    skipped.push(`${d.name} (${d.set}, radius ${Math.round((d.radius ?? 0) / 1000)} km)`)
    continue
  }
  // a single object (a scanned artifact) can report a zero radius: still a place, drawn small
  const radius = Math.max(d.radius, MIN_RADIUS_M)
  const props = {
    name: d.name,
    set: d.set ?? null,
    cities: inCities.has(d.url) || undefined,
    format: d.format,
    tileset: d.url,
    provider: d.provider ?? undefined,
    date: d.date ?? undefined,
    licence: d.licence ?? undefined,
    country: d.countryName ?? d.country ?? undefined,
    radiusM: Math.round(radius),
  }
  features.push({ type: "Feature", geometry: { type: "Polygon", coordinates: [circle(d.lon, d.lat, radius)] }, properties: props })
}
// largest first, so the small ones draw on top and win the click
features.sort((a, b) => b.properties.radiusM - a.properties.radiusM)

const fc = {
  type: "FeatureCollection",
  source: `${SERVER}/aggregate/index.json?set=open (+ set=cities)`,
  builtAt: new Date().toISOString(),
  features,
}
mkdirSync(dirname(OUT), { recursive: true })
writeFileSync(OUT, JSON.stringify(fc))
const bySet = {}
for (const f of features) bySet[f.properties.set] = (bySet[f.properties.set] ?? 0) + 1
console.log(`3dtiled: ${features.length} footprints (open ${open.count}, cities ${cities.count}) -> ${OUT}`)
if (skipped.length) console.log(["left out, no usable bounding sphere:", ...skipped].join("\n  "))
console.log(bySet)
