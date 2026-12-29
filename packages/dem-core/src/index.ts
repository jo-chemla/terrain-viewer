// @iconem/dem-core: elevation tiles as numbers, the pixels beyond a tile's
// edge, and the terrain kernels as plain functions. No MapLibre.
export * from "./dem-core.ts"
export { keptGridId, markKeptGrid } from "./kept-grids.ts"
export * from "./dem-source.ts"
export * from "./tile-math.ts"
export * from "./elevation-encoding.ts"
export * from "./tile-image.ts"
export * from "./bitmap-pixels.ts"
export * from "./yield.ts"
export { createComputePool, defaultComputePool, type ComputePool, type ComputePoolOptions } from "./compute-pool.ts"
export { runRasterKernel, kernelNumbers, moundDogBlobs, type MoundDogKernelInput, type RasterKernel, type RasterKernelInputs, type RasterComputeRequest, type RasterComputeResponse } from "./run-kernel.ts"
export { computeMoundLrm, MOUND_LRM_FIELDS, type MoundLrmKernelInput, type MoundScaleGrid } from "./mounds/mound-lrm.ts"
export {
  detectDogBlobs, dogHaloPx, sigmaForDiameter, dogGaussianBlur, MAX_SIGMA_PX, DOG_SCALE_STEP,
  type DogBlobOptions, type DogBlob,
} from "./mounds/dog-blobs.ts"
export * from "./kernels/index.ts"
export * from "./gpu/index.ts"
