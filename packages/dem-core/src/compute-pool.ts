import { runRasterKernel, type RasterComputeRequest, type RasterComputeResponse, type RasterKernel, type RasterKernelInputs } from "./run-kernel.ts"
import { gpuStats } from "./gpu/index.ts"

/**
 * Raster compute in workers.
 *
 * The heavy kernels (sky view factor, openness, local dominance, cast
 * shadows) run in a small pool of dedicated workers instead of the main
 * thread. Only the pixel loop moves: the caller still fetches and decodes
 * the DEM on the main thread (its tile cache lives there), sends the
 * elevation grids (copied, not transferred: they may sit in a cache) and gets
 * the RGBA pixels back (transferred).
 *
 * MapLibre loads raster tiles from the main thread, so a protocol registered
 * inside MapLibre's own workers would never be called for these layers:
 * hence a pool of our own.
 *
 * Bundlers: the default worker is `new Worker(new URL("./worker.ts",
 * import.meta.url), { type: "module" })`, the form Vite, webpack 5, Parcel
 * and esbuild-based tools all read (the built package says "./worker.js").
 * Where that does not work, pass `createWorker`, or switch the pool off
 * (`setEnabled(false)`): the callers then run the same kernels on the calling
 * thread. Without a `Worker` global (Node) the pool is off by itself.
 *
 * A worker that cannot load (its file not served, a content security policy,
 * a bundler that did not follow the address) says so only through its
 * `error` event, with no message for the tiles it was sent. The pool then
 * stops for good: `inWorker()` answers false, and the tiles already sent,
 * like any sent later, are computed on the calling thread.
 */
export interface ComputePoolOptions {
  /** Makes one worker running this package's `worker` entry. */
  createWorker?: () => Worker
  /** Workers at most. Default: the cores minus two, between 1 and 4. */
  size?: number
  /** Told once when a worker failed and the pool went to the calling thread.
   *  Default: a console warning. */
  onFallback?: (reason: string) => void
}

export interface ComputePool {
  /** Whether a kernel should be sent to the pool (on, workers exist and none failed). */
  inWorker(): boolean
  setEnabled(on: boolean): void
  /** Runs a whole tile of a kernel in a worker: RGBA pixels back. */
  compute<K extends RasterKernel>(kind: K, input: RasterKernelInputs[K]): Promise<Uint8ClampedArray<ArrayBuffer>>
  /** Ends the workers. */
  terminate(): void
}

interface Slot { worker: Worker; busy: number }

export function createComputePool(options: ComputePoolOptions = {}): ComputePool {
  let enabled = true
  const slots: Slot[] = []
  type Job = { [K in RasterKernel]: { kind: K; input: RasterKernelInputs[K] } }[RasterKernel]
  const pending = new Map<number, { resolve: (p: Uint8ClampedArray<ArrayBuffer>) => void; reject: (e: Error) => void; slot: Slot; job: Job }>()
  /** Set when a worker failed: the kernels run on the calling thread from then on. */
  let failed = false
  let nextId = 1
  const createWorker = options.createWorker ?? (() => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }))

  function poolSize(): number {
    if (options.size) return options.size
    const cores = typeof navigator !== "undefined" ? navigator.hardwareConcurrency || 4 : 4
    return Math.max(1, Math.min(4, cores - 2))
  }

  /** One tile on the calling thread, in a task of its own (the caller's turn ends first). */
  function runHere(job: Job): Promise<Uint8ClampedArray<ArrayBuffer>> {
    return new Promise((resolve, reject) => setTimeout(() => {
      try { resolve(runRasterKernel(job)) } catch (error) { reject(error instanceof Error ? error : new Error(String(error))) }
    }, 0))
  }

  /** A worker failed: no more workers, and what they were sent is computed here. */
  function fallBack(reason: string): void {
    if (failed) return
    failed = true
    if (options.onFallback) options.onFallback(reason)
    else console.warn(`[dem-core] a compute worker failed (${reason}): computing on the main thread`)
    for (const slot of slots) { slot.worker.onmessage = null; slot.worker.onerror = null; slot.worker.terminate() }
    slots.length = 0
    const waiting = [...pending.values()]
    pending.clear()
    // One after the other, so the page breathes between two tiles.
    void (async () => { for (const entry of waiting) await runHere(entry.job).then(entry.resolve, entry.reject) })()
  }

  function pickSlot(): Slot {
    if (slots.length < poolSize()) {
      const worker = createWorker()
      const slot: Slot = { worker, busy: 0 }
      worker.onmessage = (e: MessageEvent<RasterComputeResponse>) => {
        const entry = pending.get(e.data.id)
        if (!entry) return
        pending.delete(e.data.id)
        entry.slot.busy--
        // A tile that asked for a GPU path (the mound detectors): the worker
        // says what computed it, and it is counted with the page's own.
        if (e.data.path === "cpu") gpuStats.fallback++
        else if (e.data.path) gpuStats[e.data.path]++
        if (e.data.pixels) entry.resolve(e.data.pixels)
        else entry.reject(new Error(e.data.error ?? "raster compute failed"))
      }
      // A worker that could not load, or that died: never a message, only this.
      worker.onerror = (event) => { event.preventDefault?.(); fallBack(event.message || "it could not load") }
      worker.onmessageerror = () => fallBack("a message could not be read")
      slots.push(slot)
      // A fresh worker is idle: use it now rather than queueing on a busy one.
      return slot
    }
    return slots.reduce((a, b) => (b.busy < a.busy ? b : a))
  }

  return {
    inWorker: () => enabled && !failed && typeof Worker !== "undefined",
    setEnabled(on) { enabled = on },
    compute(kind, input) {
      const job = { kind, input } as Job
      if (failed) return runHere(job)
      let slot: Slot
      try { slot = pickSlot() } catch (error) {
        // The worker could not even be made (a security error, no such file).
        fallBack(error instanceof Error ? error.message : String(error))
        return runHere(job)
      }
      return new Promise((resolve, reject) => {
        const id = nextId++
        slot.busy++
        pending.set(id, { resolve, reject, slot, job })
        slot.worker.postMessage({ id, kind, input } as RasterComputeRequest)
      })
    },
    terminate() {
      for (const slot of slots) slot.worker.terminate()
      slots.length = 0
      for (const entry of pending.values()) entry.reject(new Error("raster compute pool terminated"))
      pending.clear()
    },
  }
}

let shared: ComputePool | undefined
/** The one pool of the page, made at first use. */
export function defaultComputePool(): ComputePool {
  return (shared ??= createComputePool())
}
