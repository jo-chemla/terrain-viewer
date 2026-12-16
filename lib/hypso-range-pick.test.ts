// node scripts/test-lib.mjs lib/hypso-range-pick.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { pickHypsoBound } from "./hypso-range-pick"
import { demTilesElevationAt, type DemTile } from "./maplibre-internals"

const range = { minElevation: 0, maxElevation: 100, hypsoSliderMinBound: -20, hypsoSliderMaxBound: 120 }

test("a pick sets its bound and that end of the slider, and leaves the other", () => {
  assert.deepEqual(pickHypsoBound(range, "min", 12.34), { ...range, minElevation: 12.3, hypsoSliderMinBound: 12.3 })
  assert.deepEqual(pickHypsoBound(range, "max", 80), { ...range, maxElevation: 80, hypsoSliderMaxBound: 80 })
})

test("a pick past the other bound moves the whole range, and the track grows", () => {
  assert.deepEqual(pickHypsoBound(range, "min", 500), { ...range, minElevation: 500, maxElevation: 600, hypsoSliderMinBound: 500, hypsoSliderMaxBound: 600 })
  assert.deepEqual(pickHypsoBound(range, "max", -80.5), { ...range, minElevation: -180.5, maxElevation: -80.5, hypsoSliderMinBound: -181, hypsoSliderMaxBound: -80.5 })
})

test("symmetric: the magnitude, whatever the sign", () => {
  const r = pickHypsoBound(range, "magnitude", -7.25)
  assert.deepEqual([r.minElevation, r.maxElevation], [-7.2, 7.2])
})

test("the finest decoded tile at the place is read, between its pixels", () => {
  // Tile 1/1/0 (east, north), a plane rising eastward: value = column.
  const dem = (k: number) => ({ min: 0, max: 0, dim: 4, get: (x: number) => x * k })
  const tiles: DemTile[] = [
    { tileID: { canonical: { x: 0, y: 0, z: 0 }, wrap: 0 }, dem: dem(1000) },
    { tileID: { canonical: { x: 1, y: 0, z: 1 }, wrap: 0 }, dem: dem(1) },
    { tileID: { canonical: { x: 2, y: 0, z: 2 }, wrap: 0 }, dem: null },
  ]
  assert.equal(demTilesElevationAt(tiles, 90, 45), 1.5)
  assert.equal(demTilesElevationAt(tiles, 90 - 360, 45), 1.5)
  assert.equal(demTilesElevationAt(tiles.slice(1), -90, 45), null)
})
