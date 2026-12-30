// node scripts/test-lib.mjs packages/maplibre-dem-modes/test/gpu-modes.test.ts
// `compute` on the analysis modes (slope, aspect, TPI, TRI, roughness, the
// curvatures, the structure tensor's measures) and on the local relief
// model: the tile a GPU path answers against the CPU's, as a picture (levels
// of 255 over the mode's range), which path "auto" takes, and what happens
// when a path fails. Node has no GPU: the paths are stand-ins that run the
// shaders' arithmetic in 32-bit floats (runReference), as
// packages/dem-core/test/gpu-auto.test.ts does for the order of the paths.
import { test, afterEach } from "node:test"
import assert from "node:assert/strict"
import {
  createDemCore, demSource, gpuRunners, gpuStats, resetGpuAuto, runReference, terrariumToElevation,
  type ComputePath, type GpuJob, type GpuPath,
} from "@iconem/dem-core"
import { analysisTile, type AnalysisOptions } from "../src/analysis.ts"
import { reliefTile } from "../src/relief.ts"

// ---------- the browser, as far as the core needs it ----------
interface FakeBitmap { width: number; height: number; data: Uint8ClampedArray; close(): void }
class FakeImageData {
  data: Uint8ClampedArray; width: number; height: number
  constructor(data: Uint8ClampedArray, width: number, height: number) { this.data = data; this.width = width; this.height = height }
}
class FakeCanvas {
  private bitmap: FakeBitmap | null = null
  width: number; height: number
  constructor(width: number, height: number) { this.width = width; this.height = height }
  getContext() {
    return {
      drawImage: (bitmap: FakeBitmap) => { this.bitmap = bitmap },
      getImageData: () => new FakeImageData(this.bitmap!.data, this.width, this.height),
    }
  }
}
const bitmapOf = (data: Uint8ClampedArray, width: number, height: number): FakeBitmap => ({ width, height, data, close() {} })
Object.assign(globalThis, {
  ImageData: FakeImageData,
  OffscreenCanvas: FakeCanvas,
  createImageBitmap: async (image: FakeImageData) => bitmapOf(image.data, image.width, image.height),
})

// ---------- a DEM of computed tiles: ridges, a peak, a rough patch, a lake ----------
const N = 64, Z = 12, X = 2048, Y = 2047
function height(col: number, row: number): number {
  const c = col - X * N, r = row - Y * N
  if (c > 40 && c < 56 && r > 6 && r < 20) return 1180 // a lake: flat
  const rough = Math.sin(c * 12.9898 + r * 78.233) * 43758.5453
  return 1200 + 60 * Math.sin(c / 7) * Math.cos(r / 11) + 150 * Math.exp(-((c - 24) ** 2 + (r - 40) ** 2) / 90) + 3 * (rough - Math.floor(rough))
}
function makeDem() {
  const core = createDemCore({
    loadTile: async (url) => {
      const [z, x, y] = url.split("/").slice(-3).map(Number)
      const step = 2 ** (Z - z)
      const data = new Uint8ClampedArray(N * N * 4)
      for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
        const v = height((x * N + c + 0.5) * step - 0.5, (y * N + r + 0.5) * step - 0.5) + 32768
        const p = (r * N + c) * 4
        data[p] = Math.floor(v / 256); data[p + 1] = Math.floor(v) % 256; data[p + 2] = Math.floor((v - Math.floor(v)) * 256); data[p + 3] = 255
      }
      return bitmapOf(data, N, N) as unknown as ImageBitmap
    },
  })
  return demSource({ tiles: "https://dem.test/{z}/{x}/{y}", encoding: "terrarium", tileSize: N, maxzoom: Z, core })
}

// ---------- stand-in GPU paths ----------
const real = { ...gpuRunners }, realWarn = console.warn
afterEach(() => {
  Object.assign(gpuRunners, real)
  console.warn = realWarn
  resetGpuAuto()
})
function runners(how: Partial<Record<GpuPath, "null" | "throw">> = {}): string[] {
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

// ---------- the modes, each with the range its picture is drawn over (tile values) ----------
interface Case { name: string; tile: (compute: ComputePath) => Promise<Uint8ClampedArray>; range: [number, number]; turn?: number; kernel: string }
const dem = makeDem()
const signal = new AbortController().signal
const analysis = (name: string, options: AnalysisOptions, range: [number, number], turn?: number): Case => ({
  name, range, turn, kernel: "window", tile: (compute) => analysisTile(dem, Z, X, Y, { ...options, compute }, signal),
})
const CASES: Case[] = [
  analysis("slope", { type: "slope" }, [0, 60]),
  analysis("aspect", { type: "aspect" }, [0, 360], 360),
  analysis("TPI", { type: "tpi" }, [-5, 5]),
  analysis("TRI", { type: "tri" }, [0, 30]),
  analysis("roughness", { type: "roughness" }, [0, 30]),
  // Curvature tiles carry 1/m × 1e5 (det-hessian: 1/m² × 1e7, shape index × 1e3).
  analysis("curvature, combined", { type: "curvature", curvature: "combined" }, [-2000, 2000]),
  analysis("curvature, profile", { type: "curvature", curvature: "profile" }, [-2000, 2000]),
  analysis("curvature, plan", { type: "curvature", curvature: "plan" }, [-2000, 2000]),
  analysis("curvature, det-hessian", { type: "curvature", curvature: "det-hessian" }, [-2000, 2000]),
  analysis("curvature, casorati", { type: "curvature", curvature: "casorati" }, [0, 2000]),
  analysis("shape index", { type: "curvature", curvature: "shape-index" }, [-1000, 1000]),
  analysis("blobness", { type: "blobness", blobness: "blobness" }, [0, 5]),
  analysis("eigenvalue ratio", { type: "blobness", blobness: "eigen-ratio" }, [0, 100]),
  analysis("orientation", { type: "blobness", blobness: "orientation" }, [0, 180], 180),
  { name: "local relief model, radius 16", range: [-5, 5], kernel: "localRelief", tile: (compute) => reliefTile(dem, Z, X, Y, { type: "local-relief-model", radius: 16, compute }, signal) },
  { name: "local relief model, radius 64", range: [-5, 5], kernel: "localRelief", tile: (compute) => reliefTile(dem, Z, X, Y, { type: "local-relief-model", radius: 64, compute }, signal) },
]

/** The largest difference between two tiles as a picture: levels of 255 over
 *  the range, values past the range drawn as its ends; an angle that wraps
 *  (`turn`) compared round the circle. */
function levelsApart(a: Uint8ClampedArray, b: Uint8ClampedArray, [lo, hi]: [number, number], turn?: number): { max: number; over2: number } {
  let max = 0, over2 = 0
  const level = (v: number) => ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * 255
  for (let p = 0; p < a.length; p += 4) {
    const va = terrariumToElevation(a[p], a[p + 1], a[p + 2]), vb = terrariumToElevation(b[p], b[p + 1], b[p + 2])
    let d = Math.abs(level(va) - level(vb))
    if (turn) d = Math.min(d, 255 - d)
    if (d > max) max = d
    if (d > 2) over2++
  }
  return { max, over2 }
}

for (const c of CASES) {
  test(`${c.name}: the GPU tile is the CPU's picture within 2 levels of 255, on WebGL 2, WebGPU and auto`, async () => {
    runners()
    const cpu = await c.tile("cpu")
    for (const path of ["webgl2", "webgpu", "auto"] as const) {
      const before = { ...gpuStats }
      const gpu = await c.tile(path)
      const counted = path === "webgl2" ? "webgl2" : "webgpu" // auto is WebGPU when it answers
      assert.equal(gpuStats[counted], before[counted] + 1, `${path}: one tile counted on ${counted}`)
      assert.equal(gpuStats.fallback, before.fallback, `${path}: nothing handed back to the CPU`)
      const { max, over2 } = levelsApart(gpu, cpu, c.range, c.turn)
      assert.equal(over2, 0, `${path}: ${over2} pixels more than 2 levels from the CPU's (largest ${max.toFixed(2)})`)
    }
  })
}

test("auto: every mode asks WebGPU, with the kernel it should", async () => {
  const asked = runners()
  for (const c of CASES) await c.tile("auto")
  assert.deepEqual(asked, CASES.map((c) => `webgpu:${c.kernel}`))
})

test("auto, WebGPU failing: WebGL 2 computes the tile, the same picture", async () => {
  runners()
  const want = await Promise.all(CASES.map((c) => c.tile("webgpu")))
  for (const how of ["null", "throw"] as const) {
    resetGpuAuto()
    const asked = runners({ webgpu: how })
    const before = { ...gpuStats }
    for (const [i, c] of CASES.entries()) assert.deepEqual(await c.tile("auto"), want[i], `${c.name}, WebGPU ${how}`)
    assert.equal(gpuStats.webgl2, before.webgl2 + CASES.length)
    assert.equal(gpuStats.webgpu, before.webgpu)
    assert.equal(gpuStats.fallback, before.fallback)
    assert.ok(asked.includes("webgl2:window") && asked.includes("webgl2:localRelief"))
  }
})

test("no GPU path answers: the tile is the CPU's, byte for byte, and counted as handed back", async () => {
  const realRunners = runners()
  assert.equal(realRunners.length, 0)
  const cpu = await Promise.all(CASES.map((c) => c.tile("cpu")))
  for (const path of ["auto", "webgl2", "webgpu"] as const) {
    resetGpuAuto()
    runners({ webgpu: "throw", webgl2: "null" })
    const before = { ...gpuStats }
    for (const [i, c] of CASES.entries()) assert.deepEqual(await c.tile(path), cpu[i], `${c.name}, ${path}`)
    assert.equal(gpuStats.fallback, before.fallback + CASES.length)
    assert.equal(gpuStats.webgl2, before.webgl2)
    assert.equal(gpuStats.webgpu, before.webgpu)
  }
})

test("in Node, where no GPU runs, a GPU path asked by name still answers the CPU's tile", async () => {
  for (const c of [CASES[0], CASES[13], CASES[14]]) assert.deepEqual(await c.tile("auto"), await c.tile("cpu"), c.name)
})

test("the CPU is asked for nothing on a GPU: compute left out, or \"cpu\"", async () => {
  const asked = runners()
  await analysisTile(dem, Z, X, Y, { type: "slope" }, signal)
  await analysisTile(dem, Z, X, Y, { type: "blobness", compute: "cpu" }, signal)
  await reliefTile(dem, Z, X, Y, { type: "local-relief-model", radius: 16 }, signal)
  assert.deepEqual(asked, [])
})

// The mound detector follows the setting only where it was measured to pay
// (src/mounds/mound-tiles.ts, MOUND_GPU_POLICY).
test("mound detector: a GPU path only for the difference of Gaussians on a tile large enough", async () => {
  const { moundGpuPath, dogWork, MOUND_GPU_POLICY } = await import("../src/mounds/mound-tiles.ts")
  const { dogHaloPx } = await import("../src/mounds/dog-blobs.ts")
  // 512 px tiles at zoom 12 in the Alps: 13.3 m a pixel.
  const work = (minDiameterM: number, maxDiameterM: number) => dogWork(512 + 2 * dogHaloPx({ maxDiameterM }, 13.3), { minDiameterM, maxDiameterM }, 13.3)
  assert.equal(work(100, 600), 210 * 210 * 14)
  assert.equal(work(10, 60), 528 * 528 * 8)
  assert.equal(work(30, 200), 552 * 552 * 15)
  for (const [range, webgl2] of [[[100, 600], "cpu"], [[10, 60], "webgl2"], [[30, 200], "webgl2"]] as const) {
    const w = work(range[0], range[1])
    assert.equal(moundGpuPath("webgpu", "dog", w), "webgpu")
    assert.equal(moundGpuPath("auto", "dog", w), "auto")
    assert.equal(moundGpuPath("webgl2", "dog", w), webgl2)
    assert.equal(moundGpuPath("cpu", "dog", w), "cpu")
    assert.equal(moundGpuPath(undefined, "dog", w), "cpu")
  }
  // A tile smaller than any measured stays on the CPU.
  assert.equal(moundGpuPath("webgpu", "dog", 100000), "cpu")
  assert.equal(MOUND_GPU_POLICY.lrm, false)
  for (const path of ["webgl2", "webgpu", "auto"] as const) assert.equal(moundGpuPath(path, "lrm"), "cpu")
})
