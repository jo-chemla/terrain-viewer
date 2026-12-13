// Benchmark of the Drawing tool's import of a large layer, before and after
// it moved off the main thread and into chunks (lib/drawing-normalize.ts,
// lib/drawing-import.worker.ts, addFeaturesInChunks in TerraDrawSystem.tsx).
// Not a test (it asserts only that both paths agree): run by hand,
//
//   node scripts/test-lib.mjs lib/drawing-import.bench.ts
//
// Synthetic layers: 50,000 points with four properties, 5,000 polygons of
// 41 vertices (a fifth of them MultiPolygons of two parts). For each:
//   before   one main-thread task: JSON.parse, turf truncate, flatten, a
//            feature per part (the old useDrawingImport), then one
//            addFeatures of everything;
//   chunked  the same features in chunks of 1,000, one addFeatures each:
//            Terra Draw's own bookkeeping makes it quadratic (see
//            lib/terra-draw-bulk.ts), shown for the record;
//   after    in the worker: JSON.parse and normalizeDrawingFeatures (off
//            the main thread); on the main thread, per chunk of 1,000: the
//            message's deserialization (structuredClone stands in for it)
//            and one addFeaturesQuietly; then one full snapshot (what the
//            final render and the atom's sync each cost once).
// Terra Draw runs headless on a stub adapter (no map): its own store,
// validation and change bookkeeping, not the MapLibre rendering.
import test from "node:test"
import assert from "node:assert/strict"
import { truncate as turfTruncate } from "@turf/truncate"
import { v4 as uuidv4 } from "uuid"
import { TerraDraw, TerraDrawPointMode, TerraDrawLineStringMode, TerraDrawPolygonMode, TerraDrawSelectMode } from "terra-draw"
import type { Feature, FeatureCollection, Geometry } from "geojson"
import { chunked, normalizeDrawingFeatures } from "./drawing-normalize"
import { DRAW_CHUNK_SIZE } from "./drawing-import-client"
import { addFeaturesQuietly } from "./terra-draw-bulk"

// ── Synthetic layers ─────────────────────────────────────────────────────────

let seed = 42
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31)
const lng = () => 2 + rnd() * 0.5 + rnd() * 1e-9
const lat = () => 48.7 + rnd() * 0.3 + rnd() * 1e-9

function points(n: number): FeatureCollection {
  const features: Feature[] = []
  for (let i = 0; i < n; i++) features.push({ type: "Feature", properties: { name: `site ${i}`, kind: i % 7 ? "mound" : "enclosure", year: 1900 + (i % 120), layerId: "from-another-session" }, geometry: { type: "Point", coordinates: [lng(), lat(), 35.123456] } })
  return { type: "FeatureCollection", features }
}
function ring(cx: number, cy: number, r: number, k: number): number[][] {
  const out: number[][] = []
  for (let j = 0; j < k; j++) { const a = (j / k) * 2 * Math.PI; out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]) }
  out.push([...out[0]])
  return out
}
function polygons(n: number): FeatureCollection {
  const features: Feature[] = []
  for (let i = 0; i < n; i++) {
    const cx = lng(), cy = lat()
    const geometry: Geometry = i % 5 === 0
      ? { type: "MultiPolygon", coordinates: [[ring(cx, cy, 0.001, 40)], [ring(cx + 0.003, cy, 0.0005, 40)]] }
      : { type: "Polygon", coordinates: [ring(cx, cy, 0.001, 40)] }
    features.push({ type: "Feature", properties: { name: `parcel ${i}`, area: rnd() * 1e4 }, geometry })
  }
  return { type: "FeatureCollection", features }
}

// ── The import as it was (useDrawingImport before 2026-12-13) ────────────────

type Single = { type: "Point" | "LineString" | "Polygon"; coordinates: unknown }
function flattenGeometry(g: Geometry | null | undefined): Single[] {
  if (!g) return []
  switch (g.type) {
    case "Point": case "LineString": case "Polygon": return [g]
    case "MultiPoint": return g.coordinates.map((c) => ({ type: "Point" as const, coordinates: c }))
    case "MultiLineString": return g.coordinates.map((c) => ({ type: "LineString" as const, coordinates: c }))
    case "MultiPolygon": return g.coordinates.map((c) => ({ type: "Polygon" as const, coordinates: c }))
    case "GeometryCollection": return g.geometries.flatMap(flattenGeometry)
    default: return []
  }
}
type Nested = number[] | Nested[]
const to2D = (c: Nested): Nested => (typeof c[0] === "number" ? (c as number[]).slice(0, 2) : (c as Nested[]).map(to2D))
const MODE: Record<string, string> = { Point: "point", LineString: "linestring", Polygon: "polygon" }
function oldNormalize(geojson: FeatureCollection, layerId: string) {
  const truncated = turfTruncate(geojson, { precision: 6, coordinates: 2 })
  const flat = truncated.features.flatMap((f) => (f?.geometry ? flattenGeometry(f.geometry).map((geometry) => ({ ...f, geometry, properties: f.properties ?? {} })) : []))
  return flat.filter((f) => f?.geometry).map((f) => {
    const { layerId: _l, ...rest } = f.properties as Record<string, unknown>
    return { type: "Feature" as const, id: uuidv4(), geometry: { ...f.geometry, coordinates: to2D(f.geometry.coordinates as Nested) }, properties: { ...rest, layerId, mode: MODE[f.geometry.type] } }
  })
}

// ── Headless Terra Draw ──────────────────────────────────────────────────────

function headlessDraw(): TerraDraw {
  const adapter = {
    register(cb: { onReady?: () => void }) { cb.onReady?.() },
    unregister() {}, render() {}, clear() {},
    getCoordinatePrecision: () => 9,
    project: () => ({ x: 0, y: 0 }), unproject: () => ({ lng: 0, lat: 0 }),
    getLngLatFromEvent: () => ({ lng: 0, lat: 0 }), getMapEventElement: () => ({}),
    setCursor() {}, setDraggability() {}, setDoubleClickToZoom() {},
  }
  const draw = new TerraDraw({ adapter: adapter as never, modes: [new TerraDrawSelectMode(), new TerraDrawPointMode(), new TerraDrawLineStringMode(), new TerraDrawPolygonMode()] })
  draw.start()
  return draw
}

const now = () => performance.now()
const ms = (v: number) => `${v.toFixed(0)} ms`.padStart(9)

function bench(label: string, fc: FeatureCollection) {
  const bytes = new TextEncoder().encode(JSON.stringify(fc))
  const text = () => new TextDecoder().decode(bytes)

  // Before: one task.
  let t = now()
  const oldFeatures = oldNormalize(JSON.parse(text()), "L")
  const oldParse = now() - t
  const before = headlessDraw()
  t = now()
  before.addFeatures(oldFeatures as never)
  const oldAdd = now() - t
  const oldStored = before.getSnapshot().length
  before.stop()

  // After: parse and normalize (worker), then the chunks on the main thread.
  t = now()
  const { features } = normalizeDrawingFeatures(JSON.parse(text()), "L", uuidv4)
  const newParse = now() - t
  const chunks = chunked(features, DRAW_CHUNK_SIZE)

  // Chunked, Terra Draw's addFeatures as it is.
  const plain = headlessDraw()
  let plainLongest = 0, plainTotal = 0
  for (const c of structuredClone(chunks)) {
    const t0 = now()
    plain.addFeatures(c as never)
    const d = now() - t0
    plainLongest = Math.max(plainLongest, d); plainTotal += d
  }
  plain.stop()

  const after = headlessDraw()
  let longest = 0, mainTotal = 0, longestAdd = 0
  for (const c of chunks) {
    const t0 = now()
    const received = structuredClone(c)
    const t1 = now()
    addFeaturesQuietly(after, received as never)
    const t2 = now()
    longest = Math.max(longest, t2 - t0)
    longestAdd = Math.max(longestAdd, t2 - t1)
    mainTotal += t2 - t0
  }
  t = now()
  const newStored = after.getSnapshot().length
  const snapshot = now() - t
  after.stop()

  assert.equal(features.length, oldFeatures.length, `${label}: both paths give the same features`)
  assert.equal(newStored, oldStored, `${label}: Terra Draw keeps the same`)
  assert.deepEqual(features.slice(0, 50).map((f) => f.geometry), oldFeatures.slice(0, 50).map((f) => f.geometry), `${label}: same geometry`)
  assert.deepEqual(features.slice(0, 50).map((f) => f.properties), oldFeatures.slice(0, 50).map((f) => f.properties), `${label}: same properties`)

  console.log(`\n${label}: ${(bytes.length / 1e6).toFixed(1)} MB of GeoJSON, ${features.length} features in Terra Draw (${chunks.length} chunks of ${DRAW_CHUNK_SIZE})`)
  console.log(`  before  main thread, one task:        parse + normalize ${ms(oldParse)}  + addFeatures ${ms(oldAdd)}  = ${ms(oldParse + oldAdd)} blocked`)
  console.log(`  chunked addFeatures as is, ${chunks.length} tasks:      longest ${ms(plainLongest)}, all of them ${ms(plainTotal)}`)
  console.log(`  after   worker (off the main thread): parse + normalize ${ms(newParse)}`)
  console.log(`          main thread, ${chunks.length} tasks:           longest ${ms(longest)} (addFeaturesQuietly ${ms(longestAdd)}), all of them ${ms(mainTotal)}`)
  console.log(`          then once: a full snapshot        ${ms(snapshot)} (the final render's copy, and the atom's)`)
  return { oldBlocked: oldParse + oldAdd, longest: Math.max(longest, snapshot) }
}

test("drawing import: 50,000 points and 5,000 polygons, before and after", () => {
  const p = bench("50,000 points", points(50_000))
  const g = bench("5,000 polygons (6,000 parts)", polygons(5_000))
  // The longest main-thread task is a fraction of the one-task import.
  assert.ok(p.longest < p.oldBlocked && g.longest < g.oldBlocked)
})
