// The Landmarks' tile rewrites (lib/landmarks-tiles.ts) on hand-made tiles.
//   node scripts/test-lib.mjs lib/landmarks-tiles.test.ts   (offline)
import { test } from "node:test"
import assert from "node:assert/strict"
import Pbf from "pbf"
import { VectorTile } from "@mapbox/vector-tile"
import vtpbf from "vt-pbf"
import { buildingsWithInferredRoofs, footprintAreaM2, inferRoofShape, overtureTreesTile, ROOF_INFERRED_FIELD, ROOF_SHAPE_FIELD } from "./landmarks-tiles"

type P = { x: number; y: number }
type F = { id?: number; type: 1 | 2 | 3; properties: Record<string, string | number | boolean>; geometry: P[][] }
const box = (x: number, y: number, s: number): P[][] => [[{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }, { x, y }]]
const pt = (x: number, y: number): P[][] => [[{ x, y }]]

function tile(layers: Record<string, F[]>): Uint8Array {
  const t = { layers: Object.fromEntries(Object.entries(layers).map(([name, fs]) => [name, {
    name, extent: 4096, version: 2, length: fs.length,
    feature: (i: number) => ({ id: fs[i].id, type: fs[i].type, properties: fs[i].properties, loadGeometry: () => fs[i].geometry }),
  }])) }
  return vtpbf.fromVectorTileJs(t as never)
}
const read = (data: Uint8Array) => new VectorTile(new Pbf(data))
const features = (vt: VectorTile, name: string) => {
  const l = vt.layers[name]
  return l ? Array.from({ length: l.length }, (_, i) => l.feature(i)) : []
}

// Zoom 14 near Paris: a tile unit is about 0.6 m, so a 20-unit box is about 145 m².
const Z = 14, Y = 5636

test("the guess: houses gabled, blocks mansard, low buildings hipped, the rest flat", () => {
  assert.equal(inferRoofShape({ class: "house", num_floors: 2 }, 120), "gabled")
  assert.equal(inferRoofShape({ class: "church", height: 30 }, 900), "gabled")
  assert.equal(inferRoofShape({ subtype: "residential", class: "apartments", num_floors: 6 }, 500), "mansard")
  assert.equal(inferRoofShape({ num_floors: 2 }, 200), "hipped")
  assert.equal(inferRoofShape({ height: 15 }, 400), "mansard") // 5 floors from the height
  assert.equal(inferRoofShape({ num_floors: 14 }, 800), null) // a tower
  assert.equal(inferRoofShape({ subtype: "industrial", num_floors: 2 }, 800), null)
  assert.equal(inferRoofShape({ class: "retail", num_floors: 1 }, 300), null)
  assert.equal(inferRoofShape({ num_floors: 5 }, 5000), null) // too large
  assert.equal(inferRoofShape({ num_floors: 5 }, 8), null) // too small
  assert.equal(inferRoofShape({ class: "house" }, 120), null) // no height: the library builds none
  assert.equal(inferRoofShape({ has_parts: true, num_floors: 6 }, 500), null)
})

test("footprint area in square metres", () => {
  const a = footprintAreaM2(box(0, 0, 20), 4096, Z, Y)
  const unit = (40075016.686 * Math.cos(Math.atan(Math.sinh(Math.PI * (1 - (2 * (Y + 0.5)) / 2 ** Z))))) / 2 ** Z / 4096
  assert.ok(Math.abs(a - 400 * unit * unit) < 1e-6)
  // A hole is taken off.
  const holed = [box(0, 0, 20)[0], [...box(5, 5, 10)[0]].reverse()]
  assert.ok(Math.abs(footprintAreaM2(holed, 4096, Z, Y) - 300 * unit * unit) < 1e-6)
})

test("building tiles: stated roofs kept, untagged buildings guessed, parts untouched, ids kept", () => {
  const big = 40_000_000_000_000_000 // an Overture id past 2^53
  const out = read(buildingsWithInferredRoofs(tile({
    building: [
      { id: 1, type: 3, properties: { roof_shape: "dome", height: 20, sources: "[…]" }, geometry: box(0, 0, 30) },
      { id: big, type: 3, properties: { class: "apartments", num_floors: 6, has_parts: false }, geometry: box(100, 100, 30) },
      { id: 3, type: 3, properties: { num_floors: 6, has_parts: true }, geometry: box(200, 200, 30) },
    ],
    building_part: [{ id: 4, type: 3, properties: { height: 10 }, geometry: box(0, 0, 10) }],
  }), Z, Y))
  const [stated, guessed, byParts] = features(out, "building")
  assert.equal(stated.properties[ROOF_SHAPE_FIELD], "dome")
  assert.equal(stated.properties[ROOF_INFERRED_FIELD], undefined)
  assert.equal(stated.properties.sources, undefined)
  assert.equal(guessed.properties[ROOF_SHAPE_FIELD], "mansard")
  assert.equal(guessed.properties[ROOF_INFERRED_FIELD], true)
  assert.equal(guessed.properties.roof_shape, undefined)
  assert.equal(guessed.id, big)
  assert.equal(byParts.properties[ROOF_SHAPE_FIELD], undefined)
  const [part] = features(out, "building_part")
  assert.equal(part.properties[ROOF_SHAPE_FIELD], undefined)
  assert.deepEqual(guessed.loadGeometry()[0].map((p) => [p.x, p.y]), box(100, 100, 30)[0].map((p) => [p.x, p.y]))
})

test("Overture base tiles in Protomaps' names", () => {
  const out = read(overtureTreesTile(tile({
    land: [
      { id: 1, type: 1, properties: { subtype: "tree", class: "tree" }, geometry: pt(10, 10) },
      { id: 2, type: 1, properties: { subtype: "shrub", class: "shrub" }, geometry: pt(20, 20) },
      { id: 3, type: 3, properties: { subtype: "forest", class: "wood" }, geometry: box(0, 0, 100) },
      { id: 4, type: 3, properties: { subtype: "shrub", class: "scrub" }, geometry: box(0, 0, 100) },
    ],
    land_use: [
      { id: 5, type: 3, properties: { subtype: "park", class: "park" }, geometry: box(200, 200, 100) },
      { id: 6, type: 3, properties: { subtype: "pedestrian", class: "pedestrian" }, geometry: box(300, 300, 50) },
    ],
    water: [{ id: 7, type: 3, properties: { subtype: "river", class: "river" }, geometry: box(400, 400, 50) }],
    infrastructure: [{ id: 8, type: 2, properties: { class: "road" }, geometry: [[{ x: 0, y: 0 }, { x: 10, y: 10 }]] }],
  })))
  assert.deepEqual(Object.keys(out.layers).sort(), ["landuse", "pois", "water"])
  const pois = features(out, "pois")
  assert.equal(pois.length, 1)
  assert.equal(pois[0].properties.kind, "tree")
  assert.equal(pois[0].id, 1)
  assert.deepEqual(features(out, "landuse").map((f) => f.properties.kind), ["wood", "park"])
  assert.deepEqual(features(out, "water").map((f) => f.properties.kind), ["river"])
})
