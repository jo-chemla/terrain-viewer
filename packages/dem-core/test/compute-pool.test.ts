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
