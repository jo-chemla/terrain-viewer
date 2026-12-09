// David Rumsey dates in bulk: one LUNA call for up to 50 maps instead of one
// IIIF manifest each. Found 2026-12-09:
//
//   https://www.davidrumsey.com/luna/servlet/as/fetchMediaSearch
//     ?mid=RUMSEY~8~1~287234~90059497,RUMSEY~8~1~305700~90076808,...
//     &fullData=true&bs=50
//
// answers a JSON array, one record per id it knows (order not kept, unknown
// ids left out), CORS-open (Access-Control-Allow-Origin: *), gzip about 3.6 KB
// a record (54 KB raw: fullData carries every field's definition). Each
// record's `attributes` is a JSON string holding the catalog fields by name:
// `date` (the map's, the same value as the manifest's canvas "Date"),
// `pub_date`, `short_title`, `georeferencer_status` ("georeferenced",
// "ungeoreferenced"). Without fullData the attributes hold no date; without
// bs the page stops at 10; ids are comma separated (a repeated `mid` keeps
// only the first). The ids are not searchable through /as/search (only the
// catalog fields are), so this is the one bulk route by id.
//
// One call at a time (the host answers 429 after about ten quick requests,
// lib/record-reader.ts): a 429 or a 5xx waits and retries. The answers are
// cached for the session, a missing record as "no record" (the manifest
// route is then tried by the caller).
import { parseYearText, type ItemDate } from "./iiif-date"

export const RUMSEY_LUNA = "https://www.davidrumsey.com/luna/servlet"
export const RUMSEY_BATCH_SIZE = 50
/** A LUNA image id: RUMSEY~8~1~<record>~<media>. */
export const RUMSEY_ID_RE = /RUMSEY~\d+~\d+~\d+~\d+/

/** `listNo`: the catalog's List No (2730.001), Georeferencer's id for the map (lib/georeferencer.ts). */
export interface RumseyRecord { id: string; date: ItemDate | null; title?: string; georeferenced?: boolean; listNo?: string }

/** The query for a batch of ids. */
export const rumseyBatchUrl = (ids: string[]): string => `${RUMSEY_LUNA}/as/fetchMediaSearch?mid=${ids.join(",")}&fullData=true&bs=${ids.length}`

/** One fetchMediaSearch record parsed (untrusted JSON: every field optional). */
export function parseRumseyRecord(r: unknown): RumseyRecord | null {
  const rec = r as { id?: unknown; displayName?: unknown; attributes?: unknown } | null
  if (!rec || typeof rec.id !== "string" || !RUMSEY_ID_RE.test(rec.id)) return null
  let a: Record<string, unknown> = {}
  try { a = typeof rec.attributes === "string" ? JSON.parse(rec.attributes) : (rec.attributes as Record<string, unknown>) ?? {} } catch { a = {} }
  const text = (v: unknown) => (Array.isArray(v) ? String(v[0] ?? "") : typeof v === "string" ? v : "")
  // The map's own Date first; the publication's (an atlas) when it has none.
  let date: ItemDate | null = null
  for (const [field, label] of [["date", "Rumsey catalog: Date"], ["pub_date", "Rumsey catalog: Pub Date"]] as const) {
    const p = parseYearText(text(a[field]))
    if (p) { date = { ...p, source: label }; break }
  }
  const title = text(a.short_title) || text(a.displayTitle) || (typeof rec.displayName === "string" ? rec.displayName : "") || undefined
  const status = text(a.georeferencer_status)
  const listNo = text(a.list_no).trim()
  return { id: rec.id, date, title, ...(status ? { georeferenced: status === "georeferenced" } : {}), ...(/^[\w.-]{1,40}$/.test(listNo) ? { listNo } : {}) }
}

export interface RumseyBatchOptions {
  fetch?: (url: string, signal?: AbortSignal) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>
  sleep?: (ms: number) => Promise<void>
  retries?: number
  retryDelayMs?: number
}

export interface RumseyBatch {
  /** The records of `ids`, in chunks of 50, one call at a time; `onChunk`
   *  after each chunk with what it found and how far the whole run is. An id
   *  whose chunk failed (after the retries) is absent from the result and
   *  not cached: the caller falls back to its manifest. Cached ids cost
   *  nothing. Rejects with an AbortError when `signal` aborts. */
  read(ids: string[], signal?: AbortSignal, onChunk?: (found: RumseyRecord[], done: number, total: number) => void): Promise<Map<string, RumseyRecord | null>>
  /** Whether `id` has an answer cached (a record, or "LUNA does not know it"). */
  settled(id: string): boolean
}

export function createRumseyBatch(options: RumseyBatchOptions = {}): RumseyBatch {
  const doFetch = options.fetch ?? ((url: string, signal?: AbortSignal) => fetch(url, { signal }))
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const retries = options.retries ?? 3
  const retryDelayMs = options.retryDelayMs ?? 1500
  const cache = new Map<string, RumseyRecord | null>()
  // One call in flight for the whole host: chained.
  let chain: Promise<unknown> = Promise.resolve()
  const abortError = () => new DOMException("Aborted", "AbortError")

  const fetchChunk = async (ids: string[], signal?: AbortSignal): Promise<RumseyRecord[] | null> => {
    for (let attempt = 0; ; attempt++) {
      if (signal?.aborted) throw abortError()
      let status = 0
      try {
        const r = await doFetch(rumseyBatchUrl(ids), signal)
        status = r.status
        if (r.ok) {
          const body = await r.json().catch(() => null)
          if (!Array.isArray(body)) return null
          return body.map(parseRumseyRecord).filter((x): x is RumseyRecord => !!x)
        }
      } catch (e) {
        if ((e as Error)?.name === "AbortError") throw e
        status = 0
      }
      if (!(status === 0 || status === 429 || status >= 500) || attempt >= retries) return null
      await sleep(retryDelayMs * 2 ** attempt)
    }
  }

  return {
    settled: (id) => cache.has(id),
    async read(ids, signal, onChunk) {
      const out = new Map<string, RumseyRecord | null>()
      const todo: string[] = []
      for (const id of new Set(ids)) { if (cache.has(id)) out.set(id, cache.get(id)!); else todo.push(id) }
      const total = out.size + todo.length
      let done = out.size
      if (done) onChunk?.([...out.values()].filter((x): x is RumseyRecord => !!x), done, total)
      for (let i = 0; i < todo.length; i += RUMSEY_BATCH_SIZE) {
        const chunk = todo.slice(i, i + RUMSEY_BATCH_SIZE)
        const run = chain.then(() => fetchChunk(chunk, signal))
        chain = run.catch(() => {})
        const records = await run
        done += chunk.length
        if (!records) { onChunk?.([], done, total); continue }
        const byId = new Map(records.map((r) => [r.id, r]))
        // An id the answer leaves out: LUNA does not know it (cached as such).
        for (const id of chunk) { const r = byId.get(id) ?? null; cache.set(id, r); out.set(id, r) }
        onChunk?.(records, done, total)
      }
      if (signal?.aborted) throw abortError()
      return out
    },
  }
}

/** The session's batch reader. */
export const rumseyBatch = createRumseyBatch()

/** The LUNA id of a Rumsey IIIF image or manifest address, if it is one. */
export function rumseyIdOf(url: string | undefined): string | undefined {
  if (!url || !/davidrumsey\.com/i.test(url)) return undefined
  return RUMSEY_ID_RE.exec(url)?.[0]
}
