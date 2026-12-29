// node scripts/test-lib.mjs packages/dem-core/test/compute-pool.test.ts
// The worker pool when its workers cannot load: the tiles are computed on
// the calling thread, those already sent included.
import { test } from "node:test"
import assert from "node:assert/strict"
import { createComputePool } from "../src/compute-pool.ts"
import { runRasterKernel, type RasterComputeRequest, type RasterComputeResponse, type RasterKernelInputs } from "../src/run-kernel.ts"

/** A worker as the pool sees it. `mode` says what becomes of a message. */
class FakeWorker {
  static made = 0
  onmessage: ((e: MessageEvent<RasterComputeResponse>) => void) | null = null
  onerror: ((e: ErrorEvent) => void) | null = null
  onmessageerror: (() => void) | null = null
  terminated = false
  posted = 0
  constructor(private mode: "works" | "never-loads") {
    FakeWorker.made++
    // A script that is not served: an error event some time after `new Worker`, and nothing else.
    if (mode === "never-loads") setTimeout(() => this.onerror?.({ message: "", preventDefault() {} } as unknown as ErrorEvent), 5)
  }
  postMessage(req: RasterComputeRequest) {
    this.posted++
    if (this.mode === "works") setTimeout(() => this.onmessage?.({ data: { id: req.id, pixels: runRasterKernel(req) } } as MessageEvent<RasterComputeResponse>), 1)
  }
  terminate() { this.terminated = true }
}
Object.assign(globalThis, { Worker: FakeWorker })

const N = 8
function input(seed: number): RasterKernelInputs["localDominance"] {
  const center = Float32Array.from({ length: N * N }, (_, i) => 100 + seed + Math.sin(i * 0.7) * 20)
  return { center, centerWidth: N, n: N, levels: [] }
}
const want = (seed: number) => Array.from(runRasterKernel({ kind: "localDominance", input: input(seed) }))

test("workers that load: the tiles come from them", async () => {
  FakeWorker.made = 0
  const workers: FakeWorker[] = []
  const pool = createComputePool({ size: 2, createWorker: () => { const w = new FakeWorker("works"); workers.push(w); return w as unknown as Worker } })
  assert.equal(pool.inWorker(), true)
  const tiles = await Promise.all([1, 2, 3].map((seed) => pool.compute("localDominance", input(seed))))
  tiles.forEach((pixels, i) => assert.deepEqual(Array.from(pixels), want(i + 1)))
  assert.equal(workers.length, 2)
  assert.equal(workers[0].posted + workers[1].posted, 3)
  assert.equal(pool.inWorker(), true)
  pool.terminate()
})

test("a worker that cannot load: the pool runs on the calling thread, for the tiles already sent too", async () => {
  const workers: FakeWorker[] = []
  const reasons: string[] = []
  const pool = createComputePool({ size: 2, onFallback: (reason) => reasons.push(reason), createWorker: () => { const w = new FakeWorker("never-loads"); workers.push(w); return w as unknown as Worker } })
  assert.equal(pool.inWorker(), true)
  // Three tiles sent before any worker has said it failed: without the fallback they never answer.
  const sent = [1, 2, 3].map((seed) => pool.compute("localDominance", input(seed)))
  const tiles = await Promise.race([Promise.all(sent), new Promise<never>((_, reject) => setTimeout(() => reject(new Error("the tiles never came")), 2000))])
  tiles.forEach((pixels, i) => assert.deepEqual(Array.from(pixels), want(i + 1)))
  assert.deepEqual(reasons, ["it could not load"])
  // The callers are told to compute by themselves from now on, and the workers are gone.
  assert.equal(pool.inWorker(), false)
  assert.ok(workers.length === 2 && workers.every((w) => w.terminated))
  // A caller that asks the pool all the same gets its tile, with no new worker.
  assert.deepEqual(Array.from(await pool.compute("localDominance", input(9))), want(9))
  assert.equal(workers.length, 2)
  pool.terminate()
})

test("a worker that cannot be made at all: the same", async () => {
  const reasons: string[] = []
  const pool = createComputePool({ onFallback: (reason) => reasons.push(reason), createWorker: () => { throw new Error("SecurityError: blocked") } })
  assert.deepEqual(Array.from(await pool.compute("localDominance", input(4))), want(4))
  assert.deepEqual(reasons, ["SecurityError: blocked"])
  assert.equal(pool.inWorker(), false)
})

// The mound detectors answer numbers, not pixels. Their jobs must survive the
// copy to a worker (structuredClone here) and come back as the same numbers
// the calling thread computes.
test("the mound detectors through a worker: the same candidates as on the calling thread", async () => {
  const { computeMoundLrm, MOUND_LRM_FIELDS } = await import("../src/mounds/mound-lrm.ts")
  const { detectDogBlobs } = await import("../src/mounds/dog-blobs.ts")
  const { kernelNumbers, moundDogBlobs } = await import("../src/run-kernel.ts")
  class CloningWorker extends FakeWorker {
    override postMessage(req: RasterComputeRequest) { super.postMessage(structuredClone(req)) }
  }
  const pool = createComputePool({ size: 1, createWorker: () => new CloningWorker("works") as unknown as Worker })

  // A 20 m mound, 12 px wide, on a gentle slope; 64 px tile, 4 m pixels.
  const n = 64, halo = 24, stride = n + 2 * halo
  const ground = (row: number, col: number) => 100 + 0.02 * col + 20 * Math.exp(-((row - 30) ** 2 + (col - 34) ** 2) / (2 * 6 * 6))
  const padded = Float32Array.from({ length: stride * stride }, (_, i) => ground(Math.floor(i / stride) - halo, (i % stride) - halo))
  const options = { minDiameterM: 30, maxDiameterM: 120, thresholdM: 1, edgeRatio: 6, polarity: "mounds" as const }
  const dog = { padded, stride, halo, n, groundResM: 4, options, valid: null }
  const blobs = moundDogBlobs(await pool.compute("moundDog", dog))
  assert.deepEqual(blobs, detectDogBlobs(padded, stride, halo, n, 4, options, null))
  assert.equal(blobs.length, 1)
  assert.ok(Math.abs(blobs[0].row - 30.5) < 1 && Math.abs(blobs[0].col - 34.5) < 1, `the mound is found where it is (${blobs[0].row}, ${blobs[0].col})`)

  // The "lrm" method: the same ground as two ancestors (2 and 16 tile pixels a pixel), padded by one.
  const scaleGrid = (scale: number) => {
    const m = n / scale, s = m + 2
    return {
      padded: Float32Array.from({ length: s * s }, (_, i) => ground((Math.floor(i / s) - 1 + 0.5) * scale - 0.5, ((i % s) - 1 + 0.5) * scale - 0.5)),
      stride: s, paddedValid: null, scale, xOffsetTiles: 0, yOffsetTiles: 0,
    }
  }
  const lrm = {
    n, groundResM: 4, small: scaleGrid(2), large: scaleGrid(16), native: null, polarity: "both" as const,
    tellSizeMeters: 100, minReliefMeters: 1.5, blobnessMin: 0, planMin: 0, detHessianMin: 0, measureScale: true, vetoResolution: "coarse" as const,
  }
  const found = kernelNumbers(await pool.compute("moundLrm", lrm))
  assert.deepEqual(Array.from(found), Array.from(computeMoundLrm(lrm)))
  assert.ok(found.length >= MOUND_LRM_FIELDS && found.length % MOUND_LRM_FIELDS === 0)
  assert.ok(found[2] > 5 && Math.abs(found[0] - 30) <= 2 && Math.abs(found[1] - 34) <= 2, "the strongest candidate is the mound")
  assert.ok(found[6] > 0, "its size is measured")
  pool.terminate()
})
