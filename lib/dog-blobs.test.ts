// node scripts/test-lib.mjs lib/dog-blobs.test.ts
// The scale-space DoG mound detector (lib/dog-blobs.ts): the recursive blur
// is a Gaussian of the asked σ, and synthetic mounds come back at their
// place, size and height; ridges, holes and noise do not.
import { test } from "node:test"
import assert from "node:assert/strict"
import { gaussianBlur, detectDogBlobs, dogHaloPx, sigmaForDiameter, type DogBlobOptions } from "./dog-blobs"

const OPTS: DogBlobOptions = { minDiameterM: 8, maxDiameterM: 60, thresholdM: 0.3, edgeRatio: 5, polarity: "mounds" }

/** A padded tile (n + 2·halo a side) of z(x, y), x and y in meters from the
 *  tile's top-left corner, at `res` meters a pixel. */
function tile(n: number, halo: number, res: number, z: (x: number, y: number) => number) {
  const stride = n + 2 * halo
  const padded = new Float32Array(stride * stride)
  for (let r = 0; r < stride; r++) for (let c = 0; c < stride; c++) {
    padded[r * stride + c] = z((c - halo + 0.5) * res, (r - halo + 0.5) * res)
  }
  return { padded, stride }
}
const gauss = (x0: number, y0: number, h: number, s: number) => (x: number, y: number) =>
  h * Math.exp(-((x - x0) ** 2 + (y - y0) ** 2) / (2 * s * s))

test("the blur keeps the mean and has the asked variance", () => {
  for (const sigma of [1, 2.5, 6, 15]) {
    const w = 401
    const src = new Float32Array(w)
    src[200] = 1
    const out = gaussianBlur(src, w, 1, sigma)
    let sum = 0, m2 = 0
    for (let i = 0; i < w; i++) { sum += out[i]; m2 += out[i] * (i - 200) ** 2 }
    assert.ok(Math.abs(sum - 1) < 1e-3, `σ ${sigma}: sum ${sum}`)
    const measured = Math.sqrt(m2 / sum)
    assert.ok(Math.abs(measured - sigma) / sigma < 0.08, `σ ${sigma}: measured ${measured}`)
  }
})

test("a Gaussian mound comes back at its place, with σ and height (h = 2R at σ = s)", () => {
  const res = 1, n = 256
  const halo = dogHaloPx(OPTS, res)
  for (const [s, h] of [[4, 1], [7, 2.5], [12, 0.8]]) {
    const { padded, stride } = tile(n, halo, res, gauss(100, 140, h, s))
    const blobs = detectDogBlobs(padded, stride, halo, n, res, OPTS)
    assert.equal(blobs.length, 1, `s ${s}: ${JSON.stringify(blobs)}`)
    const b = blobs[0]
    assert.ok(Math.abs(b.col - 100) < 0.75 && Math.abs(b.row - 140) < 0.75, `s ${s}: at ${b.col}, ${b.row}`)
    assert.ok(Math.abs(b.sigmaM - s) / s < 0.12, `s ${s}: σ ${b.sigmaM}`)
    assert.ok(Math.abs(b.reliefM - h) / h < 0.12, `s ${s}: relief ${b.reliefM}`)
    assert.ok(Math.abs(b.diameterM - 2 * Math.SQRT2 * b.sigmaM) < 1e-9)
    assert.equal(b.pit, false)
    assert.ok(b.roundness > 0.9, `s ${s}: roundness ${b.roundness}`)
  }
})

test("a flat-topped barrow (a paraboloid cap) reads a diameter close to its footprint", () => {
  const res = 1, n = 256, R0 = 15, h = 1.5
  const halo = dogHaloPx(OPTS, res)
  const { padded, stride } = tile(n, halo, res, (x, y) => {
    const d2 = ((x - 128) ** 2 + (y - 128) ** 2) / (R0 * R0)
    return 50 + 0.01 * x + (d2 < 1 ? h * (1 - d2) : 0) // on a 1 % slope
  })
  const blobs = detectDogBlobs(padded, stride, halo, n, res, OPTS)
  assert.equal(blobs.length, 1, JSON.stringify(blobs))
  const d = blobs[0].diameterM
  assert.ok(d > 0.8 * R0 && d < 2.4 * R0, `diameter ${d} for a ${2 * R0} m mound`)
})

test("two mounds of different sizes, a pit, and the polarity switch", () => {
  const res = 2, n = 256
  const opts: DogBlobOptions = { ...OPTS, maxDiameterM: 80 }
  const halo = dogHaloPx(opts, res)
  const z = (x: number, y: number) => gauss(100, 100, 2, 6)(x, y) + gauss(380, 300, 1.2, 20)(x, y) - gauss(150, 400, 1.5, 8)(x, y)
  const { padded, stride } = tile(n, halo, res, z)
  const mounds = detectDogBlobs(padded, stride, halo, n, res, opts)
  assert.equal(mounds.length, 2, JSON.stringify(mounds))
  const sorted = [...mounds].sort((a, b) => a.sigmaM - b.sigmaM)
  assert.ok(Math.abs(sorted[0].sigmaM - 6) < 1 && Math.abs(sorted[1].sigmaM - 20) < 3, JSON.stringify(sorted))
  const pits = detectDogBlobs(padded, stride, halo, n, res, { ...opts, polarity: "pits" })
  assert.equal(pits.length, 1, JSON.stringify(pits))
  assert.equal(pits[0].pit, true)
  assert.ok(Math.abs(pits[0].col * res - 150) < 3 && Math.abs(pits[0].row * res - 400) < 3)
  assert.equal(detectDogBlobs(padded, stride, halo, n, res, { ...opts, polarity: "both" }).length, 3)
})

test("the threshold is a height: a 0.5 m mound passes 0.3 m and fails 0.7 m", () => {
  const res = 1, n = 128
  const halo = dogHaloPx(OPTS, res)
  const { padded, stride } = tile(n, halo, res, gauss(64, 64, 0.5, 6))
  assert.equal(detectDogBlobs(padded, stride, halo, n, res, { ...OPTS, thresholdM: 0.3 }).length, 1)
  assert.equal(detectDogBlobs(padded, stride, halo, n, res, { ...OPTS, thresholdM: 0.7 }).length, 0)
})

test("the size range: a mound outside it is not reported", () => {
  const res = 1, n = 256
  const halo = dogHaloPx({ maxDiameterM: 100 }, res)
  const { padded, stride } = tile(n, halo, res, gauss(128, 128, 2, 30)) // diameter ≈ 85 m
  assert.equal(detectDogBlobs(padded, stride, halo, n, res, { ...OPTS, maxDiameterM: 30 }).length, 0)
  assert.equal(detectDogBlobs(padded, stride, halo, n, res, { ...OPTS, maxDiameterM: 100 }).length, 1)
})

test("a straight bank (a ridge) is rejected by the edge ratio", () => {
  const res = 1, n = 256
  const halo = dogHaloPx(OPTS, res)
  // A long bank with a slight bulge, so the response has a strict maximum.
  const { padded, stride } = tile(n, halo, res, (x, y) => 1.5 * Math.exp(-((x - 128) ** 2) / (2 * 25)) * (1 + 0.02 * Math.exp(-((y - 128) ** 2) / 5000)))
  assert.equal(detectDogBlobs(padded, stride, halo, n, res, OPTS).length, 0)
})

test("flat ground with noise gives nothing at a 0.3 m threshold", () => {
  const res = 1, n = 128
  const halo = dogHaloPx(OPTS, res)
  let seed = 7
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5
  const { padded, stride } = tile(n, halo, res, () => 100 + 0.1 * rand())
  assert.equal(detectDogBlobs(padded, stride, halo, n, res, OPTS).length, 0)
})

test("a mound beside a nodata hole is dropped, one away from it is kept", () => {
  const res = 1, n = 256
  const halo = dogHaloPx(OPTS, res)
  const z = (x: number, y: number) => gauss(60, 60, 2, 5)(x, y) + gauss(200, 200, 2, 5)(x, y)
  const { padded, stride } = tile(n, halo, res, z)
  const valid = new Uint8Array(stride * stride).fill(1)
  for (let r = 0; r < stride; r++) for (let c = 0; c < stride; c++) {
    if (c - halo < 70 && r - halo < 48) { valid[r * stride + c] = 0; padded[r * stride + c] = 0 }
  }
  const blobs = detectDogBlobs(padded, stride, halo, n, res, OPTS, valid)
  assert.equal(blobs.length, 1, JSON.stringify(blobs))
  assert.ok(Math.abs(blobs[0].col - 200) < 1)
})

test("a coarse zoom decimates the grid and still finds a large mound", () => {
  // σ max 106 m at 0.5 m a pixel is 212 px: the grid is averaged by 9.
  const res = 0.5, n = 512
  const opts: DogBlobOptions = { ...OPTS, minDiameterM: 100, maxDiameterM: 300 }
  const halo = dogHaloPx(opts, res)
  assert.ok(halo <= 2 * n, `halo ${halo}`)
  const s = sigmaForDiameter(200)
  const { padded, stride } = tile(n, halo, res, gauss(128, 128, 5, s))
  const blobs = detectDogBlobs(padded, stride, halo, n, res, opts)
  assert.equal(blobs.length, 1, JSON.stringify(blobs))
  assert.ok(Math.abs(blobs[0].diameterM - 200) / 200 < 0.15, `diameter ${blobs[0].diameterM}`)
  assert.ok(Math.abs(blobs[0].col * res - 128) < 4)
})

test("a 512 px tile at 1.4 m a pixel, 8 to 60 m mounds, takes well under a second", () => {
  const res = 1.44, n = 512
  const halo = dogHaloPx(OPTS, res)
  let seed = 11
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5
  const { padded, stride } = tile(n, halo, res, (x, y) => 80 + 0.02 * x + 0.05 * rand() + gauss(300, 300, 1, 6)(x, y))
  const t0 = performance.now()
  const blobs = detectDogBlobs(padded, stride, halo, n, res, OPTS)
  const ms = performance.now() - t0
  console.log(`512 px tile: ${ms.toFixed(0)} ms, halo ${halo}, ${blobs.length} blob(s)`)
  assert.ok(ms < 1500, `${ms} ms`)
  assert.equal(blobs.length, 1)
})
