import type { RasterComputeRequest, RasterComputeResponse, RasterKernel, RasterKernelInputs } from "./worker.ts"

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
 */
export interface ComputePoolOptions {
  /** Makes one worker running this package's `worker` entry. */
  createWorker?: () => Worker
  /** Workers at most. Default: the cores minus two, between 1 and 4. */
  size?: number
}

export interface ComputePool {
  /** Whether a kernel should be sent to the pool (on, and workers exist). */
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
  const pending = new Map<number, { resolve: (p: Uint8ClampedArray<ArrayBuffer>) => void; reject: (e: Error) => void; slot: Slot }>()
  let nextId = 1
  const createWorker = options.createWorker ?? (() => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }))

  function poolSize(): number {
    if (options.size) return options.size
    const cores = typeof navigator !== "undefined" ? navigator.hardwareConcurrency || 4 : 4
    return Math.max(1, Math.min(4, cores - 2))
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
        if (e.data.pixels) entry.resolve(e.data.pixels)
        else entry.reject(new Error(e.data.error ?? "raster compute failed"))
      }
      slots.push(slot)
      // A fresh worker is idle: use it now rather than queueing on a busy one.
      return slot
    }
    return slots.reduce((a, b) => (b.busy < a.busy ? b : a))
  }

  return {
    inWorker: () => enabled && typeof Worker !== "undefined",
    setEnabled(on) { enabled = on },
    compute(kind, input) {
      return new Promise((resolve, reject) => {
        const slot = pickSlot()
        const id = nextId++
        slot.busy++
        pending.set(id, { resolve, reject, slot })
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
