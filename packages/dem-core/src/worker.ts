// Worker side of compute-pool.ts: runs a pixel kernel on
// grids the main thread already fetched and decoded, returns the RGBA pixels.
import { runRasterKernel, type RasterComputeRequest, type RasterComputeResponse } from "./run-kernel.ts"

export type { RasterKernel, RasterKernelInputs, RasterComputeRequest, RasterComputeResponse } from "./run-kernel.ts"

self.onmessage = (e: MessageEvent<RasterComputeRequest>) => {
  const req = e.data
  try {
    const pixels = runRasterKernel(req)
    ;(self as unknown as Worker).postMessage({ id: req.id, pixels } satisfies RasterComputeResponse, [pixels.buffer])
  } catch (err) {
    ;(self as unknown as Worker).postMessage({ id: req.id, error: String(err) } satisfies RasterComputeResponse)
  }
}
