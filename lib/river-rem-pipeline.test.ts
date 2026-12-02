// node scripts/test-lib.mjs lib/river-rem-pipeline.test.ts
// The steps the map's engine and the tile service share
// (lib/river-rem-pipeline.ts): the water levels from the heights read, and
// the trend grid filled by each method, against the one-go functions of
// lib/river-rem.ts.
import { test } from "node:test"
import assert from "node:assert/strict"
import { riverTrendPoints, trendPointsExtent, fillRiverTrend, type RiverSamples } from "./river-rem-pipeline"
import { createTrendGrid, fillTrendEdt, sampleTrend, lngToMercX, latToMercY, type LngLat } from "./river-rem"

/** A river running south over 0.2 degrees, its heights falling 2 m with a
 *  bridge (3 m too high) halfway. */
function samples(drawnUpstream = false): RiverSamples {
  const line: LngLat[] = Array.from({ length: 101 }, (_, i) => [3.3 + 0.01 * Math.sin(i / 8), 46.6 - 0.002 * i])
  const elevations = Float64Array.from(line, (_, i) => 100 - 0.02 * i + (i === 50 ? 3 : 0))
  if (drawnUpstream) { line.reverse(); elevations.reverse() }
  return { perLine: [line], elevations, zoom: 14, spacingM: 222, lengthM: 22000, lines: [line], banks: 0, perStation: 1, pixelM: 5, tiles: 4, sampleMs: 1 }
}

test("the levels never rise downstream, and a bridge is taken out", () => {
  const p = riverTrendPoints(samples(), { monotone: "min", smooth: false, drawn: false })!
  assert.equal(p.points.x.length, 101)
  for (let i = 1; i < 101; i++) assert.ok(p.points.z[i] <= p.points.z[i - 1] + 1e-9)
  assert.ok(Math.abs(p.points.z[50] - 99.02) < 1e-9, `the bridge read 102 m, the level the one before it, 99.02 m (${p.points.z[50]})`)
  assert.equal(p.corrected, 1)
  assert.equal(p.points.starts![0], 1)
  assert.equal(p.points.x[0], lngToMercX(3.3)); assert.equal(p.points.y[0], latToMercY(46.6))
})

test("a drawn line is read from its higher end", () => {
  const up = riverTrendPoints(samples(true), { monotone: "min", smooth: true, drawn: true })!
  const down = riverTrendPoints(samples(), { monotone: "min", smooth: true, drawn: false })!
  assert.ok(Math.abs(up.levelHigh - down.levelHigh) < 1e-6 && Math.abs(up.levelLow - down.levelLow) < 1e-6)
})

test("no heights, no trend", () => {
  const s = samples()
  s.elevations.fill(NaN)
  assert.equal(riverTrendPoints(s, { monotone: "min", smooth: true, drawn: false }), null)
})

test("the distance transform fill is fillTrendEdt's, and a step can stop it", async () => {
  const s = samples()
  const p = riverTrendPoints(s, { monotone: "min", smooth: true, drawn: false })!
  const extent = trendPointsExtent(p.points)
  assert.ok(extent.x1 - extent.x0 > 6000)
  const a = createTrendGrid(extent, 256), b = createTrendGrid(extent, 256)
  const r = await fillRiverTrend(a, p.points, { method: "edt", power: 1, neighborsSetting: 0, blend: 0, lines: s.lines })
  fillTrendEdt(b, p.points)
  assert.ok(r && r.neighbors >= 5 && r.cellM > 0)
  assert.deepEqual(Array.from(a.data), Array.from(b.data))
  assert.equal(a.dist, undefined, "the distances are dropped once used")
  // Blended, the level beside the river is unchanged.
  const c = createTrendGrid(extent, 256)
  await fillRiverTrend(c, p.points, { method: "edt", power: 1, neighborsSetting: 0, blend: 0.5, lines: s.lines })
  const mx = p.points.x[50], my = p.points.y[50]
  assert.ok(Math.abs(sampleTrend(c, mx, my) - p.points.z[50]) < 0.05)
  // IDW and the scan fill every cell too.
  for (const method of ["idw", "nearest"] as const) {
    const g = createTrendGrid(extent, 64)
    await fillRiverTrend(g, p.points, { method, power: 1, neighborsSetting: 0, blend: 0.5, lines: s.lines })
    assert.ok(Array.from(g.data).every(Number.isFinite), method)
  }
  // A step that says stop: null, nothing more run.
  let runs = 0
  const stopped = await fillRiverTrend(createTrendGrid(extent, 256), p.points, { method: "edt", power: 1, neighborsSetting: 0, blend: 0.5, lines: s.lines, step: (_f, run) => { run(); runs++; return runs < 2 } })
  assert.equal(stopped, null); assert.equal(runs, 2)
})
