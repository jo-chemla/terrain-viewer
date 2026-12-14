// node scripts/test-lib.mjs lib/point-metrics.test.ts
// The Elevation Picker's single-point table on synthetic DEM windows.
import { test } from "node:test"
import assert from "node:assert/strict"
import { computePointMetrics, cardinalOf, type DemWindow } from "./point-metrics"

const RES = 10 // m a cell
/** A (2r+1)^2 window of f(x east m, y north m), the point at the origin. */
function grid(radius: number, f: (x: number, y: number) => number): DemWindow {
  const side = 2 * radius + 1
  const data = new Float32Array(side * side)
  for (let row = 0; row < side; row++) for (let col = 0; col < side; col++) {
    data[row * side + col] = f((col - radius) * RES, (radius - row) * RES)
  }
  return { data, radius, resXM: RES, resYM: RES }
}
const near = (a: number | null | undefined, b: number, eps = 1e-3) => {
  assert.ok(a !== null && a !== undefined && Math.abs(a - b) < eps, `${a} ≉ ${b}`)
}

test("flat ground: slope 0, no aspect, sky fully open, openness 90°", () => {
  const m = computePointMetrics(grid(8, () => 500))
  near(m.elevation, 500)
  near(m.slopeDeg, 0)
  assert.equal(m.aspectDeg, null)
  near(m.tpiM, 0); near(m.roughnessM, 0); near(m.triM, 0)
  near(m.curvature?.combined, 0)
  near(m.svfPct, 100, 0.01)
  near(m.opennessPosDeg, 90, 0.01)
  near(m.opennessNegDeg, 90, 0.01)
})

test("a 45° plane rising to the north faces south: slope 45°, aspect 180°", () => {
  const m = computePointMetrics(grid(4, (_x, y) => 100 + y))
  near(m.slopeDeg, 45)
  near(m.aspectDeg, 180)
  // A plane has no curvature and sits at its neighbours' mean.
  near(m.curvature?.combined, 0); near(m.curvature?.profile, 0); near(m.curvature?.plan, 0)
  near(m.tpiM, 0)
  near(m.roughnessM, 2 * RES)
})

test("aspect: rising to the south faces north (0°), to the west faces east (90°)", () => {
  near(computePointMetrics(grid(2, (_x, y) => -0.5 * y)).aspectDeg, 0)
  near(computePointMetrics(grid(2, (x) => -0.5 * x)).aspectDeg, 90)
  near(computePointMetrics(grid(2, (x) => 0.5 * x)).aspectDeg, 270)
  // Down to the north-east: 45°.
  near(computePointMetrics(grid(2, (x, y) => -x - y)).aspectDeg, 45)
  // tan(slope) = 0.5 → 26.565°
  near(computePointMetrics(grid(2, (x) => 0.5 * x)).slopeDeg, Math.atan(0.5) * 180 / Math.PI)
})

test("a summit reads convex, above its neighbours, open above 90°", () => {
  const m = computePointMetrics(grid(8, (x, y) => 1000 - 0.01 * (x * x + y * y)))
  assert.ok((m.tpiM ?? 0) > 0)
  assert.ok((m.curvature?.combined ?? 0) < 0)
  assert.ok((m.opennessPosDeg ?? 0) > 90)
  near(m.svfPct, 100, 0.01)
})

test("a pit sees less sky", () => {
  const m = computePointMetrics(grid(8, (x, y) => 0.05 * (x * x + y * y)))
  assert.ok((m.svfPct ?? 100) < 100)
  assert.ok((m.tpiM ?? 0) < 0)
  assert.ok((m.opennessPosDeg ?? 90) < 90)
})

test("sun: facing it is lit at incidence 0, facing away is self-shadowed", () => {
  // Plane rising to the north at 45° faces south: a sun in the south at 45° hits it square.
  const facing = computePointMetrics(grid(4, (_x, y) => y), { sun: { azimuthDeg: 180, altitudeDeg: 45 } })
  near(facing.sun?.incidenceDeg, 0, 1e-6)
  near(facing.sun?.illumination, 1, 1e-6)
  assert.equal(facing.sun?.state, "lit")
  const away = computePointMetrics(grid(4, (_x, y) => y), { sun: { azimuthDeg: 0, altitudeDeg: 30 } })
  assert.equal(away.sun?.state, "self")
  const night = computePointMetrics(grid(4, () => 0), { sun: { azimuthDeg: 0, altitudeDeg: -5 } })
  assert.equal(night.sun?.state, "below-horizon")
})

test("sun: a wall toward the sun casts a shadow on flat ground", () => {
  // A 100 m wall 50 m to the east; low sun in the east.
  const w = grid(10, (x) => (x >= 50 ? 100 : 0))
  assert.equal(computePointMetrics(w, { sun: { azimuthDeg: 90, altitudeDeg: 20 }, shadowRadiusPx: 10 }).sun?.state, "cast")
  // Sun in the west: nothing between it and the point.
  assert.equal(computePointMetrics(w, { sun: { azimuthDeg: 270, altitudeDeg: 20 }, shadowRadiusPx: 10 }).sun?.state, "lit")
  // Sun high enough to clear the wall (atan(100/50) = 63.4°).
  assert.equal(computePointMetrics(w, { sun: { azimuthDeg: 90, altitudeDeg: 70 }, shadowRadiusPx: 10 }).sun?.state, "lit")
})

test("missing data leaves the 3x3 measures empty", () => {
  const w = grid(2, () => 10)
  w.data[1 * 5 + 2] = NaN
  const m = computePointMetrics(w)
  assert.equal(m.slopeDeg, null)
  assert.equal(m.tpiM, null)
  near(m.elevation, 10)
})

test("cardinal names", () => {
  assert.equal(cardinalOf(0), "N")
  assert.equal(cardinalOf(359), "N")
  assert.equal(cardinalOf(90), "E")
  assert.equal(cardinalOf(200), "SSW")
  assert.equal(cardinalOf(315), "NW")
})
