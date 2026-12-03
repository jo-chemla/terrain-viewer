// node scripts/test-lib.mjs lib/timeatlas.test.ts   (offline)
// TimeAtlas (EPFL's Venice Time Machine): the six map facsimiles as Library
// rasters and as a timeline series, the seven vector overlays.
import test from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { join } from "node:path"
import customSources from "./custom-sources.json" with { type: "json" }
import type { RasterSourceEntry } from "./source-schema"
import { NATIONAL_SOURCE_BY_ID, TIMEATLAS_VENICE_MAPS } from "./national-historical"
import { nationalLayerBasemapId, nationalLayerTiles } from "./national-dated"
import { findDatedImagery } from "./dated-imagery"
import { LIBRARY_GROUPS } from "./library-groups"
import { rasterTileSize } from "./source-builder"
import { VECTOR_LIBRARY, findVectorSource, vectorLayerSpecs, vectorLegend, vectorSourceSpec, vectorStyleOf, vectorZoomTarget, vectorSearchText } from "./vector-sources"
import { featureCard } from "./vector-popup"
import { searchLibrary } from "./library-search"
import { yearInText } from "./coverage-results"

const fromRoot = createRequire(join(process.cwd(), "package.json"))
const { validateStyleMin } = createRequire(fromRoot.resolve("maplibre-gl/package.json"))("@maplibre/maplibre-gl-style-spec") as { validateStyleMin: (style: unknown) => { message: string }[] }

const rasters = (customSources.SAMPLE_BASEMAPS_SOURCES as unknown as RasterSourceEntry[]).filter((s) => s.libraryGroup === "timeatlas")
const vectors = VECTOR_LIBRARY.filter((s) => s.libraryGroup === "timeatlas")
const inVenice = (b: number[] | undefined) => !!b && b[0] > 12.29 && b[2] < 12.38 && b[1] > 45.39 && b[3] < 45.47

test("the six facsimiles are Library overlays of Venice: 512 px XYZ tiles, dated by their name, credited", () => {
  assert.deepEqual(rasters.map((s) => s.id), ["timeatlas-venice-1729-harvard", "timeatlas-venice-1729-ughi", "timeatlas-venice-1808-cadaster", "timeatlas-venice-1834-bertoja", "timeatlas-venice-1838-clarke", "timeatlas-venice-1846-leventhal"])
  assert.ok(LIBRARY_GROUPS.some((g) => g.key === "timeatlas"))
  for (const s of rasters) {
    assert.equal(s.type, "tms", s.id); assert.equal(s.role, "overlay", s.id); assert.equal(s.oldMap, true, s.id)
    assert.match(s.url, /^https:\/\/geo-timemachine\.epfl\.ch\/geoserver\/.*\{z\}.*\{[xy]\}.*\{[xy]\}/, s.id)
    assert.equal(rasterTileSize(s), 512, s.id)
    assert.ok(inVenice(s.bounds), `${s.id}: bounds`)
    assert.ok(s.attribution && s.licenseName && s.licenseUrl === "https://timeatlas.eu/terms" && s.infoUrl, `${s.id}: credit`)
    // The year "Coverage under the cursor" dates the footprint by.
    assert.equal(yearInText(s.name), Number(/-(\d{4})-/.exec(s.id)![1]), s.id)
  }
  // 256 for everything that is not a 512 px XYZ template.
  assert.equal(rasterTileSize({ type: "tms" }), 256)
  assert.equal(rasterTileSize({ type: "wms", tileSize: 512 }), 256)
  assert.equal(rasterTileSize(null), 256)
})

test("the same six are a timeline series: one layer per map, its year, its 512 px tiles", () => {
  const src = NATIONAL_SOURCE_BY_ID["cat-nat-timeatlas-venice"]
  assert.ok(src)
  assert.equal(src.group, "Historical · Italy")
  assert.deepEqual(src.layers.map((l) => l.year), [1729, 1729, 1808, 1834, 1838, 1846])
  assert.equal(src.layers[2].endYear, 1848)
  // The Library entries and the series name the same tiles.
  assert.deepEqual(src.layers.map((l) => l.url), rasters.map((s) => s.url))
  assert.deepEqual(TIMEATLAS_VENICE_MAPS.map((m) => `timeatlas-${m.key}`), rasters.map((s) => s.id))
  const t = nationalLayerTiles(src, src.layers[1])
  assert.equal(t.tileSize, 512); assert.equal(t.maxzoom, 21); assert.ok(inVenice(t.bounds))
  assert.equal(nationalLayerBasemapId(src.id, src.layers[1].key), "custom-basemap-cat-cat-nat-timeatlas-venice--venice-1729-ughi")
  // A dated source of the "library" section, its dates known without a request.
  const dated = findDatedImagery(src.id)
  assert.ok(dated)
  assert.equal(new Date(dated!.fixedDates!({})[0].dateMs).getUTCFullYear(), 1729)
  // Not "ready" or "waiver" for the Editor Layer Index contribution (docs/scripts/build-eli-contribution.mjs).
  assert.doesNotMatch(src.licence, /cc0|cc by|open data|ogd/i)
})

test("the seven vector overlays: valid layers, one group, a card that links only a uuid", () => {
  assert.deepEqual(vectors.map((s) => s.id), ["timeatlas-poi", "timeatlas-venice-dorigo-zones", "timeatlas-venice-parishes-1740", "timeatlas-venice-parcels-1808", "timeatlas-venice-streets-1808", "timeatlas-venice-buildings-2024", "timeatlas-scoto-itinerary"])
  for (const s of vectors) {
    assert.equal(s.type, "mvt", s.id)
    assert.match(s.url, /^https:\/\/api\.timeatlas\.eu\/v1\/mvt\/.*\{z\}\/\{x\}\/\{y\}$/, s.id)
    const style = vectorStyleOf(s)
    assert.equal(style.mode, "flat", s.id)
    const layers = vectorLayerSpecs(s, style, "p")
    assert.ok(layers.length, s.id)
    assert.deepEqual(validateStyleMin({ version: 8, sources: { s: vectorSourceSpec(s, s.url) }, layers: layers.map((l) => ({ ...l, source: "s" })) }).map((e) => e.message), [], s.id)
    assert.ok(vectorZoomTarget(s), `${s.id}: zoom to`)
    assert.match(s.attribution ?? "", /TimeAtlas/, s.id)
  }
  const types = (id: string) => vectorLayerSpecs(findVectorSource(id)!, vectorStyleOf(findVectorSource(id)!), "p").map((l) => l.type)
  assert.deepEqual(types("timeatlas-venice-parishes-1740"), ["line"]) // outlines only
  assert.deepEqual(types("timeatlas-venice-streets-1808"), ["line"])
  assert.deepEqual(types("timeatlas-venice-parcels-1808"), ["fill", "line"])
  assert.deepEqual(types("timeatlas-poi"), ["circle"])
  assert.deepEqual(types("timeatlas-scoto-itinerary"), ["circle"])

  // The points: the hits layer, colored by number of records.
  const poi = findVectorSource("timeatlas-poi")!
  assert.deepEqual(poi.sourceLayers, ["hits"])
  assert.ok(!poi.url.includes("not_before"), "no date baked in the address")
  assert.deepEqual(vectorLegend(poi, vectorStyleOf(poi)).map(([l]) => l), ["1 record", "2 to 5", "6 to 20", "other"])
  const id = "116bfec5-fd26-5c52-98d7-fc3918f7c3eb"
  const card = featureCard(poi, { _id: id, _index: "points_of_interest", matching_historical_record_count: 74 })
  assert.deepEqual(card.rows, [{ key: "matching_historical_record_count", label: "Historical records", value: "74" }])
  assert.deepEqual(card.links, [{ label: "Point record (TimeAtlas API)", href: `https://api.timeatlas.eu/v1/points-of-interest/${id}` }])
  // Properties are untrusted: an id of another shape gives no link.
  assert.deepEqual(featureCard(poi, { _id: "x/../../evil?q=1", matching_historical_record_count: 1 }).links, [])
  const zones = findVectorSource("timeatlas-venice-dorigo-zones")!
  assert.deepEqual(featureCard(zones, { id }).links, [{ label: "Geometry (TimeAtlas API)", href: `https://api.timeatlas.eu/v1/geometries/${id}` }])
  assert.deepEqual(featureCard(zones, { id }).rows, [])
  assert.deepEqual(featureCard(zones, { id: "javascript:alert(1)" }).links, [])

  for (const q of ["timeatlas", "venice", "time machine", "history"]) {
    const found = searchLibrary(VECTOR_LIBRARY, vectorSearchText, q).map((s) => s.id)
    for (const s of vectors) assert.ok(found.includes(s.id), `${s.id} missing for "${q}"`)
  }
})
