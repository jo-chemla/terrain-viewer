// node scripts/test-lib.mjs lib/slope-class-ramps.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { colorRampsClassic, slopeClassRampStops, remapColorRampStops, SLOPE_CLASS_RAMP_MAX_DEG } from "./color-ramps"
import { SLOPE_SCHEMES } from "./profile-slope"

const deg = (pct: number) => (Math.atan(pct / 100) * 180) / Math.PI
const ramps = colorRampsClassic as Record<string, { name: string; colors: unknown[] }>

/** The color a stepped ramp draws at a slope angle (the stops are an interpolate held flat between bounds). */
function colorAt(colors: unknown[], value: number): string {
  let color = colors[4] as string
  for (let i = 3; i < colors.length; i += 2) if ((colors[i] as number) <= value) color = colors[i + 1] as string
  return color
}

test("one stepped ramp per profile scheme, in the profile's colors", () => {
  for (const scheme of SLOPE_SCHEMES) {
    const ramp = ramps[`slope-classes-${scheme.id}`]
    assert.ok(ramp, scheme.id)
    const stops = slopeClassRampStops(scheme.id)
    assert.deepEqual(stops.slice(0, -1).map((s) => s.color), scheme.classes.map((c) => c.color))
    assert.equal(stops[stops.length - 1].value, SLOPE_CLASS_RAMP_MAX_DEG)
    // Each class's color holds from its bound to the next one.
    scheme.classes.forEach((c, i) => {
      const from = deg(c.min)
      const to = i + 1 < scheme.classes.length ? deg(scheme.classes[i + 1].min) : SLOPE_CLASS_RAMP_MAX_DEG
      assert.equal(colorAt(ramp.colors, from + 1e-6), c.color, `${scheme.id} ${c.label} at its start`)
      assert.equal(colorAt(ramp.colors, (from + to) / 2), c.color, `${scheme.id} ${c.label} in its middle`)
    })
  }
})

test("grade bounds become angles; the avalanche scheme stays in whole degrees", () => {
  const hiking = slopeClassRampStops("hiking").map((s) => s.value)
  assert.deepEqual(hiking.map((v) => +v.toFixed(3)), [0, 2.862, 5.711, 8.531, 14.036, 21.801, 55])
  const road = slopeClassRampStops("road").map((s) => s.value)
  assert.deepEqual(road.map((v) => +v.toFixed(3)), [0, 1.718, 3.434, 5.143, 6.843, 8.531, 55])
  const avalanche = slopeClassRampStops("avalanche").map((s) => s.value)
  assert.deepEqual(avalanche.map((v) => +v.toFixed(9)), [0, 25, 30, 35, 40, 45, 55])
})

test("at the mode's default range (0 to 55°) the steps stay at their angles", () => {
  const ramp = ramps["slope-classes-avalanche"]
  const remapped = remapColorRampStops(ramp.colors, 0, 55)
  assert.equal(remapped.length, ramp.colors.length)
  remapped.forEach((v, i) => {
    if (typeof v === "number") assert.ok(Math.abs(v - (ramp.colors[i] as number)) < 1e-9, `stop ${i}: ${v}`)
    else assert.deepEqual(v, ramp.colors[i])
  })
})
