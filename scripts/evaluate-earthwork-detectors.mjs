#!/usr/bin/env node
// Measures the detectors of closed earthworks (scripts/earthwork-detectors.mjs)
// on the labelled places of scripts/earthwork-ground-truth.json: how many
// known works are found, at what rank among the shapes of their box, and how
// many other shapes come out per km², on the boxes of known works and on
// boxes of ground with no known work.
//
//   node scripts/evaluate-earthwork-detectors.mjs --service http://localhost:3400
//   node scripts/evaluate-earthwork-detectors.mjs --role test --json out.json
//   node scripts/evaluate-earthwork-detectors.mjs --fit        # the score's weights, from the tuning half
//
// Options (defaults in brackets):
//   --cache dir        where the heights of each box are kept [.cache/earthwork-ground-truth]
//   --service url      a running tile service, asked for the boxes that are not in the cache
//                      (cd tile-server && node build.mjs && PORT=3400 node server.mjs); one request at a time
//   --role tuning|test|all   the half to measure [all]
//   --ids a,b          some places only
//   --min-height 0.07  how far a bank or a ditch must stand out, metres
//   --max-size 200     the widest work looked for, metres
//   --fit              fit the score's weights on the tuning half and print them (SCORE_WEIGHTS)
//   --json file        every answer, per place
//
// A known work counts as found when a shape's centre is within 30% of the
// work's size (10 m at least) of its centre and its size within 0.5 and 1.6
// times the work's. A place can hold companion works (`also`): any of them
// counts. Shapes within 0.8 size of a known work that do not match it are
// parts of it: they are not counted as other shapes when fitting.
//
// The split into a tuning half and a test half is in the file and is not to
// be changed: thresholds and weights are set on the tuning half only.
import { existsSync } from "node:fs"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { detectEarthworks, scoreInputs, SCORE_FEATURES } from "./earthwork-detectors.mjs"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const require = createRequire(join(ROOT, "package.json"))
const EARTH = 40075016.686
const mercY = (la) => (1 - Math.asinh(Math.tan((la * Math.PI) / 180)) / Math.PI) / 2

/** The lon/lat box of `m` metres around a point, and its size in pixels at `res` metres. */
export function boxAround(lat, lng, m, res = 1) {
  const dLat = m / 2 / 111320, dLng = dLat / Math.cos((lat * Math.PI) / 180)
  const bbox = [lng - dLng, lat - dLat, lng + dLng, lat + dLat].map((v) => Math.round(v * 1e6) / 1e6)
  const width = Math.round((((bbox[2] - bbox[0]) / 360) * EARTH * Math.cos((lat * Math.PI) / 180)) / res)
  return { bbox, width, height: Math.round((width * (mercY(bbox[1]) - mercY(bbox[3]))) / ((bbox[2] - bbox[0]) / 360)) }
}

/** 1: the shape is the known work (or a companion); -1: a part of it; 0: another shape.
 *  `shape` and the works are in pixels of the box (x, y) and metres (sizeM). */
export function matchOf(shape, works, pixelM) {
  let part = false
  for (const t of works) {
    const d = Math.hypot(shape.x - t.x, shape.y - t.y) * pixelM
    if (d <= Math.max(10, 0.3 * t.sizeM) && shape.sizeM >= 0.5 * t.sizeM && shape.sizeM <= 1.6 * t.sizeM) return 1
    if (d <= 0.8 * t.sizeM) part = true
  }
  return part ? -1 : 0
}

/** Logistic weights of the score from labelled tracks ({ x: inputs, y: 0 | 1, site, weight }):
 *  each known work counts once, whatever the number of tracks on it, and the
 *  other tracks together weigh as much as the works. */
export function fitScore(rows, { l2 = 0.002, steps = 6000 } = {}) {
  const perSite = {}
  for (const r of rows) if (r.y) perSite[r.site] = (perSite[r.site] || 0) + 1
  const nPos = Object.keys(perSite).length
  const negWeight = rows.reduce((a, r) => a + (r.y ? 0 : r.weight ?? 1), 0)
  const wt = rows.map((r) => (r.y ? 1 / perSite[r.site] : ((r.weight ?? 1) * nPos) / negWeight))
  const D = rows[0].x.length, w = new Array(D).fill(0)
  for (let it = 0; it < steps; it++) {
    const g = new Array(D).fill(0)
    for (let i = 0; i < rows.length; i++) {
      let z = 0
      for (let d = 0; d < D; d++) z += w[d] * rows[i].x[d]
      const p = 1 / (1 + Math.exp(-z))
      for (let d = 0; d < D; d++) g[d] += wt[i] * (p - rows[i].y) * rows[i].x[d]
    }
    for (let d = 0; d < D; d++) w[d] -= (0.5 / nPos) * (g[d] + (d ? l2 * nPos * w[d] : 0))
  }
  return w
}

async function heightsOf(place, o, GeoTIFF) {
  const meta = join(o.cache, `${place.id}.json`), raw = join(o.cache, `${place.id}.f32`)
  if (existsSync(meta) && existsSync(raw)) {
    const m = JSON.parse(await readFile(meta, "utf8")), b = await readFile(raw)
    return { ...m, heights: new Float32Array(b.buffer, b.byteOffset, b.length / 4) }
  }
  if (!o.service) throw new Error(`${place.id} is not in ${o.cache}: give --service <tile service> to fetch it`)
  const centre = place.box ?? place, res = 1
  const { bbox, width, height } = boxAround(centre.lat, centre.lng, place.boxM ?? 500, res)
  let best = null
  // A box with holes is asked again one pixel wider: the service keeps what it answered under the size asked.
  for (let t = 0; t < 3 && !(best?.valid >= 0.98); t++) {
    const r = await fetch(`${o.service}/bbox/${bbox.join(",")}/${width + t}x${height}.tif?terrainSource=${encodeURIComponent(place.terrain)}&modes=elevation`, { signal: AbortSignal.timeout(600000) })
    if (!r.ok) throw new Error(`${place.id}: ${r.status} ${(await r.text()).slice(0, 160)}`)
    const image = await (await GeoTIFF.fromArrayBuffer(await r.arrayBuffer())).getImage(), nodata = image.getGDALNoData()
    const [band] = await image.readRasters({ width, height, resampleMethod: "nearest" })
    const heights = Float32Array.from(band)
    let valid = 0
    for (let k = 0; k < heights.length; k++) { if (!Number.isFinite(heights[k]) || heights[k] === nodata) heights[k] = NaN; else valid++ }
    if (!best || valid / heights.length > best.valid) best = { heights, valid: valid / heights.length }
  }
  await writeFile(raw, Buffer.from(best.heights.buffer))
  await writeFile(meta, JSON.stringify({ id: place.id, bbox, width, height, res, valid: best.valid }))
  return { bbox, width, height, res, ...best }
}

const sum = (a) => a.reduce((x, y) => x + y, 0)

async function main() {
  const o = { cache: join(ROOT, ".cache", "earthwork-ground-truth"), role: "all", "min-height": 0.07, "max-size": 200 }
  const argv = process.argv.slice(2)
  for (let i = 0; i < argv.length; i++) { const m = /^--([a-z-]+)(?:=(.*))?$/.exec(argv[i]); if (!m) throw new Error(`unexpected argument ${argv[i]}`); o[m[1]] = m[1] === "fit" ? true : m[2] ?? argv[++i] }
  o.cache = resolve(o.cache)
  await mkdir(o.cache, { recursive: true })
  const GeoTIFF = require("geotiff")
  const truth = JSON.parse(await readFile(join(ROOT, "scripts", "earthwork-ground-truth.json"), "utf8"))
  const only = o.ids ? String(o.ids).split(",") : null
  const places = [...truth.sites, ...truth.negatives.map((n) => ({ ...n, negative: true }))].filter((p) => (o.fit ? p.role === "tuning" : o.role === "all" || p.role === o.role) && (!only || only.includes(p.id)))
  const rows = [], tracks = []
  for (const p of places) {
    const m = await heightsOf(p, o, GeoTIFF)
    const px = (t) => ({ x: ((t.lng - m.bbox[0]) / (m.bbox[2] - m.bbox[0])) * m.width, y: ((mercY(t.lat) - mercY(m.bbox[3])) / (mercY(m.bbox[1]) - mercY(m.bbox[3]))) * m.height, sizeM: t.sizeM })
    const works = p.negative || p.closed === false ? [] : [p, ...(p.also ?? [])].map(px)
    const t0 = Date.now()
    const found = detectEarthworks(m.heights, m.width, m.height, m.res, { minHeightM: Number(o["min-height"]), maxSizeM: Number(o["max-size"]), features: true, dedupe: !o.fit })
    const seconds = (Date.now() - t0) / 1000
    if (o.fit) {
      // Of the tracks on a known work, the fullest fifth stand for it (the
      // others are scans from off its centre); every other track is kept,
      // but the ones on a part of a work, which are neither.
      const on = []
      for (const c of found) { const y = matchOf(c, works, m.res); if (y === 1) on.push(c); else if (y === 0) tracks.push({ x: scoreInputs(c), y, site: p.id }) }
      on.sort((a, b) => b.completeness * b.dominance - a.completeness * a.dominance)
      for (const c of on.slice(0, Math.max(3, Math.ceil(on.length / 5)))) tracks.push({ x: scoreInputs(c), y: 1, site: p.id })
      console.log(`${p.id}: ${found.length} tracks`)
      continue
    }
    const rank = found.findIndex((c) => matchOf(c, works, m.res) === 1) + 1
    const hit = rank ? found[rank - 1] : null
    rows.push({ p, found, hit, rank, km2: (m.width * m.height * m.res * m.res) / 1e6, seconds })
    const what = p.negative ? `${found.length} shapes` : !works.length ? `nothing closed to find, ${found.length} shapes` : hit ? `found: rank ${rank} of ${found.length}, ${hit.kind}, ${hit.polarity}, ${hit.sizeM} m, score ${hit.score}` : `missed (${found.length} shapes)`
    console.log(`${p.id.padEnd(20)} ${p.role.padEnd(7)} ${(p.class ?? p.kind).padEnd(18)} ${what}  [${p.sizeM ?? ""}${p.faint ? " faint" : ""}] ${seconds.toFixed(0)} s`)
  }
  if (o.fit) {
    const w = fitScore(tracks)
    console.log(`${new Set(tracks.filter((t) => t.y).map((t) => t.site)).size} works, ${tracks.filter((t) => !t.y).length} other tracks kept`)
    console.log(SCORE_FEATURES.map((n, i) => `${n} ${w[i].toFixed(2)}`).join(", "))
    console.log(`export const SCORE_WEIGHTS = [${w.map((v) => v.toFixed(2)).join(", ")}]`)
    return
  }
  for (const role of ["tuning", "test"]) {
    const R = rows.filter((r) => r.p.role === role)
    if (!R.length) continue
    const works = R.filter((r) => !r.p.negative && r.p.closed !== false), boxes = R.filter((r) => !r.p.negative), empty = R.filter((r) => r.p.negative)
    const perKm2 = (list, t = 0) => { const area = sum(list.map((r) => r.km2)); return area ? sum(list.map((r) => r.found.filter((c) => c.score >= t).length - (r.hit && r.hit.score >= t ? 1 : 0))) / area : NaN }
    console.log(`\n${role}: ${works.filter((r) => r.hit).length} of ${works.length} closed works found, ${works.filter((r) => r.hit && r.rank <= 3).length} among the first three shapes of their box`)
    for (const c of [...new Set(works.map((r) => r.p.class))]) { const W = works.filter((r) => r.p.class === c); console.log(`  ${c.padEnd(12)} ${W.filter((r) => r.hit).length} of ${W.length}`) }
    const faint = works.filter((r) => r.p.faint)
    if (faint.length) console.log(`  (faint ones  ${faint.filter((r) => r.hit).length} of ${faint.length})`)
    console.log(`  other shapes: ${perKm2(boxes).toFixed(0)} per km² on the ${sum(boxes.map((r) => r.km2)).toFixed(2)} km² of the known places, ${perKm2(empty).toFixed(0)} per km² on the ${sum(empty.map((r) => r.km2)).toFixed(2)} km² of ground with no known work`)
    for (const t of [0.3, 0.5, 0.7, 0.8, 0.9, 0.95]) console.log(`  at a score of ${t} or above: ${works.filter((r) => r.hit && r.hit.score >= t).length} of ${works.length} found, ${perKm2(boxes, t).toFixed(1)} and ${perKm2(empty, t).toFixed(1)} other shapes per km²`)
    for (const k of [...new Set(empty.map((r) => r.p.kind))]) { const E = empty.filter((r) => r.p.kind === k); console.log(`  ${k.padEnd(20)} ${perKm2(E).toFixed(0)} per km², ${perKm2(E, 0.7).toFixed(1)} at 0.7 or above, ${perKm2(E, 0.9).toFixed(1)} at 0.9 or above`) }
  }
  console.log(`\n${sum(rows.map((r) => r.seconds)).toFixed(0)} s of detection on ${sum(rows.map((r) => r.km2)).toFixed(2)} km²`)
  if (o.json) await writeFile(o.json, JSON.stringify(rows.map((r) => ({ id: r.p.id, role: r.p.role, rank: r.rank, km2: r.km2, seconds: r.seconds, found: r.found }))))
}

if (/evaluate-earthwork-detectors\.mjs$/.test(process.argv[1] ?? "") && import.meta.url === pathToFileURL(process.argv[1]).href) await main().catch((e) => { console.error(e.message); process.exit(1) })
