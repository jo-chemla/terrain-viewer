// An in-memory cache for the view queries of Sources Coverage and the
// timeline's catalogs: one answer per key (a catalog, the view's extent
// rounded to a grid that follows its size, the timeline window), kept for a
// while, so panning back or reopening a list does not ask the server again.
// A query still running is shared: a second caller waits on the same
// promise instead of starting another. Each caller may pass its own abort
// signal: an aborted caller is let go at once (its promise rejects with an
// AbortError), and the query itself is aborted only when every caller has
// let go. A failed query is not kept. Pure, tested by lib/query-cache.test.ts.

export type Bbox4 = [number, number, number, number]

/** The view's extent as a cache key: each side snapped to a grid of about
 *  1/64 of the extent's larger side (a power of two of degrees, so a view
 *  and the same view nudged by a pixel or two share their key, and a zoom
 *  step changes it). */
export function bboxKey([w, s, e, n]: Bbox4): string {
  const span = Math.max(e - w, n - s, 1e-9)
  const step = 2 ** Math.floor(Math.log2(span / 64))
  const r = (v: number) => Math.round(v / step)
  return `${step}:${r(w)},${r(s)},${r(e)},${r(n)}`
}

const abortError = (): Error => {
  const e = new Error("Aborted")
  e.name = "AbortError"
  return e
}

interface Entry<T> {
  promise: Promise<T>
  /** When the answer came (ms); undefined while the query runs. */
  at?: number
  ctrl: AbortController
  /** Callers still waiting on a running query. */
  waiting: number
}

export interface QueryCache<T> {
  /** The answer for `key`: kept (younger than the TTL), shared (running), or asked by `run`. */
  get(key: string, run: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T>
  /** The kept answer for `key`, if any and still fresh (no query). */
  peek(key: string): T | undefined
  clear(): void
  readonly size: number
}

export function createQueryCache<T>({ ttlMs = 10 * 60_000, max = 300, now = () => Date.now(), weightOf = () => 0, maxWeight = Infinity }: { ttlMs?: number; max?: number; now?: () => number; /** An answer's size, and the most kept in all: the oldest go first, the newest always stays. */ weightOf?: (v: T) => number; maxWeight?: number } = {}): QueryCache<T> {
  const entries = new Map<string, Entry<T>>()
  const values = new Map<string, T>()
  const fresh = (e: Entry<T>) => e.at === undefined || now() - e.at < ttlMs
  const trimWeight = () => {
    if (maxWeight === Infinity) return
    let total = 0
    for (const v of values.values()) total += weightOf(v)
    for (const k of [...entries.keys()].slice(0, -1)) {
      if (total <= maxWeight) break
      if (!values.has(k)) continue
      total -= weightOf(values.get(k)!)
      entries.delete(k)
      values.delete(k)
    }
  }
  const trim = () => {
    // Oldest first (Map keeps insertion order; a hit re-inserts its key).
    while (entries.size > max) {
      const k = entries.keys().next().value as string
      entries.delete(k)
      values.delete(k)
    }
  }
  return {
    get(key, run, signal) {
      if (signal?.aborted) return Promise.reject(abortError())
      let e = entries.get(key)
      if (e && !fresh(e)) { entries.delete(key); values.delete(key); e = undefined }
      if (e) {
        // Most recently used last.
        entries.delete(key)
        entries.set(key, e)
      } else {
        const ctrl = new AbortController()
        const entry: Entry<T> = { ctrl, waiting: 0, promise: undefined as unknown as Promise<T> }
        entry.promise = run(ctrl.signal).then(
          (v) => { entry.at = now(); if (entries.get(key) === entry) { values.set(key, v); trimWeight() } return v },
          (err) => { if (entries.get(key) === entry) { entries.delete(key); values.delete(key) } throw err },
        )
        // Nobody may be listening by the time it fails.
        entry.promise.catch(() => {})
        entries.set(key, entry)
        trim()
        e = entry
      }
      const entry = e
      if (entry.at !== undefined) return entry.promise
      // A running query. A caller with no signal never leaves, so it counts
      // as waiting for good: another's abort must not stop the query under it.
      entry.waiting++
      if (!signal) return entry.promise
      // This caller can leave on its own signal.
      return new Promise<T>((resolve, reject) => {
        let done = false
        const leave = () => {
          if (done) return
          done = true
          entry.waiting--
          reject(abortError())
          if (entry.waiting <= 0 && entry.at === undefined) {
            entry.ctrl.abort()
            if (entries.get(key) === entry) entries.delete(key)
          }
        }
        signal.addEventListener("abort", leave, { once: true })
        entry.promise.then(
          (v) => { if (done) return; done = true; entry.waiting--; signal.removeEventListener("abort", leave); resolve(v) },
          (err) => { if (done) return; done = true; entry.waiting--; signal.removeEventListener("abort", leave); reject(err) },
        )
      })
    },
    peek(key) {
      const e = entries.get(key)
      return e && e.at !== undefined && fresh(e) ? values.get(key) : undefined
    },
    clear() { entries.clear(); values.clear() },
    get size() { return entries.size },
  }
}
