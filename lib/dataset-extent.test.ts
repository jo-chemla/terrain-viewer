// node scripts/test-lib.mjs lib/dataset-extent.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import type { VectorSourceEntry } from "./source-schema"
import { geojsonBounds, geometriesBounds, resetDatasetExtents, styleBounds, vectorDatasetExtent, vectorZoomTarget, WORLD_BBOX } from "./dataset-extent"
import { findVectorSource } from "./vector-sources"

const entry = (o: Partial<VectorSourceEntry>): VectorSourceEntry => ({ id: "t", name: "t", kind: "vector", type: "geojson", url: "https://x/t.geojson", ...o } as VectorSourceEntry)
/** A fetch that answers `body` and counts its calls. */
function fakeFetch(body: unknown) {
  const calls: string[] = []
  const f = (async (u: string) => { calls.push(String(u)); return new Response(JSON.stringify(body)) }) as unknown as typeof fetch
  return { f, calls }
}

test("bounds of mixed geometries and GeoJSON documents", () => {
  assert.equal(geometriesBounds([]), null)
  assert.deepEqual(geometriesBounds([{ type: "Point", coordinates: [2, 48] }, { type: "Polygon", coordinates: [[[1, 47], [3, 47], [3, 49.5], [1, 47]]] }, null]), [1, 47, 3, 49.5])
  assert.deepEqual(geojsonBounds({ type: "FeatureCollection", features: [{ type: "Feature", geometry: { type: "Point", coordinates: [10, 20] } }, { type: "Feature", geometry: { type: "LineString", coordinates: [[-5, 1], [0, 30]] } }] }), [-5, 1, 10, 30])
  // a stated bbox wins
  assert.deepEqual(geojsonBounds({ type: "FeatureCollection", bbox: [1, 2, 3, 4], features: [] }), [1, 2, 3, 4])
  assert.equal(geojsonBounds({ type: "FeatureCollection", features: [] }), null)
})

test("a style's extent is the union of its sources' bounds", () => {
  assert.deepEqual(styleBounds({ sources: { a: { bounds: [0, 0, 1, 1] }, b: { bounds: [-2, 0.5, 0.5, 3] }, c: { url: "x" } } }), [-2, 0, 1, 3])
  assert.equal(styleBounds({ sources: { c: { url: "x" } } }), null)
})

test("the entry's bounds come first, the world included", async () => {
  resetDatasetExtents()
  const { f, calls } = fakeFetch({})
  assert.deepEqual(await vectorDatasetExtent(entry({ bounds: [2, 44, 6, 47] }), { fetcher: f }), [2, 44, 6, 47])
  // a worldwide dataset fits the world (clamped to Mercator), no sample
  assert.deepEqual(await vectorZoomTarget(entry({ bounds: [-180, -90, 180, 90], sample: { lng: 1, lat: 2, zoom: 12 } }), { fetcher: f }), { bounds: WORLD_BBOX })
  assert.equal(calls.length, 0)
})

test("GeoJSON: the features' box, asked once per address", async () => {
  resetDatasetExtents()
  const { f, calls } = fakeFetch({ type: "FeatureCollection", features: [{ type: "Feature", geometry: { type: "Point", coordinates: [5, 45] } }, { type: "Feature", geometry: { type: "Point", coordinates: [7, 46] } }] })
  const e = entry({})
  assert.deepEqual(await vectorDatasetExtent(e, { fetcher: f }), [5, 45, 7, 46])
  assert.deepEqual(await vectorDatasetExtent(e, { fetcher: f }), [5, 45, 7, 46])
  assert.equal(calls.length, 1)
  // a KML or GPX source is converted elsewhere: no extent here, the sample
  assert.deepEqual(await vectorZoomTarget(entry({ format: "kml", sample: { lng: 1, lat: 2, zoom: 12 } }), { fetcher: f }), { center: [1, 2], zoom: 12 })
})

test("TileJSON bounds, PMTiles header bounds, style sources' bounds", async () => {
  resetDatasetExtents()
  assert.deepEqual(await vectorDatasetExtent(entry({ type: "tilejson", url: "https://x/tj.json" }), { fetcher: fakeFetch({ bounds: [1, 2, 3, 4] }).f }), [1, 2, 3, 4])
  assert.deepEqual(await vectorDatasetExtent(entry({ type: "pmtiles", url: "pmtiles://https://x/a.pmtiles" }), { pmtiles: async (u) => (assert.equal(u, "https://x/a.pmtiles"), [-10, -20, 30, 40]) }), [-10, -20, 30, 40])
  // a header saying ±90 is fitted as the Mercator world
  assert.deepEqual(await vectorDatasetExtent(entry({ type: "pmtiles", url: "https://x/w.pmtiles" }), { pmtiles: async () => [-180, -90, 180, 90] }), WORLD_BBOX)
  assert.deepEqual(await vectorDatasetExtent(entry({ type: "style", url: "https://x/style.json" }), { fetcher: fakeFetch({ sources: { s: { bounds: [0, 1, 2, 3] } } }).f }), [0, 1, 2, 3])
})

test("no extent found: the sample, else the world; a failed request is asked again", async () => {
  resetDatasetExtents()
  const mvt = entry({ type: "mvt", url: "https://x/{z}/{x}/{y}.pbf" })
  assert.deepEqual(await vectorZoomTarget(mvt), { bounds: WORLD_BBOX })
  assert.deepEqual(await vectorZoomTarget({ ...mvt, minzoom: 14, sample: { lng: 1, lat: 2, zoom: 12 } }), { center: [1, 2], zoom: 14 })
  let n = 0
  const failing = (async () => { n++; return new Response("nope", { status: 500 }) }) as unknown as typeof fetch
  const tj = entry({ type: "tilejson", url: "https://x/fail.json" })
  assert.equal(await vectorDatasetExtent(tj, { fetcher: failing }), null)
  assert.equal(await vectorDatasetExtent(tj, { fetcher: failing }), null)
  assert.equal(n, 2)
})

test("Library entries: a regional source fits its bounds without a request", async () => {
  resetDatasetExtents()
  const { f, calls } = fakeFetch({})
  assert.deepEqual(await vectorZoomTarget(findVectorSource("ign-ocsge-couverture")!, { fetcher: f }), { bounds: [-5.150528, 41.324748, 9.5711517, 51.0992102] })
  assert.equal(calls.length, 0)
})
