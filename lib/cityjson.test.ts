// node scripts/test-lib.mjs lib/cityjson.test.ts   (offline)
//
// Fixtures, trimmed to a few buildings: lib/fixtures/cityjson/urbs-lyon-z16.json
// (Urbs's roofer LoD2.2 tile over Lyon, EPSG:3857, no metadata) and
// 3dbag-tile.json (a 3DBAG v20250903 tile, EPSG:7415, Building + BuildingPart
// with LoD 0, 1.2, 1.3 and 2.2).
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import proj4 from "proj4"
import {
  CITYJSON_PROJ_DEFS, cityJsonAddressKind, cityJsonCrs, cityJsonEpsg, cityJsonRoofParts, cityJsonToGeoJSON, indexTilesOver,
  mercatorToLonLat, parseCityJsonText, tilesOver, type CityJsonDoc,
} from "./cityjson"

const read = (name: string) => readFileSync(`lib/fixtures/cityjson/${name}`, "utf8")

test("referenceSystem to EPSG, compound to horizontal", () => {
  assert.equal(cityJsonEpsg("https://www.opengis.net/def/crs/EPSG/0/7415"), 28992)
  assert.equal(cityJsonEpsg("urn:ogc:def:crs:EPSG::2154"), 2154)
  assert.equal(cityJsonEpsg("http://www.opengis.net/def/crs/EPSG/0/5698"), 2154)
  assert.equal(cityJsonEpsg("EPSG:3857"), 3857)
  assert.equal(cityJsonEpsg(undefined), null)
  assert.equal(cityJsonEpsg("local"), null)
})

test("Urbs Lyon tile: roof parts in Lyon, heights above the ground", () => {
  const parsed = parseCityJsonText(read("urbs-lyon-z16.json"))
  assert.equal(cityJsonCrs(parsed.header), null)
  assert.equal(cityJsonCrs(parsed.header, 3857), 3857)
  const fc = cityJsonToGeoJSON(parsed, mercatorToLonLat)
  assert.ok(fc.features.length >= 3, `${fc.features.length} parts`)
  const ids = new Set(fc.features.map((f) => f.properties!.id))
  assert.equal(ids.size, 3)
  for (const f of fc.features) {
    const p = f.properties!
    assert.equal(p.lod, "2.2")
    assert.ok(p.height > 0.2 && p.height < 80, `height ${p.height}`)
    assert.ok(p.roof_z > p.ground_z)
    // Lyon's absolute heights (NGF-IGN69): the ground about 160-200 m.
    assert.ok(p.ground_z > 150 && p.ground_z < 320, `ground ${p.ground_z}`)
    const [lon, lat] = f.geometry.coordinates[0][0]
    assert.ok(lon > 4.7 && lon < 5.0 && lat > 45.6 && lat < 45.9, `${lon},${lat}`)
    const ring = f.geometry.coordinates[0]
    assert.deepEqual(ring[0], ring[ring.length - 1])
  }
  // The roof faces of one building differ in height (a real LoD2 roof).
  const first = [...ids][0]
  const heights = new Set(fc.features.filter((f) => f.properties!.id === first).map((f) => f.properties!.height))
  assert.ok(heights.size > 1)
})

test("3DBAG tile: parts carry the building's attributes, LoD 2.2 chosen", () => {
  const parsed = parseCityJsonText(read("3dbag-tile.json"))
  assert.equal(cityJsonCrs(parsed.header), 28992)
  const project = proj4(CITYJSON_PROJ_DEFS[28992], "EPSG:4326").forward as unknown as (p: [number, number]) => [number, number]
  const fc = cityJsonToGeoJSON(parsed, (x, y) => project([x, y]))
  assert.ok(fc.features.length > 0)
  for (const f of fc.features) {
    const p = f.properties!
    assert.equal(p.lod, "2.2")
    assert.match(String(p.id), /^NL\.IMBAG\.Pand\./)
    assert.match(String(p.part), /-0$/)
    assert.ok("b3_dak_type" in p, "building attribute on the part")
    const [lon, lat] = f.geometry.coordinates[0][0]
    assert.ok(lon > 3 && lon < 7.5 && lat > 50.7 && lat < 53.7, `${lon},${lat}`)
  }
  const light = cityJsonToGeoJSON(parsed, (x, y) => project([x, y]), { attributes: "none" })
  assert.equal(light.features.length, fc.features.length)
  assert.ok(!("b3_dak_type" in light.features[0].properties!))
})

test("CityJSONSeq and CityJSONFeature read with the header's transform", () => {
  const doc = JSON.parse(read("urbs-lyon-z16.json")) as CityJsonDoc
  const { CityObjects, vertices, ...header } = doc
  const ids = Object.keys(CityObjects!)
  const lines = [JSON.stringify({ ...header, CityObjects: {}, vertices: [] })]
  for (const id of ids) lines.push(JSON.stringify({ type: "CityJSONFeature", id, CityObjects: { [id]: CityObjects![id] }, vertices }))
  const seq = parseCityJsonText(lines.join("\n") + "\n")
  assert.equal(seq.docs.length, 3)
  const a = cityJsonToGeoJSON(seq, mercatorToLonLat).features.map((f) => f.properties!.height)
  const b = cityJsonToGeoJSON(parseCityJsonText(read("urbs-lyon-z16.json")), mercatorToLonLat).features.map((f) => f.properties!.height)
  assert.deepEqual(a, b)
  assert.throws(() => parseCityJsonText('{"type":"FeatureCollection","features":[]}'), /Not CityJSON/)
})

test("no roof semantics: upward faces; LoD0 alone: nothing", () => {
  // A 10 m cube without semantics, outward rings.
  const v = [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0], [0, 0, 10], [10, 0, 10], [10, 10, 10], [0, 10, 10]]
  const cube: CityJsonDoc = {
    type: "CityJSON",
    CityObjects: {
      b: { type: "Building", geometry: [{ type: "Solid", lod: "1.2", boundaries: [[[[0, 3, 2, 1]], [[4, 5, 6, 7]], [[0, 1, 5, 4]], [[1, 2, 6, 5]], [[2, 3, 7, 6]], [[3, 0, 4, 7]]]] }] },
      f: { type: "Building", geometry: [{ type: "MultiSurface", lod: "0", boundaries: [[[0, 1, 2, 3]]] }] },
    },
    vertices: v,
  }
  const parts = cityJsonRoofParts(cube, (x, y) => [x / 1e5, y / 1e5])
  assert.equal(parts.length, 1)
  assert.equal(parts[0].properties!.height, 10)
  assert.equal(parts[0].properties!.slope, 0)
  assert.equal(parts[0].properties!.id, "b")
})

test("tiles over a view, nearest first and capped", () => {
  const t = tilesOver([4.82, 45.75, 4.86, 45.77], [4.835, 45.76], 16, 6)
  assert.equal(t.length, 6)
  assert.deepEqual(t[0], [16, 33648, 23377])
  // A box reaching the horizon is walked around the center only.
  assert.ok(tilesOver([-180, -85, 180, 85], [4.835, 45.76], 16, 9).length <= 9)
  const idx = [{ bbox: [0, 0, 10, 10] as [number, number, number, number], url: "a" }, { bbox: [20, 0, 30, 10] as [number, number, number, number], url: "b" }, { bbox: [100, 100, 110, 110] as [number, number, number, number], url: "c" }]
  assert.deepEqual(indexTilesOver(idx, [5, 5, 25, 8], [24, 5], 5).map((x) => x.url), ["b", "a"])
  assert.equal(cityJsonAddressKind("https://x/{z}/{x}/{y}.cityjson"), "template")
  assert.equal(cityJsonAddressKind("https://x/tile_index.fgb"), "index")
  assert.equal(cityJsonAddressKind("https://x/a.city.jsonl"), "file")
})
