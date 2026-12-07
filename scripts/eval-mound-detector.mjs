// Scores the mound detector (tells://, lib/tells-protocol.ts: the "lrm"
// method and the scale-space "dog" one) against KNOWN mounds: recall,
// precision and false positives per km², per test area, method and setting.
//
//   node tile-server/build.mjs                 (once: the Node bundle of the app's readers)
//   node scripts/eval-mound-detector.mjs       (every area, the whole grid)
//   node scripts/eval-mound-detector.mjs --area normanton --offline
//   node scripts/eval-mound-detector.mjs --refresh-refs   (refetch the reference fixtures)
//   node scripts/eval-mound-detector.mjs --area normanton --source mapterhorn   (another terrain source)
//   --quick runs every sixth setting; --out <file> writes the rows as JSON
//
// Same code as the browser: the tile service's bundle (tile-server/dem.mjs,
// generated/app-render.mjs) reads each Library source with the app's own
// readers and runs the app's tells:// protocol tile by tile, at the zoom the
// map asks for (the TellsSource stops at z15).
//
// Known mounds, the reference, two sets merged (one point per mound):
//  - OpenStreetMap with its full tags, from Overpass: historic=tumulus,
//    archaeological_site or site_type of tumulus / barrow / kurgan / tell /
//    mound / cairn (each barrow its own feature at Normanton Down);
//  - the app's Known mounds overlays (lib/known-mounds.ts filters, evaluated
//    with MapLibre's own featureFilter on the same PMTiles the map reads):
//    Wikidata classes, OSM mound names, inventory titles.
// Both are cached as fixtures (scripts/fixtures/mound-eval/, tracked), so a
// rerun needs no network for them. Every HTTP answer (DEM tiles, PMTiles
// ranges) is cached in .cache/mound-eval/http (not tracked): after a first
// run, --offline reruns the whole grid without a network.
//
// A candidate matches a known mound when it lies within max(match radius,
// the candidate's own radius) of it. Recall: known mounds with a candidate.
// Precision: candidates on a known mound. Unrecorded mounds count as false
// positives, so precision is a floor.
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const FIXTURES = join(ROOT, "scripts/fixtures/mound-eval")
const HTTP_CACHE = join(ROOT, ".cache/mound-eval/http")
const args = process.argv.slice(2)
const flag = (f) => args.includes(f)
const opt = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined }
const OFFLINE = flag("--offline")
const REFRESH = flag("--refresh-refs")
const QUICK = flag("--quick")

// ── HTTP cache in front of every fetch (the readers', PMTiles', Overpass') ──
mkdirSync(HTTP_CACHE, { recursive: true })
const realFetch = globalThis.fetch
// Few requests at a time, and a 429 / 503 waited out: the WCS servers (EA,
// PDOK) rate-limit a burst of tiles.
let inFlight = 0
const queue = []
const MAX_IN_FLIGHT = Number(process.env.EVAL_HTTP_CONCURRENCY ?? 3)
async function politeFetch(input, init) {
  if (inFlight >= MAX_IN_FLIGHT) await new Promise((r) => queue.push(r))
  inFlight++
  try {
    let wait = 5000
    for (let attempt = 0; ; attempt++) {
      const res = await realFetch(input, init)
      if ((res.status !== 429 && res.status !== 503) || attempt >= 6) return res
      const after = Number(res.headers.get("retry-after"))
      await new Promise((r) => setTimeout(r, Number.isFinite(after) && after > 0 ? after * 1000 : wait))
      wait = Math.min(wait * 2, 120000)
    }
  } finally {
    inFlight--
    queue.shift()?.()
  }
}
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
  if (!/^https?:/.test(url)) return realFetch(input, init)
  const req = input instanceof Request ? input : null
  const method = String(init.method ?? req?.method ?? "GET").toUpperCase()
  const headers = new Headers(init.headers ?? req?.headers)
  const body = typeof init.body === "string" ? init.body : init.body ? String(init.body) : ""
  const key = createHash("sha1").update(`${method} ${url} ${headers.get("range") ?? ""} ${body}`).digest("hex")
  const file = join(HTTP_CACHE, key)
  if (existsSync(file + ".json")) {
    const meta = JSON.parse(readFileSync(file + ".json", "utf8"))
    return new Response(meta.status === 204 || meta.status === 304 ? null : readFileSync(file), { status: meta.status, headers: meta.headers })
  }
  if (OFFLINE) return new Response("offline: not cached", { status: 504 })
  const res = await politeFetch(input, init)
  if (res.ok || res.status === 404 || res.status === 206) {
    const buf = Buffer.from(await res.arrayBuffer())
    const keep = {}
    for (const h of ["content-type", "content-range", "content-length", "etag", "last-modified", "accept-ranges"]) if (res.headers.get(h)) keep[h] = res.headers.get(h)
    keep["content-length"] = String(buf.length)
    writeFileSync(file, buf)
    writeFileSync(file + ".json", JSON.stringify({ status: res.status, headers: keep, url: url.slice(0, 300) }))
    return new Response(buf, { status: res.status, headers: keep })
  }
  return res
}

// ── Test areas ─────────────────────────────────────────────────────────────
const LIDAR_GRID = {
  dog: { thresholds: [0.2, 0.3, 0.5, 0.8, 1.2], diameters: [[8, 40], [10, 60], [15, 60]], edges: [4, 6, 10] },
  // radiusToLevels: 4 px and less are all the same pyramid level (2).
  lrm: { minRelief: [0.1, 0.25, 0.5, 1, 1.5], radius: [4, 8, 16, 32], tellSize: [30, 60, 100] },
}
const TELL_GRID = {
  dog: { thresholds: [0.5, 1, 2, 4], diameters: [[10, 60], [60, 400], [100, 600]], edges: [6, 10] },
  lrm: { minRelief: [0.5, 1.5, 3], radius: [4, 8, 16], tellSize: [100, 300] },
}
const AREAS = [
  {
    key: "normanton", name: "Normanton Down and Stonehenge Down barrow cemeteries (Wiltshire)",
    // Mapterhorn's England is the EA's 1 m lidar, as static tiles: the EA's
    // own WCS (custom-uk-ea-lidar-dtm1, --source) rate-limits a grid run
    // with 429s for over an hour.
    source: "mapterhorn", bbox: [-1.86, 51.155, -1.80, 51.185], z: 15,
    matchM: 15, dedupM: 10, grid: LIDAR_GRID,
  },
  {
    key: "veluwe", name: "Ginkelse and Ederheide barrows (Ede, Veluwe)",
    source: "custom-nl-ahn-dtm", bbox: [5.69, 52.015, 5.77, 52.055], z: 15,
    matchM: 15, dedupM: 10, grid: LIDAR_GRID,
  },
  {
    key: "amuq", name: "Amuq plain tells (Hatay)",
    source: "custom-global-gem15-dtm", bbox: [36.25, 36.2, 36.55, 36.42], z: 13,
    matchM: 100, dedupM: 150, grid: TELL_GRID,
  },
]

// ── Geometry ───────────────────────────────────────────────────────────────
const lngToX = (lng, z) => ((lng + 180) / 360) * 2 ** z
const latToY = (lat, z) => { const r = (lat * Math.PI) / 180; return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z }
const xToLng = (x, z) => (x / 2 ** z) * 360 - 180
const yToLat = (y, z) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI
const distM = (a, b) => {
  const k = Math.PI / 180, mx = Math.cos(((a.lat + b.lat) / 2) * k) * 6371008.8 * k
  return Math.hypot((a.lng - b.lng) * mx, (a.lat - b.lat) * 6371008.8 * k)
}
const inBox = (p, [w, s, e, n]) => p.lng >= w && p.lng <= e && p.lat >= s && p.lat <= n
const areaKm2 = ([w, s, e, n]) => distM({ lng: w, lat: (s + n) / 2 }, { lng: e, lat: (s + n) / 2 }) * distM({ lng: w, lat: s }, { lng: w, lat: n }) / 1e6

// ── References ─────────────────────────────────────────────────────────────
const OVERPASS = ["https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter", "https://maps.mail.ru/osm/tools/overpass/api/interpreter"]
const MOUND_RE = "tumulus|barrow|kurgan|tell|mound|cairn"
async function overpassMounds([w, s, e, n]) {
  const bb = `${s},${w},${n},${e}`
  const q = `[out:json][timeout:90];(nwr[historic=tumulus](${bb});nwr[archaeological_site~"${MOUND_RE}"](${bb});nwr[site_type~"${MOUND_RE}"](${bb}););out center tags;`
  let wait = 5000
  for (let attempt = 0; attempt < 12; attempt++) {
    const url = OVERPASS[attempt % OVERPASS.length]
    try {
      const res = await fetch(url, { method: "POST", body: new URLSearchParams({ data: q }).toString(), headers: { "user-agent": "terrain-viewer-mound-eval/1.0", "content-type": "application/x-www-form-urlencoded" }, signal: AbortSignal.timeout(120000) })
      const text = await res.text()
      if (res.ok && text.startsWith("{")) {
        return JSON.parse(text).elements.map((el) => ({
          lng: el.lon ?? el.center?.lon, lat: el.lat ?? el.center?.lat, src: "osm-overpass", id: `${el.type}/${el.id}`,
          kind: el.tags.archaeological_site ?? el.tags.site_type ?? el.tags.historic, name: el.tags.name,
        })).filter((p) => Number.isFinite(p.lng))
      }
      console.error(`  overpass ${url}: ${res.status}, retry in ${wait / 1000}s`)
    } catch (err) { console.error(`  overpass ${url}: ${err.message}`) }
    await new Promise((r) => setTimeout(r, wait))
    wait = Math.min(wait * 2, 60000)
  }
  throw new Error("Overpass unreachable")
}

/** The app's Known mounds features in a box: lib/known-mounds.ts filters
 *  through MapLibre's featureFilter, on the overlays' own PMTiles. */
async function appMounds(bbox) {
  const tsRequire = createRequire(join(ROOT, "tile-server/package.json"))
  const { featureFilter } = tsRequire("@maplibre/maplibre-gl-style-spec")
  const { PMTiles } = await import("pmtiles")
  const { VectorTile } = await import("@mapbox/vector-tile")
  const { default: Pbf } = await import("pbf")
  const { KNOWN_MOUND_SOURCES } = await import(pathToFileURL(join(ROOT, "lib/known-mounds.ts")).href)
  const lib = JSON.parse(readFileSync(join(ROOT, "lib/custom-sources.json"), "utf8")).SAMPLE_VECTOR_SOURCES
  const out = []
  for (const k of KNOWN_MOUND_SOURCES) {
    const base = lib.find((s) => s.id === k.base)
    const filter = featureFilter(k.filter(), "layers[0].filter")
    const parts = [{ url: base.url, maxzoom: base.maxzoom }, ...(base.companions ?? []).map((c) => ({ url: c.url, maxzoom: c.maxzoom }))]
    for (const part of parts) {
      const p = new PMTiles(part.url)
      const z = part.maxzoom
      const [x0, x1] = [Math.floor(lngToX(bbox[0], z)), Math.floor(lngToX(bbox[2], z))]
      const [y0, y1] = [Math.floor(latToY(bbox[3], z)), Math.floor(latToY(bbox[1], z))]
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
        const t = await p.getZxy(z, x, y)
        if (!t) continue
        const vt = new VectorTile(new Pbf(new Uint8Array(t.data)))
        for (const layer of Object.values(vt.layers)) {
          for (let i = 0; i < layer.length; i++) {
            const f = layer.feature(i)
            const geomType = ["Unknown", "Point", "LineString", "Polygon"][f.type]
            if (!filter.filter({ zoom: z }, { type: f.type, properties: f.properties, geometry: [] })) continue
            // A point, or the mean of a footprint's outer ring.
            const ring = f.loadGeometry()[0]
            const gx = ring.reduce((s, q) => s + q.x, 0) / ring.length, gy = ring.reduce((s, q) => s + q.y, 0) / ring.length
            const pt = { lng: xToLng(x + gx / layer.extent, z), lat: yToLat(y + gy / layer.extent, z) }
            if (!inBox(pt, bbox)) continue
            out.push({ ...pt, src: k.id, geom: geomType, id: String(f.properties.id ?? f.properties.qid ?? f.properties.rid ?? ""), name: String(f.properties.name ?? f.properties.label ?? "").slice(0, 120) })
          }
        }
      }
    }
  }
  return out
}

/** Merges the references into one point per mound: a point closer than
 *  `dedupM` to one already kept is the same mound (an OSM footprint and its
 *  point, a Wikidata item and its NHLE record). OSM-Overpass first: each
 *  barrow its own feature, on the mound itself. */
function mergeRefs(refs, dedupM) {
  const kept = []
  const order = ["osm-overpass", "known-mounds-osm", "known-mounds-wikidata", "known-mounds-inventories"]
  for (const r of [...refs].sort((a, b) => order.indexOf(a.src) - order.indexOf(b.src))) {
    const same = kept.find((k) => distM(k, r) < dedupM)
    if (same) same.also.push(r.src)
    else kept.push({ ...r, also: [] })
  }
  return kept
}

async function references(area) {
  mkdirSync(FIXTURES, { recursive: true })
  const file = join(FIXTURES, `${area.key}.refs.json`)
  if (existsSync(file) && !REFRESH) return JSON.parse(readFileSync(file, "utf8"))
  if (OFFLINE) throw new Error(`${file} missing and --offline`)
  console.error(`  fetching references for ${area.key}`)
  const osm = await overpassMounds(area.bbox)
  const app = await appMounds(area.bbox)
  const data = { area: area.key, bbox: area.bbox, fetched: new Date().toISOString().slice(0, 10), osm, app }
  writeFileSync(file, JSON.stringify(data, null, 0).replace(/\},\{/g, "},\n{") + "\n")
  return data
}

// ── Detection ──────────────────────────────────────────────────────────────
let A, dem
async function detect(area, demSpec, opts) {
  const { VectorTile } = await import("@mapbox/vector-tile")
  const { default: Pbf } = await import("pbf")
  const z = area.z
  const template = A.buildTellsProtocolUrl(demSpec.tiles, demSpec.encoding, demSpec.tileSize, opts)
  const [x0, x1] = [Math.floor(lngToX(area.bbox[0], z)), Math.floor(lngToX(area.bbox[2], z))]
  const [y0, y1] = [Math.floor(latToY(area.bbox[3], z)), Math.floor(latToY(area.bbox[1], z))]
  const jobs = []
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) jobs.push([x, y])
  const cands = []
  let failed = 0
  const worker = async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      const [x, y] = job
      const url = template.replace("{z}", z).replace("{x}", x).replace("{y}", y)
      try {
        const r = await A.dispatchAppTile(url, undefined, "arrayBuffer")
        const bytes = r.data instanceof Uint8Array ? r.data : new Uint8Array(r.data)
        const layer = new VectorTile(new Pbf(bytes)).layers.tells
        for (let i = 0; layer && i < layer.length; i++) {
          const f = layer.feature(i)
          const [[p]] = f.loadGeometry()
          const pt = { lng: xToLng(x + p.x / layer.extent, z), lat: yToLat(y + p.y / layer.extent, z), ...f.properties }
          if (inBox(pt, area.bbox) && !pt.pit) cands.push(pt)
        }
      } catch (err) { failed++; if (process.env.TV_DEBUG) console.error(url.slice(0, 120), err.message) }
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker))
  return { cands, tiles: (x1 - x0 + 1) * (y1 - y0 + 1), failed }
}

function score(area, refs, cands) {
  const radius = (c) => Math.max(area.matchM, (c.scaleM ?? 0) / 2)
  let tp = 0
  for (const c of cands) if (refs.some((r) => distM(r, c) <= radius(c))) tp++
  const found = refs.filter((r) => cands.some((c) => distM(r, c) <= radius(c))).length
  const km2 = areaKm2(area.bbox)
  const recall = refs.length ? found / refs.length : NaN
  const precision = cands.length ? tp / cands.length : NaN
  return { refs: refs.length, found, recall, cands: cands.length, tp, precision, fpPerKm2: (cands.length - tp) / km2, f1: recall + precision ? (2 * recall * precision) / (recall + precision) : 0 }
}

function configs(grid) {
  const out = []
  for (const [dMin, dMax] of grid.dog.diameters) for (const thr of grid.dog.thresholds) for (const edge of grid.dog.edges) {
    out.push({ label: `dog d ${dMin}-${dMax} m, thr ${thr} m, edge ${edge}`, opts: { method: "dog", polarity: "mounds", dogMinDiameterM: dMin, dogMaxDiameterM: dMax, dogThresholdM: thr, dogEdgeRatio: edge } })
  }
  for (const radius of grid.lrm.radius) for (const tellSize of grid.lrm.tellSize) for (const minRelief of grid.lrm.minRelief) {
    out.push({ label: `lrm radius ${radius} px, size ${tellSize} m, relief ${minRelief} m`, opts: { method: "lrm", polarity: "mounds", radiusPx: radius, tellSizeMeters: tellSize, minReliefMeters: minRelief, measureScale: true, vetoResolution: "coarse", blobnessMin: 0, planMin: 0, detHessianMin: 0 } })
  }
  return QUICK ? out.filter((_, i) => i % 6 === 0) : out
}

const pct = (v) => (Number.isFinite(v) ? `${Math.round(v * 100)} %` : "n/a")
const one = (v) => (Number.isFinite(v) ? v.toFixed(1) : "n/a")

// ── Main ───────────────────────────────────────────────────────────────────
const dems = await import(pathToFileURL(join(ROOT, "tile-server/dem.mjs")).href)
A = await dems.warmUp()
A.registerDerivedProtocols()
const only = opt("--area")
const results = []
for (const area of AREAS.filter((a) => !only || a.key === only)) {
  console.log(`\n## ${area.name} (${area.key})\n`)
  const r = await references(area)
  const osm = r.osm.filter((p) => inBox(p, area.bbox))
  const app = r.app.filter((p) => inBox(p, area.bbox))
  const all = mergeRefs([...osm, ...app], area.dedupM)
  const osmOnly = mergeRefs(osm, area.dedupM)
  const appOnly = mergeRefs(app, area.dedupM)
  const bySrc = {}
  for (const p of app) bySrc[p.src] = (bySrc[p.src] ?? 0) + 1
  console.log(`Source ${opt("--source") ?? area.source}, z${area.z}, ${areaKm2(area.bbox).toFixed(1)} km², match radius ${area.matchM} m.`)
  console.log(`Known mounds: ${osm.length} OSM features (Overpass, full tags; ${osmOnly.length} merged), ${app.length} app overlay features (${Object.entries(bySrc).map(([k, v]) => `${k} ${v}`).join(", ")}; ${appOnly.length} merged within ${area.dedupM} m); ${all.length} together.\n`)
  const sourceId = opt("--source") ?? area.source
  dem = await dems.resolveDem(sourceId)
  if (!dem) { console.log("source not readable here"); continue }
  console.log("| Setting | Candidates | Recall (OSM mounds) | Recall (app overlays) | Precision | FP / km² | F1 |")
  console.log("|---|---|---|---|---|---|---|")
  for (const cfg of configs(area.grid)) {
    const t0 = Date.now()
    let run = await detect(area, dem, cfg.opts)
    // Tiles a server refused (rate limit, timeout) are asked again once.
    if (run.failed) run = await detect(area, dem, cfg.opts)
    const { cands, tiles, failed } = run
    // Precision against every known mound; recall against each set, the
    // OSM one (a feature per mound, on the mound) leading where it has 10+.
    const sAll = score(area, all, cands)
    const sOsm = score(area, osmOnly, cands)
    const sApp = score(area, appOnly, cands)
    const lead = osmOnly.length >= 10 ? sOsm : sApp
    const f1 = lead.recall + sAll.precision ? (2 * lead.recall * sAll.precision) / (lead.recall + sAll.precision) : 0
    results.push({ area: area.key, source: sourceId, ...cfg, cands: cands.length, refsOsm: sOsm.refs, recallOsm: sOsm.recall, refsApp: sApp.refs, recallApp: sApp.recall, refsAll: sAll.refs, precision: sAll.precision, fpPerKm2: sAll.fpPerKm2, f1, tiles, failed, ms: Date.now() - t0 })
    console.log(`| ${cfg.label} | ${cands.length} | ${pct(sOsm.recall)} (${sOsm.found}/${sOsm.refs}) | ${pct(sApp.recall)} (${sApp.found}/${sApp.refs}) | ${pct(sAll.precision)} | ${one(sAll.fpPerKm2)} | ${f1.toFixed(2)} |${failed ? ` ${failed}/${tiles} tiles failed` : ""}`)
  }
  for (const method of ["dog", "lrm"]) {
    const best = results.filter((x) => x.area === area.key && x.opts.method === method).sort((a, b) => b.f1 - a.f1)[0]
    if (best) console.log(`\nBest F1, ${method}: ${best.label}: recall ${pct(best.recallOsm)} OSM / ${pct(best.recallApp)} app, precision ${pct(best.precision)}, ${one(best.fpPerKm2)} FP/km²`)
  }
}
mkdirSync(FIXTURES, { recursive: true })
if (opt("--out")) writeFileSync(opt("--out"), JSON.stringify(results, null, 1) + "\n")
process.exit(0)
