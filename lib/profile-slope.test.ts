// node scripts/test-lib.mjs lib/profile-slope.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { profileSlopes, slopeClassIndex, SLOPE_CLASSES } from "./profile-slope"
import type { ProfilePoint } from "./elevation-query"

const line = (n: number, stepM: number, elev: (d: number) => number | null): ProfilePoint[] =>
  Array.from({ length: n }, (_, i) => ({ lng: 0, lat: 0, distanceM: i * stepM, elevation: elev(i * stepM) }))

test("a constant grade reads as itself everywhere", () => {
  const { grades, spacingM } = profileSlopes(line(100, 10, (d) => 100 + d * 0.08))
  assert.equal(spacingM, 10)
  for (const g of grades) assert.ok(Math.abs((g as number) - 8) < 1e-9)
})

test("runs of equal samples (a DEM coarser than the sampling) widen the window", () => {
  // 30 m cells read every 10 m: steps of three equal values.
  const pts = line(90, 10, (d) => Math.floor(d / 30) * 3)
  const r = profileSlopes(pts)
  assert.ok(Math.abs(r.cellM - 30) < 1e-9)
  assert.equal(r.windowM, 60)
  // Mid-profile the staircase reads as its 10 % mean, not 0 or 30 %.
  for (let i = 10; i < 80; i++) assert.ok(Math.abs((r.grades[i] as number) - 10) < 2.6, `grade ${r.grades[i]} at ${i}`)
})

test("nulls stay null and do not break the window", () => {
  const r = profileSlopes(line(50, 5, (d) => (d > 100 && d < 130 ? null : -d * 0.2)))
  assert.equal(r.grades[25], null)
  assert.ok(Math.abs((r.grades[5] as number) + 20) < 1e-9)
})

test("classes are symmetric up and down", () => {
  assert.equal(slopeClassIndex(3), 0)
  assert.equal(slopeClassIndex(-3), 0)
  assert.equal(slopeClassIndex(-7), 1)
  assert.equal(slopeClassIndex(12), 2)
  assert.equal(slopeClassIndex(-40), SLOPE_CLASSES.length - 1)
})

test("too few samples give no grade", () => {
  assert.deepEqual(profileSlopes(line(1, 10, () => 5)).grades, [null])
})
