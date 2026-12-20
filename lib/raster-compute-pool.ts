// Raster compute in workers (Sky View Factor, Openness, Local Dominance, Hard
// Shadows): the pool lives in packages/dem-core (src/compute-pool.ts); the
// app uses the one pool of its core. Always on since 2026-11-18 (the Settings
// switch is gone); setRasterComputeInWorker(false) is kept for measuring
// against the main thread.
import { appDemCore } from "./normal-derived-protocol"
import type { RasterKernel, RasterKernelInputs } from "@iconem/dem-core"

export function setRasterComputeInWorker(on: boolean): void { appDemCore.pool.setEnabled(on) }
export function rasterComputeInWorker(): boolean { return appDemCore.pool.inWorker() }

/** Runs a whole tile of a kernel (horizon: SVF and Openness; localDominance; shadow) in a worker. */
export function computeInWorker<K extends RasterKernel>(kind: K, input: RasterKernelInputs[K]): Promise<Uint8ClampedArray<ArrayBuffer>> {
  return appDemCore.pool.compute(kind, input)
}
