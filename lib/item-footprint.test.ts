// node scripts/test-lib.mjs lib/item-footprint.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { bbox2d, boxesMeet, captureOutline, itemBounds, outlineBounds, outlineOf } from "./item-footprint.ts"

const square = (x: number, y: number, d = 1) => [[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]
const diamond = [[0, 1], [1, 0], [2, 1], [1, 2], [0, 1]]

test("bbox2d: 2D, 3D, over the antimeridian, and what is no extent", () => {
  assert.deepEqual(bbox2d([1, 2, 3, 4]), [1, 2, 3, 4])
  assert.deepEqual(bbox2d([1, 2, 100, 3, 4, 250]), [1, 2, 3, 4])
  assert.deepEqual(bbox2d([179, -18, -179, -16]), [179, -18, 181, -16])
  for (const b of [undefined, null, [], [1, 2, 3], [1, 2, NaN, 4], [1, 5, 3, 4], "1,2,3,4"]) assert.equal(bbox2d(b), undefined)
})

test("boxesMeet, also when one is written past 180", () => {
  assert.equal(boxesMeet([179, -18, 181, -16], [-179.5, -17, -179, -16.5]), true)
  assert.equal(boxesMeet([179, -18, 181, -16], [-170, -17, -169, -16.5]), false)
  assert.equal(boxesMeet([0, 0, 1, 1], [0.5, 0.5, 2, 2]), true)
})

test("outlineOf keeps a rotated scene's corners, drops heights, closes the ring", () => {
  assert.deepEqual(outlineOf({ type: "Polygon", coordinates: [diamond] }), { type: "Polygon", coordinates: [diamond] })
  assert.deepEqual(outlineOf({ type: "Polygon", coordinates: [diamond.slice(0, 4).map((p) => [...p, 12])] }), { type: "Polygon", coordinates: [diamond] })
  // A MultiPolygon of one part is that part.
  assert.equal(outlineOf({ type: "MultiPolygon", coordinates: [[diamond]] })?.type, "Polygon")
})

test("outlineOf: the same object is cleaned once", () => {
  const g = { type: "Polygon", coordinates: [diamond] }
  assert.equal(outlineOf(g), outlineOf(g))
})

test("outlineOf refuses degenerate and broken geometry", () => {
  for (const g of [null, undefined, 3, {}, { type: "Point", coordinates: [1, 2] }, { type: "Polygon" }, { type: "Polygon", coordinates: [] },
    { type: "Polygon", coordinates: [[]] }, { type: "Polygon", coordinates: [[[0, 0], [1, 1], [0, 0]]] },
    { type: "Polygon", coordinates: [[[0, 0], [1, 1], [2, 2], [0, 0]]] }, // a line
    { type: "Polygon", coordinates: [[[0, 0], [1, NaN], [2, 2], [0, 0]]] },
    { type: "Polygon", coordinates: [[[0, 0], [500000, 4000000], [500000, 0], [0, 0]]] }, // metres
    { type: "Polygon", coordinates: [[[1, 1], [1, 1], [1, 1], [1, 1]]] }]) assert.equal(outlineOf(g), null, JSON.stringify(g))
  // The parts that are fine stay.
  assert.deepEqual(outlineOf({ type: "MultiPolygon", coordinates: [[[[0, 0], [1, 1], [0, 0]]], [diamond]] }), { type: "Polygon", coordinates: [diamond] })
})

test("outlineOf unrolls a ring over the antimeridian, its hole with it", () => {
  const o = outlineOf({ type: "Polygon", coordinates: [[[179, -18], [-179, -18], [-179, -16], [179, -16], [179, -18]], [[-179.8, -17.5], [-179.2, -17.5], [-179.2, -17], [-179.8, -17.5]]] })!
  assert.deepEqual(outlineBounds(o), [179, -18, 181, -16])
  assert.ok((o.coordinates[1] as number[][]).every(([x]) => x > 180 && x < 181))
})

test("a worldwide box stays worldwide", () => {
  const ring = [[-180, -90], [180, -90], [180, 90], [-180, 90], [-180, -90]]
  assert.deepEqual(outlineOf({ type: "Polygon", coordinates: [ring] }), { type: "Polygon", coordinates: [ring] })
})

test("a ring of thousands of points is thinned, its extent kept to a fraction of a percent", () => {
  const ring = Array.from({ length: 7000 }, (_, i) => { const a = (i / 7000) * 2 * Math.PI; return [10 + Math.cos(a) * 0.01, 40 + Math.sin(a) * 0.01] })
  ring.push(ring[0])
  const o = outlineOf({ type: "Polygon", coordinates: [ring] })!
  assert.ok((o.coordinates[0] as number[][]).length < 80, String((o.coordinates[0] as number[][]).length))
  const b = outlineBounds(o)
  assert.ok(Math.abs(b[0] - 9.99) < 1e-4 && Math.abs(b[3] - 40.01) < 1e-4)
})

test("captureOutline: every tile's polygon, the bbox for a tile without one, nothing when none has any", () => {
  const a = { geometry: { type: "Polygon", coordinates: [diamond] }, bbox: [0, 0, 2, 2] }
  const b = { geometry: { type: "MultiPolygon", coordinates: [[square(5, 5)], [square(7, 7)]] } }
  const c = { bbox: [9, 9, 10, 10] }
  const o = captureOutline([a, b, c])!
  assert.equal(o.type, "MultiPolygon")
  assert.equal(o.coordinates.length, 4)
  assert.deepEqual(outlineBounds(o), [0, 0, 10, 10])
  assert.equal(captureOutline([c]), undefined)
  assert.equal(captureOutline([c, { bbox: [1, 1, 2, 2], geometry: null }]), undefined)
  assert.equal(captureOutline([]), undefined)
})

test("itemBounds: the bbox, else the geometry's", () => {
  assert.deepEqual(itemBounds({ bbox: [1, 2, 0, 3, 4, 9], geometry: { type: "Polygon", coordinates: [diamond] } }), [1, 2, 3, 4])
  assert.deepEqual(itemBounds({ geometry: { type: "Polygon", coordinates: [diamond] } }), [0, 0, 2, 2])
  assert.equal(itemBounds({}), undefined)
})
