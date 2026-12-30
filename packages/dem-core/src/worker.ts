// Worker side of compute-pool.ts: runs a pixel kernel on
// grids the main thread already fetched and decoded, returns the RGBA pixels.
//
// A mound tile that asks for a GPU path (`compute` in its input) gets it
// here, in the worker: the context or the device is the worker's own, and
// its reads may block this thread, which is not the page's.
import { runRasterKernel, dogBlobBytes, numberBytes, type RasterComputeRequest, type RasterComputeResponse } from "./run-kernel.ts"
import { moundDogOn, moundLrmOn } from "./mounds/mound-gpu.ts"
import { setWebgl2Readback } from "./gpu/webgl2.ts"

export type { RasterKernel, RasterKernelInputs, RasterComputeRequest, RasterComputeResponse } from "./run-kernel.ts"

// A worker may wait for the GPU: the plain read is the fastest for one tile.
setWebgl2Readback("sync")

const post = (message: RasterComputeResponse) =>
  (self as unknown as Worker).postMessage(message, message.pixels ? [message.pixels.buffer] : [])

self.onmessage = (e: MessageEvent<RasterComputeRequest>) => {
  const req = e.data
  try {
    if ((req.kind === "moundDog" || req.kind === "moundLrm") && req.input.compute && req.input.compute !== "cpu") {
      const path = req.input.compute
      const done = req.kind === "moundDog"
        ? moundDogOn(path, req.input).then((r) => ({ pixels: dogBlobBytes(r.blobs), path: r.path }))
        : moundLrmOn(path, req.input).then((r) => ({ pixels: numberBytes(r.values as Float64Array<ArrayBuffer>), path: r.path }))
      done.then((r) => post({ id: req.id, ...r }), (err) => post({ id: req.id, error: String(err) }))
      return
    }
    post({ id: req.id, pixels: runRasterKernel(req) })
  } catch (err) {
    post({ id: req.id, error: String(err) })
  }
}
