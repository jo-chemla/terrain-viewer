// One tile of a pixel kernel, on grids already fetched and decoded: what a
// worker of the pool runs (worker.ts), and what the pool runs on the calling
// thread when its workers cannot load (compute-pool.ts).
import { computeHorizonRows, type HorizonKernelInput } from "./kernels/horizon.ts"
import { computeLocalDominanceRows, type LocalDominanceKernelInput } from "./kernels/local-dominance.ts"
import { computeShadowTile, type ShadowKernelInput } from "./kernels/shadow.ts"
import { computeGaussianRelief, type GaussianReliefKernelInput } from "./kernels/local-relief.ts"
import { terrariumTile } from "./elevation-encoding.ts"

export type RasterKernelInputs = {
  horizon: HorizonKernelInput
  localDominance: LocalDominanceKernelInput
  shadow: ShadowKernelInput
  gaussianRelief: GaussianReliefKernelInput
}
export type RasterKernel = keyof RasterKernelInputs
export type RasterComputeRequest = { [K in RasterKernel]: { id: number; kind: K; input: RasterKernelInputs[K] } }[RasterKernel]
export type RasterComputeResponse = { id: number; pixels?: Uint8ClampedArray<ArrayBuffer>; error?: string }

/** The RGBA pixels of one tile of `kind`. */
export function runRasterKernel(req: { [K in RasterKernel]: { kind: K; input: RasterKernelInputs[K] } }[RasterKernel]): Uint8ClampedArray<ArrayBuffer> {
  // The metric relief model returns values: packed as Terrarium here.
  if (req.kind === "gaussianRelief") return terrariumTile(computeGaussianRelief(req.input))
  const n = req.input.n
  const pixels = new Uint8ClampedArray(n * n * 4)
  if (req.kind === "horizon") computeHorizonRows(req.input, 0, n, pixels)
  else if (req.kind === "localDominance") computeLocalDominanceRows(req.input, 0, n, pixels)
  else if (req.kind === "shadow") computeShadowTile(req.input, pixels)
  else throw new Error(`Unknown raster kernel ${(req as { kind: string }).kind}`)
  return pixels
}
