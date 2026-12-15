// Run with: node scripts/test-lib.mjs lib/stac-crawl.test.ts
// Offline: fetch answers from a recorded cut of the UNESCO baseline catalog
// (lib/fixtures/unesco-baseline-stac.json): a static tree listing the same
// images three ways (all-images, by-site, by-component), no asset on any
// item. Five images of Palmyra, two of Meroe, geometries dropped.
import test from "node:test"
import assert from "node:assert/strict"
import recorded from "./fixtures/unesco-baseline-stac.json"
import { crawlStaticItems, fetchNode, type StacItem } from "./stac-crawl"
import { catalogBasemap, countNoImage, isPickableTick, loadCatalogTicks, stacCatalogId, stacItemsToTicks } from "./timeline-catalogs"
import { firstLandingTick } from "./timeline-pills"

type Docs = Record<string, unknown>
const UNESCO = "https://unesco-planet-baseline.prod.heritagewatch.ai/stac/catalog.json"
const PALMYRA: [number, number, number, number] = [38.0, 34.4, 38.5, 34.8]
const MEROE: [number, number, number, number] = [33.2, 16.1, 33.9, 17.1]
let docs: Docs = recorded
let calls: string[] = []
let failing = new Set<string>()
let delayMs = 0
/** The same catalog under another host, so a test starts with nothing cached. */
const onHost = (host: string): { docs: Docs; root: string } => ({
  docs: JSON.parse(JSON.stringify(recorded).replaceAll("unesco-planet-baseline.prod.heritagewatch.ai", host)) as Docs,
  root: UNESCO.replace("unesco-planet-baseline.prod.heritagewatch.ai", host),
})
globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input)
  calls.push(url)
  if (delayMs) await new Promise<void>((res, rej) => {
    const t = setTimeout(res, delayMs)
    init?.signal?.addEventListener("abort", () => { clearTimeout(t); rej(new DOMException("Aborted", "AbortError")) })
  })
  if (init?.signal?.aborted) throw new DOMException("Aborted", "AbortError")
  if (failing.has(url) || !(url in docs)) return new Response("no", { status: 503 })
  return new Response(JSON.stringify(docs[url]), { status: 200 })
}) as typeof fetch

test("an item listed three ways comes once, and most copies are not read", async () => {
  docs = recorded; calls = []
  const items = await crawlStaticItems(UNESCO, null, 400)
  assert.equal(items.length, 7)
  assert.equal(new Set(items.map((i) => i.id)).size, 7)
  const copies = calls.filter((u) => u.includes("/items/") && !u.includes("/all-images/"))
  const listed = Object.keys(docs).filter((u) => u.includes("/items/") && !u.includes("/all-images/"))
  assert.ok(copies.length < listed.length, `${copies.length} copies read of ${listed.length}`)
})

test("each area finds its own items, copies not counted in the limit", async () => {
  docs = recorded
  assert.equal((await crawlStaticItems(UNESCO, PALMYRA, 5)).length, 5)
  assert.equal((await crawlStaticItems(UNESCO, MEROE, 400)).length, 2)
  assert.equal((await crawlStaticItems(UNESCO, [0, 0, 1, 1], 400)).length, 0)
})

test("one file name in two collections, two different items: both kept", async () => {
  const at = (x: number) => ({ type: "Feature", id: "pass-1", bbox: [x, 0, x + 1, 1], properties: { datetime: "2023-02-07T00:00:00Z" }, assets: {} })
  docs = {
    "https://tiles.test/c.json": { links: [{ rel: "child", href: "./a/c.json" }, { rel: "child", href: "./b/c.json" }] },
    "https://tiles.test/a/c.json": { links: [{ rel: "item", href: "./pass-1.json" }] },
    "https://tiles.test/b/c.json": { links: [{ rel: "item", href: "./pass-1.json" }] },
    "https://tiles.test/a/pass-1.json": at(0),
    "https://tiles.test/b/pass-1.json": at(1),
  }
  const items = await crawlStaticItems("https://tiles.test/c.json", null, 50)
  assert.deepEqual(items.map((i) => i.bbox?.[0]), [0, 1])
  assert.equal(items[0].links?.find((l) => l.rel === "self")?.href, "https://tiles.test/a/pass-1.json", "an item with no self link gets its own address")
})

test("a failed or aborted read is asked again; one caller's abort leaves another's read alone", async () => {
  const { docs: d, root } = onHost("retry.test")
  docs = d
  failing = new Set([root])
  assert.equal(await fetchNode(root), null)
  await assert.rejects(crawlStaticItems(root, null, 400), /503/, "an unreadable root is an error, not an empty catalog")
  failing = new Set()
  delayMs = 5
  const moved = new AbortController()
  const first = crawlStaticItems(root, null, 400, undefined, moved.signal)
  const second = crawlStaticItems(root, null, 400)
  const dialog = fetchNode(root)
  moved.abort()
  await assert.rejects(first)
  assert.equal((await second).length, 7)
  assert.ok(await dialog)
  // Alone and aborted, then asked again.
  const other = onHost("alone.test")
  docs = other.docs
  const gone = new AbortController()
  const aborted = crawlStaticItems(other.root, null, 400, undefined, gone.signal)
  gone.abort()
  await assert.rejects(aborted)
  assert.equal((await crawlStaticItems(other.root, null, 400)).length, 7)
  delayMs = 0
})

test("items with no assets are ticks with their facts, without a basemap, never picked on their own", async () => {
  docs = recorded
  const catalog = stacCatalogId({ endpoint: UNESCO, kind: "static" })
  const ticks = await loadCatalogTicks(catalog, PALMYRA)
  assert.equal(ticks.length, 5)
  assert.equal(countNoImage(ticks), 5)
  for (const t of ticks) {
    assert.equal(t.meta?.noImage, true)
    assert.equal(isPickableTick(t), false)
    assert.equal(catalogBasemap(t.ref), undefined)
    assert.equal(t.meta?.bounds?.length, 4)
    assert.ok(t.meta!.gsd! > 0)
    assert.equal(typeof t.meta?.cloud, "number")
    assert.match(t.meta!.url!, /\/items\/.+\.json$/)
    assert.match(t.meta!.via!.url, /^https:\/\/api\.planet\.com\//)
  }
  assert.equal(firstLandingTick("historical", () => false, ticks.filter(isPickableTick)), null)
})

test("an item with a file stays a pickable tick; a file the app cannot draw is still left out", () => {
  const item = (id: string, assets: StacItem["assets"]): StacItem => ({ type: "Feature", id, bbox: [0, 0, 1, 1], properties: { datetime: "2024-01-01T10:00:00Z" }, assets })
  const spec = { endpoint: "https://mixed.test/catalog.json", kind: "static" as const }
  const ticks = stacItemsToTicks(stacCatalogId(spec), spec, [0, 0, 1, 1], [
    item("with-cog", { visual: { href: "https://mixed.test/a.tif", type: "image/tiff; application=geotiff" } }),
    item("no-asset", {}),
    item("metadata-only", { metadata: { href: "https://mixed.test/a.xml", type: "application/xml" } }),
  ])
  assert.deepEqual(ticks.map((t) => isPickableTick(t)), [true, false])
  assert.ok(catalogBasemap(ticks[0].ref))
})
