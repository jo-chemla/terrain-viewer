// Run with: node scripts/test-lib.mjs lib/stac-paging.test.ts
// Offline: a made-up STAC API answers the searches, page by page. Every item
// of a view is read, one page after the other; what is left out is said.
import test from "node:test"
import assert from "node:assert/strict"
import { crawlStaticItems, stacCutText, type StacCut, type StacItem } from "./stac-crawl"
import { searchStacItems, StacPartialError } from "./stac-dated"
import { STAC_ITEMS_MAX, catalogCut, loadCatalogTicks, stacCatalogId, stacItemsToTicks, stacTickBuilder, type CatalogTick } from "./timeline-catalogs"
import { partialFlushMs, thinTicks } from "./timeline-thin"

const VIEW: [number, number, number, number] = [0, 0, 10, 10]
const DAY = 86_400_000
const item = (i: number): StacItem => ({ type: "Feature", id: `im-${i}`, collection: "c", bbox: [1, 1, 2, 2], properties: { datetime: new Date(Date.UTC(2000, 0, 1) + i * DAY).toISOString() }, assets: { visual: { href: `https://files.test/${i}.tif`, type: "image/tiff" } } })

interface Api { count: number; matched?: boolean; maxPage?: number; failAt?: number; paging?: "token" | "page"; method?: "GET" | "POST" }
let api: Api = { count: 0 }
let calls: { url: string; method: string; limit: number; running: number }[] = []
let running = 0
globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const url = new URL(String(input))
  const method = init?.method ?? "GET"
  const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined
  const ask = (k: string) => (body ? body[k] : url.searchParams.get(k)) as string | number | null | undefined
  const limit = Number(ask("limit"))
  calls.push({ url: url.href, method, limit, running: ++running })
  try {
    await new Promise((r) => setTimeout(r, 1))
    if (init?.signal?.aborted) throw new DOMException("Aborted", "AbortError")
    if (api.method === "POST" && method === "GET") return new Response("no", { status: 405 })
    if (api.maxPage && limit > api.maxPage) return new Response("too large", { status: 502 })
    const from = api.paging === "page" ? (Number(ask("page") ?? 1) - 1) * limit : Number(ask("token") ?? 0)
    if (api.failAt !== undefined && from >= api.failAt) return new Response("no", { status: 503 })
    const to = Math.min(api.count, from + limit)
    const at = (b: URL) => { b.searchParams.set("limit", String(limit)); if (api.paging === "page") b.searchParams.set("page", String(from / limit + 2)); else b.searchParams.set("token", String(to)); return b.href }
    const next = to >= api.count ? [] : [api.method === "POST" ? { rel: "next", href: `${url.origin}/search`, method: "POST", merge: true, body: { token: to } } : { rel: "next", href: at(new URL(url)) }]
    return new Response(JSON.stringify({ features: Array.from({ length: Math.max(0, to - from) }, (_, i) => item(from + i)), links: next, ...(api.matched ? { numberMatched: api.count } : {}) }), { status: 200 })
  } finally { running-- }
}) as typeof fetch
const search = (host: string, opts: Parameters<typeof searchStacItems>[2] = {}) => searchStacItems({ endpoint: `https://${host}`, kind: "api" }, VIEW, { pageSize: 200, maxItems: 5000, ...opts })
const reset = (next: Api) => { api = next; calls = [] }

test("every page is read, one after the other, the next ones larger", async () => {
  reset({ count: 4300 })
  const cuts: StacCut[] = []
  const items = await search("all.test", { onCut: (c) => cuts.push(c) })
  assert.equal(items.length, 4300)
  assert.equal(new Set(items.map((i) => i.id)).size, 4300)
  assert.deepEqual(calls.map((c) => c.limit), [200, 1000, 1000, 1000, 1000, 800])
  assert.equal(Math.max(...calls.map((c) => c.running)), 1, "never two pages at once")
  assert.deepEqual(cuts, [], "nothing left out, nothing said")
})

test("a server that refuses large pages is asked once more at the size that worked, and no larger again", async () => {
  reset({ count: 900, maxPage: 250 })
  assert.equal((await search("small.test")).length, 900)
  assert.deepEqual(calls.map((c) => c.limit), [200, 1000, 200, 200, 200, 200])
  calls = []
  assert.equal((await search("small.test")).length, 900)
  assert.deepEqual(calls.map((c) => c.limit), [200, 200, 200, 200, 200])
})

test("numbered pages keep their size, or items would be skipped; POST pages are followed too", async () => {
  reset({ count: 900, paging: "page" })
  assert.equal(new Set((await search("numbered.test")).map((i) => i.id)).size, 900)
  assert.deepEqual(new Set(calls.map((c) => c.limit)), new Set([200]))
  reset({ count: 1500, method: "POST" })
  assert.equal((await search("post.test")).length, 1500)
  assert.deepEqual(calls.map((c) => [c.method, c.limit]), [["GET", 200], ["POST", 200], ["POST", 1000], ["POST", 1000]])
})

test("past the limit: the number shown and the API's total", async () => {
  reset({ count: 48_210, matched: true })
  const cuts: StacCut[] = [], seen: [number, number | undefined][] = []
  const items = await search("huge.test", { onCut: (c) => cuts.push(c), onPage: (_, p) => seen.push([p.done, p.total]) })
  assert.equal(items.length, 5000)
  assert.deepEqual(seen, [[200, 5000], [1200, 5000], [2200, 5000], [3200, 5000], [4200, 5000], [5000, 5000]])
  assert.equal(cuts.length, 1)
  assert.equal(stacCutText(cuts[0]), "5,000 of 48,210 items shown, zoom in to see all")
  // Exactly the limit, nothing more: no notice.
  reset({ count: 5000 })
  cuts.length = 0
  assert.equal((await search("exact.test", { onCut: (c) => cuts.push(c) })).length, 5000)
  assert.deepEqual(cuts, [])
})

test("an abort between pages stops the search: no further request", async () => {
  reset({ count: 4000 })
  const ctrl = new AbortController()
  await assert.rejects(search("moved.test", { signal: ctrl.signal, onPage: (items) => { if (items.length >= 1200) ctrl.abort() } }), { name: "AbortError" })
  const asked = calls.length
  assert.equal(asked, 2)
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(calls.length, asked)
})

test("an API that fails on the way says how far it got", async () => {
  reset({ count: 4000, matched: true, failAt: 1200 })
  const e = await search("breaks.test").then(() => null, (x: unknown) => x)
  assert.ok(e instanceof StacPartialError)
  assert.deepEqual(e.cut, { shown: 1200, total: 4000, error: "503 from breaks.test" })
  assert.match(stacCutText(e.cut), /^1,200 of 4,000 items shown, then the catalog stopped answering/)
  assert.equal(calls.length, 4, "one try at the smaller size, then no more")
})

test("a next link leading back to itself ends the search", async () => {
  const real = globalThis.fetch
  let n = 0
  globalThis.fetch = (async () => { n++; return new Response(JSON.stringify({ features: [item(1), item(2)], links: [{ rel: "next", href: "https://loop.test/search?token=a" }] })) }) as typeof fetch
  try { assert.equal((await search("loop.test")).length, 2); assert.equal(n, 2) } finally { globalThis.fetch = real }
})

test("the timeline's catalog: every item a tick, the cut kept with the answer and gone with the next full one", async () => {
  const catalog = stacCatalogId({ endpoint: "https://line.test", kind: "api" })
  reset({ count: STAC_ITEMS_MAX.api + 2000, matched: true })
  const partials: number[] = []
  const ticks = await loadCatalogTicks(catalog, VIEW, undefined, undefined, (t) => partials.push(t.length))
  assert.equal(ticks.length, STAC_ITEMS_MAX.api)
  assert.deepEqual(partials.slice(0, 2), [200, 1200])
  assert.deepEqual(catalogCut(catalog), { shown: 5000, total: 7000 })
  reset({ count: 1500, matched: true })
  assert.equal((await loadCatalogTicks(catalog, [0, 0, 5, 5])).length, 1500)
  assert.equal(catalogCut(catalog), undefined)
  calls = []
  await loadCatalogTicks(catalog, VIEW)
  assert.deepEqual([calls.length, catalogCut(catalog)?.total], [0, 7000], "the first view again, from memory, with its notice")
})

test("ticks made as the items come are the ones made in one go, and the others are not made again", () => {
  const spec = { endpoint: "https://grow.test", kind: "api" as const }
  const pass = (i: number): StacItem => ({ ...item(i), id: `tile-${i}`, properties: { datetime: "2024-05-01T10:00:00Z", catalog_id: "pass" } })
  const all = [item(1), pass(2), item(3), pass(4), item(5)]
  const plain = (t: CatalogTick[]) => t.map(({ ref, label, dateMs }) => ({ ref, label, dateMs }))
  const build = stacTickBuilder("cat-oam", spec, VIEW)
  const first = build(all.slice(0, 3))
  const last = build(all)
  assert.deepEqual(plain(last), plain(stacItemsToTicks("cat-oam", spec, VIEW, all)))
  assert.match(last[1].label, /2 tiles/)
  assert.equal(last[0], first[0])
  assert.notEqual(last[1], first[1])
})

/** A static collection of `count` images with no extent, the first `inView` of them in the view. */
const onStatic = async (root: string, count: number, inView: number, run: () => Promise<void>) => {
  const real = globalThis.fetch
  globalThis.fetch = (async (input: string | URL) => {
    const m = /im-(\d+)\.json/.exec(String(input))
    if (!m) return new Response(JSON.stringify({ links: Array.from({ length: count }, (_, i) => ({ rel: "item", href: `${root}/im-${i}.json` })) }))
    const it = item(Number(m[1]))
    return new Response(JSON.stringify(Number(m[1]) < inView ? it : { ...it, bbox: [50, 50, 51, 51] }))
  }) as typeof fetch
  try { await run() } finally { globalThis.fetch = real }
}

test("a static catalog: past the old 600, and what a limit leaves out is said", async () => {
  await onStatic("https://many.test", 2500, 2500, async () => {
    const cuts: StacCut[] = []
    const read = (limit: number) => crawlStaticItems("https://many.test/c.json", VIEW, limit, undefined, undefined, undefined, undefined, (c) => cuts.push(c))
    assert.equal((await read(10_000)).length, 2500)
    assert.deepEqual(cuts, [])
    assert.equal((await read(1000)).length, 1000)
    assert.deepEqual(cuts, [{ shown: 1000 }])
    assert.equal(stacCutText(cuts[0]), "First 1,000 items shown, there are more: zoom in to see all")
  })
  // Few in view among many whose place the list does not say.
  await onStatic("https://blind.test", 3000, 10, async () => {
    const cuts: StacCut[] = []
    assert.equal((await crawlStaticItems("https://blind.test/c.json", VIEW, 50, undefined, undefined, undefined, undefined, (c) => cuts.push(c))).length, 10)
    assert.deepEqual(cuts, [{ shown: 10, read: 2000, listed: 3000 }])
    assert.match(stacCutText(cuts[0]), /^10 items shown, found among the first 2,000 of 3,000/)
  })
})

test("thousands of ticks: at most one mark a pixel and kind, the top one, in order", () => {
  const ticks = Array.from({ length: 10_000 }, (_, i) => ({ i, pct: (i / 9999) * 100, kind: i % 2 ? "a" : "b" }))
  const thin = thinTicks(ticks, (t) => t.pct, 1000, (t) => t.kind)
  assert.ok(thin.length <= 2002 && thin.length >= 1900, String(thin.length))
  assert.ok(thin.every((t, k) => !k || t.i > thin[k - 1].i))
  assert.equal(thin[thin.length - 1].i, 9999)
  const few = ticks.slice(0, 200)
  assert.equal(thinTicks(few, () => 50, 1000, () => "a"), few, "a few ticks are all drawn")
  assert.deepEqual([partialFlushMs(50), partialFlushMs(2000), partialFlushMs(9000)], [100, 500, 1000])
})
