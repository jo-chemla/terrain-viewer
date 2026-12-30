// One tile of a pixel kernel, on grids already fetched and decoded: what a
// worker of the pool runs (worker.ts), and what the pool runs on the calling
// thread when its workers cannot load (compute-pool.ts).
import { computeHorizonRows, type HorizonKernelInput } from "./kernels/horizon.ts"
import { computeLocalDominanceRows, type LocalDominanceKernelInput } from "./kernels/local-dominance.ts"
import { computeShadowTile, type ShadowKernelInput } from "./kernels/shadow.ts"
import { computeGaussianRelief, type GaussianReliefKernelInput } from "./kernels/local-relief.ts"
import { terrariumTile } from "./elevation-encoding.ts"
import { computeMoundLrm, type MoundLrmKernelInput } from "./mounds/mound-lrm.ts"
import { detectDogBlobs, type DogBlob, type DogBlobOptions } from "./mounds/dog-blobs.ts"

/** The scale-space blob detector on a padded tile (mounds/dog-blobs.ts). */
export interface MoundDogKernelInput {
  padded: Float32Array
  stride: number
  halo: number
  n: number
  groundResM: number
  options: DogBlobOptions
  valid?: Uint8Array | null
  /** Where the blurs are computed (mounds/mound-gpu.ts, in a worker of the
   *  pool). Absent or "cpu": by detectDogBlobs itself. */
  compute?: "cpu" | "webgl2" | "webgpu" | "auto"
}

export type RasterKernelInputs = {
  horizon: HorizonKernelInput
  localDominance: LocalDominanceKernelInput
  shadow: ShadowKernelInput
  gaussianRelief: GaussianReliefKernelInput
  /** The two mound detectors answer numbers, not pixels: the bytes of a
   *  Float64Array, read back with kernelNumbers (moundDogBlobs for "moundDog"). */
  moundLrm: MoundLrmKernelInput
  moundDog: MoundDogKernelInput
}
export type RasterKernel = keyof RasterKernelInputs
export type RasterComputeRequest = { [K in RasterKernel]: { id: number; kind: K; input: RasterKernelInputs[K] } }[RasterKernel]
/** `path`: what computed a tile that asked for a GPU path ("cpu": handed back). */
export type RasterComputeResponse = { id: number; pixels?: Uint8ClampedArray<ArrayBuffer>; error?: string; path?: "cpu" | "webgl2" | "webgpu" }

/** The bytes of a list of numbers, as a kernel that answers numbers hands them. */
export const numberBytes = (values: Float64Array<ArrayBuffer>) => new Uint8ClampedArray(values.buffer, values.byteOffset, values.byteLength)

/** The numbers a "moundLrm" or "moundDog" job answered. */
export function kernelNumbers(bytes: Uint8ClampedArray<ArrayBuffer>): Float64Array {
  return new Float64Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 3)
}

export const DOG_FIELDS = 7
/** The bytes a "moundDog" job answers for these blobs. */
export function dogBlobBytes(blobs: DogBlob[]): Uint8ClampedArray<ArrayBuffer> {
  const out = new Float64Array(blobs.length * DOG_FIELDS)
  blobs.forEach((b, i) => out.set([b.row, b.col, b.sigmaM, b.diameterM, b.reliefM, b.pit ? 1 : 0, b.roundness], i * DOG_FIELDS))
  return numberBytes(out)
}
/** The blobs a "moundDog" job answered. */
export function moundDogBlobs(bytes: Uint8ClampedArray<ArrayBuffer>): DogBlob[] {
  const v = kernelNumbers(bytes)
  const blobs: DogBlob[] = []
  for (let i = 0; i + DOG_FIELDS <= v.length; i += DOG_FIELDS) {
    blobs.push({ row: v[i], col: v[i + 1], sigmaM: v[i + 2], diameterM: v[i + 3], reliefM: v[i + 4], pit: v[i + 5] === 1, roundness: v[i + 6] })
  }
  return blobs
}

/** The RGBA pixels of one tile of `kind` (the mound detectors: numbers, see RasterKernelInputs). */
export function runRasterKernel(req: { [K in RasterKernel]: { kind: K; input: RasterKernelInputs[K] } }[RasterKernel]): Uint8ClampedArray<ArrayBuffer> {
  // The metric relief model returns values: packed as Terrarium here.
  if (req.kind === "gaussianRelief") return terrariumTile(computeGaussianRelief(req.input))
  if (req.kind === "moundLrm") return numberBytes(computeMoundLrm(req.input) as Float64Array<ArrayBuffer>)
  if (req.kind === "moundDog") {
    const { padded, stride, halo, n, groundResM, options, valid } = req.input
    return dogBlobBytes(detectDogBlobs(padded, stride, halo, n, groundResM, options, valid))
  }
  const n = req.input.n
  const pixels = new Uint8ClampedArray(n * n * 4)
  if (req.kind === "horizon") computeHorizonRows(req.input, 0, n, pixels)
  else if (req.kind === "localDominance") computeLocalDominanceRows(req.input, 0, n, pixels)
  else if (req.kind === "shadow") computeShadowTile(req.input, pixels)
  else throw new Error(`Unknown raster kernel ${(req as { kind: string }).kind}`)
  return pixels
}
