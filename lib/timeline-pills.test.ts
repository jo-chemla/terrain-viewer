// Run with: node scripts/test-lib.mjs lib/timeline-pills.test.ts
import test from "node:test"
import assert from "node:assert/strict"
import { sameOverlayItem, overlayPillsByTick, stackPills, undatedItemsShown, passesOverlap, firstLandingTick } from "./timeline-pills.ts"
import { allmapsItemId, catalogItemRef, noteCatalogItemUrl, clearCatalogItemUrls, noteSourceUrls } from "./catalog-item-ref.ts"

const MAP = "5d6507aaa5f9eb54"
const ONE_ID = `custom-basemap-cat-cat-allmaps--${MAP}`

test("an Allmaps map has one id; the old forms rewrite to it", () => {
  assert.equal(allmapsItemId(MAP), ONE_ID)
  assert.equal(catalogItemRef(`custom-basemap-allmaps-${MAP}`), ONE_ID)
  assert.equal(catalogItemRef(`custom-basemap-cat-cat-rumsey--${MAP}`), ONE_ID)
  assert.equal(catalogItemRef(ONE_ID), ONE_ID)
  assert.equal(catalogItemRef("custom-basemap-cat-cat-allmaps--rumsey-RUMSEY_1_2"), "custom-basemap-cat-cat-allmaps--rumsey-RUMSEY_1_2")
  assert.ok(sameOverlayItem(`custom-basemap-allmaps-${MAP}`, ONE_ID))
  assert.ok(!sameOverlayItem(ONE_ID, allmapsItemId("3e42d986367c3a13")))
  assert.ok(!sameOverlayItem(undefined, ONE_ID))
})

test("a raw address names the catalog item that reads it", () => {
  clearCatalogItemUrls()
  const url = "https://data.source.coop/planet/heritage-hackathon-2026/historic-cairo-egypt/skysat-pelican/2018/x_visual_clip.tif"
  const ref = "custom-basemap-cat-cat-planet-heritage--x"
  assert.equal(catalogItemRef(url), url)
  noteCatalogItemUrl(ref, url)
  assert.equal(catalogItemRef(url), ref)
  assert.equal(catalogItemRef(url.replace("https:", "http:")), ref)
  assert.ok(sameOverlayItem(url, ref))
  // Templates are not one item's address.
  noteCatalogItemUrl("t", "https://tiles.example/{z}/{x}/{y}.png")
  assert.equal(catalogItemRef("https://tiles.example/{z}/{x}/{y}.png"), "https://tiles.example/{z}/{x}/{y}.png")
})

test("an overlay gets its pill on the catalog tick, by id or by address", () => {
  clearCatalogItemUrls()
  noteCatalogItemUrl("custom-basemap-cat-cat-oam--x", "https://oam.example/x.tif")
  const ticks = [{ ref: "custom-basemap-cat-cat-oam--x", dateMs: 1 }, { ref: ONE_ID, dateMs: 2 }, { dateMs: 3 }]
  const { byRef, extra } = overlayPillsByTick([["A", [`custom-basemap-allmaps-${MAP}`]], ["B", [ONE_ID, "https://oam.example/x.tif"]]], ticks, () => undefined)
  assert.deepEqual(byRef.get(ONE_ID), [{ id: `custom-basemap-allmaps-${MAP}`, side: "A" }, { id: ONE_ID, side: "B" }])
  assert.deepEqual(byRef.get("custom-basemap-cat-cat-oam--x"), [{ id: "https://oam.example/x.tif", side: "B" }])
  assert.deepEqual(extra, [])
})

test("an overlay whose item is not among the ticks takes a tick of its own, once; no date, no pill", () => {
  const known = { ref: ONE_ID, dateMs: 5 }
  const lookups: string[] = []
  const { byRef, extra } = overlayPillsByTick([["A", [ONE_ID, "custom-basemap-wms-undated"]], ["B", [ONE_ID]]], [], (r) => { lookups.push(r); return r === ONE_ID ? known : undefined })
  assert.deepEqual(extra, [known])
  assert.deepEqual(byRef.get(ONE_ID), [{ id: ONE_ID, side: "A" }, { id: ONE_ID, side: "B" }])
  assert.equal(byRef.size, 1)
  assert.ok(lookups.includes("custom-basemap-wms-undated"))
})

test("pills on the same tick or edge stack in the order given", () => {
  const s = stackPills([
    { key: "base:A", pos: 40 },
    { key: "base:B", pos: 40.01 },
    { key: "ov:A:x", pos: 40.02, size: 18 },
    { key: "ov:B:y", pos: 70, size: 18 },
    { key: "edge:base:C", pos: "left" },
    { key: "edge:ov:A:z", pos: "left", size: 18 },
    { key: "edge:ov:B:w", pos: "right", size: 18 },
  ])
  const pick = (k: string) => { const v = s.get(k)!; return { index: v.index, count: v.count } }
  assert.deepEqual(pick("base:A"), { index: 0, count: 3 })
  assert.deepEqual(pick("base:B"), { index: 1, count: 3 })
  assert.deepEqual(pick("ov:A:x"), { index: 2, count: 3 })
  assert.deepEqual(pick("ov:B:y"), { index: 0, count: 1 })
  assert.deepEqual(pick("edge:base:C"), { index: 0, count: 2 })
  assert.deepEqual(pick("edge:ov:A:z"), { index: 1, count: 2 })
  assert.deepEqual(pick("edge:ov:B:w"), { index: 0, count: 1 })
})

test("stacked pills touch, centred on the track, tightening past 56 px", () => {
  const two = stackPills([{ key: "a", pos: 10, size: 18 }, { key: "b", pos: 10, size: 18 }])
  assert.equal(two.get("a")!.offset, -9)
  assert.equal(two.get("b")!.offset, 9)
  // A disc above a square: their edges meet (the borders part them).
  const mixed = stackPills([{ key: "d", pos: 10 }, { key: "o", pos: 10, size: 18 }])
  const d = mixed.get("d")!.offset, o = mixed.get("o")!.offset
  assert.equal((o - 9) - (d + 8), 0)
  assert.equal(stackPills([{ key: "x", pos: 3, size: 18 }]).get("x")!.offset, 0)
  // Four 18 px pills (72 px) squeeze into 56 px, centred.
  const four = stackPills([0, 1, 2, 3].map((i) => ({ key: String(i), pos: 1, size: 18 })))
  const offs = [0, 1, 2, 3].map((i) => four.get(String(i))!.offset)
  assert.ok(Math.abs(offs[0] + offs[3]) < 1e-9)
  assert.ok(Math.abs(offs[3] - offs[0] + 18 - 56) < 1e-9)
})

test("undated items hide in the timeline-window mode unless asked for", () => {
  assert.equal(undatedItemsShown(false, false), true)
  assert.equal(undatedItemsShown(false, true), true)
  assert.equal(undatedItemsShown(true, false), false)
  assert.equal(undatedItemsShown(true, true), true)
})

test("the timeline's overlap minimums: items without an extent always pass", () => {
  assert.equal(passesOverlap(undefined, 0.9, 0.9), true)
  assert.equal(passesOverlap(null, 0, 0), true)
  assert.equal(passesOverlap(null, 0.25, 0), false)
  assert.equal(passesOverlap({ cover: 0.3, inView: 0.1 }, 0.25, 0), true)
  assert.equal(passesOverlap({ cover: 0.3, inView: 0.1 }, 0.25, 0.5), false)
  assert.equal(passesOverlap({ cover: 0.5, inView: 1 }, 0.5, 0.9), true)
})

test("a dateless view on a catalog item keeps its item; a provider lands on its newest tick", () => {
  clearCatalogItemUrls()
  const pool = [{ ref: "old" }, { ref: "newest" }]
  const isCat = (ref: string) => ref.startsWith("custom-basemap-cat-")
  // The Eyes on Heritage Cairo link: view A on a 2018 scene by its COG address.
  const url = "https://data.source.coop/planet/heritage-hackathon-2026/historic-cairo-egypt/skysat-pelican/2018/20180320_111146_ssc10_u0001/20180320_111146_ssc10_u0001_visual_clip.tif"
  const ref = "custom-basemap-cat-cat-planet-heritage--20180320_111146_ssc10_u0001"
  // Before the catalog loads the address is no item: the view is not on the
  // timeline yet, and nothing would move it anyway.
  assert.equal(firstLandingTick(url, isCat, []), null)
  noteCatalogItemUrl(ref, url)
  // Once the catalog has matched it: never the newest scene.
  assert.equal(firstLandingTick(url, isCat, pool), null)
  assert.equal(firstLandingTick(ref, isCat, pool), null)
  // A provider (Wayback, Google Earth) with no date: its newest tick.
  assert.deepEqual(firstLandingTick("wayback", isCat, pool), { ref: "newest" })
  assert.equal(firstLandingTick("wayback", isCat, []), null)
  clearCatalogItemUrls()
})

test("a source of the user's reading a catalog item's file gets that item's pill", () => {
  clearCatalogItemUrls()
  const url = "https://data.source.coop/planet/heritage/x/scene_visual.tif"
  const ref = "custom-basemap-cat-cat-planet-heritage--scene"
  noteCatalogItemUrl(ref, url)
  noteSourceUrls([{ id: "custom-basemap-1712", url }, { id: "custom-basemap-xyz", url: "https://tiles.example.com/{z}/{x}/{y}.png" }])
  const { byRef } = overlayPillsByTick([["A", ["custom-basemap-1712", "custom-basemap-xyz"]]], [{ ref }], () => undefined)
  assert.deepEqual(byRef.get(ref), [{ id: "custom-basemap-1712", side: "A" }])
  assert.equal(byRef.size, 1)
  assert.equal(sameOverlayItem("custom-basemap-1712", ref), true)
  // Its view keeps the item: no jump to the newest.
  assert.equal(firstLandingTick("custom-basemap-1712", (r) => r.startsWith("custom-basemap-cat-"), [{ ref: "newest" }]), null)
  clearCatalogItemUrls()
})
