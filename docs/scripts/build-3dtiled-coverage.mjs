#!/usr/bin/env node
// Builds public/coverage/3dtiled.geojson: one footprint per tileset of the
// 3DTiled "world" aggregate (jo-chemla/3dtiled-to-3dtiles, served at
// 3dtiled.iconem.com), tagged with the set it comes from, "cities" included,
// its format family (`kind`) and its size class (`size`), which the app's
// coverage tree splits on (lib/coverage-overlays.ts, TILED3D_KINDS).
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
// "world" (DEMO_SETS.world) is "open" plus what is viewable but not open
// data: vendor-meshes (vendor and contractor demos, 320 on 2026-12-07),
// restricted-meshes (published with a viewing-only or internal-use licence,
// 54) and aerometrex (12). Since 2026-12-07 this reads "world": every "open"
// tileset is in it, and each footprint keeps its licence, which the popup
// shows. The FLAI country-wide lidar overviews left "world" on 2026-12-08
// (they buried the site-scale datasets). This read "world-all" = world + flai
// for a day; it is back to "world", since the app already has FLAI's own
// coverage (the "FLAI open LiDAR" leaf, coverage/flai-open-lidar.geojson).
// The sets the server knows are listed by its error message for a missing
// ?set= (/aggregate/index.json with no parameter).
// The server answers /aggregate/index.json?set=<name> with every placed
// dataset: name, format, source URL, provider, licence, date, country, and the
// centre (lon, lat) and radius of its bounding sphere. That index is what the
// 3DTiled viewer's own picker draws its circles from, and what this reads -
// the live server, not the repository, so datasets the server could not place
// are left out the same way they are left out of the mosaic.
//
// ## Footprints: the root volume's ground outline, a circle as a last resort
//
// The index carries only the centre and radius of each dataset's bounding
// sphere. Since 2026-12-06 the committed set manifests
// (packages/tile-server/aggregate-sets/<set>.json, read from GitHub) carry,
// besides `bounds.sphere`, `bounds.footprint`: the ground outline of the
// tileset's root bounding volume as a closed [lon, lat] ring (four to seven
// corners: the box or region projected to the ground; absent where the root
// is a sphere). scripts/aggregate-bake-bounds.mjs in 3dtiled bakes both.
// Since 2026-12-08 the footprint is traced from the dataset's own tiles a few
// levels down (it follows the data, not the root box), and `bounds.footprints`
// lists one ring per separate patch (largest first; `footprint` is then their
// convex hull): those are used when present, as a MultiPolygon. A dataset
// with no manifest outline (the built-in RESOURCES.md demos have no manifest)
// takes the one the server computes live, /aggregate/footprints.geojson?set=world.
// Each
// index dataset is matched to its manifest entry by source URL (the index URL
// itself, or the `url=` parameter of the server's /stream wrapper) and drawn
// with that footprint. A footprint wider than MAX_FOOTPRINT_DEG in longitude
// or latitude is a bounds bug upstream (an I3S root a thousand times the
// Earth, a country's COPC whose volume spans a hemisphere) and is not used.
// Where there is no usable footprint the dataset falls back to the circle of
// its bounding sphere: an over-estimate (a flat square city mesh gets a circle
// through its corners), never an under-estimate. Above MAX_RADIUS_M the sphere
// is unusable too (and then its centre is off as well: Estonia's 2018 FLAI
// survey centred in Siberia, a Catalan one in Algeria), so the dataset is left
// out and named in the log.
//
// ## Format and size, for the tree
//
// `kind` is the format family: the index's `format` (3dtiles, i3s, copc, ept,
// potree, sog), except that the splats-world set (Gaussian splats published
// as 3D Tiles, KHR_gaussian_splatting / SPZ) and sog are both "splat".
// `size` is "large" when the outline's bounding box is 50 km or more on its
// longer side (`sizeKm`), "small" otherwise: the root volumes are not data
// extents, and the large ones (a country's survey, a root box hundreds of km
// wide around a few buildings) are what tiled Europe with rectangles.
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
const SETS = ["world", "cities"]
// Sets that are rules over the others (the server resolves them): each
// footprint lists the ones it belongs to in `in`. These four are the app's
// "By licence" switches since 2026-12-29 (open only; world = open plus vendor,
// viewing-only and non-commercial data; open with the US regional lidar;
// non-commercial alone). open-regional also holds
// what "world" leaves out (the US regional lidar, lidar-usa and
// lidar-usa-regional, since 2026-12-26): those are added with `extra: true`,
// which keeps them out of the format-and-size leaves (they bury the
// site-scale data) and leaves them to the "By set" leaves.
const RULE_SETS = ["open", "world", "open-regional", "open-nc"]
const LARGE_KM = 50
const MAX_RADIUS_M = 1_500_000
const MAX_FOOTPRINT_DEG = 30
const MANIFESTS = "https://raw.githubusercontent.com/jo-chemla/3dtiled-to-3dtiles/main/packages/tile-server/aggregate-sets"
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

/** source URL -> bounds.footprint of every entry of the sets the index names
 *  (a set with no manifest, like the 3D Tiles RESOURCES.md list, gives none). */
async function footprints(sets) {
  const out = new Map()
  await Promise.all([...sets].map(async (set) => {
    const res = await fetch(`${MANIFESTS}/${set}.json`, { headers: { "user-agent": "terrain-viewer coverage build" } })
    if (!res.ok) return
    for (const e of (await res.json()).entries ?? []) {
      if (!e.url) continue
      const b = e.bounds ?? {}
      out.set(e.url, Array.isArray(b.footprints) && b.footprints.length ? b.footprints : b.footprint ? [b.footprint] : null)
    }
  }))
  return out
}

/** source URL -> rings from the server's live /aggregate/footprints.geojson
 *  (computed from each placed dataset's root, sets without a manifest too). */
async function liveFootprints(set = "world", out = new Map()) {
  try {
    const res = await fetch(`${SERVER}/aggregate/footprints.geojson?set=${set}`, { headers: { "user-agent": "terrain-viewer coverage build" } })
    if (!res.ok) return out
    for (const f of (await res.json()).features ?? []) {
      const g = f.geometry
      const rings = g?.type === "Polygon" ? [g.coordinates[0]] : g?.type === "MultiPolygon" ? g.coordinates.map((p) => p[0]) : null
      if (f.properties?.url && rings?.length) out.set(f.properties.url, rings)
    }
  } catch { /* fallback only */ }
  return out
}

/** The ring if it is a usable outline: closed, finite, under MAX_FOOTPRINT_DEG
 *  wide and tall. */
function usableRing(ring) {
  if (!Array.isArray(ring) || ring.length < 4 || !ring.every((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]))) return null
  const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1])
  if (Math.max(...xs) - Math.min(...xs) > MAX_FOOTPRINT_DEG || Math.max(...ys) - Math.min(...ys) > MAX_FOOTPRINT_DEG) return null
  const r = ring.map(([x, y]) => [+x.toFixed(6), +y.toFixed(6)])
  const [a, b] = [r[0], r[r.length - 1]]
  if (a[0] !== b[0] || a[1] !== b[1]) r.push([...a])
  return r
}

/** Half the diagonal of a ring's bounding box, in metres: the size the app's
 *  styling reads as radiusM (hollow above 50 km), comparable to a circle's. */
function halfDiagonalM(ring) {
  const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1])
  const lat = (Math.max(...ys) + Math.min(...ys)) / 2
  const w = (Math.max(...xs) - Math.min(...xs)) * 111320 * Math.cos(lat * Math.PI / 180), h = (Math.max(...ys) - Math.min(...ys)) * 110574
  return Math.hypot(w, h) / 2
}

/** Width and height of a ring's bounding box in km; its longer side. */
function sideKm(ring) {
  const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1])
  const lat = (Math.max(...ys) + Math.min(...ys)) / 2
  const w = (Math.max(...xs) - Math.min(...xs)) * 111.32 * Math.cos(lat * Math.PI / 180), h = (Math.max(...ys) - Math.min(...ys)) * 110.574
  return Math.max(w, h)
}

const kindOf = (d) => (d.format === "sog" || d.format === "lcc2" || d.set === "splats-world" ? "splat" : d.format)

const [world, cities] = await Promise.all(SETS.map(index))
const rules = await Promise.all(RULE_SETS.map(index))
const ruleUrls = rules.map((r) => new Set(r.datasets.map((d) => d.url)))
const inWorld = new Set(world.datasets.map((d) => d.url))
const inCities = new Set(cities.datasets.map((d) => d.url))
const byUrl = new Map()
for (const d of [...world.datasets, ...cities.datasets, ...rules.flatMap((r) => r.datasets)]) if (!byUrl.has(d.url)) byUrl.set(d.url, d)
// a dataset the index tags with a rule's own name (the RESOURCES.md demos) has no manifest
const [fps, live] = await Promise.all([footprints(new Set([...byUrl.values()].map((d) => d.set).filter((x) => x && !RULE_SETS.includes(x) && x !== "world"))), liveFootprints().then((m) => liveFootprints("open-regional", m))])
const sourceUrls = (u) => { const c = [u]; try { const q = new URL(u).searchParams.get("url"); if (q) c.push(q) } catch { /* not a URL */ } return c }

const features = [], skipped = [], badFootprint = [], circles = []
for (const d of byUrl.values()) {
  const key = sourceUrls(d.url).find((u) => fps.has(u))
  const raw = key !== undefined ? fps.get(key) : null
  const rings = raw ? raw.map(usableRing) : []
  let ring = rings.length && rings.every(Boolean) ? rings : null
  if (!ring) {
    const lr = live.get(d.url)?.map(usableRing)
    if (lr?.length && lr.every(Boolean)) ring = lr
  }
  if (raw && !ring) badFootprint.push(`${d.name} (${d.set})`)
  if (!ring && (!Number.isFinite(d.lon) || !Number.isFinite(d.lat) || !(d.radius >= 0) || d.radius > MAX_RADIUS_M)) {
    skipped.push(`${d.name} (${d.set}, radius ${Math.round((d.radius ?? 0) / 1000)} km${raw ? ", footprint too wide" : ""})`)
    continue
  }
  if (!ring) circles.push(`${d.name} (${d.set}${key === undefined ? ", not in a manifest" : ""}, no live footprint)`)
  // a single object (a scanned artifact) can report a zero radius: still a place, drawn small
  const all = ring ? ring.flat() : null
  const radius = ring ? Math.max(halfDiagonalM(all), MIN_RADIUS_M) : Math.max(d.radius, MIN_RADIUS_M)
  const geometry = ring ?? [circle(d.lon, d.lat, radius)]
  const sizeKm = sideKm(all ?? geometry[0])
  const props = {
    name: d.name,
    set: d.set ?? null,
    cities: inCities.has(d.url) || undefined,
    in: RULE_SETS.filter((_, i) => ruleUrls[i].has(d.url)),
    extra: !inWorld.has(d.url) && !inCities.has(d.url) || undefined,
    format: d.format,
    kind: kindOf(d),
    size: sizeKm >= LARGE_KM ? "large" : "small",
    sizeKm: +sizeKm.toFixed(sizeKm < 10 ? 2 : 0),
    tileset: d.url,
    provider: d.provider ?? undefined,
    date: d.date ?? undefined,
    licence: d.licence ?? undefined,
    country: d.countryName ?? d.country ?? undefined,
    radiusM: Math.round(radius),
    extent: ring ? "footprint" : "circle",
  }
  const g = geometry.length === 1 ? { type: "Polygon", coordinates: [geometry[0]] } : { type: "MultiPolygon", coordinates: geometry.map((r) => [r]) }
  features.push({ type: "Feature", geometry: g, properties: props })
}
// largest first, so the small ones draw on top and win the click
features.sort((a, b) => b.properties.radiusM - a.properties.radiusM)

const fc = {
  type: "FeatureCollection",
  source: `${SERVER}/aggregate/index.json?set=world (+ set=cities)`,
  builtAt: new Date().toISOString(),
  features,
}
mkdirSync(dirname(OUT), { recursive: true })
writeFileSync(OUT, JSON.stringify(fc))
const bySet = {}
for (const f of features) bySet[f.properties.set] = (bySet[f.properties.set] ?? 0) + 1
console.log(`3dtiled: ${features.length} footprints (world ${world.count}, cities ${cities.count}), ${features.length - circles.length} ground outlines, ${circles.length} circles -> ${OUT}`)
if (badFootprint.length) console.log(["footprint too wide (bounds bug upstream):", ...badFootprint].join("\n  "))
if (circles.length) console.log(["drawn as circles:", ...circles].join("\n  "))
if (skipped.length) console.log(["left out, no usable footprint or bounding sphere:", ...skipped].join("\n  "))
console.log(bySet)
const byRule = {}
for (const f of features) for (const r of f.properties.in) byRule[r] = (byRule[r] ?? 0) + 1
console.log("rule sets:", byRule, "outside world:", features.filter((f) => f.properties.extra).length)
const byKind = {}
for (const f of features) { if (f.properties.extra) continue; const k = f.properties.kind; byKind[k] ??= { small: 0, large: 0 }; byKind[k][f.properties.size]++ }
console.log(byKind, "cities:", features.filter((f) => f.properties.cities).length)
