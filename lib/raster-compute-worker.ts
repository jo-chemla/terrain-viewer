// The worker side of the raster compute pool lives in packages/dem-core
// (src/worker.ts); this module keeps the types' import path.
export type { RasterKernel, RasterKernelInputs, RasterComputeRequest, RasterComputeResponse } from "@iconem/dem-core"
