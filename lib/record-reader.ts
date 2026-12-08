// One JSON record per catalog item (an IIIF manifest for the Allmaps and
// David Rumsey ticks), read once per session and shared by every load that
// asks for it. What it guards against, seen on the timeline on 2026-12-08:
//  - David Rumsey's LUNA server answers 429 after a burst of about ten reads
//    (six at a time gave 2 dates out of 12 over Paris): reads go out one per
//    host at a time for such hosts, and a 429 or a 5xx waits and retries;
//  - a failed read was cached as "no date" for the session, so a map that
//    met one 429 never got its date back: only an answer (a 200, or a 404 /
//    410 that says the record is gone) is cached; anything else is asked
//    again by the next load;
//  - one load's abort (the view moved) failed the read for every other load
//    waiting on it: the read belongs to no caller, each caller only stops
//    waiting on its own signal, and a read nobody waits for any more is
//    dropped before it starts.
// Pure apart from `fetch` and timers, both injectable, so it is tested
// offline (lib/record-reader.test.ts).

export interface RecordReaderOptions {
  fetch?: (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>
  /** Reads in flight at once for a host (default 4). */
  hostConcurrency?: (host: string) => number
  /** Retries after a 429, a 5xx or a network error (default 3). */
  retries?: number
  /** First wait before a retry, doubled each time (default 1500 ms). */
  retryDelayMs?: number
  sleep?: (ms: number) => Promise<void>
}

/** Hosts that refuse bursts: one read at a time. */
const SLOW_HOSTS = /(^|\.)davidrumsey\.com$/i
export const defaultHostConcurrency = (host: string): number => (SLOW_HOSTS.test(host) ? 1 : 4)

const abortError = () => new DOMException("Aborted", "AbortError")

export interface RecordReader<T> {
  /** The parsed record; null when the read failed this time (asked again by
   *  the next call). Rejects with an AbortError when `signal` aborts first. */
  read(url: string, signal?: AbortSignal): Promise<T | null>
  /** Whether `url` has an answer cached (its read costs nothing). */
  settled(url: string): boolean
}

export function createRecordReader<T>(parse: (json: unknown) => T, options: RecordReaderOptions = {}): RecordReader<T> {
  const doFetch = options.fetch ?? ((url: string) => fetch(url))
  const hostConcurrency = options.hostConcurrency ?? defaultHostConcurrency
  const retries = options.retries ?? 3
  const retryDelayMs = options.retryDelayMs ?? 1500
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))

  const answers = new Map<string, T>()
  // A read in flight or queued: its result, and how many callers still wait.
  const inflight = new Map<string, { promise: Promise<T | null>; waiters: number }>()
  const hosts = new Map<string, { active: number; queue: (() => void)[] }>()

  const hostOf = (url: string) => { try { return new URL(url).host } catch { return "" } }
  const acquire = (host: string): Promise<void> => {
    let h = hosts.get(host)
    if (!h) { h = { active: 0, queue: [] }; hosts.set(host, h) }
    if (h.active < hostConcurrency(host)) { h.active++; return Promise.resolve() }
    return new Promise((resolve) => h!.queue.push(() => { h!.active++; resolve() }))
  }
  const release = (host: string) => {
    const h = hosts.get(host)!
    h.active--
    h.queue.shift()?.()
  }

  const run = async (url: string): Promise<T | null> => {
    const host = hostOf(url)
    await acquire(host)
    try {
      for (let attempt = 0; ; attempt++) {
        // Nobody waits for it any more (every asking load moved on): dropped.
        if ((inflight.get(url)?.waiters ?? 0) <= 0) return null
        let status = 0
        try {
          const r = await doFetch(url)
          status = r.status
          if (r.ok) {
            const value = parse(await r.json().catch(() => null))
            answers.set(url, value)
            return value
          }
          // Gone for good: an answer too.
          if (status === 404 || status === 410) {
            const value = parse(null)
            answers.set(url, value)
            return value
          }
        } catch {
          status = 0 // a network error, CORS refusal included: retried like a 5xx
        }
        const transient = status === 0 || status === 429 || status >= 500
        if (!transient || attempt >= retries) return null
        // The host slot is held while waiting: the host's other reads wait too.
        await sleep(retryDelayMs * 2 ** attempt)
      }
    } finally {
      release(host)
    }
  }

  return {
    settled: (url) => answers.has(url),
    read(url, signal) {
      if (answers.has(url)) return Promise.resolve(answers.get(url)!)
      if (signal?.aborted) return Promise.reject(abortError())
      let entry = inflight.get(url)
      if (!entry) {
        const e: { promise: Promise<T | null>; waiters: number } = { promise: Promise.resolve(null), waiters: 0 }
        e.promise = run(url).finally(() => { if (inflight.get(url) === e) inflight.delete(url) })
        inflight.set(url, e)
        entry = e
      }
      const e = entry
      e.waiters++
      if (!signal) return e.promise.finally(() => { e.waiters-- })
      return new Promise<T | null>((resolve, reject) => {
        let done = false
        const onAbort = () => { if (done) return; done = true; e.waiters--; reject(abortError()) }
        signal.addEventListener("abort", onAbort, { once: true })
        e.promise.then((v) => {
          if (done) return
          done = true
          e.waiters--
          signal.removeEventListener("abort", onAbort)
          resolve(v)
        })
      })
    },
  }
}
