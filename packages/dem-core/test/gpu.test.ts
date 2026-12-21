// node scripts/test-lib.mjs packages/dem-core/test/gpu.test.ts
// The GPU paths, as far as Node can check them: the jobs they are given and
// the shaders' arithmetic written as a plain 32-bit function
// (src/gpu/reference.ts), against the CPU kernels on the same input. The
// shaders themselves run in a browser: their differences with the CPU are
// measured there (docs: dev/performance).
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  computeHorizonValues, computeLocalDominanceValues, computeLocalRelief, computeShadowTile, coarseLevel, padGrid,
  skyViewFactor, openness, type DemGrid, type HorizonKernelInput, type HorizonFarRing, type LocalDominanceKernelInput, type ShadowKernelInput,
} from "../src/kernels/index.ts"
import { horizonJob, localDominanceJob, localReliefJob, shadowJob } from "../src/gpu/jobs.ts"
import { runReference, atanf } from "../src/gpu/reference.ts"
import { gpuHorizonValues, gpuShadowPixels, gpuSupport } from "../src/gpu/index.ts"

const N = 64
/** Rough ground a few thousand metres up, in steps of 1/256 m as a Terrarium
 *  tile decodes (ridges, a peak, noise). */
function terrain(width: number, height: number, seed = 1): Float32Array {
  let s = seed
  const rand = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296)
  const data = new Float32Array(width * height)
  for (let r = 0; r < height; r++) for (let c = 0; c < width; c++) {
    const v = 2400 + 180 * Math.sin(c / 9) * Math.cos(r / 13) + 400 * Math.exp(-((c - width / 2) ** 2 + (r - height / 3) ** 2) / 300) + 6 * rand()
    data[r * width + c] = Math.round(v * 256) / 256
  }
  return data
}
function stats(got: Float32Array, want: Float64Array | Float32Array) {
  let max = 0, sum = 0
  for (let i = 0; i < got.length; i++) { const d = Math.abs(got[i] - want[i]); if (d > max) max = d; sum += d }
  return { max, mean: sum / got.length }
}
/** A coarse level of `data` as a far ring or a level of a tile at (0, 0) of it. */
function ring(grid: DemGrid, levels: number) {
  const level = coarseLevel(grid, levels)
  // A level of a tile is square, one pixel wider than the tile on each side.
  const stride = N + 2, padded = new Float32Array(stride * stride)
  for (let r = 0; r < stride; r++) for (let c = 0; c < stride; c++) padded[r * stride + c] = level.padded[Math.min(level.rows - 1, r) * level.stride + Math.min(level.stride - 1, c)]
  return { padded, stride, scale: level.scale }
}

test("the shaders' arctangent is the arctangent within 3e-7 radians", () => {
  let worst = 0
  for (let i = -4000; i <= 4000; i++) {
    const x = Math.fround(Math.sign(i) * (Math.abs(i) / 400) ** 3)
    worst = Math.max(worst, Math.abs(atanf(x) - Math.atan(x)))
  }
  for (const x of [0, 1e-8, -1e-8, 0.4142135, 0.4142137, 2.4142134, 2.4142137, 1e6, -1e6, Infinity]) worst = Math.max(worst, Math.abs(atanf(x) - Math.atan(x)))
  assert.ok(worst < 3e-7, `worst error ${worst}`)
})

for (const directions of [8, 16] as const) {
  for (const aggregate of ["svf", "openness"] as const) {
    for (const [fast, radius, sign] of [[false, 12, 1], [true, 8, 1], [false, 5, -1]] as const) {
      test(`${aggregate}, ${directions} directions, radius ${radius}${fast ? " fast with far rings" : ""}${sign < 0 ? ", negative" : ""}: the shader maths is the CPU kernel within 1e-3`, () => {
        const wide = N + 2 * radius
        const padded = terrain(wide, wide, 7)
        const whole: DemGrid = { data: terrain(N * 4, N * 4, 3), width: N * 4, height: N * 4, pixelSizeM: 30 }
        const farRings: HorizonFarRing[] = fast ? [4, 5].map((L) => ({ ...ring(whole, L), xOffsetTiles: 1, yOffsetTiles: 2, distM: (1 << L) * 30 })) : []
        const input: HorizonKernelInput = { padded, stride: wide, n: N, nearRadiusPx: radius, groundResolutionM: 30, sign, fast, aggregate, farRings, directions }
        const want = new Float64Array(N * N)
        computeHorizonValues(input, 0, N, want)
        const job = horizonJob(input)
        assert.ok(job)
        const { max, mean } = stats(runReference(job), want)
        assert.ok(max < 1e-3, `largest difference ${max}`)
        assert.ok(mean < 1e-4, `mean difference ${mean}`)
        // Not a constant tile.
        assert.ok(new Set(want).size > N)
      })
    }
  }
}

test("sixteen directions: flat ground is open, a cone is seen the same from all sides, and the measure differs from eight", () => {
  const flat: DemGrid = { data: new Float32Array(40 * 40).fill(100), width: 40, height: 40, pixelSizeM: 5 }
  assert.ok(skyViewFactor(flat, { radius: 10, directions: 16 }).every((v) => v === 1))
  assert.ok(openness(flat, { radius: 10, directions: 16 }).every((v) => v === 90))
  // A pit: every direction sees the same wall, so 8 and 16 agree at its centre.
  const size = 41, mid = 20
  const pit: DemGrid = { data: Float32Array.from({ length: size * size }, (_, i) => 3 * Math.hypot((i % size) - mid, Math.floor(i / size) - mid)), width: size, height: size, pixelSizeM: 5 }
  const at = (v: Float32Array) => v[mid * size + mid]
  const s8 = at(skyViewFactor(pit, { radius: 10 })), s16 = at(skyViewFactor(pit, { radius: 10, directions: 16 }))
  assert.ok(Math.abs(s8 - s16) < 0.01, `${s8} against ${s16}`)
  assert.ok(s16 < 0.6)
  // A wall to the north-north-east only: eight directions miss most of it.
  const rough: DemGrid = { data: terrain(48, 48, 11), width: 48, height: 48, pixelSizeM: 30 }
  const a = skyViewFactor(rough, { radius: 12 }), b = skyViewFactor(rough, { radius: 12, directions: 16 })
  assert.ok(a.some((v, i) => Math.abs(v - b[i]) > 1e-3))
  // Eight is the default.
  assert.deepEqual(skyViewFactor(rough, { radius: 12, directions: 8 }), a)
})

test("local dominance: the shader maths is the CPU kernel within 1e-3 degrees", () => {
  const whole: DemGrid = { data: terrain(N * 4, N * 4, 5), width: N * 4, height: N * 4, pixelSizeM: 30 }
  const center = terrain(N, N, 9)
  const input: LocalDominanceKernelInput = {
    center, centerWidth: N, n: N,
    levels: [3, 4, 5].map((L) => ({ ...ring(whole, L), xOffsetTiles: 2, yOffsetTiles: 1, invDist: 1 / ((1 << L) * 30) })),
  }
  const want = new Float64Array(N * N)
  computeLocalDominanceValues(input, 0, N, want)
  const job = localDominanceJob(input)
  assert.ok(job)
  const { max } = stats(runReference(job), want)
  assert.ok(max < 1e-3, `largest difference ${max}`)
})

test("local relief model: the shader maths is the CPU kernel within 1e-3 m", () => {
  const whole: DemGrid = { data: terrain(N * 4, N * 4, 5), width: N * 4, height: N * 4, pixelSizeM: 30 }
  const fine = terrain(N, N, 9)
  const level = ring(whole, 4)
  const want = new Float64Array(N * N)
  computeLocalRelief(fine, N, N, N, level.padded, level.stride, level.stride, level.scale, 2 * N, N, want)
  const job = localReliefJob({ fine, fineWidth: N, n: N, coarse: level.padded, coarseStride: level.stride, coarseRows: level.stride, scale: level.scale, xOffsetPx: 2 * N, yOffsetPx: N })
  assert.ok(job)
  const { max } = stats(runReference(job), want)
  assert.ok(max < 1e-3, `largest difference ${max}`)
})

test("cast shadows: the march agrees with the sweep but for a thin band at shadow edges", () => {
  const radius = 48, wide = N + 2 * radius
  const padded = terrain(wide, wide, 21)
  for (const [azimuth, altitude] of [[315, 20], [100, 8], [200, 12], [0, 15], [90, 15]]) {
    const az = (azimuth * Math.PI) / 180
    const input: ShadowKernelInput = { padded, stride: wide, n: N, radiusPx: radius, dRow: -Math.cos(az), dCol: Math.sin(az), groundResM: 30, altitudeRad: (altitude * Math.PI) / 180 }
    const sweep = new Uint8ClampedArray(N * N * 4)
    computeShadowTile(input, sweep)
    const made = shadowJob(input)
    assert.ok("job" in made)
    const march = runReference(made.job)
    let differ = 0, inShadow = 0
    for (let i = 0; i < N * N; i++) {
      const s = sweep[i * 4 + 3] ? 1 : 0
      inShadow += s
      if (march[i] !== s) differ++
    }
    assert.ok(inShadow > 50 && inShadow < N * N - 50, `sun ${azimuth}/${altitude}: ${inShadow} pixels in shadow`)
    assert.ok(differ / (N * N) < 0.03, `sun ${azimuth}/${altitude}: ${differ} pixels differ`)
  }
})

test("a job that does not fit, and a tile that needs no GPU", async () => {
  const padded = terrain(N + 4, N + 4)
  const base: HorizonKernelInput = { padded, stride: N + 4, n: N, nearRadiusPx: 2, groundResolutionM: 30, sign: 1, fast: true, aggregate: "svf", farRings: [] }
  // Far rings of two sizes: the CPU's job.
  const odd = (stride: number): HorizonFarRing => ({ padded: new Float32Array(stride * stride), stride, scale: 16, xOffsetTiles: 0, yOffsetTiles: 0, distM: 480 })
  assert.equal(horizonJob({ ...base, farRings: [odd(N + 2), odd(N + 3)] }), null)
  // Node has no GPU: every path answers null, and the caller computes on the CPU.
  assert.deepEqual(await gpuSupport(), { webgl2: false, webgpu: false })
  assert.equal(await gpuHorizonValues("auto", base), null)
  assert.equal(await gpuHorizonValues("webgpu", base), null)
  // A sun at the zenith, flat ground: lit, without a job.
  const flat = new Float32Array((N + 16) * (N + 16)).fill(50)
  const shadowInput: ShadowKernelInput = { padded: flat, stride: N + 16, n: N, radiusPx: 8, dRow: -1, dCol: 0, groundResM: 30, altitudeRad: 0.3 }
  assert.deepEqual(shadowJob(shadowInput), { constant: 0 })
  const lit = await gpuShadowPixels("webgl2", shadowInput)
  assert.ok(lit && lit.every((v) => v === 0))
  // A sun under the horizon with no step to take: all in shadow, as the kernel says.
  const under = { ...shadowInput, radiusPx: 0, altitudeRad: -0.1, padded: padGrid({ data: new Float32Array(N * N).fill(50), width: N, height: N, pixelSizeM: 30 }, 0).padded, stride: N }
  const dark = await gpuShadowPixels("webgl2", under)
  const cpu = new Uint8ClampedArray(N * N * 4)
  computeShadowTile(under, cpu)
  assert.deepEqual(dark, cpu)
})
