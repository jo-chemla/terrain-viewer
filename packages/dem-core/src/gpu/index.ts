// The kernels on the GPU, in WebGL 2 or in WebGPU: sky view factor,
// openness, local dominance, the local relief model, cast shadows, and the
// measures of a pixel and its neighbours (slope, aspect, TPI, TRI, roughness,
// the curvatures, the structure tensor's). Each
// function takes the input of the CPU kernel and answers the same values as
// 32-bit floats, or null when the path cannot run here (no WebGL 2, no float
// target, no `navigator.gpu`, a lost context): the caller then runs the CPU
// kernel, which stays the reference.
//
//   const values = await gpuHorizonValues("webgl2", input)   // Float32Array, n × n, or null
//   const pixels = values ? terrariumTile(values) : cpuPixels(input)
import { horizonJob, localDominanceJob, localReliefJob, shadowJob, windowJob, type GpuJob, type LocalReliefGpuInput, type WindowGpuInput } from "./jobs.ts"
import { runWebgl2, runWebgl2Ladder, webgl2LevelCache, webgl2Supported } from "./webgl2.ts"
import { runWebgpu, runWebgpuLadder, webgpuLevelCache, webgpuSoftware, webgpuSupported } from "./webgpu.ts"
import { ladderJob, ladderReference, type LadderJob } from "./ladder.ts"
import { gpuLevelCacheBytes, levelStats } from "./kept-levels.ts"
import type { HorizonKernelInput } from "../kernels/horizon.ts"
import type { LocalDominanceKernelInput } from "../kernels/local-dominance.ts"
import type { ShadowKernelInput } from "../kernels/shadow.ts"

export { ladderJob, ladderReference, ladderWeights, ladderRadius, LADDER_MAX_RADIUS, type LadderJob } from "./ladder.ts"
export { moundLrmJob, type MoundLrmGpuLevel } from "./jobs.ts"
export { horizonJob, localDominanceJob, localReliefJob, shadowJob, windowJob, windowHalo, GPU_WINDOW_MEASURES, type GpuJob, type GpuKernel, type LocalReliefGpuInput, type WindowGpuInput, type WindowMeasure } from "./jobs.ts"
export { runReference, atanf } from "./reference.ts"
export { runWebgl2, runWebgl2Ladder, webgl2Supported, webgl2Context, setWebgl2Readback, type Webgl2Readback } from "./webgl2.ts"
export { runWebgpuLadder } from "./webgpu.ts"
export { runWebgpu, webgpuSupported, webgpuSoftware, webgpuDevice, webgpuTimeouts, resetWebgpu } from "./webgpu.ts"
export { setGpuLevelCacheBytes } from "./kept-levels.ts"

export type GpuPath = "webgl2" | "webgpu"
/** Where a tile is computed. "auto": WebGPU where it runs, else WebGL 2,
 *  else the CPU (see autoOrder). A GPU path that cannot run falls back on
 *  the CPU. */
export type ComputePath = "cpu" | GpuPath | "auto"

/** What the GPU paths did since the page loaded: tiles answered by each,
 *  and the jobs handed back to the CPU. */
export const gpuStats = { webgl2: 0, webgpu: 0, fallback: 0, lastPath: "cpu" as "cpu" | GpuPath }

/** The coarse levels (ancestor grids) kept on the GPU between tiles: the
 *  bound of each path, what each holds now, and since the page loaded the
 *  jobs that found their levels there (`kept`) and those that sent them. */
export function gpuLevelCache(): { maxBytes: number; kept: number; sent: number; webgl2: { entries: number; bytes: number }; webgpu: { entries: number; bytes: number } } {
  return { maxBytes: gpuLevelCacheBytes(), ...levelStats, webgl2: webgl2LevelCache(), webgpu: webgpuLevelCache() }
}

/** Which paths this browser has. */
export async function gpuSupport(): Promise<{ webgl2: boolean; webgpu: boolean }> {
  return { webgl2: webgl2Supported(), webgpu: await webgpuSupported() }
}

/** What runs a job on each path, and what tells a software WebGPU adapter.
 *  A test puts its own here. */
export const gpuRunners: {
  webgl2: (job: GpuJob) => Promise<Float32Array | null>
  webgpu: (job: GpuJob) => Promise<Float32Array | null>
  webgpuSoftware: () => Promise<boolean>
  /** The blur ladder of each path (./ladder.ts). */
  ladderWebgl2: (job: LadderJob) => Promise<Float32Array[] | null>
  ladderWebgpu: (job: LadderJob) => Promise<Float32Array[] | null>
} = {
  webgl2: runWebgl2, webgpu: runWebgpu, webgpuSoftware,
  ladderWebgl2: async (job) => runWebgl2Ladder(job), ladderWebgpu: runWebgpuLadder,
}

/** "auto" puts a path that failed `failures` jobs in a row behind the other
 *  for `retryMs`, so that a path that is there but broken (a device that
 *  never answers costs its whole wait a tile) is not tried first tile after
 *  tile. It stays the second choice meanwhile, and is tried first again
 *  afterwards: a lost device or context comes back. */
export const gpuAutoRetry = { failures: 3, retryMs: 30000 }
const failed: Record<GpuPath, { row: number; until: number }> = { webgl2: { row: 0, until: 0 }, webgpu: { row: 0, until: 0 } }
/** Forgets the failures counted so far (for a test). */
export function resetGpuAuto(): void {
  for (const p of ["webgl2", "webgpu"] as const) failed[p] = { row: 0, until: 0 }
}

/** The order "auto" tries the GPU paths in, now. WebGPU first since
 *  2026-12-26: a path that is missing or fails hands the job to the next, so
 *  that WebGL 2 is in more browsers is no reason to try it first, and WebGPU
 *  was the faster of the two as soon as several tiles are asked at once, as a
 *  map does (docs: dev/performance, "Which path first"). WebGL 2 goes first
 *  when the WebGPU adapter is a software one, and while WebGPU keeps failing. */
export async function autoOrder(): Promise<GpuPath[]> {
  const order: GpuPath[] = (await gpuRunners.webgpuSoftware().catch(() => false)) ? ["webgl2", "webgpu"] : ["webgpu", "webgl2"]
  const now = performance.now()
  const behind = (p: GpuPath) => (failed[p].until > now ? 1 : 0)
  return order.sort((a, b) => behind(a) - behind(b))
}

/** Runs `run` on a path, or on each path "auto" tries in turn: its answer,
 *  or null (compute on the CPU). */
async function runOn<T>(path: GpuPath | "auto", run: ((p: GpuPath) => Promise<T | null>) | null, used?: { path: GpuPath | "cpu" }): Promise<T | null> {
  if (used) used.path = "cpu"
  if (!run) { gpuStats.fallback++; gpuStats.lastPath = "cpu"; return null }
  const order: GpuPath[] = path === "auto" ? await autoOrder() : [path]
  for (const p of order) {
    let values: T | null = null
    try {
      values = await run(p)
    } catch (error) {
      warnOnce(p, error)
    }
    if (values) { failed[p].row = 0; gpuStats[p]++; gpuStats.lastPath = p; if (used) used.path = p; return values }
    if (++failed[p].row >= gpuAutoRetry.failures) failed[p].until = performance.now() + gpuAutoRetry.retryMs
  }
  gpuStats.fallback++
  gpuStats.lastPath = "cpu"
  return null
}

/** Runs a job on a path: n × n values, or null (compute on the CPU). `used`
 *  is told the path that answered. */
export function runGpuJob(path: GpuPath | "auto", job: GpuJob | null, used?: { path: GpuPath | "cpu" }): Promise<Float32Array | null> {
  return runOn(path, job && ((p) => gpuRunners[p](job)), used)
}

const ladderRunner = (p: GpuPath) => (p === "webgl2" ? gpuRunners.ladderWebgl2 : gpuRunners.ladderWebgpu)

/** A path's blur on a small rough grid 1500 m up, against the shaders'
 *  arithmetic in the order written (ladderReference): how many cells differ,
 *  or null when the path does not run. Zero is what Chrome 159 and Firefox
 *  162 give on both paths (2026-12-30). The shaders are written so that the
 *  sum never meets the height itself and so that the compiler keeps each
 *  step (./ladder.ts). Without that Firefox's WebGPU computed
 *  (x1 + x0) - 2c for (x1 - c) + (x0 - c): one cell in eight got another
 *  last bit, and the points found differed from the CPU's twenty times more
 *  often. A compiler that still does it fails here. */
export async function ladderError(path: GpuPath): Promise<number | null> {
  const size = 48, base = new Float32Array(size * size)
  let seed = 7
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) {
    seed = (seed * 1664525 + 1013904223) >>> 0
    const v = 1500 * Math.sin(c / 5 + 1) * Math.cos(r / 7) + 300 * (c / size) + 40 * (seed / 4294967296)
    base[r * size + c] = Math.round(v * 256) / 256
  }
  const job = ladderJob(base, size, size, [0.9, 3.1, 6.7])!
  const levels = await ladderRunner(path)(job)
  if (!levels) return null
  const want = ladderReference(job)
  let differ = 0
  want.forEach((level, j) => { for (let i = 0; i < level.length; i++) if (levels[j][i] !== level[i]) differ++ })
  return differ
}

/** Whether a path's blur is the reference's, bit for bit: asked once a
 *  path (a path that did not run is asked again). */
const ladderExact: Partial<Record<GpuPath, Promise<boolean>>> = {}
function ladderIsExact(path: GpuPath): Promise<boolean> {
  return (ladderExact[path] ??= ladderError(path).then((differ) => {
    if (differ === null) { delete ladderExact[path]; return false }
    if (differ > 0) console.warn(`[dem-core] ${path}: its blur differs from the reference in ${differ} cells of a test grid: not used for the mound detector`)
    return differ === 0
  }, () => { delete ladderExact[path]; return false }))
}
/** Forgets what the paths' blurs were found to be (for a test). */
export function resetLadderCheck(): void {
  for (const p of ["webgl2", "webgpu"] as const) delete ladderExact[p]
}

/** Runs a blur ladder on a path: one grid a level, or null (blur on the
 *  CPU). A path is used only once its blur has been found to be the CPU's
 *  (ladderError). Counted in gpuStats as one tile. */
export function runGpuLadder(path: GpuPath | "auto", job: LadderJob | null, used?: { path: GpuPath | "cpu" }): Promise<Float32Array[] | null> {
  return runOn(path, job && (async (p) => ((await ladderIsExact(p)) ? ladderRunner(p)(job) : null)), used)
}

const warned = new Set<string>()
function warnOnce(path: GpuPath, error: unknown): void {
  if (warned.has(path)) return
  warned.add(path)
  console.warn(`[dem-core] ${path} compute failed, another path computes the tile:`, error)
}

/** Sky view factor × 100, or minus the mean horizon angle in degrees
 *  (openness minus 90): the values of computeHorizonValues. */
export function gpuHorizonValues(path: GpuPath | "auto", input: HorizonKernelInput): Promise<Float32Array | null> {
  return runGpuJob(path, horizonJob(input))
}

/** Local dominance in degrees: the values of computeLocalDominanceValues. */
export function gpuLocalDominanceValues(path: GpuPath | "auto", input: LocalDominanceKernelInput): Promise<Float32Array | null> {
  return runGpuJob(path, localDominanceJob(input))
}

/** The local relief model in metres: the values of computeLocalRelief. */
export function gpuLocalReliefValues(path: GpuPath | "auto", input: LocalReliefGpuInput): Promise<Float32Array | null> {
  return runGpuJob(path, localReliefJob(input))
}

/** A measure of a pixel and its neighbours (GPU_WINDOW_MEASURES): the values of
 *  computeSlopeDegrees, of the window functions (aspectValue, tpiValue,
 *  triValue, roughnessValue, the curvatures) and of
 *  computeStructureTensorValues, before any tile scale. */
export function gpuWindowValues(path: GpuPath | "auto", input: WindowGpuInput): Promise<Float32Array | null> {
  return runGpuJob(path, windowJob(input))
}

/** Cast shadows as the pixels of computeShadowTile (n × n RGBA, alpha 255
 *  in shadow), by a march of each pixel toward the sun. */
export async function gpuShadowPixels(path: GpuPath | "auto", input: ShadowKernelInput): Promise<Uint8ClampedArray<ArrayBuffer> | null> {
  const made = shadowJob(input)
  const pixels = new Uint8ClampedArray(input.n * input.n * 4)
  if ("constant" in made) {
    if (made.constant) for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255
    return pixels
  }
  const values = await runGpuJob(path, made.job)
  if (!values) return null
  for (let i = 0; i < values.length; i++) if (values[i] > 0.5) pixels[i * 4 + 3] = 255
  return pixels
}
