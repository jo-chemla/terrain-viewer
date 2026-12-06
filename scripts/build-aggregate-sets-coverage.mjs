#!/usr/bin/env node
// Builds public/coverage/aggregate-sets.geojson: one outline per dataset, its baked `bounds.footprint` (the
// ground outline of its root bounding volume) when the manifest has one, else one circle per dataset of the
// aggregate sets of the 3dtiled converters (github.com/jo-chemla/3dtiled-to-3dtiles,
// packages/tile-server/aggregate-sets/<set>.json), so the map shows what our own
// 3D collections add next to Google's and Bing's coverage.
//
// Each manifest entry carries name, country, licence, url, format and a baked
// bounding sphere, `bounds.sphere = [x, y, z, radius]` in ECEF metres
// (EPSG:4978). The centre goes to lon/lat on the WGS84 ellipsoid and the
// footprint is a circle of the sphere's radius around it. A sphere bounds a
// box in 3D, so the circle is a little generous, never short. Radii are
// clamped: at least MIN_R (a single monument would vanish), at most MAX_R
// (a national entry - a whole country's COPC overview, Spain's PNOA mesh -
// would cover a continent); a clamped circle is drawn hollow and says so.
// Entries with no sphere but a lon/lat (funes.world) get a MIN_R circle.
//
// The set list comes from the repository's directory listing (GitHub API,
// GH_TOKEN or GITHUB_TOKEN used when set), so a new set shows up in the file
// by itself; the app lists the sets it knows (lib/coverage-overlays.ts).
// A set that fails to download keeps its circles from the previous file.
//
//   node scripts/build-aggregate-sets-coverage.mjs

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { circle } from "@turf/turf"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const OUT = join(ROOT, "public/coverage/aggregate-sets.geojson")
const REPO = "jo-chemla/3dtiled-to-3dtiles"
const DIR = "packages/tile-server/aggregate-sets"
const RAW = `https://raw.githubusercontent.com/${REPO}/main/${DIR}`
const KNOWN = ["aerometrex", "buildings-3d", "cities", "esri-3d", "flai", "funes", "heritage-meshes", "japan-pointclouds", "openheritage3d", "photomeshes-world", "pointclouds-world", "restricted-meshes", "splats-world", "vendor-meshes", "vexcel"]
const MIN_R = 50 // metres
const MAX_R = 150_000 // metres

/** ECEF metres -> [lon, lat, height] on WGS84 (Bowring, then two refinements). */
export function ecefToLonLat(x, y, z) {
  const a = 6378137, f = 1 / 298.257223563, b = a * (1 - f)
  const e2 = f * (2 - f), ep2 = (a * a - b * b) / (b * b)
  const p = Math.hypot(x, y)
  const lon = Math.atan2(y, x)
  let th = Math.atan2(z * a, p * b)
  let lat = Math.atan2(z + ep2 * b * Math.sin(th) ** 3, p - e2 * a * Math.cos(th) ** 3)
  for (let i = 0; i < 2; i++) {
    const N = a / Math.sqrt(1 - e2 * Math.sin(lat) ** 2)
    const h = p / Math.cos(lat) - N
    lat = Math.atan2(z, p * (1 - (e2 * N) / (N + h)))
  }
  const N = a / Math.sqrt(1 - e2 * Math.sin(lat) ** 2)
  return [(lon * 180) / Math.PI, (lat * 180) / Math.PI, p / Math.cos(lat) - N]
}

async function setNames() {
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/contents/${DIR}`, {
      headers: { Accept: "application/vnd.github+json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      signal: AbortSignal.timeout(30_000),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const names = (await res.json()).filter((f) => f.type === "file" && f.name.endsWith(".json")).map((f) => f.name.slice(0, -5))
    if (names.length) return [...new Set([...KNOWN, ...names])].sort()
  } catch (e) {
    console.warn(`set list: ${e.message}; using the known ${KNOWN.length} sets`)
  }
  return KNOWN
}

const round = (v, d) => Math.round(v * 10 ** d) / 10 ** d

function features(set, manifest) {
  const out = []
  for (const e of manifest.entries ?? []) {
    let lon, lat, r
    const s = e.bounds?.sphere
    if (Array.isArray(s) && s.length === 4 && s.every(Number.isFinite) && Math.hypot(s[0], s[1], s[2]) > 6e6) {
      ;[lon, lat] = ecefToLonLat(s[0], s[1], s[2])
      r = s[3]
    } else if (Number.isFinite(e.lon) && Number.isFinite(e.lat)) {
      lon = e.lon; lat = e.lat; r = MIN_R
    } else continue
    // The real ground outline when the manifest has one (`bounds.footprint`, a closed [lon, lat] ring baked from the
    // dataset's root bounding volume): far tighter than the sphere's circle for a flat city mesh.
    const fp = e.bounds?.footprint
    if (Array.isArray(fp) && fp.length >= 4 && fp.every((p) => Array.isArray(p) && p.every(Number.isFinite))) {
      const dec = r < 500 ? 5 : r < 20000 ? 4 : 3
      out.push({ type: "Feature", geometry: { type: "Polygon", coordinates: [fp.map(([x, y]) => [round(x, dec), round(y, dec)])] }, properties: {
        set, name: e.name ?? e.scene ?? "", format: e.format ?? "", licence: e.licence ?? (e.attribution ? `not stated (${e.attribution})` : ""),
        country: e.country ?? "", date: e.date ?? "", url: e.page ?? (e.doi ? `https://doi.org/${e.doi}` : e.url ?? ""), footprint: true,
      } })
      continue
    }
    const capped = r > MAX_R
    const radius = Math.min(Math.max(r, MIN_R), MAX_R)
    // Vertices and decimals scale with the circle, to keep 1 400 circles near
    // half a megabyte: 12 points and 1 m for a monument, 32 points and 100 m
    // for a region.
    const steps = radius < 2000 ? 12 : radius < 20000 ? 20 : 32
    const c = circle([lon, lat], radius / 1000, { steps, units: "kilometers" })
    const dec = radius < 500 ? 5 : radius < 20000 ? 4 : 3
    c.geometry.coordinates = c.geometry.coordinates.map((ring) => ring.map(([x, y]) => [round(x, dec), round(y, dec)]))
    // The link is the dataset's own page (or DOI) when the manifest has one,
    // else the tileset or service address itself.
    c.properties = {
      set, name: e.name ?? e.scene ?? "", format: e.format ?? "", licence: e.licence ?? (e.attribution ? `not stated (${e.attribution})` : ""),
      country: e.country ?? "", date: e.date ?? "", url: e.page ?? (e.doi ? `https://doi.org/${e.doi}` : e.url ?? ""),
      radiusM: Math.round(r), ...(capped ? { capped: true } : {}),
    }
    out.push(c)
  }
  return out
}

const previous = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")).features : []
const all = []
const labels = {}
for (const set of await setNames()) {
  try {
    const res = await fetch(`${RAW}/${set}.json`, { signal: AbortSignal.timeout(60_000) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const manifest = await res.json()
    const fs = features(set, manifest)
    labels[set] = manifest.label ?? set
    all.push(...fs)
    console.log(`${set}: ${fs.length} of ${(manifest.entries ?? []).length} entries, ${fs.filter((f) => f.properties.capped).length} capped`)
  } catch (e) {
    const old = previous.filter((f) => f.properties?.set === set)
    console.warn(`${set}: FAILED (${e.message}); ${old.length} circles kept from the previous file`)
    all.push(...old)
  }
}
mkdirSync(dirname(OUT), { recursive: true })
writeFileSync(OUT, JSON.stringify({ type: "FeatureCollection", sets: labels, features: all }))
console.log(`wrote ${OUT}: ${all.length} circles`)
