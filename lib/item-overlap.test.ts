// node scripts/test-lib.mjs lib/item-overlap.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { itemOverlapStats } from "./coverage-in-view.ts"
import type { Outline } from "./item-footprint.ts"

const near = (a: number | undefined, b: number, tol = 0.01) => assert.ok(a !== undefined && Math.abs(a - b) < tol, `${a} is not ${b}`)
const diamond: Outline = { type: "Polygon", coordinates: [[[0, 0.5], [0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]]] }

test("by the outline, not its box: a rotated scene covers half of its own box", () => {
  near(itemOverlapStats([0, 0, 1, 1], undefined, [0, 0, 1, 1], [0.5, 0.5])?.cover, 1)
  near(itemOverlapStats([0, 0, 1, 1], diamond, [0, 0, 1, 1], [0.5, 0.5])?.cover, 0.5)
  // A view in the box's corner sees none of the scene.
  const corner = itemOverlapStats([0, 0, 1, 1], diamond, [0, 0, 0.2, 0.2], [0.1, 0.1])
  assert.equal(corner?.cover, 0)
  assert.equal(corner?.atCentre, false)
})

test("overlapping tiles are counted once", () => {
  const twice: Outline = { type: "MultiPolygon", coordinates: [diamond.coordinates, diamond.coordinates] } as Outline
  near(itemOverlapStats([0, 0, 1, 1], twice, [0, 0, 1, 1], [0.5, 0.5])?.cover, 0.5)
})

test("out of view, and over the antimeridian", () => {
  assert.equal(itemOverlapStats([0, 0, 1, 1], diamond, [5, 5, 6, 6], [5.5, 5.5])?.cover, 0)
  // Written past 180 (179 to 181), seen from the west side of the line.
  near(itemOverlapStats([179, 0, 181, 1], undefined, [-180, 0, -179, 1], [-179.5, 0.5])?.cover, 1)
})

test("491 items against a view stay well under a frame or two", () => {
  const ring = Array.from({ length: 64 }, (_, i) => { const a = (i / 64) * 2 * Math.PI; return [0.5 + Math.cos(a) / 2, 0.5 + Math.sin(a) / 2] }); ring.push(ring[0])
  const items = Array.from({ length: 491 }, (): Outline => ({ type: "Polygon", coordinates: [ring] }))
  const t = performance.now()
  for (const o of items) itemOverlapStats([0, 0, 1, 1], o, [0.2, 0.2, 0.8, 0.8], [0.5, 0.5])
  const ms = performance.now() - t
  console.log(`491 outlines of 64 points: ${ms.toFixed(1)} ms`)
  assert.ok(ms < 250, `${ms} ms`)
})
