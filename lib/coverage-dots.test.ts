// node scripts/test-lib.mjs lib/coverage-dots.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import type { FeatureCollection } from "geojson"
import { dotMaxZoom, dotMinPx, footprintDots, DOT_MIN_PX } from "./coverage-dots"

const square = (x: number, y: number, d: number) => [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]]

test("dotMaxZoom: the zoom at which the part reaches DOT_MIN_PX", () => {
  // A 360/512-degree-wide part is 1 px at z0, so DOT_MIN_PX px at log2(DOT_MIN_PX).
  const d = 360 / 512
  assert.ok(Math.abs(dotMaxZoom([0, 0, d, 0]) - Math.log2(DOT_MIN_PX)) < 1e-9)
  // Half the size, one zoom later.
  assert.ok(Math.abs(dotMaxZoom([0, 0, d / 2, 0]) - Math.log2(DOT_MIN_PX) - 1) < 1e-9)
  assert.equal(dotMaxZoom([2, 48, 2, 48]), 99)
})

test("footprintDots: one dot per tiny part, none for large footprints", () => {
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
  // ~0.002 degrees: still under 4 px around z9, drawn as a polygon by z11.
  assert.ok(mesh.properties!.dotMaxZoom > 9 && mesh.properties!.dotMaxZoom < 11)
})

test("dotMinPx: two outline widths, never under DOT_MIN_PX", () => {
  assert.equal(dotMinPx(1.5), DOT_MIN_PX)
  assert.equal(dotMinPx(3), 6)
  assert.equal(dotMinPx(0), DOT_MIN_PX)
  assert.equal(dotMinPx(NaN), DOT_MIN_PX)
})

test("footprintDots: a per-feature minPx moves the switch to a later zoom", () => {
  const fc: FeatureCollection = { type: "FeatureCollection", features: [
    { type: "Feature", properties: { label: "thin", lineWidth: 1.5 }, geometry: { type: "Polygon", coordinates: square(2.3, 48.8, 0.002) } },
    { type: "Feature", properties: { label: "bold", lineWidth: 4 }, geometry: { type: "Polygon", coordinates: square(2.3, 48.8, 0.002) } },
  ] }
  const dots = footprintDots(fc, (p) => dotMinPx(p?.lineWidth ?? 1.5))
  const [thin, bold] = dots.features.map((f) => f.properties!.dotMaxZoom as number)
  // 8 px instead of 4 px: exactly one zoom later.
  assert.ok(Math.abs(bold - thin - 1) < 1e-9)
  // A plain number still works as before.
  assert.equal(footprintDots(fc, DOT_MIN_PX).features[0].properties!.dotMaxZoom, thin)
})
