// The shadow removal's pure part (lib/deshadow.ts) on a scene made here: hills
// of known shape, ground of patchy brightness, lit by a known sun and sky.
//
//   node scripts/test-lib.mjs lib/deshadow.test.ts   (from the repository root)
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  bandGain, correctPixels, directLight, estimateSun, fitSky, fitStats, gridSlopes, horizonTan, lightTileFor, linearLuminance,
  makeFitGrid, SKY_BAND_FACTORS, slopeContrast, solarDeclination, sunAt, sunIsPossible, sunPath, sunSeparationDeg, tileLight, type Sun,
} from "./deshadow"

const W = 160, H = 160, CELL = 30
const toSrgb = (v: number) => Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(Math.min(1, v), 1 / 2.4) - 0.055))

// A small deterministic generator: the scene is the same on every run.
function rng(seed: number) { let s = seed; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296) }

function hills(): Float32Array {
  const z = new Float32Array(W * H), r = rng(7)
  const bumps = Array.from({ length: 14 }, () => ({ x: r() * W, y: r() * H, s: 8 + r() * 18, a: 250 + r() * 900 }))
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let v = 0
    for (const b of bumps) v += b.a * Math.exp(-((x - b.x) ** 2 + (y - b.y) ** 2) / (2 * b.s * b.s))
    z[y * W + x] = v
  }
  return z
}

/** The scene as an image: albedo in patches of 20 cells, lit by `sun` with sky share `c`. */
function render(z: Float32Array, sun: Sun, c: number): Uint8ClampedArray {
  const light = directLight(gridSlopes(z, W, H, CELL), sun, horizonTan(z, W, H, CELL, sun.azimuthDeg))
  const r = rng(3), patches = Array.from({ length: 64 }, () => 0.12 + r() * 0.25)
  const out = new Uint8ClampedArray(W * H * 4)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, albedo = patches[((y / 20) | 0) * 8 + ((x / 20) | 0)]
    for (let b = 0; b < 3; b++) out[i * 4 + b] = toSrgb(albedo * (light[i] + c * SKY_BAND_FACTORS[b]))
    out[i * 4 + 3] = 255
  }
  return out
}

const Z = hills()
const TRUE_SUN: Sun = { azimuthDeg: 140, altitudeDeg: 32 }
const TRUE_SKY = 0.25

test("a slope facing the sun is lit, its back is not", () => {
  // A ramp rising to the east at 45 degrees: its ground falls toward the west.
  const z = new Float32Array(9).map((_, i) => (i % 3) * CELL)
  const s = gridSlopes(z, 3, 3, CELL)
  const west = directLight(s, { azimuthDeg: 270, altitudeDeg: 45 })[4]
  const east = directLight(s, { azimuthDeg: 90, altitudeDeg: 30 })[4]
  assert.ok(Math.abs(west - 1) < 1e-6, `sun square on the slope: ${west}`)
  assert.equal(east, 0)
  // Flat ground gets sin(altitude).
  const flat = directLight(gridSlopes(new Float32Array(9), 3, 3, CELL), { azimuthDeg: 10, altitudeDeg: 30 })[4]
  assert.ok(Math.abs(flat - 0.5) < 1e-6)
})

test("a wall casts a shadow away from the sun, as long as its height over tan(altitude)", () => {
  const w = 40, z = new Float32Array(w * 3)
  for (let y = 0; y < 3; y++) z[y * w + 20] = 100 // a 100 m wall on column 20
  const hz = horizonTan(z, w, 3, 10, 90) // sun in the east
  const tan = Math.tan(30 * Math.PI / 180) // shadow 173 m long: 17 cells to the west
  assert.ok(hz[w + 10] > tan, "8 cells behind the wall is in shadow")
  assert.ok(hz[w + 1] < tan, "19 cells behind it is past the shadow")
  assert.equal(hz[w + 30], 0) // the sunny side
})

test("tileLight matches directLight and takes the shadow mask", () => {
  const n = 8, halo = 2, stride = n + 2 * halo
  const padded = new Float32Array(stride * stride)
  for (let y = 0; y < stride; y++) for (let x = 0; x < stride; x++) padded[y * stride + x] = x * 12 + y * 5
  const sun = { azimuthDeg: 200, altitudeDeg: 40 }
  const bytes = tileLight(padded, stride, n, halo, CELL, sun)
  const ref = directLight(gridSlopes(padded, stride, stride, CELL), sun)
  assert.ok(Math.abs(bytes[3 * n + 3] / 255 - ref[(3 + halo) * stride + 3 + halo]) < 0.01)
  const shadow = new Uint8ClampedArray(n * n * 4)
  for (let i = 0; i < n * n; i++) shadow[i * 4 + 3] = 255
  assert.equal(tileLight(padded, stride, n, halo, CELL, sun, shadow)[3 * n + 3], 0)
})

test("the gain: 1 on flat ground, capped by the sky light in shadow", () => {
  assert.ok(Math.abs(bandGain(Math.sin(40 * Math.PI / 180), 40, 0.3) - 1) < 1e-9)
  assert.ok(Math.abs(bandGain(0, 30, 0.25) - 3) < 1e-9) // (0.5 + 0.25) / 0.25
  assert.ok(Math.abs(bandGain(0, 30, 0.25, 0.5) - Math.sqrt(3)) < 1e-9)
})

test("the sun of a rendered scene is found, and its sky light", () => {
  const img = render(Z, TRUE_SUN, TRUE_SKY)
  const grid = makeFitGrid(linearLuminance(img), Z, W, H, CELL)
  const est = estimateSun(grid, { latDeg: 45, cellM: CELL, z: Z })
  assert.ok(est.confident, `not confident: r ${est.r}, runner-up ${est.runnerUpR}`)
  assert.ok(sunSeparationDeg(est, TRUE_SUN) < 6, `found ${est.azimuthDeg}/${est.altitudeDeg}`)
  assert.ok(Math.abs(est.sky - TRUE_SKY) < 0.08, `sky ${est.sky}`)
  // On the sun's path of a known day: the same sun to a few degrees.
  const day = 265, truth = sunAt(45, solarDeclination(day), 9.5)
  const dayGrid = makeFitGrid(linearLuminance(render(Z, truth, TRUE_SKY)), Z, W, H, CELL)
  const onPath = estimateSun(dayGrid, { latDeg: 45, cellM: CELL, z: Z, dayOfYear: day })
  assert.ok(sunSeparationDeg(onPath, truth) < 4, `found ${onPath.azimuthDeg}/${onPath.altitudeDeg} for ${truth.azimuthDeg}/${truth.altitudeDeg}`)
})

test("flat ground gives no estimate", () => {
  const img = new Uint8ClampedArray(W * H * 4).fill(128)
  const est = estimateSun(makeFitGrid(linearLuminance(img), new Float32Array(W * H), W, H, CELL), { latDeg: 45, cellM: CELL, z: new Float32Array(W * H) })
  assert.equal(est.confident, false)
  assert.equal(est.reason, "flat")
})

test("the correction evens sunny and shaded slopes, and leaves flat ground alone", () => {
  const img = render(Z, TRUE_SUN, TRUE_SKY)
  const grid = makeFitGrid(linearLuminance(img), Z, W, H, CELL)
  const hz = horizonTan(Z, W, H, CELL, TRUE_SUN.azimuthDeg)
  const light = directLight(grid.slopes, TRUE_SUN, hz)
  assert.ok(Math.abs(fitSky(grid, light) - TRUE_SKY) < 0.05)
  const before = slopeContrast(img, grid, light, TRUE_SUN, hz)
  const fixed = img.slice()
  correctPixels(fixed, W, H, { light, width: W, height: H, x0: 0, y0: 0, scale: 1 }, { altitudeDeg: TRUE_SUN.altitudeDeg, sky: TRUE_SKY, strength: 1 })
  const after = slopeContrast(fixed, grid, light, TRUE_SUN, hz)
  assert.ok(before.sunny / before.shaded > 1.8, `before ${before.sunny} / ${before.shaded}`)
  assert.ok(Math.abs(after.sunny / after.shaded - 1) < 0.12, `after ${after.sunny} / ${after.shaded}`)
  // The corrected image no longer follows the light.
  const flatGrid = makeFitGrid(linearLuminance(fixed), Z, W, H, CELL)
  assert.ok(Math.abs(fitStats(flatGrid, light, 0.3).r) < 0.1)
  // Strength 0 changes nothing; a flat tile under a flat light neither.
  const same = img.slice()
  correctPixels(same, W, H, { light, width: W, height: H, x0: 0, y0: 0, scale: 1 }, { altitudeDeg: 32, sky: 0.25, strength: 0 })
  assert.deepEqual(same, img)
  const flat = new Uint8ClampedArray(16).fill(120), flatLight = new Float32Array(4).fill(Math.sin(32 * Math.PI / 180))
  correctPixels(flat, 2, 2, { light: flatLight, width: 2, height: 2, x0: 0, y0: 0, scale: 1 }, { altitudeDeg: 32, sky: 0.25, strength: 1 })
  assert.deepEqual([...flat], new Array(16).fill(120))
})

test("black stays black, transparent stays untouched", () => {
  const px = new Uint8ClampedArray([0, 0, 0, 255, 3, 3, 3, 255, 90, 90, 90, 0, 90, 90, 90, 255])
  correctPixels(px, 4, 1, { light: new Float32Array(4), width: 4, height: 1, x0: 0, y0: 0, scale: 1 }, { altitudeDeg: 30, sky: 0.25, strength: 1 })
  assert.deepEqual([...px.slice(0, 12)], [0, 0, 0, 255, 3, 3, 3, 255, 90, 90, 90, 0])
  assert.ok(px[12] > 130, `a shadowed grey is lifted: ${px[12]}`)
  assert.ok(px[14] < px[12], "and loses its blue cast")
})

test("sunlit ground the DEM calls shadow is not lifted past the tile's sunlit brightness", () => {
  // A 20 x 20 tile of even grey (level 120): the left half lit, the right half
  // in the model's shadow although the image shows it just as bright.
  const w = 20, px = new Uint8ClampedArray(w * w * 4).fill(120), light = new Float32Array(w * w)
  for (let i = 0; i < w * w; i++) { px[i * 4 + 3] = 255; light[i] = i % w < 10 ? 0.5 : 0 }
  correctPixels(px, w, w, { light, width: w, height: w, x0: 0, y0: 0, scale: 1 }, { altitudeDeg: 30, sky: 0.1, strength: 1 })
  assert.equal(px[5 * 4], 120) // lit: unchanged
  // In full, the gain of 6 would clip it to white; past the lit mean only a power of it is kept.
  assert.ok(px[15 * 4 + 1] > 120 && px[15 * 4 + 1] < 160, `held back: ${px[15 * 4 + 1]}`)
  // A really dark shadow pixel in the same tile still gets its full gain.
  px.fill(120); for (let i = 0; i < w * w; i++) px[i * 4 + 3] = 255
  px[15 * 4] = px[15 * 4 + 1] = px[15 * 4 + 2] = 40
  correctPixels(px, w, w, { light, width: w, height: w, x0: 0, y0: 0, scale: 1 }, { altitudeDeg: 30, sky: 0.1, strength: 1 })
  assert.ok(px[15 * 4 + 1] > 95, `lifted: ${px[15 * 4 + 1]}`)
  // A deep shadow with a clipped red band comes out the colour of the sunlit ground, not green.
  px.fill(120); for (let i = 0; i < w * w; i++) px[i * 4 + 3] = 255
  px[15 * 4] = 0; px[15 * 4 + 1] = 22; px[15 * 4 + 2] = 14
  correctPixels(px, w, w, { light, width: w, height: w, x0: 0, y0: 0, scale: 1 }, { altitudeDeg: 30, sky: 0.1, strength: 1 })
  assert.ok(px[15 * 4 + 1] > 30 && Math.abs(px[15 * 4] - px[15 * 4 + 1]) <= 3, `grey like the lit ground: ${px[15 * 4]}, ${px[15 * 4 + 1]}, ${px[15 * 4 + 2]}`)
})

test("suns: the possible sky, the path of a day", () => {
  assert.equal(sunIsPossible(46, { azimuthDeg: 0, altitudeDeg: 40 }), false) // never high in the north at 46 N
  assert.equal(sunIsPossible(46, { azimuthDeg: 180, altitudeDeg: 60 }), true)
  assert.equal(sunIsPossible(-33, { azimuthDeg: 0, altitudeDeg: 60 }), true) // the southern noon sun is in the north
  const noon = sunAt(48.8566, 23.44, 12)
  assert.ok(Math.abs(noon.altitudeDeg - 64.6) < 0.1 && Math.abs(noon.azimuthDeg - 180) < 0.1)
  assert.ok(sunAt(48.8566, 0, 9).azimuthDeg < 180 && sunAt(48.8566, 0, 15).azimuthDeg > 180)
  const path = sunPath(46, 172)
  assert.ok(path.length > 40 && path.every((s) => s.altitudeDeg >= 8))
})

test("the DEM tile that lights an image tile", () => {
  assert.deepEqual(lightTileFor(12, 2100, 1450, 512, 0, 14), { z: 12, x: 2100, y: 1450, x0: 0, y0: 0, size: 512 })
  assert.deepEqual(lightTileFor(16, 33603, 23201, 512, 0, 14), { z: 14, x: 8400, y: 5800, x0: 384, y0: 128, size: 128 })
  assert.equal(lightTileFor(5, 16, 11, 512, 8, 14), null)
})
