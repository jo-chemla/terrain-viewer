// node scripts/test-lib.mjs lib/ndsm-volume.test.ts
// The nDSM mode's change volume over a polygon: synthetic grids, no fetch
// (the end-to-end case puts its tiles in the decoded-tile cache).
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  accumulateTileVolume, emptyVolume, finishVolume, formatArea, formatVolume, lngLatToWorldPx, measureChangeVolume,
  metresPerPixel, ringsAreaM2, tilesForPolygon, worldPxToLat, EARTH_CIRCUMFERENCE_M, type LngLat,
} from "./ndsm-volume"
import { deadbandFromSlider, deadbandToSlider, NDSM_DEADBAND_MAX, NDSM_DEADBAND_SLIDER_MAX } from "./ndsm-mode"
import { sharedTileCache, type DecodedTile } from "./normal-derived-protocol"

const N = 256
const grid = (f: (row: number, col: number) => number) => {
  const out = new Float64Array(N * N)
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) out[r * N + c] = f(r, c)
  return out
}
const zeros = grid(() => 0)

/** The lng/lat of a world pixel corner of tile (z, tx, ty). */
const corner = (z: number, tx: number, ty: number, col: number, row: number): LngLat => {
  const size = N * 2 ** z
  return [((tx * N + col) / size) * 360 - 180, worldPxToLat(ty * N + row, z, N)]
}
/** A pixel-aligned rectangle of tile (z, tx, ty), cols c0..c1-1, rows r0..r1-1. */
const rect = (z: number, tx: number, ty: number, c0: number, r0: number, c1: number, r1: number): LngLat[][] =>
  [[corner(z, tx, ty, c0, r0), corner(z, tx, ty, c1, r0), corner(z, tx, ty, c1, r1), corner(z, tx, ty, c0, r1)]]

// A tile near the equator at z14 (pixels ~9.55 m) and one at 60° N.
const Z = 14
const EQ = { x: 8192, y: 8191 }
const NORTH = (() => { const [x, y] = lngLatToWorldPx(10, 60, Z, 1); return { x: Math.floor(x), y: Math.floor(y) } })()

test("pixel area follows cos²(lat) of the pixel center", () => {
  const poly = rect(Z, NORTH.x, NORTH.y, 0, 0, N, N)
  const acc = accumulateTileVolume(emptyVolume(), poly, Z, NORTH.x, NORTH.y, grid(() => 1), zeros, N)
  assert.equal(acc.pixels, N * N)
  let expected = 0
  for (let r = 0; r < N; r++) expected += N * metresPerPixel(worldPxToLat(NORTH.y * N + r + 0.5, Z, N), Z, N) ** 2
  assert.ok(Math.abs(acc.areaM2 - expected) / expected < 1e-9)
  // And matches the polygon's own area on the sphere within 0.1%.
  assert.ok(Math.abs(acc.areaM2 - ringsAreaM2(poly)) / acc.areaM2 < 1e-3, `${acc.areaM2} vs ${ringsAreaM2(poly)}`)
  // A tile at 60° N is a quarter of an equatorial one.
  const eq = accumulateTileVolume(emptyVolume(), rect(Z, EQ.x, EQ.y, 0, 0, N, N), Z, EQ.x, EQ.y, zeros, zeros, N)
  assert.ok(Math.abs(acc.areaM2 / eq.areaM2 - 0.25) < 0.01)
  assert.ok(Math.abs(eq.areaM2 - (EARTH_CIRCUMFERENCE_M / 2 ** Z) ** 2) / eq.areaM2 < 1e-4)
})

test("cut, fill, net and mean over a known pattern", () => {
  // Left half +2 m, right half -1 m, over a 100 x 50 px rectangle.
  const a = grid((_, c) => (c < 128 ? 12 : 9)), b = grid(() => 10)
  const poly = rect(Z, EQ.x, EQ.y, 78, 100, 178, 150)
  const r = finishVolume(accumulateTileVolume(emptyVolume(), poly, Z, EQ.x, EQ.y, a, b, N))
  assert.equal(r.pixels, 100 * 50)
  const px = r.areaM2 / r.pixels
  assert.ok(Math.abs(r.fillM3 - 2 * 50 * 50 * px) / r.fillM3 < 1e-6)
  assert.ok(Math.abs(r.cutM3 - 1 * 50 * 50 * px) / r.cutM3 < 1e-6)
  assert.ok(Math.abs(r.netM3 - (r.fillM3 - r.cutM3)) < 1e-6)
  assert.ok(Math.abs(r.meanM - 0.5) < 1e-6)
  assert.equal(r.coverage, 1)
  assert.ok(Math.abs(r.fillAreaM2 - r.cutAreaM2) / r.fillAreaM2 < 1e-6)
})

test("offset and Minimum Change are applied as the layer does", () => {
  const a = grid((_, c) => (c < 128 ? 0.3 : 3)), b = zeros
  const poly = rect(Z, EQ.x, EQ.y, 0, 0, N, N)
  // Min. change 0.5 m: the 0.3 m half is no change, the 3 m half counts.
  const banded = finishVolume(accumulateTileVolume(emptyVolume(), poly, Z, EQ.x, EQ.y, a, b, N, { deadbandM: 0.5 }))
  assert.equal(banded.cutM3, 0)
  assert.ok(Math.abs(banded.fillAreaM2 / banded.areaM2 - 0.5) < 1e-3)
  assert.equal(banded.coverage, 1, "pixels inside the band are covered, with zero change")
  // Offset -1 m: 0.3 → -0.7 (cut), 3 → 2 (fill).
  const off = finishVolume(accumulateTileVolume(emptyVolume(), poly, Z, EQ.x, EQ.y, a, b, N, { offsetM: -1 }))
  assert.ok(Math.abs(off.cutM3 / off.fillM3 - 0.7 / 2) < 1e-3)
  // Exactly at the band is kept (the protocol hides |d| < band only).
  const at = finishVolume(accumulateTileVolume(emptyVolume(), poly, Z, EQ.x, EQ.y, grid(() => 0.5), b, N, { deadbandM: 0.5 }))
  assert.ok(at.fillM3 > 0)
})

test("nodata pixels are excluded and reported as coverage", () => {
  const a = grid((r) => (r < 64 ? NaN : 1)), b = grid((_, c) => (c >= 192 ? NaN : 0))
  const r = finishVolume(accumulateTileVolume(emptyVolume(), rect(Z, EQ.x, EQ.y, 0, 0, N, N), Z, EQ.x, EQ.y, a, b, N))
  assert.equal(r.validPixels, 192 * 192)
  assert.ok(Math.abs(r.coverage - (192 * 192) / (N * N)) < 1e-3)
  assert.ok(Math.abs(r.meanM - 1) < 1e-9, "the mean is over the covered area")
})

test("a triangle takes the pixels whose centers are inside it", () => {
  const [p0, p1, p2] = [corner(Z, EQ.x, EQ.y, 0, 0), corner(Z, EQ.x, EQ.y, N, 0), corner(Z, EQ.x, EQ.y, 0, N)]
  const r = accumulateTileVolume(emptyVolume(), [[p0, p1, p2]], Z, EQ.x, EQ.y, zeros, zeros, N)
  // Half the tile, within a row's worth of the diagonal.
  assert.ok(Math.abs(r.pixels - (N * N) / 2) <= N, String(r.pixels))
  assert.ok(Math.abs(r.areaM2 - ringsAreaM2([[p0, p1, p2]])) / r.areaM2 < 0.01)
})

test("a hole is left out (even-odd)", () => {
  const outer = rect(Z, EQ.x, EQ.y, 0, 0, N, N)[0], hole = rect(Z, EQ.x, EQ.y, 64, 64, 192, 192)[0]
  const r = accumulateTileVolume(emptyVolume(), [outer, hole], Z, EQ.x, EQ.y, zeros, zeros, N)
  assert.equal(r.pixels, N * N - 128 * 128)
})

test("a polygon over several tiles adds up", () => {
  // A 2 x 2 tile square: each tile counted once, no seam.
  const poly: LngLat[][] = [[corner(Z, EQ.x, EQ.y, 0, 0), corner(Z, EQ.x + 1, EQ.y, N, 0), corner(Z, EQ.x + 1, EQ.y + 1, N, N), corner(Z, EQ.x, EQ.y + 1, 0, N)]]
  const { z, tiles } = tilesForPolygon(poly, Z)
  assert.equal(z, Z)
  assert.equal(tiles.length, 4)
  const acc = emptyVolume()
  for (const [x, y] of tiles) accumulateTileVolume(acc, poly, z, x, y, grid(() => 1), zeros, N)
  assert.equal(acc.pixels, 4 * N * N)
  // Capped tiles: the zoom goes down.
  assert.equal(tilesForPolygon(poly, Z + 4, 4).z, Z)
  assert.ok(tilesForPolygon(poly, Z, 1).z < Z)
})

test("end to end through the decoded-tile cache, Invert by operand order", async () => {
  const A = { template: "https://va.test/{z}/{x}/{y}.png", encoding: "mapbox" as const }
  const B = { template: "https://vb.test/{z}/{x}/{y}.png", encoding: "terrarium" as const }
  const flat = (v: number): DecodedTile => ({ data: new Float32Array(N * N).fill(v), width: N, height: N })
  sharedTileCache.set(`https://va.test/${Z}/${EQ.x}/${EQ.y}.png`, Promise.resolve(flat(105)))
  sharedTileCache.set(`https://vb.test/${Z}/${EQ.x}/${EQ.y}.png`, Promise.resolve(flat(100)))
  const poly = rect(Z, EQ.x, EQ.y, 28, 28, 228, 228)
  const r = await measureChangeVolume(poly, Z, A, B, { offsetM: -1 })
  assert.equal(r.z, Z)
  assert.equal(r.tiles, 1)
  assert.ok(Math.abs(r.meanM - 4) < 1e-6)
  assert.ok(Math.abs(r.fillM3 - 4 * r.areaM2) / r.fillM3 < 1e-6)
  const inv = await measureChangeVolume(poly, Z, B, A)
  assert.ok(Math.abs(inv.cutM3 - 5 * inv.areaM2) / inv.cutM3 < 1e-6)
  assert.ok(Math.abs(r.pixelM - metresPerPixel(0, Z)) < 0.01)
})

test("Min. Change slider: fine under 2 m, to 15 m, round trip", () => {
  assert.equal(deadbandFromSlider(0), 0)
  assert.equal(deadbandFromSlider(1), 0.05)
  assert.equal(deadbandFromSlider(40), 2)
  assert.equal(deadbandFromSlider(41), 2.25)
  assert.equal(deadbandFromSlider(NDSM_DEADBAND_SLIDER_MAX), NDSM_DEADBAND_MAX)
  assert.equal(NDSM_DEADBAND_MAX, 15)
  for (let p = 0; p <= NDSM_DEADBAND_SLIDER_MAX; p++) assert.equal(deadbandToSlider(deadbandFromSlider(p)), p)
  // A typed value between steps sits between positions.
  assert.ok(deadbandToSlider(0.33) > 6 && deadbandToSlider(0.33) < 7)
})

test("readable units: area in m², ha, km²; volume in grouped m³, then million m³", () => {
  assert.equal(formatArea(0), "0 m²")
  assert.equal(formatArea(512.345), "512 m²")
  assert.equal(formatArea(9999), "9,999 m²")
  assert.equal(formatArea(10000), "1 ha")
  assert.equal(formatArea(123456), "12.3 ha")
  assert.equal(formatArea(999000), "99.9 ha")
  assert.equal(formatArea(1e6), "1 km²")
  assert.equal(formatArea(2.5e7), "25 km²")
  assert.equal(formatVolume(0), "0 m³")
  assert.equal(formatVolume(3.456), "3.5 m³")
  assert.equal(formatVolume(3.2), "3.2 m³")
  assert.equal(formatVolume(742.4), "742 m³")
  assert.equal(formatVolume(8453), "8,450 m³")
  assert.equal(formatVolume(113456), "113,000 m³")
  assert.equal(formatVolume(-113456), "-113,000 m³")
  assert.equal(formatVolume(999999), "1 million m³")
  assert.equal(formatVolume(1.2e6), "1.2 million m³")
  assert.equal(formatVolume(1.2398e6), "1.24 million m³")
  assert.equal(formatVolume(-4.5e6), "-4.5 million m³")
  assert.equal(formatVolume(3e9), "3 billion m³")
  assert.equal(formatVolume(-0.001), "0 m³")
})
