// node scripts/test-lib.mjs packages/dem-core/test/kernels.test.ts
// The kernels as plain functions, on raw buffers (no tiles): shapes whose
// answer is known, and `gdaldem`'s own outputs on a small fixture DEM
// (test/fixtures/, written by make-gdaldem-fixture.mjs).
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import {
  slope, aspect, tpi, tri, roughness, curvature, blobness, skyViewFactor, openness, localDominance, localReliefModel, gaussianLocalReliefModel,
  gaussianBlur, gaussianReliefPlan, normals, castShadow, exactMask, padGrid, coarseLevel, KERNELS, type DemGrid,
} from "../src/kernels/index.ts"

const PX = 5
function grid(width: number, height: number, f: (xEast: number, yNorth: number, col: number, row: number) => number, pixelSizeM = PX): DemGrid {
  const data = new Float32Array(width * height)
  // Row 0 is the north edge: north is up, so y grows as the row falls.
  for (let r = 0; r < height; r++) for (let c = 0; c < width; c++) data[r * width + c] = f(c * pixelSizeM, (height - 1 - r) * pixelSizeM, c, r)
  return { data, width, height, pixelSizeM }
}
const at = (g: DemGrid, values: Float32Array, col: number, row: number) => values[row * g.width + col]
const close = (got: number, want: number, tol: number, what = "") => assert.ok(Math.abs(got - want) <= tol, `${what} ${got} is not ${want} (within ${tol})`)

test("a plane has its slope and faces downhill", () => {
  // Rising 0.2 m per metre to the east, 0.1 to the north.
  const g = grid(20, 16, (x, y) => 100 + 0.2 * x + 0.1 * y)
  const s = slope(g), a = aspect(g)
  const wantSlope = Math.atan(Math.hypot(0.2, 0.1)) * 180 / Math.PI
  // Downhill is to the south-west: the bearing of (-0.2 east, -0.1 north).
  const wantAspect = (Math.atan2(-0.2, -0.1) * 180 / Math.PI + 360) % 360
  for (const [c, r] of [[5, 5], [10, 8], [18, 14], [1, 1]]) {
    close(at(g, s, c, r), wantSlope, 1e-3, "slope")
    close(at(g, a, c, r), wantAspect, 1e-2, "aspect")
  }
  for (const [east, north, want] of [[1, 0, 270], [-1, 0, 90], [0, 1, 180], [0, -1, 0]] as const) {
    const p = grid(8, 8, (x, y) => east * x + north * y)
    close(at(p, aspect(p), 4, 4), want, 1e-3, `aspect of a plane rising ${east} east, ${north} north`)
    close(at(p, slope(p), 4, 4), 45, 1e-3, "slope of a 1:1 plane")
  }
})

test("flat ground: no slope, no relief, an open sky", () => {
  const g = grid(40, 30, () => 250)
  for (const [name, want] of [["slope", 0], ["aspect", 0], ["tpi", 0], ["tri", 0], ["roughness", 0], ["curvature", 0], ["blobness", 0], ["localReliefModel", 0], ["castShadow", 0]] as const) {
    const out = KERNELS[name](g)
    assert.ok(out.every((v) => v === want), `${name} of flat ground`)
  }
  assert.ok(skyViewFactor(g, { radius: 16 }).every((v) => v === 1), "sky view factor of flat ground is 1")
  assert.ok(openness(g, { radius: 16 }).every((v) => v === 90), "openness of flat ground is 90")
  assert.ok(openness(g, { radius: 16, negative: true }).every((v) => v === 90))
  // The observer stands 1.6 m above flat ground: it looks down a little.
  assert.ok(localDominance(g).every((v) => v > 0 && v < 3))
  const n = normals(g)
  for (let i = 0; i < n.length; i += 3) assert.ok(n[i] === 0 && n[i + 1] === 0 && n[i + 2] === 1)
})

test("a paraboloid has the curvature of its second derivative", () => {
  const k = 0.002
  const bowl = grid(21, 21, (x, y) => k * ((x - 50) ** 2 + (y - 50) ** 2))
  const dome = grid(21, 21, (x, y) => 500 - k * ((x - 50) ** 2 + (y - 50) ** 2))
  // The Laplacian of k (x² + y²) is 4 k everywhere; positive is concave.
  close(at(bowl, curvature(bowl), 10, 10), 4 * k, 1e-5, "combined, bowl")
  close(at(bowl, curvature(bowl), 4, 15), 4 * k, 1e-5, "combined, bowl, off centre")
  close(at(dome, curvature(dome), 10, 10), -4 * k, 1e-5, "combined, dome")
  // Off the centre, down the slope of a bowl: concave along it and across it.
  assert.ok(at(bowl, curvature(bowl, { type: "profile" }), 15, 10) > 0)
  assert.ok(at(bowl, curvature(bowl, { type: "plan" }), 15, 10) > 0)
  assert.ok(at(dome, curvature(dome, { type: "profile" }), 15, 10) < 0)
  assert.ok(at(dome, curvature(dome, { type: "plan" }), 15, 10) < 0)
  // Determinant of the Hessian: (2 k)², the same for a bowl and a dome.
  close(at(bowl, curvature(bowl, { type: "det-hessian" }), 10, 10), 4 * k * k, 1e-8, "det-hessian")
  close(at(dome, curvature(dome, { type: "det-hessian" }), 10, 10), 4 * k * k, 1e-8, "det-hessian")
  close(at(bowl, curvature(bowl, { type: "casorati" }), 10, 10), 2 * k, 1e-5, "casorati")
  // The shape index, Koenderink and van Doorn's signs: +1 on a dome, -1 in a
  // bowl, +0.5 on a ridge, -0.5 in a valley, 0 on a saddle.
  close(at(bowl, curvature(bowl, { type: "shape-index" }), 10, 10), -1, 1e-3, "shape index, bowl")
  close(at(dome, curvature(dome, { type: "shape-index" }), 10, 10), 1, 1e-3, "shape index, dome")
  const ridge = grid(21, 21, (x) => -k * (x - 50) ** 2), valley = grid(21, 21, (x) => k * (x - 50) ** 2)
  close(at(ridge, curvature(ridge, { type: "shape-index" }), 10, 10), 0.5, 1e-3, "shape index, ridge")
  close(at(valley, curvature(valley, { type: "shape-index" }), 10, 10), -0.5, 1e-3, "shape index, valley")
  const saddle = grid(21, 21, (x, y) => k * ((x - 50) ** 2 - (y - 50) ** 2))
  close(at(saddle, curvature(saddle, { type: "shape-index" }), 10, 10), 0, 1e-3, "shape index, saddle")
  assert.ok(at(saddle, curvature(saddle, { type: "det-hessian" }), 10, 10) < 0)
  // A plane has none of them.
  const plane = grid(12, 12, (x, y) => 0.3 * x - 0.2 * y)
  for (const type of ["combined", "profile", "plan", "det-hessian", "casorati"] as const) close(at(plane, curvature(plane, { type }), 6, 6), 0, 1e-5, type)
})

test("one raised pixel: TPI, TRI and roughness", () => {
  const g = grid(9, 9, (_x, _y, c, r) => (c === 4 && r === 4 ? 108 : 100))
  assert.equal(at(g, tpi(g), 4, 4), 8)
  close(at(g, tri(g), 4, 4), Math.sqrt(8 * 64), 1e-4)
  assert.equal(at(g, roughness(g), 4, 4), 8)
  // A neighbour sees one pixel 8 m above itself.
  assert.equal(at(g, tpi(g), 3, 4), -1)
  assert.equal(at(g, tri(g), 3, 4), 8)
  assert.equal(at(g, roughness(g), 5, 5), 8)
  assert.equal(at(g, roughness(g), 1, 1), 0)
})

test("sky view factor and openness: a pit is closed in, a summit is open", () => {
  const mound = grid(41, 41, (x, y) => 60 * Math.exp(-((x - 100) ** 2 + (y - 100) ** 2) / (2 * 30 ** 2)))
  const pit = grid(41, 41, (x, y) => -60 * Math.exp(-((x - 100) ** 2 + (y - 100) ** 2) / (2 * 30 ** 2)))
  const svfTop = at(mound, skyViewFactor(mound, { radius: 12 }), 20, 20)
  const svfPit = at(pit, skyViewFactor(pit, { radius: 12 }), 20, 20)
  assert.equal(svfTop, 1)
  assert.ok(svfPit < 0.75 && svfPit > 0, `sky view factor in the pit: ${svfPit}`)
  assert.ok(at(mound, openness(mound, { radius: 12 }), 20, 20) > 100)
  assert.ok(at(pit, openness(pit, { radius: 12 }), 20, 20) < 80)
  // Negative openness is openness of the ground turned over.
  const negative = openness(pit, { radius: 12, negative: true }), positive = openness(mound, { radius: 12 })
  for (let i = 0; i < positive.length; i++) close(negative[i], positive[i], 1e-3)
  // A wider radius can only find a higher horizon.
  const near = skyViewFactor(pit, { radius: 4 }), far = skyViewFactor(pit, { radius: 16 })
  assert.ok(far.every((v, i) => v <= near[i] + 1e-6))
  // "fast" looks at fewer steps: never a higher horizon than "precise".
  const fast = skyViewFactor(pit, { radius: 16, precision: "fast" })
  assert.ok(fast.every((v, i) => v >= far[i] - 1e-6))
  // Known value: a pixel at the foot of an endless wall to the east. Three of
  // the eight directions (NE, E, SE) meet the wall, one pixel away.
  const wall = grid(30, 30, (_x, _y, c) => (c >= 15 ? 50 : 0))
  const t = 50 / PX, tDiag = 50 / (PX * Math.SQRT2)
  const want = 1 - (t / Math.hypot(1, t) + 2 * tDiag / Math.hypot(1, tDiag)) / 8
  close(at(wall, skyViewFactor(wall, { radius: 5 }), 14, 15), want, 1e-5, "sky view factor at the foot of a wall")
})

test("local relief model and local dominance: a small bump on a wide slope", () => {
  const g = grid(128, 128, (x, y) => 200 + 0.05 * x + 0.02 * y + 3 * Math.exp(-((x - 320) ** 2 + (y - 320) ** 2) / (2 * 6 ** 2)))
  const lrm = localReliefModel(g, { radius: 16 })
  const exact = exactMask(g, localReliefModel.halo({ radius: 16 }))
  close(at(g, lrm, 64, 63), 3, 0.4, "the bump stands out by its height")
  // Away from the bump the slope alone leaves nothing.
  close(at(g, lrm, 40, 85), 0, 0.02, "a plane has no local relief")
  assert.equal(exact[85 * 128 + 40], 1)
  assert.equal(exact[2 * 128 + 2], 0)
  const dom = localDominance(g, { minRadius: 4, maxRadius: 16 })
  assert.ok(at(g, dom, 64, 63) > at(g, dom, 40, 85) + 2, "the bump dominates its surroundings")
  // The plain function's coarse level is the buffer averaged down.
  const level = coarseLevel(g, 4)
  assert.equal(level.scale, 16)
  assert.equal(level.stride, 128 / 16 + 2)
  let mean = 0
  for (let r = 0; r < 16; r++) for (let c = 0; c < 16; c++) mean += g.data[r * 128 + c]
  close(level.padded[level.stride + 1], mean / 256, 1e-3)
})

test("metric local relief model: radii in metres give the same relief at two pixel sizes", () => {
  // A bump 3 m high and 6 m wide (sigma) on a slope, sampled at 5 m and at 2.5 m.
  const f = (x: number, y: number) => 200 + 0.05 * x + 0.02 * y + 3 * Math.exp(-((x - 320) ** 2 + (y - 320) ** 2) / (2 * 6 ** 2))
  const coarse = grid(128, 128, f), fine = grid(256, 256, (x, y) => f(x, y - 2.5), 2.5)
  // One scale of 40 m: a Gaussian of sigma 20 m. Blurring a Gaussian bump of
  // sigma 6 leaves 6² / (6² + 20²) of its height at the centre.
  const want = 3 * (1 - 36 / (36 + 400))
  const a = gaussianLocalReliefModel(coarse, { scalesM: [40] }), b = gaussianLocalReliefModel(fine, { scalesM: [40] })
  close(at(coarse, a, 64, 63), want, 0.12, "the bump at 5 m pixels")
  close(at(fine, b, 128, 126), want, 0.12, "the bump at 2.5 m pixels")
  close(at(coarse, a, 64, 63), at(fine, b, 128, 126), 0.1, "the same relief at both pixel sizes")
  close(at(coarse, a, 40, 85), 0, 0.01, "a plane has no local relief")
  // The default scales and weights (8, 18 and 35 m at 0.45, 0.35 and 0.20).
  const mixed = gaussianLocalReliefModel(fine)
  const single = [8, 18, 35].map((r) => at(fine, gaussianLocalReliefModel(fine, { scalesM: [r] }), 128, 126))
  close(at(fine, mixed, 128, 126), 0.45 * single[0] + 0.35 * single[1] + 0.2 * single[2], 1e-4, "the weighted mix of the three scales")
  assert.ok(single[0] < single[1] && single[1] < single[2], "a wider radius leaves more of the bump")
  // A hole is left out of the blur, not read as a pit at sea level.
  const holed: DemGrid = { ...coarse, valid: new Uint8Array(128 * 128).fill(1), data: Float32Array.from(coarse.data) }
  holed.valid![85 * 128 + 43] = 0; holed.data[85 * 128 + 43] = 0
  const withHole = gaussianLocalReliefModel(holed, { scalesM: [40] })
  close(at(holed, withHole, 40, 85), 0, 0.02, "beside a hole")
  assert.equal(at(holed, withHole, 43, 85), 0, "on a hole")
})

test("gaussian blur: the box passes follow the exact kernel, and the plan caps the radius", () => {
  // An impulse blurred with sigma 6 by the box passes, against the Gaussian.
  const w = 81, src = new Float32Array(w * w)
  src[40 * w + 40] = 1
  const blurred = gaussianBlur(src, w, w, 6)
  let sum = 0, worst = 0, spread = 0
  for (let r = 0; r < w; r++) for (let c = 0; c < w; c++) {
    const v = blurred[r * w + c]
    sum += v
    spread += v * (c - 40) ** 2
    worst = Math.max(worst, Math.abs(v - Math.exp(-((r - 40) ** 2 + (c - 40) ** 2) / 72) / (72 * Math.PI)))
  }
  close(sum, 1, 1e-4, "the blur keeps the total")
  close(Math.sqrt(spread), 6, 1e-3, "the blur's sigma")
  assert.ok(worst < 0.08 / (72 * Math.PI), `at most 8% of the peak away from a Gaussian in two dimensions (${worst * 72 * Math.PI})`)
  // The exact kernel below 2 pixels.
  const small = gaussianBlur(src, w, w, 1)
  close(small[40 * w + 40], 1 / (2 * Math.PI), 2e-3, "the peak of a sigma 1 Gaussian")
  // 35 m on 0.5 m pixels: sigma 35 pixels, a border of 105.
  const plan = gaussianReliefPlan([8, 18, 35], [0.45, 0.35, 0.2], 0.5, 512)
  assert.deepEqual(plan.sigmasPx, [8, 18, 35]); assert.equal(plan.haloPx, 105); assert.equal(plan.capped, false)
  // On 0.1 m pixels 35 m would need 525 pixels: narrowed to what 256 allow.
  const tight = gaussianReliefPlan([8, 35], undefined, 0.1, 512)
  assert.equal(tight.capped, true); assert.equal(tight.haloPx, 256); close(tight.maxRadiusM, 256 / 3 * 0.1 * 2, 1e-9)
  assert.deepEqual(tight.usedScalesM, [8, tight.maxRadiusM]); assert.deepEqual(tight.weights, [1, 1])
  // A small tile caps sooner: its border is at most one tile.
  assert.equal(gaussianReliefPlan([1000], undefined, 1, 64).haloPx, 64)
})

test("blobness: a mound is a blob, a ridge is an edge with an axis", () => {
  const mound = grid(31, 31, (x, y) => 20 * Math.exp(-((x - 75) ** 2 + (y - 75) ** 2) / (2 * 20 ** 2)))
  const ridge = grid(31, 31, (x) => 20 * Math.exp(-((x - 75) ** 2) / (2 * 20 ** 2)))
  assert.ok(at(mound, blobness(mound, { type: "eigen-ratio" }), 15, 15) > 90)
  assert.ok(at(ridge, blobness(ridge, { type: "eigen-ratio" }), 12, 15) < 1)
  // A ridge running north-south: axis 0 (or 180).
  const axis = at(ridge, blobness(ridge, { type: "orientation" }), 12, 15)
  assert.ok(axis < 1 || axis > 179, `axis of a north-south ridge: ${axis}`)
  assert.ok(at(mound, blobness(mound), 15, 15) > at(ridge, blobness(ridge), 12, 15))
})

test("normals: unit vectors, tilted away from the rise", () => {
  const g = grid(10, 10, (x) => 0.5 * x)
  const n = normals(g)
  const i = (5 * 10 + 5) * 3
  // Rising to the east at 0.5: the normal leans west, and x is counted
  // toward the west (the map's normal tiles).
  const len = Math.hypot(0.5, 1)
  close(n[i], 0.5 / len, 1e-5); close(n[i + 1], 0, 1e-6); close(n[i + 2], 1 / len, 1e-5)
  // Rising to the north: the normal leans south, y is counted toward the south.
  const north = grid(10, 10, (_x, y) => 0.5 * y)
  close(normals(north)[i + 1], 0.5 / len, 1e-5)
  for (let p = 0; p < n.length; p += 3) close(Math.hypot(n[p], n[p + 1], n[p + 2]), 1, 1e-5)
  // The map's normal tiles: the gradient times 8.
  const m = normals(g, { gradientScale: 8 })
  close(m[i], 4 / Math.hypot(4, 1), 1e-5)
})

test("cast shadows: a wall shades the side away from the sun, as far as its height reaches", () => {
  // A wall 20 m high along column 30; the sun in the east, 45 degrees up:
  // the shadow runs 20 m = 4 pixels to the west.
  const g = grid(64, 48, (_x, _y, c) => (c === 30 ? 20 : 0))
  const s = castShadow(g, { azimuthDeg: 90, altitudeDeg: 45, radius: 32 })
  assert.equal(at(g, s, 28, 20), 1)
  assert.equal(at(g, s, 27, 20), 1)
  assert.equal(at(g, s, 24, 20), 0)
  assert.equal(at(g, s, 33, 20), 0)
  assert.equal(at(g, s, 30, 20), 0)
  // A low sun: a longer shadow. From the west: the other side.
  assert.equal(at(g, castShadow(g, { azimuthDeg: 90, altitudeDeg: 15, radius: 32 }), 20, 20), 1)
  const west = castShadow(g, { azimuthDeg: 270, altitudeDeg: 45, radius: 32 })
  assert.equal(at(g, west, 32, 20), 1)
  assert.equal(at(g, west, 28, 20), 0)
  // A wall across (east-west), the sun in the south: shade to the north (lower rows).
  const across = grid(48, 64, (_x, _y, _c, r) => (r === 30 ? 20 : 0))
  const south = castShadow(across, { azimuthDeg: 180, altitudeDeg: 45, radius: 32 })
  assert.equal(at(across, south, 20, 28), 1)
  assert.equal(at(across, south, 20, 33), 0)
})

test("every kernel tells its halo, unit and range; the padding repeats the edge", () => {
  for (const [name, kernel] of Object.entries(KERNELS)) {
    assert.equal(typeof kernel.unit, "string", name)
    assert.ok(kernel.range[0] < kernel.range[1], name)
    assert.ok(kernel.halo() >= 1, name)
  }
  assert.equal(skyViewFactor.halo({ radius: 32 }), 32)
  assert.equal(castShadow.halo({ radius: 100 }), 100)
  assert.equal(blobness.halo(), 2)
  const g = grid(4, 3, (_x, _y, c, r) => r * 10 + c)
  const { padded, stride, rows } = padGrid(g, 2)
  assert.equal(stride, 8); assert.equal(rows, 7)
  assert.deepEqual(Array.from(padded.subarray(0, 8)), [0, 0, 0, 1, 2, 3, 3, 3])
  assert.deepEqual(Array.from(padded.subarray(6 * 8, 7 * 8)), [20, 20, 20, 21, 22, 23, 23, 23])
  // A hole spoils the values around it.
  const holes: DemGrid = { ...grid(9, 9, () => 1), valid: new Uint8Array(81).fill(1) }
  holes.valid![4 * 9 + 6] = 0
  const mask = exactMask(holes, 1)
  assert.equal(mask[4 * 9 + 4], 1); assert.equal(mask[4 * 9 + 5], 0); assert.equal(mask[0], 0); assert.equal(mask[1 * 9 + 1], 1)
})

test("gdaldem gives the same slope, aspect, TRI, TPI and roughness", () => {
  const dir = "packages/dem-core/test/fixtures"
  const meta = JSON.parse(readFileSync(`${dir}/gdaldem.json`, "utf8")) as { width: number; height: number; pixelSizeM: number }
  const read = (name: string) => { const b = readFileSync(`${dir}/gdaldem-${name}.f32`); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)) }
  const g: DemGrid = { data: read("dem"), width: meta.width, height: meta.height, pixelSizeM: meta.pixelSizeM }
  // Float32 heights of a few hundred metres: differences of neighbours carry
  // about 3e-5 m of rounding, which the measures below turn into these bounds.
  for (const [name, kernel, tol] of [["slope", slope, 2e-3], ["aspect", aspect, 2e-2], ["tri", tri, 2e-4], ["tpi", tpi, 2e-4], ["roughness", roughness, 1e-4]] as const) {
    const want = read(name), got = kernel(g)
    let worst = 0, compared = 0
    for (let r = 1; r < meta.height - 1; r++) for (let c = 1; c < meta.width - 1; c++) {
      const i = r * meta.width + c
      assert.notEqual(want[i], -9999, `${name}: gdaldem has a value inside`)
      worst = Math.max(worst, Math.abs(got[i] - want[i])); compared++
    }
    assert.equal(compared, (meta.width - 2) * (meta.height - 2))
    assert.ok(worst <= tol, `${name}: the largest difference with gdaldem is ${worst} (allowed ${tol})`)
  }
})
