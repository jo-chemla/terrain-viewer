// The heavy kernels on the GPU, in WebGL 2 or in WebGPU: sky view factor,
// openness, local dominance, the local relief model, cast shadows. Each
// function takes the input of the CPU kernel and answers the same values as
// 32-bit floats, or null when the path cannot run here (no WebGL 2, no float
// target, no `navigator.gpu`, a lost context): the caller then runs the CPU
// kernel, which stays the reference.
//
//   const values = await gpuHorizonValues("webgl2", input)   // Float32Array, n × n, or null
//   const pixels = values ? terrariumTile(values) : cpuPixels(input)
import { horizonJob, localDominanceJob, localReliefJob, shadowJob, type GpuJob, type LocalReliefGpuInput } from "./jobs.ts"
import { runWebgl2, webgl2LevelCache, webgl2Supported } from "./webgl2.ts"
import { runWebgpu, webgpuLevelCache, webgpuSupported } from "./webgpu.ts"
import { gpuLevelCacheBytes, levelStats } from "./kept-levels.ts"
import type { HorizonKernelInput } from "../kernels/horizon.ts"
import type { LocalDominanceKernelInput } from "../kernels/local-dominance.ts"
import type { ShadowKernelInput } from "../kernels/shadow.ts"

export { horizonJob, localDominanceJob, localReliefJob, shadowJob, type GpuJob, type GpuKernel, type LocalReliefGpuInput } from "./jobs.ts"
export { runReference, atanf } from "./reference.ts"
export { runWebgl2, webgl2Supported, webgl2Context, setWebgl2Readback, type Webgl2Readback } from "./webgl2.ts"
export { runWebgpu, webgpuSupported, webgpuDevice } from "./webgpu.ts"
export { setGpuLevelCacheBytes } from "./kept-levels.ts"

export type GpuPath = "webgl2" | "webgpu"
/** Where a tile is computed. "auto": WebGL 2 where it runs, else WebGPU,
 *  else the CPU. A GPU path that cannot run falls back on the CPU. */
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

/** Runs a job on a path: n × n values, or null (compute on the CPU). */
export async function runGpuJob(path: GpuPath | "auto", job: GpuJob | null): Promise<Float32Array | null> {
  if (!job) { gpuStats.fallback++; gpuStats.lastPath = "cpu"; return null }
  // WebGL 2 first for "auto": every current browser has it, and it was as
  // fast as WebGPU on the tiles measured (docs: dev/performance).
  const order: GpuPath[] = path === "auto" ? ["webgl2", "webgpu"] : [path]
  for (const p of order) {
    let values: Float32Array | null = null
    try {
      values = p === "webgl2" ? await runWebgl2(job) : await runWebgpu(job)
    } catch (error) {
      warnOnce(p, error)
    }
    if (values) { gpuStats[p]++; gpuStats.lastPath = p; return values }
  }
  gpuStats.fallback++
  gpuStats.lastPath = "cpu"
  return null
}

const warned = new Set<string>()
function warnOnce(path: GpuPath, error: unknown): void {
  if (warned.has(path)) return
  warned.add(path)
  console.warn(`[dem-core] ${path} compute failed, falling back to the CPU:`, error)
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
