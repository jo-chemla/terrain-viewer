// STAC reading shared by the STAC search panel (components/TerrainControlPanel/
// stac-search-panel.tsx, lazy-loaded) and the historical timeline's catalog
// loaders (lib/timeline-catalogs.ts, in the initial bundle): the item and
// collection types, fetch with the catalog's auth header, the paged
// /collections listing, and the bounded crawl of a static catalog.json tree
// with an extent filter on the way down and a date window on the items.
import { getDefaultStore } from "jotai"
import { STAC_PRESETS } from "./stac-presets"
import { planetAccessTokenAtom } from "./settings-atoms"
import { createQueryCache } from "./query-cache"
import { bbox2d, boxesMeet, type Bbox } from "./item-footprint"

export type StacLink = { rel: string; href: string; type?: string; title?: string }
export type StacAsset = { href: string; type?: string; title?: string; roles?: string[]; "proj:epsg"?: number; "proj:code"?: string; "raster:bands"?: unknown[]; "eo:bands"?: unknown[]; bands?: unknown[] }
export type StacItem = { type: "Feature"; id: string; collection?: string; bbox?: number[]; /** Its outline (GeoJSON), read through lib/item-footprint.ts only. */ geometry?: unknown; properties: Record<string, unknown>; assets: Record<string, StacAsset>; links?: StacLink[] }
export type StacCollection = { id: string; title?: string; description?: string; links?: StacLink[]; extent?: { spatial?: { bbox?: number[][] } } }
export type StacNode = { links?: StacLink[]; extent?: { spatial?: { bbox?: number[][] }; temporal?: { interval?: (string | null)[][] } } }

export const resolveHref = (base: string, href: string) => { try { return new URL(href, base).toString() } catch { return href } }
export const trimSlash = (u: string) => u.replace(/\/$/, "")

/** Headers a catalog's requests need (StacPreset.auth): Planet's token,
 *  read from the same atom as the Historical timeline's Planet mosaics. */
export function authHeaders(url: string): Record<string, string> {
  const preset = STAC_PRESETS.find((p) => p.auth && url.startsWith(p.url))
  if (preset?.auth === "planet") {
    // api.planet.com/x/data only lists an OpenID scheme: it takes the access
    // token of `planet auth print-access-token` (a JWT) as a Bearer; a PLAK…
    // API key answers 401 there (it still works on the legacy Data API v1).
    const token = getDefaultStore().get(planetAccessTokenAtom).trim()
    if (!token) throw new Error("Planet's STAC needs an access token: Settings → API Keys → Planet access token (planet auth print-access-token)")
    return { Authorization: `Bearer ${token}` }
  }
  return {}
}

export async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, headers: { ...authHeaders(url), ...(init?.headers as Record<string, string> | undefined) } })
  if (!res.ok) throw new Error(`${res.status} from ${new URL(url).host}`)
  return res.json() as Promise<T>
}

/** Whether an item's datetime (or start/end interval) overlaps a window. */
export function withinDatetime(it: StacItem, from?: number, to?: number): boolean {
  if (from === undefined && to === undefined) return true
  const p = it.properties ?? {}
  const t = (v: unknown) => (typeof v === "string" ? Date.parse(v) : NaN)
  const start = t(p.start_datetime) || t(p.datetime)
  const end = t(p.end_datetime) || t(p.datetime)
  if (Number.isNaN(start) && Number.isNaN(end)) return true // undated: kept
  const s = Number.isNaN(start) ? end : start, e = Number.isNaN(end) ? start : end
  return (from === undefined || e >= from) && (to === undefined || s <= to)
}

/** Follow `next` links of a paginated /collections listing, handing each
 *  page over as it lands (the MAAP federation takes ~8 s for its first page
 *  and ~2 s per further page: the list fills in instead of blocking). */
export async function listCollections(root: string, onPage: (sofar: StacCollection[]) => void, cap = 1200): Promise<StacCollection[]> {
  const out: StacCollection[] = []
  let url: string | undefined = `${trimSlash(root)}/collections?limit=200`
  for (let i = 0; url && i < 8 && out.length < cap; i++) {
    const page: { collections?: StacCollection[]; links?: StacLink[] } = await fetchJson(url)
    out.push(...(page.collections ?? []))
    onPage(out.slice())
    url = page.links?.find((l) => l.rel === "next")?.href
  }
  return out
}

/** "Failed to fetch" is all the browser says for a blocked request; a CORS
 *  override extension ("Allow CORS" and the like) is the usual culprit when
 *  a catalog that normally works suddenly does not. */
export const explainFetchError = (e: unknown, fallback: string) => {
  const msg = e instanceof Error ? e.message : fallback
  return /failed to fetch|networkerror|load failed/i.test(msg)
    ? `${msg} - the browser blocked the request. A CORS-overriding extension (e.g. "Allow CORS") breaks catalogs that already send the right headers: disable it for this site. Otherwise the catalog does not allow browser access.`
    : msg
}

// Catalog / collection documents are immutable enough to keep for the
// session: the second search of OpenTopography's 283 collections is instant.
// Items too: the timeline crawls the same static catalog on every view move.
// A failed read is not kept (the next crawl retries it), and a read shared by
// two callers stops only once both have let go (lib/query-cache.ts): until
// 2026-12-15 a first read aborted by a map move stayed null for the session,
// so the catalog was empty until a reload.
const nodeCache = createQueryCache<StacNode>({ ttlMs: Infinity, max: 5000 })
const readNode = (u: string, signal?: AbortSignal): Promise<StacNode> =>
  nodeCache.get(u, (sig) => fetchJson<StacNode>(u, { signal: sig }), signal)
/** A catalog or collection document, null when it cannot be read now. */
export const fetchNode = (u: string, signal?: AbortSignal): Promise<StacNode | null> => readNode(u, signal).catch(() => null)
const itemCache = createQueryCache<StacItem>({ ttlMs: Infinity, max: 20000 })
const fetchItem = (u: string, signal?: AbortSignal): Promise<StacItem | null> =>
  itemCache.get(u, (sig) => fetchJson<StacItem>(u, { signal: sig }).then((it) => {
    // Asset and link hrefs made absolute once, against the item's own URL,
    // which is also its `self` when it names none.
    for (const a of Object.values(it.assets ?? {})) a.href = resolveHref(u, a.href)
    it.links = (it.links ?? []).map((l) => ({ ...l, href: resolveHref(u, l.href) }))
    if (!it.links.some((l) => l.rel === "self")) it.links.push({ rel: "self", href: u })
    return it
  }), signal).catch(() => null)

/** What makes two items copies of one: the same id, date and extent. An id
 *  alone is unique only inside its collection (Maxar's tiles of one pass all
 *  carry the pass's id). */
const itemIdentity = (it: StacItem): string => {
  const p = it.properties ?? {}
  return JSON.stringify([it.id, p.datetime ?? p.start_datetime ?? null, it.bbox ?? null])
}
/** The file name of an item link, the hint that two links are copies: a
 *  catalog that lists its items several ways (all, by site, by component)
 *  keeps the item's id as the file name in each. */
const linkStem = (href: string): string => href.replace(/[?#].*$/, "").split("/").pop() ?? href

/** How many links of a collection that look like copies are read and found
 *  to be copies before the rest of that collection's are taken as such. */
const COPY_PROBES = 3

/** Bounded crawl of a static catalog: child collections/catalogs to a few
 *  levels, item links collected, then fetched in small batches. Whole
 *  collections that cannot overlap `bbox` or `window` (their extents) are
 *  skipped; items are filtered by bbox and datetime. An item listed in
 *  several collections comes once, and its copies count neither in `limit`
 *  nor in the links' stop (four per item asked). Throws when the root cannot
 *  be read, or on an abort. */
export async function crawlStaticItems(url: string, bbox: number[] | null, limit: number, onProgress?: (msg: string) => void, signal?: AbortSignal, window?: { from: number; to: number }, onItems?: (items: StacItem[], read: number, total: number) => void): Promise<StacItem[]> {
  const items: StacItem[] = []
  const queue: { url: string; depth: number }[] = [{ url, depth: 0 }]
  // The links to read, then the ones whose file name was already listed by
  // another collection: likely copies, read last and only to make sure.
  type ItemLink = { href: string; parent: string; copy: boolean }
  const links: ItemLink[] = []
  const copies: ItemLink[] = []
  const linked = new Set<string>()
  const stemOwner = new Map<string, string>()
  const seen = new Set<string>()
  let visited = 0
  // Children are fetched sixteen at a time: OpenTopography's root alone has
  // 283 collections, which took minutes one by one.
  while (queue.length && links.length < limit * 4 && copies.length < limit * 8) {
    const batch: { url: string; depth: number }[] = []
    while (queue.length && batch.length < 16) {
      const next = queue.shift()!
      if (seen.has(next.url) || next.depth > 4) continue
      seen.add(next.url)
      batch.push(next)
    }
    const nodes = await Promise.all(batch.map(({ url: u, depth }) => (depth ? fetchNode(u, signal) : readNode(u, signal))))
    signal?.throwIfAborted()
    visited += batch.length
    onProgress?.(`Crawling the catalog: ${visited} read, ${queue.length} queued, ${links.length} items found…`)
    nodes.forEach((node, i) => {
      if (!node) return
      const { url: u, depth } = batch[i]
      // Skip whole collections that cannot overlap the viewport, or the
      // date window (a collection's temporal extent; an open end is null).
      const ext = bbox2d(node.extent?.spatial?.bbox?.[0])
      if (bbox && ext && !boxesMeet(ext, bbox as Bbox)) return
      const temporal = node.extent?.temporal?.interval?.[0]
      if (window && temporal) {
        const s = temporal[0] ? Date.parse(temporal[0]) : -Infinity, e = temporal[1] ? Date.parse(temporal[1]) : Infinity
        if (e < window.from || s > window.to) return
      }
      for (const l of node.links ?? []) {
        const href = resolveHref(u, l.href)
        if (l.rel === "item") {
          if (linked.has(href)) continue
          linked.add(href)
          const stem = linkStem(href)
          const owner = stemOwner.get(stem)
          if (owner === undefined) stemOwner.set(stem, u)
          const copy = owner !== undefined && owner !== u
          ;(copy ? copies : links).push({ href, parent: u, copy })
        } else if (l.rel === "child") queue.push({ url: href, depth: depth + 1 })
      }
    })
  }
  const identities = new Set<string>()
  // Copies confirmed per collection; a collection with one link that was no
  // copy after all (an id reused for another place) is read in full.
  const confirmed = new Map<string, number>()
  const distinct = new Set<string>()
  const isCopy = (l: ItemLink) => l.copy && !distinct.has(l.parent) && (confirmed.get(l.parent) ?? 0) >= COPY_PROBES
  const readBatch = async (batch: ItemLink[], read: number, total: number) => {
    onProgress?.(`Reading items: ${read} of ${total}…`)
    const got = await Promise.all(batch.map((l) => fetchItem(l.href, signal)))
    signal?.throwIfAborted()
    got.forEach((it, i) => {
      if (!it) return
      const key = itemIdentity(it)
      const known = identities.has(key)
      identities.add(key)
      const { copy, parent } = batch[i]
      if (copy) { if (known) confirmed.set(parent, (confirmed.get(parent) ?? 0) + 1); else distinct.add(parent) }
      if (known) return
      const box = bbox2d(it.bbox)
      if (bbox && box && !boxesMeet(box, bbox as Bbox)) return
      if (window && !withinDatetime(it, window.from, window.to)) return
      items.push(it)
    })
    // The items so far, for a caller that shows them as they come.
    onItems?.(items.slice(0, limit), read, total)
  }
  for (let i = 0; i < links.length && items.length < limit; i += 16) {
    await readBatch(links.slice(i, i + 16), Math.min(i + 16, links.length), links.length)
  }
  // The likely copies: a few of each collection first, then what is left of
  // the collections where one was not a copy.
  const probed = new Map<string, number>()
  const probes: ItemLink[] = [], rest: ItemLink[] = []
  for (const l of copies) {
    const n = probed.get(l.parent) ?? 0
    probed.set(l.parent, n + 1)
    ;(n < COPY_PROBES ? probes : rest).push(l)
  }
  for (const list of [probes, rest]) {
    let i = 0
    while (i < list.length && items.length < limit) {
      const batch: ItemLink[] = []
      while (i < list.length && batch.length < 16) { const l = list[i++]; if (!isCopy(l)) batch.push(l) }
      if (batch.length) await readBatch(batch, links.length, links.length)
    }
  }
  return items.slice(0, limit)
}
