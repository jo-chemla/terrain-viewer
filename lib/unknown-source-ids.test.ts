// Run with: node scripts/test-lib.mjs lib/unknown-source-ids.test.ts
import test from "node:test"
import assert from "node:assert/strict"
import { findUnknownSourceIds, isKnownSourceId, isSelfDescribingSourceId, unknownSourceMessages } from "./unknown-source-ids"
import lib from "./custom-sources.json"

const find = (query: string, lists = {}) => findUnknownSourceIds(new URLSearchParams(query), lists)

test("built-ins, Library entries, dated sources and basemap keywords are known", () => {
  for (const id of ["mapterhorn", "aws", lib.SAMPLE_TERRAIN_SOURCES[0].id]) assert.ok(isKnownSourceId("terrain", id), id)
  for (const id of ["esri", "google", "historical", "osm", "none", "wayback", "ge-historical", "bing", lib.SAMPLE_BASEMAPS_SOURCES[0].id]) assert.ok(isKnownSourceId("raster", id), id)
  assert.ok(isKnownSourceId("vector", lib.SAMPLE_VECTOR_SOURCES[0].id))
  assert.ok(!isKnownSourceId("terrain", "esri-typo"))
  // A terrain id is not a basemap id.
  assert.ok(!isKnownSourceId("raster", "mapterhorn"))
})

test("an id that describes itself is never unknown", () => {
  for (const id of [
    "https://example.org/dem.tif", "https://tiles.example.org/{z}/{x}/{y}.png", "cog://https://example.org/a.tif", "pmtiles://https://example.org/a.pmtiles", "/vector/unesco.geojson",
    "custom-basemap-cat-cat-oam--abc123", "custom-basemap-allmaps-974a52da721c5461", "cat-stac-maxar", "cat-stac-whatever--scene-1", "__embed_terrain__", "__embed_basemap__",
  ]) {
    assert.ok(isSelfDescribingSourceId(id), id)
    for (const kind of ["terrain", "raster", "vector"] as const) assert.ok(isKnownSourceId(kind, id), `${kind} ${id}`)
  }
  assert.ok(!isSelfDescribingSourceId("openweathermap-radar"))
})

test("a link with only known ids: nothing to drop", () => {
  const r = find(`terrainSourceA=mapterhorn&terrainSourceB=${lib.SAMPLE_TERRAIN_SOURCES[0].id}&basemapSourceA=esri&basemapSource=none&overlayBasemapIds=${lib.SAMPLE_BASEMAPS_SOURCES[0].id}&vectorOverlayIds=${lib.SAMPLE_VECTOR_SOURCES[0].id}&lat=1&title=xyz`)
  assert.deepEqual(r, { unknown: [], overrides: {} })
})

test("unknown ids are found per parameter, in every view, and dropped", () => {
  const r = find(`terrainSourceA=gone-dem&terrainSourceC=mapterhorn&basemapSourceB=openweathermap-radar&basemapSource=esri&overlayBasemapIds=${lib.SAMPLE_BASEMAPS_SOURCES[0].id},aut-oo-dgm-hillshade&overlayBasemapIdsD=nope&vectorOverlayIdsB=no-such-vector,${lib.SAMPLE_VECTOR_SOURCES[0].id}`)
  assert.deepEqual(r.unknown.map((u) => `${u.param}=${u.id}:${u.kind}`), [
    "terrainSourceA=gone-dem:terrain", "basemapSourceB=openweathermap-radar:raster",
    "overlayBasemapIds=aut-oo-dgm-hillshade:raster", "overlayBasemapIdsD=nope:raster", "vectorOverlayIdsB=no-such-vector:vector",
  ])
  // null: the field's default, the parameter leaves the address; a list keeps its known ids.
  assert.deepEqual(r.overrides, {
    sourceA: null, basemapSourceB: null,
    overlayBasemapIds: [lib.SAMPLE_BASEMAPS_SOURCES[0].id], overlayBasemapIdsD: null, vectorOverlayIdsB: [lib.SAMPLE_VECTOR_SOURCES[0].id],
  })
})

test("the legacy spelling (sourceB) is read when the current one is absent", () => {
  const r = find("sourceB=gone-dem")
  assert.deepEqual(r.unknown, [{ param: "sourceB", stateKey: "sourceB", id: "gone-dem", kind: "terrain" }])
  assert.deepEqual(find("sourceB=gone-dem&terrainSourceB=aws").unknown, [])
})

test("this browser's own sources and a project's are known; an address in a list is kept", () => {
  const lists = { terrain: [{ id: "custom-terrain-17" }], raster: [{ id: "custom-basemap-42" }], vector: [{ id: "my-footprints" }] }
  const q = "terrainSourceA=custom-terrain-17&basemapSourceA=custom-basemap-42&overlayBasemapIds=https://example.org/a%252Cb.tif,custom-basemap-42&vectorOverlayIds=my-footprints"
  assert.deepEqual(find(q, lists).unknown, [])
  assert.deepEqual(find(q).unknown.map((u) => u.id), ["custom-terrain-17", "custom-basemap-42", "custom-basemap-42", "my-footprints"])
  // The address stays; only the unknown id leaves the list.
  assert.deepEqual(find(q).overrides.overlayBasemapIds, ["https://example.org/a,b.tif"])
})

test("one message per unknown id, naming every parameter that carries it", () => {
  const { unknown } = find("basemapSourceA=xyz&basemapSourceB=xyz&overlayBasemapIds=xyz,abc&terrainSourceA=xyz")
  assert.deepEqual(unknownSourceMessages(unknown), [
    { id: "xyz", message: 'Unknown source "xyz" in the link (terrainSourceA, basemapSourceA, basemapSourceB, overlayBasemapIds): ignored' },
    { id: "abc", message: 'Unknown source "abc" in the link (overlayBasemapIds): ignored' },
  ])
  assert.deepEqual(unknownSourceMessages([]), [])
})
