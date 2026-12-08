// node scripts/test-lib.mjs lib/coverage-dots.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import type { FeatureCollection, Position } from "geojson"
import { dotMaxZoom, footprintDots, COVERAGE_TOLERANCE_PX } from "./coverage-dots"

const square = (x: number, y: number, d: number): Position[][] => [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]]
// Pixel side of a d-degree square at the equator at zoom z.
const px = (d: number, z: number) => (d / 360) * 512 * 2 ** z

test("dotMaxZoom: a square at the equator stays a polygon once its corners clear the tolerance", () => {
  // A square of side s px: its area clears tol² at s = tol, but its two
  // side corners sit s/√2 from the diagonal, so it keeps 4 points only from
  // s = tol·√2. The switch is there.
  const d = 0.001
  const z = dotMaxZoom(square(0, 0, d)[0])
  assert.ok(Math.abs(px(d, z) - COVERAGE_TOLERANCE_PX * Math.SQRT2) < 1e-6 * px(d, z))
  // Half the size, one zoom later.
  assert.ok(Math.abs(dotMaxZoom(square(0, 0, d / 2)[0]) - z - 1) < 1e-6)
  // A larger tolerance, a later switch.
  assert.ok(Math.abs(dotMaxZoom(square(0, 0, d)[0], 2 * COVERAGE_TOLERANCE_PX) - z - 1) < 1e-6)
})

test("dotMaxZoom: a sliver collapses by its thickness, long before its area drops it", () => {
  // 1000:1: its corners sit about its thickness from the diagonal, so it
  // turns into a line (a dot) once it is thinner than the tolerance.
  const ring = [[0, 0], [0.1, 0], [0.1, 0.0001], [0, 0.0001], [0, 0]]
  const z = dotMaxZoom(ring)
  assert.ok(Math.abs(px(0.0001, z) / COVERAGE_TOLERANCE_PX - 1) < 0.01)
  assert.ok(px(0.1, z) * px(0.0001, z) > 100 * COVERAGE_TOLERANCE_PX ** 2)
})

test("dotMaxZoom: degenerate rings and the maxzoom cap", () => {
  assert.equal(dotMaxZoom([]), -Infinity)
  assert.equal(dotMaxZoom([[2, 48], [2, 48], [2, 48], [2, 48]]), 99)
  // A 1 cm square would vanish until about z21; at maxzoom (18) nothing is
  // simplified. (Near the antimeridian and the pole, where geojson-vt's
  // float shoelace still resolves so small an area.)
  assert.equal(dotMaxZoom(square(-180, 84.9, 1e-7)[0]), 18)
})

test("footprintDots: one dot per part cut away at some zoom, none for large footprints", () => {
  const fc: FeatureCollection = { type: "FeatureCollection", features: [
    { type: "Feature", properties: { label: "mesh" }, geometry: { type: "Polygon", coordinates: square(2.3, 48.8, 0.002) } },
    { type: "Feature", properties: { label: "patches" }, geometry: { type: "MultiPolygon", coordinates: [square(10, 45, 0.01), square(11, 45, 0.01)] } },
    { type: "Feature", properties: { label: "country" }, geometry: { type: "Polygon", coordinates: square(-5, 42, 10) } },
    { type: "Feature", properties: { label: "line" }, geometry: { type: "LineString", coordinates: [[0, 0], [1, 1]] } },
  ] }
  const dots = footprintDots(fc)
  assert.deepEqual(dots.features.map((f) => f.properties?.label), ["mesh", "patches", "patches"])
  const [mesh] = dots.features
  assert.deepEqual(mesh.geometry.coordinates.map((c) => +c.toFixed(4)), [2.301, 48.801])
  // ~0.002 degrees (~150 m at 48.8°N): cut away up to about z7, a polygon
  // from z8 (where it spans ~1 px) — no dot over a visible outline.
  const z = mesh.properties!.dotMaxZoom as number
  assert.ok(z > 6 && z < 8, String(z))
})
