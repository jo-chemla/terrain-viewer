// node scripts/test-lib.mjs lib/profile-slope.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { profileSlopes, slopeClassIndex, slopeLineGradient, slopeSegments, SLOPE_CLASSES } from "./profile-slope"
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

test("the map line's gradient: the chart's bands per segment, as a sharp step over line-progress", () => {
  // Flat for 500 m, then a 12 % climb for 500 m: green, then orange.
  const pts = line(101, 10, (d) => (d <= 500 ? 100 : 100 + (d - 500) * 0.12))
  const segs = slopeSegments(pts)
  assert.equal(segs.length, 100)
  assert.equal(segs[0].band, 0)
  assert.equal(segs[99].band, 2)
  const g = slopeLineGradient(pts)!
  assert.deepEqual(g.slice(0, 3), ["step", ["line-progress"], SLOPE_CLASSES[0].color])
  assert.equal(g[g.length - 1], SLOPE_CLASSES[2].color)
  // Stops strictly increase in (0, 1), and every color is a band's.
  const stops = g.slice(3).filter((_, i) => i % 2 === 0) as number[]
  for (let i = 0; i < stops.length; i++) { assert.ok(stops[i] > 0 && stops[i] < 1); if (i) assert.ok(stops[i] > stops[i - 1]) }
  const colors = new Set(SLOPE_CLASSES.map((c) => c.color))
  for (const c of g.slice(4).filter((_, i) => i % 2 === 0)) assert.ok(colors.has(c as string))
  // The change sits near 500 m of 1000 (the window smooths it a little).
  assert.ok(Math.abs(stops[0] - 0.5) < 0.1, String(stops[0]))
  // Gaps carry no segment; fewer than two valid samples, no gradient.
  assert.equal(slopeLineGradient([{ lng: 0, lat: 0, distanceM: 0, elevation: 1 }, { lng: 0, lat: 0, distanceM: 10, elevation: null }]), null)
})

test("a line in one slope band still gets a valid step expression", () => {
  const g = slopeLineGradient(line(50, 10, () => 100))!
  assert.deepEqual(g, ["step", ["line-progress"], SLOPE_CLASSES[0].color, 1, SLOPE_CLASSES[0].color])
})

test("slope schemes: avalanche bounds are degrees, an unknown id is the default", async () => {
  const { SLOPE_SCHEMES, slopeScheme, formatGrade } = await import("./profile-slope")
  assert.equal(slopeScheme("nope").id, "default")
  assert.equal(slopeScheme(undefined).classes, SLOPE_CLASSES)
  const av = slopeScheme("avalanche")
  // 30° is a 57.7 % grade: 29° is in the 25–30 band, 31° in 30–35.
  const pct = (deg: number) => Math.tan((deg * Math.PI) / 180) * 100
  assert.equal(av.classes[slopeClassIndex(pct(29), av.classes)].label, "25–30")
  assert.equal(av.classes[slopeClassIndex(-pct(31), av.classes)].label, "30–35")
  assert.equal(av.classes[slopeClassIndex(pct(50), av.classes)].label, "> 45")
  assert.equal(formatGrade(100, "°"), "+45.0°")
  assert.equal(formatGrade(-8, "%"), "-8.0 %")
  const road = slopeScheme("road")
  assert.equal(road.classes[slopeClassIndex(7, road.classes)].label, "6–9")
  for (const s of SLOPE_SCHEMES) for (let i = 1; i < s.classes.length; i++) assert.ok(s.classes[i].min > s.classes[i - 1].min, s.id)
  // The map line uses the scheme's colors.
  const pts = line(100, 10, (d) => 100 + d * 0.07)
  const g = slopeLineGradient(pts, road.classes) as unknown[]
  assert.equal(g[2], road.classes[2].color)
})
