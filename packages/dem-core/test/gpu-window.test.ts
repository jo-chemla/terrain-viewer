// node scripts/test-lib.mjs packages/dem-core/test/gpu-window.test.ts
// The "window" GPU kernel (slope, aspect, TPI, TRI, roughness, the six
// curvatures, the structure tensor's three measures) and the local relief
// model, as far as Node can check them: the shaders' arithmetic written as a
// plain 32-bit function (src/gpu/reference.ts) against the CPU kernels on the
// same grid, then "auto" and the fallbacks with stand-in runners, as
// gpu-auto.test.ts does for the order of the paths.
import { test, afterEach } from "node:test"
import assert from "node:assert/strict"
import {
  computeSlopeDegrees, computeWindowValues, computeStructureTensorValues, computeLocalRelief, coarseLevel,
  aspectValue, tpiValue, triValue, roughnessValue, curvatureOfWindow, type CurvatureMode, type BlobnessMode, type ElevationWindow,
} from "../src/kernels/index.ts"
import {
  GPU_WINDOW_MEASURES, gpuAutoRetry, gpuLocalReliefValues, gpuRunners, gpuStats, gpuWindowValues, localReliefJob, resetGpuAuto, runReference, windowHalo, windowJob,
  type GpuJob, type GpuPath, type LocalReliefGpuInput, type WindowGpuInput, type WindowMeasure,
} from "../src/gpu/index.ts"

const N = 96, RES = 12.5

/** Rough ground a few thousand metres up, in steps of 1/256 m as a Terrarium
 *  tile decodes: ridges, a peak, noise, and a lake (flat) in a corner. */
function terrain(width: number, height: number, seed = 1): Float32Array {
  let s = seed
  const rand = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296)
  const data = new Float32Array(width * height)
  for (let r = 0; r < height; r++) for (let c = 0; c < width; c++) {
    const v = 2400 + 180 * Math.sin(c / 9) * Math.cos(r / 13) + 400 * Math.exp(-((c - width / 2) ** 2 + (r - height / 3) ** 2) / 300) + 6 * rand()
    data[r * width + c] = r < 14 && c < 14 ? 2350 : Math.round(v * 256) / 256
  }
  return data
}

/** The CPU kernel's values of a measure on a grid padded by `halo`. */
function cpu(measure: WindowMeasure, padded: Float32Array, stride: number, halo: number): Float64Array {
  const out = new Float64Array(N * N)
  // The CPU kernels read a grid padded by their own halo: cut it out.
  const own = windowHalo(measure), w = N + 2 * own, cut = new Float32Array(w * w)
  for (let r = 0; r < w; r++) for (let c = 0; c < w; c++) cut[r * w + c] = padded[(r + halo - own) * stride + c + halo - own]
  if (measure === "slope") computeSlopeDegrees(cut, w, N, N, 1 / RES, 1 / RES, out)
  else if (own === 2) computeStructureTensorValues(cut, w, N, N, 1 / RES, measure as BlobnessMode, out)
  else {
    const f: (w: ElevationWindow) => number = measure === "aspect" ? aspectValue : measure === "tpi" ? tpiValue : measure === "tri" ? triValue : measure === "roughness" ? roughnessValue : curvatureOfWindow(measure as CurvatureMode)
    computeWindowValues(cut, w, N, N, RES, f, out)
  }
  return out
}

/** How far two values are, on a circle of `turn` when the measure is an angle
 *  that wraps (aspect: 360, orientation: 180). */
function apart(a: number, b: number, turn: number): number {
  const d = Math.abs(a - b)
  return turn ? Math.min(d, turn - d) : d
}

// Largest difference allowed, in the measure's own unit, or as a share of
// the value where it is above 1 (32-bit floats keep seven digits). A level
// of 255 on the app's default ranges is far above each: slope 0.2 degrees,
// aspect 1.4, TPI and the curvatures 0.008 and more.
const TOLERANCE: Record<WindowMeasure, number> = {
  slope: 2e-4, aspect: 2e-3, tpi: 1e-6, tri: 1e-4, roughness: 1e-6,
  combined: 1e-5, profile: 1e-5, plan: 2e-2, "det-hessian": 1e-4, casorati: 1e-5, "shape-index": 1e-5,
  blobness: 1e-3, "eigen-ratio": 2e-2, orientation: 0.2,
}

for (const measure of GPU_WINDOW_MEASURES) {
  test(`${measure}: the shader maths is the CPU kernel within ${TOLERANCE[measure]}`, () => {
    for (const halo of [windowHalo(measure), 3]) {
      const stride = N + 2 * halo, padded = terrain(stride, stride, 7)
      const job = windowJob({ padded, stride, n: N, halo, measure, pixelSizeM: RES })
      assert.ok(job)
      const got = runReference(job), want = cpu(measure, padded, stride, halo)
      const turn = measure === "aspect" ? 360 : measure === "orientation" ? 180 : 0
      let max = 0, at = 0
      for (let i = 0; i < got.length; i++) {
        const d = apart(got[i], want[i], turn) / (turn ? 1 : Math.max(1, Math.abs(want[i])))
        if (d > max) { max = d; at = i }
      }
      assert.ok(max <= TOLERANCE[measure], `halo ${halo}: largest difference ${max} at ${at} (${got[at]} against ${want[at]})`)
    }
  })
}

test("flat ground: every measure reads what the CPU reads, exactly", () => {
  for (const measure of GPU_WINDOW_MEASURES) {
    const halo = windowHalo(measure), stride = N + 2 * halo
    const padded = new Float32Array(stride * stride).fill(1234.5)
    const got = runReference(windowJob({ padded, stride, n: N, halo, measure, pixelSizeM: RES })!), want = cpu(measure, padded, stride, halo)
    for (let i = 0; i < got.length; i++) assert.ok(Object.is(got[i], want[i]), `${measure} at ${i}: ${got[i]} against ${want[i]}`)
  }
})

test("a slope that faces exactly north, east, south and west reads 0, 90, 180 and 270, never 360", () => {
  const halo = 1, stride = N + 2
  // height falls toward: north (rows grow south), east, south, west
  const falls: [number, (r: number, c: number) => number][] = [[0, (r) => r], [90, (_r, c) => -c], [180, (r) => -r], [270, (_r, c) => c]]
  for (const [bearing, height] of falls) {
    const padded = new Float32Array(stride * stride)
    for (let r = 0; r < stride; r++) for (let c = 0; c < stride; c++) padded[r * stride + c] = 1000 + height(r, c)
    const got = runReference(windowJob({ padded, stride, n: N, halo, measure: "aspect", pixelSizeM: RES })!), want = cpu("aspect", padded, stride, halo)
    assert.equal(want[N + 5], bearing)
    for (let i = 0; i < got.length; i++) assert.ok(Math.abs(got[i] - bearing) < 1e-4, `${bearing}: ${got[i]}`)
  }
})

test("a job that does not fit: a grid without the halo the measure reads", () => {
  const padded = new Float32Array((N + 2) * (N + 2))
  assert.equal(windowJob({ padded, stride: N + 2, n: N, halo: 1, measure: "blobness", pixelSizeM: RES }), null)
  assert.equal(windowJob({ padded, stride: N + 2, n: N, halo: 1, measure: "slope", pixelSizeM: 0 }), null)
  assert.equal(windowJob({ padded, stride: N + 2, n: N, halo: 1, measure: "nothing" as WindowMeasure, pixelSizeM: RES }), null)
  assert.ok(windowJob({ padded, stride: N + 2, n: N, halo: 1, measure: "slope", pixelSizeM: RES }))
})

// ---- "auto" and the fallbacks, on stand-in runners that run the shader maths

const real = { ...gpuRunners }, realRetry = { ...gpuAutoRetry }, realWarn = console.warn
afterEach(() => {
  Object.assign(gpuRunners, real)
  Object.assign(gpuAutoRetry, realRetry)
  console.warn = realWarn
  resetGpuAuto()
})
/** Each path answers the shader maths, or what `how` says; `asked` lists the paths tried and the kernels they were given. */
function runners(how: Partial<Record<GpuPath, "null" | "throw">>): string[] {
  const asked: string[] = []
  const make = (p: GpuPath) => async (job: GpuJob) => {
    asked.push(`${p}:${job.kind}`)
    if (how[p] === "throw") throw new Error(`${p} broke`)
    return how[p] === "null" ? null : runReference(job)
  }
  Object.assign(gpuRunners, { webgl2: make("webgl2"), webgpu: make("webgpu"), webgpuSoftware: async () => false })
  console.warn = () => {}
  return asked
}

function windowInput(measure: WindowMeasure): WindowGpuInput {
  const halo = windowHalo(measure), stride = N + 2 * halo
  return { padded: terrain(stride, stride, 3), stride, n: N, halo, measure, pixelSizeM: RES }
}
function reliefInput(): { input: LocalReliefGpuInput; want: Float64Array } {
  const whole = { data: terrain(N * 4, N * 4, 5), width: N * 4, height: N * 4, pixelSizeM: 30 }
  const level = coarseLevel(whole, 4)
  const stride = N + 2, coarse = new Float32Array(stride * stride)
  for (let r = 0; r < stride; r++) for (let c = 0; c < stride; c++) coarse[r * stride + c] = level.padded[Math.min(level.rows - 1, r) * level.stride + Math.min(level.stride - 1, c)]
  const fine = terrain(N, N, 9)
  const want = new Float64Array(N * N)
  computeLocalRelief(fine, N, N, N, coarse, stride, stride, level.scale, 2 * N, N, want)
  return { input: { fine, fineWidth: N, n: N, coarse, coarseStride: stride, coarseRows: stride, scale: level.scale, xOffsetPx: 2 * N, yOffsetPx: N }, want }
}

test("auto: a window measure and the local relief model are computed by WebGPU, and counted there", async () => {
  const asked = runners({})
  const before = { ...gpuStats }
  const slope = await gpuWindowValues("auto", windowInput("slope"))
  const blob = await gpuWindowValues("auto", windowInput("blobness"))
  const { input, want } = reliefInput()
  const relief = await gpuLocalReliefValues("auto", input)
  assert.ok(slope && blob && relief)
  assert.deepEqual(asked, ["webgpu:window", "webgpu:window", "webgpu:localRelief"])
  assert.equal(gpuStats.webgpu, before.webgpu + 3)
  assert.equal(gpuStats.webgl2, before.webgl2)
  assert.equal(gpuStats.fallback, before.fallback)
  let max = 0
  for (let i = 0; i < relief.length; i++) max = Math.max(max, Math.abs(relief[i] - want[i]))
  assert.ok(max < 1e-3, `local relief: largest difference ${max} m`)
})

test("auto: WebGPU failing hands the same job to WebGL 2, with the same values", async () => {
  for (const how of ["null", "throw"] as const) {
    resetGpuAuto()
    runners({})
    const input = windowInput("profile"), relief = reliefInput().input
    const [wantWindow, wantRelief] = [await gpuWindowValues("webgpu", input), await gpuLocalReliefValues("webgpu", relief)]
    const asked = runners({ webgpu: how })
    const before = { ...gpuStats }
    assert.deepEqual(await gpuWindowValues("auto", input), wantWindow)
    assert.deepEqual(await gpuLocalReliefValues("auto", relief), wantRelief)
    assert.deepEqual(asked, ["webgpu:window", "webgl2:window", "webgpu:localRelief", "webgl2:localRelief"])
    assert.equal(gpuStats.webgl2, before.webgl2 + 2)
    assert.equal(gpuStats.webgpu, before.webgpu)
    assert.equal(gpuStats.fallback, before.fallback)
  }
})

test("no GPU path answers: null, the caller computes on the CPU, and the job is counted as handed back", async () => {
  for (const path of ["auto", "webgl2", "webgpu"] as const) {
    resetGpuAuto()
    const asked = runners({ webgpu: "throw", webgl2: "null" })
    const before = gpuStats.fallback
    assert.equal(await gpuWindowValues(path, windowInput("shape-index")), null)
    assert.equal(await gpuLocalReliefValues(path, reliefInput().input), null)
    assert.equal(asked.length, path === "auto" ? 4 : 2)
    assert.equal(gpuStats.fallback, before + 2)
    assert.equal(gpuStats.lastPath, "cpu")
  }
})

test("a window job that does not fit is handed back without a GPU being asked", async () => {
  const asked = runners({})
  const before = gpuStats.fallback
  const input = windowInput("orientation")
  assert.equal(await gpuWindowValues("auto", { ...input, halo: 1 }), null)
  assert.deepEqual(asked, [])
  assert.equal(gpuStats.fallback, before + 1)
})

test("in Node (no GPU) the real runners answer null for both kernels", async () => {
  assert.equal(await gpuWindowValues("auto", windowInput("tri")), null)
  assert.equal(await gpuLocalReliefValues("auto", reliefInput().input), null)
  assert.ok(localReliefJob(reliefInput().input))
})
