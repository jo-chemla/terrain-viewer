import test from "node:test"
import assert from "node:assert/strict"
import { TerraDraw, TerraDrawPointMode, TerraDrawLineStringMode, TerraDrawPolygonMode, TerraDrawSelectMode } from "terra-draw"
import { chunked, featuresBbox, normalizeDrawingFeatures, singleRing } from "./drawing-normalize"
import { prepareDrawingFeatures, prepareStoredLayer, DRAW_CHUNK_SIZE } from "./drawing-import-client"
import { addFeaturesInChunks, addFeaturesQuietly } from "./terra-draw-bulk"
import { v4 as uuidv4 } from "uuid"

let n = 0
const ids = () => `id-${++n}`

test("normalize: parts split, 2D, 6 decimals, the file's layerId replaced, a mode each, in order", () => {
  n = 0
  const { features, bbox } = normalizeDrawingFeatures({
    type: "FeatureCollection",
    features: [
      { type: "Feature", properties: { name: "a", layerId: "old-session" }, geometry: { type: "Point", coordinates: [2.123456789, 48.987654321, 35] } },
      { type: "Feature", properties: null, geometry: null as never },
      { type: "Feature", properties: { name: "b" }, geometry: { type: "MultiLineString", coordinates: [[[0, 0], [1, 1]], [[2, 2], [3, 3]]] } },
      { type: "Feature", properties: { name: "c" }, geometry: { type: "GeometryCollection", geometries: [{ type: "Point", coordinates: [5, 5] }, { type: "MultiPolygon", coordinates: [[[[0, 0], [1, 0], [1, 1], [0, 0]]]] }] } },
    ],
  }, "L", ids)
  assert.deepEqual(features.map((f) => [f.id, f.geometry.type, f.properties.mode, f.properties.name]), [
    ["id-1", "Point", "point", "a"], ["id-2", "LineString", "linestring", "b"], ["id-3", "LineString", "linestring", "b"],
    ["id-4", "Point", "point", "c"], ["id-5", "Polygon", "polygon", "c"],
  ])
  assert.deepEqual(features[0].geometry.coordinates, [2.123457, 48.987654])
  assert.ok(features.every((f) => f.properties.layerId === "L"))
  assert.deepEqual(bbox, [0, 0, 5, 48.987654])
  // A bare Feature; not GeoJSON at all.
  assert.equal(normalizeDrawingFeatures({ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [1, 2] } }, "L", ids).features.length, 1)
  assert.throws(() => normalizeDrawingFeatures({ bookmarks: [] } as never, "L", ids), /doesn't look like GeoJSON/)
  assert.equal(normalizeDrawingFeatures({ type: "FeatureCollection", features: [] }, "L", ids).bbox, null)
})

test("chunked keeps the order; a stored layer's bbox", () => {
  assert.deepEqual(chunked([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]])
  assert.deepEqual(chunked([], 2), [])
  assert.deepEqual(featuresBbox([{ geometry: { coordinates: [[[1, 2], [3, -4]]] } }, { geometry: null }]), [1, -4, 3, 2])
})

test("prepare without a Worker: parsed and normalized here, in chunks; a stored layer read back", async () => {
  const fc = { type: "FeatureCollection", features: Array.from({ length: DRAW_CHUNK_SIZE + 5 }, (_, i) => ({ type: "Feature", properties: { i }, geometry: { type: "Point", coordinates: [i / 1000, 0] } })) }
  const data = new TextEncoder().encode(JSON.stringify(fc)).buffer as ArrayBuffer
  const p = await prepareDrawingFeatures({ data, format: "geojson" }, "L")
  assert.equal(p.where, "main")
  assert.equal(p.count, DRAW_CHUNK_SIZE + 5)
  assert.deepEqual(p.chunks.map((c) => c.length), [DRAW_CHUNK_SIZE, 5])
  assert.equal(p.chunks[1][4].properties.i, DRAW_CHUNK_SIZE + 4)
  const csv = await prepareDrawingFeatures({ data: new TextEncoder().encode("lat,lon,name\n48.1,2.2,x\n").buffer as ArrayBuffer, format: "csv" }, "L")
  assert.deepEqual(csv.chunks[0][0].geometry.coordinates, [2.2, 48.1])
  await assert.rejects(prepareDrawingFeatures({ data: new TextEncoder().encode('{"bookmarks":1}').buffer as ArrayBuffer, format: "geojson" }, "L"), /not GeoJSON/)
  const stored = await prepareStoredLayer(new Blob([JSON.stringify(p.chunks.flat())]))
  assert.equal(stored!.count, p.count)
  assert.equal(await prepareStoredLayer(new Blob(["{}"])), null)
})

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

test("chunks into Terra Draw: every feature, in order, with its id; the store's copy put back", async () => {
  const fc = { type: "FeatureCollection" as const, features: Array.from({ length: 2500 }, (_, i) => ({ type: "Feature" as const, properties: { i }, geometry: { type: "Point" as const, coordinates: [i / 1e4, 1] } })) }
  // Terra Draw takes uuids only (its default id strategy).
  const { features } = normalizeDrawingFeatures(fc, "L", uuidv4)
  const draw = headlessDraw()
  const store = (draw as unknown as { _store: { copyAll: () => unknown[] } })._store
  const copyAll = store.copyAll
  const progress: number[] = []
  const seen: string[] = []
  draw.on("change", (_ids, type) => { seen.push(type); assert.equal(draw.getSnapshot().length, 0, "the snapshot reads empty inside a quiet call") })
  let wrapped = 0
  const r = await addFeaturesInChunks(draw, chunked(features, 1000) as never, { onProgress: (d) => progress.push(d), wrap: (add) => { wrapped++; return add() }, yieldFn: async () => {} })
  assert.deepEqual(r && [r.added, r.refused], [2500, 0])
  assert.deepEqual(progress, [1000, 2000, 2500])
  assert.equal(wrapped, 3)
  assert.deepEqual(seen, ["create", "create", "create"])
  assert.equal(store.copyAll, copyAll, "copyAll is Terra Draw's own again")
  const snap = draw.getSnapshot()
  assert.deepEqual(snap.map((f) => f.id), features.map((f) => f.id))
  // An invalid feature is refused and counted, the rest goes in.
  const bad = { type: "Feature", id: uuidv4(), geometry: { type: "Polygon", coordinates: [[[0, 0], [1, 1]]] }, properties: { mode: "polygon", layerId: "L" } }
  const r2 = await addFeaturesQuietly(draw, [bad] as never)
  assert.equal(r2[0].valid, false)
  // Stopped half way: what was added stays, the rest is not tried.
  const draw2 = headlessDraw()
  let calls = 0
  await assert.rejects(addFeaturesInChunks(draw2, chunked(features, 1000) as never, { isCurrent: () => ++calls < 2, yieldFn: async () => {} }), /reset while loading/)
  assert.equal(draw2.getSnapshot().length, 1000)
  draw.stop(); draw2.stop()
})

test("a polygon with holes becomes one ring of the same area (Terra Draw refuses holes)", () => {
  const area = (ring: number[][]) => ring.slice(1).reduce((a, p, i) => a + (ring[i][0] * p[1] - p[0] * ring[i][1]) / 2, 0)
  const outer = [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]
  const holeA = [[2, 2], [2, 4], [4, 4], [4, 2], [2, 2]], holeB = [[6, 6], [6, 8], [8, 8], [8, 6], [6, 6]]
  assert.deepEqual(singleRing([outer]), [outer])
  const [ring, ...rest] = singleRing([outer, holeA, holeB])
  assert.equal(rest.length, 0)
  assert.deepEqual(ring[0], ring[ring.length - 1])
  assert.equal(area(ring), 100 - 4 - 4)
  // Every corner of every ring is still there, the cut walked both ways.
  assert.equal(ring.length, 4 + 2 * (4 + 2) + 1)
  const { features } = normalizeDrawingFeatures({ type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [outer, holeA] } }, "L", () => "id")
  assert.equal((features[0].geometry.coordinates as number[][][]).length, 1)
})
