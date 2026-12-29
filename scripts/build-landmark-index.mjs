#!/usr/bin/env node
// Builds lib/landmark-index.json, what the Landmarks need to merge two catalogs with Open
// Landmarks (lib/landmark-sources.ts) and neither server gives:
//
//   - Barrelman Landmarks (landmarks.barrelman.dev, CC0): the outline of the buildings each model
//     replaces. Its own site publishes none; the project keeps them in its repository
//     (web/replacement-footprints.json, from OpenStreetMap, ODbL). Simplified here.
//   - Codriver 3D assets (3d-assets.codriver.io, models CC BY 4.0): the list itself (place, size,
//     files: the server's own catalog is 8 MB), and an outline drawn from each model: its far
//     version seen from above, without what stays under 2.5 m (squares, lawns, steps). For a
//     bridge, only what stands on the ground (piers, towers), never the deck: the buildings
//     under it stay.
//
// The models themselves are never copied: the app reads them from the two servers.
//
//   node scripts/build-landmark-index.mjs            (about 80 MB of models, kept in .cache/landmark-index)
//   node scripts/build-landmark-index.mjs --refresh  (asks both servers again)
//
// Outlines are written as polylines in Google's encoding, in steps of 0.000005 degree (about
// 0.5 m), one string per polygon (outer ring, then holes, separated by a space).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { Vector3 } from "three"
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js"
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js"
import { encodePolygons, MIN_HOLE_M2, ringArea, silhouette, simplify, toLngLat, toMetres, TOLERANCE_M } from "./landmark-outline.mjs"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const OUT = join(ROOT, "lib/landmark-index.json")
const CACHE = join(ROOT, ".cache/landmark-index")
const REFRESH = process.argv.includes("--refresh")
const BARRELMAN = "https://landmarks.barrelman.dev"
const BARRELMAN_OUTLINES = "https://raw.githubusercontent.com/alexwohlbruck/landmarks/HEAD/web/replacement-footprints.json"
const CODRIVER = "https://3d-assets.codriver.io"
/** Over this, the build says so and still writes: both catalogs grow (Barrelman by about 300 models a
 *  week in December 2026), and an index left stale costs more than a larger one, since a model
 *  without an outline hides the middle of its rectangle. */
const WARN_KB = 600
/** What stops the build: more bytes per model than the encoding should give (127 on 2026-12-29),
 *  i.e. a simplification or an encoding that went wrong, not a catalog that grew. */
const MAX_BYTES_PER_MODEL = 140
const CODRIVER_FIELDS = ["id", "name", "folder", "anchor", "bounds", "height", "bytes", "outline"] // the same order in lib/landmark-sources.ts

async function fetched(url, file, revive) {
  const path = join(CACHE, file)
  if (existsSync(path) && !(REFRESH && revive)) return readFileSync(path)
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = Buffer.from(await res.arrayBuffer())
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, data)
      return data
    } catch (err) {
      if (attempt >= 3) throw new Error(`${url}: ${err.message}`)
      await new Promise((r) => setTimeout(r, 800 * (attempt + 1)))
    }
  }
}
const json = async (url, file) => JSON.parse((await fetched(url, file, true)).toString("utf8"))

async function pool(items, n, job) {
  const out = []
  let next = 0
  await Promise.all(Array.from({ length: n }, async () => {
    while (next < items.length) { const i = next++; out[i] = await job(items[i]) }
  }))
  return out
}


const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
/** Every triangle of a model, nine numbers each (x east, y up, z south). */
async function trianglesOf(glb) {
  const { scene } = await loader.parseAsync(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength), "")
  scene.updateMatrixWorld(true)
  const out = [], v = new Vector3()
  scene.traverse((o) => {
    if (!o.isMesh) return
    const pos = o.geometry.attributes.position, index = o.geometry.index
    const n = index ? index.count : pos.count
    for (let i = 0; i + 2 < n; i += 3) {
      const t = []
      for (let k = 0; k < 3; k++) { v.fromBufferAttribute(pos, index ? index.getX(i + k) : i + k).applyMatrix4(o.matrixWorld); t.push(v.x, v.y, v.z) }
      out.push(t)
    }
  })
  return out
}


// --- The two catalogs ----------------------------------------------------------------------

async function barrelman() {
  const pointer = await json(`${BARRELMAN}/api/v1/latest.json`, "barrelman/latest.json")
  const catalogue = await json(`${BARRELMAN}${pointer.catalogue}`, "barrelman/catalogue.json")
  const { assets } = await json(`${BARRELMAN}${catalogue.assets}`, "barrelman/assets.json")
  const outlines = await json(BARRELMAN_OUTLINES, "barrelman/outlines.json")
  const out = {}
  let drawn = 0, holesDropped = 0
  await pool(assets, 8, async (a) => {
    // A hole under MIN_HOLE_M2 is left out: the app fills it anyway (withoutSmallHoles in
    // lib/landmark-sources.ts), so it only made the index larger. Judged on the ring as published.
    let polygons = (outlines.assets[a.id] ?? []).map((rings) => rings.map((r) => r.slice(0, -1).map((p) => toMetres(a.anchor, p)))
      .filter((r, i) => { if (i === 0 || Math.abs(ringArea(r)) >= MIN_HOLE_M2) return true; holesDropped++; return false })
      .map((r) => simplify(r, TOLERANCE_M)).filter((r) => r.length >= 3)).filter((p) => p.length)
    if (!polygons.length && outlines.refs[a.id]) {
      // It replaces something OpenStreetMap has no building outline for (a bridge, a stadium): from the model.
      const { url } = a.lods.low
      polygons = silhouette(await trianglesOf(await fetched(BARRELMAN + url, `barrelman${url}`)), a.type === "bridge")
      drawn++
    }
    if (polygons.length) out[a.id] = encodePolygons(polygons.map((rings) => rings.map((r) => r.map((p) => toLngLat(a.anchor, p)))))
  })
  const sorted = Object.fromEntries(Object.keys(out).sort().map((k) => [k, out[k]]))
  console.log(`Barrelman: ${assets.length} models, ${Object.keys(out).length} with an outline (${drawn} drawn from the model), ${assets.length - Object.keys(out).length} that replace no building, ${holesDropped} holes under ${MIN_HOLE_M2} m2 left out`)
  return { release: pointer.release, count: assets.length, outlines: sorted }
}

async function codriver() {
  const { assets } = await json(`${CODRIVER}/asset-catalog.json`, "codriver/asset-catalog.json")
  // Parts of a bridge that is also there whole: never both.
  const whole = assets.filter((a) => a.model && a.status === "ready" && !a.parent)
  const odd = whole.filter((a) => a.model.license !== "CC-BY-4.0")
  if (odd.length) throw new Error(`Codriver: a model with another licence: ${odd.map((a) => a.id).join(", ")}`)
  const models = await pool(whole, 8, async (a) => {
    const { near, far } = a.model.assets, anchor = a.model.origin
    const triangles = await trianglesOf(await fetched(CODRIVER + far.url, `codriver${far.url}`))
    const polygons = silhouette(triangles, a.kind === "bridge")
    const { min, max } = far.bounds ?? near.bounds ?? boundsOf(triangles)
    const [w, s] = toLngLat(anchor, [min[0], -max[2]]), [e, n] = toLngLat(anchor, [max[0], -min[2]])
    const folder = near.url.split("/")[2]
    if (near.url !== `/models/${folder}/${a.id}-near.glb` || far.url !== `/models/${folder}/${a.id}-far.glb`) throw new Error(`Codriver: an unexpected address, ${near.url}`)
    const round = (v) => Math.round(v * 1e6) / 1e6
    return {
      id: a.id, name: a.name, folder, anchor: anchor.map(round), bounds: [w, s, e, n].map(round), height: Math.ceil(max[1]), bytes: [far.bytes, near.bytes],
      outline: encodePolygons(polygons.map((rings) => rings.map((r) => r.map((p) => toLngLat(anchor, p))))),
    }
  })
  models.sort((a, b) => (a.id < b.id ? -1 : 1))
  console.log(`Codriver: ${models.length} models, ${models.filter((m) => m.outline.length).length} with an outline`)
  // A row per model, in the order of CODRIVER_FIELDS, the folder as its place in `folders`: the
  // eight names repeated 675 times were 48 KB of the file.
  const folders = [...new Set(models.map((m) => m.folder))].sort()
  return { count: models.length, fields: CODRIVER_FIELDS, folders, models: models.map((m) => CODRIVER_FIELDS.map((f) => (f === "folder" ? folders.indexOf(m.folder) : m[f]))) }
}

function boundsOf(triangles) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
  for (const t of triangles) t.forEach((v, i) => { min[i % 3] = Math.min(min[i % 3], v); max[i % 3] = Math.max(max[i % 3], v) })
  return { min, max }
}

const index = {
  note: "Built by scripts/build-landmark-index.mjs. Outlines: Barrelman's and Codriver's positions come from OpenStreetMap, © OpenStreetMap contributors, ODbL 1.0.",
  built: new Date().toISOString().slice(0, 10),
  barrelman: await barrelman(),
  codriver: await codriver(),
}
// One model a line: a rebuild is readable in a diff.
const { outlines, ...b } = index.barrelman, { models, ...c } = index.codriver
const text = `{"note":${JSON.stringify(index.note)},"built":"${index.built}",
"barrelman":{${JSON.stringify(b).slice(1, -1)},"outlines":{
${Object.entries(outlines).map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`).join(",\n")}}},
"codriver":{${JSON.stringify(c).slice(1, -1)},"models":[
${models.map((m) => JSON.stringify(m)).join(",\n")}]}}
`
JSON.parse(text)
const kb = Math.round(Buffer.byteLength(text) / 1000)
console.log(`lib/landmark-index.json: ${kb} KB`)
const perModel = Math.round(Buffer.byteLength(text) / (index.barrelman.count + index.codriver.count))
console.log(`${perModel} bytes per model (limit ${MAX_BYTES_PER_MODEL})`)
if (perModel > MAX_BYTES_PER_MODEL) throw new Error(`${perModel} bytes per model, over ${MAX_BYTES_PER_MODEL}: look at what grew (holes, simplification, a new field) before raising it`)
if (kb > WARN_KB) console.warn(`WARNING: over ${WARN_KB} KB. Written all the same; see WARN_KB.`)
writeFileSync(OUT, text)
