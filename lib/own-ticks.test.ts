// node scripts/test-lib.mjs lib/own-ticks.test.ts
import { beforeEach, test } from "node:test"
import assert from "node:assert/strict"
import { keptAsOverlay, ownTicksOf } from "./own-ticks.ts"
import { clearCatalogItemUrls, noteCatalogItemUrl, noteSourceUrls, tickItemRef } from "./catalog-item-ref.ts"
import { overlayPillsByTick } from "./timeline-pills.ts"

const OAM = "custom-basemap-cat-cat-oam--x"
const FILE = "https://oam.example/x.tif"
beforeEach(() => { clearCatalogItemUrls(); noteCatalogItemUrl(OAM, FILE) })

test("a dated source has one tick, on its day, with its name and extent; undated and transient ones none", () => {
  const ticks = ownTicksOf([
    { id: "a", name: "Drone ortho", captureDate: "2023-04-18", bounds: [1, 2, 3, 4] },
    { id: "b", name: "Undated" },
    { id: "c", name: "A catalog pick not kept", captureDate: "2023-04-18", transient: true },
    { id: "d", name: "Broken", captureDate: "2023" },
  ], [], "own")
  assert.equal(ticks.length, 1)
  assert.equal(new Date(ticks[0].dateMs).toISOString(), "2023-04-18T00:00:00.000Z")
  assert.deepEqual([ticks[0].source, ticks[0].ref, ticks[0].label, ticks[0].meta.bounds], ["own", "a", "Drone ortho", [1, 2, 3, 4]])
})

test("two sources of one day keep two keys", () => {
  const ticks = ownTicksOf([{ id: "a", name: "a", captureDate: "2023-04-18" }, { id: "b", name: "b", captureDate: "2023-04-18" }], [], "own")
  assert.equal(new Set(ticks.map((t) => t.key)).size, 2)
})

test("a kept catalog item: the catalog's tick while it lists it, its own otherwise", () => {
  const kept = [{ id: OAM, name: "OAM upload", captureDate: "2023-04-18" }]
  assert.equal(ownTicksOf(kept, [{ source: "cat-oam", ref: OAM }], "own").length, 0)
  assert.equal(ownTicksOf(kept, [{ source: "cat-oam", ref: "custom-basemap-cat-cat-oam--other" }], "own").length, 1)
  assert.equal(ownTicksOf(kept, [], "own").length, 1)
})

test("the same file added by its address is the same item: one tick either way", () => {
  const sources = [{ id: "custom-basemap-1", name: "My COG", captureDate: "2023-04-18", url: FILE }, { id: OAM, name: "OAM upload", captureDate: "2023-04-18" }]
  noteSourceUrls(sources)
  assert.equal(ownTicksOf(sources, [{ source: "cat-oam", ref: OAM }], "own").length, 0)
  assert.deepEqual(ownTicksOf(sources, [], "own").map((t) => t.ref), ["custom-basemap-1"])
})

test("an ELI layer's tick names it by its bare id", () => {
  assert.equal(tickItemRef({ source: "eli", ref: "FR-ortho" }), "custom-basemap-eli-FR-ortho")
  const kept = [{ id: "custom-basemap-eli-FR-ortho", name: "Ortho", captureDate: "2020-06-12" }]
  assert.equal(ownTicksOf(kept, [{ source: "eli", ref: "FR-ortho" }], "own").length, 0)
  assert.equal(ownTicksOf(kept, [], "own").length, 1)
})

test("what the catalog said of the item stands on its own tick: outline, extent", () => {
  const footprint = { type: "Polygon" }
  const [t] = ownTicksOf<{ footprint?: unknown; gsd?: number }>([{ id: OAM, name: "x", captureDate: "2023-04-18" }], [], "own", (item) => (item === OAM ? { meta: { footprint, gsd: 0.05 }, bounds: [1, 2, 3, 4] } : undefined))
  assert.equal(t.meta.footprint, footprint)
  assert.deepEqual(t.meta.bounds, [1, 2, 3, 4])
})

test("an overlay's pill lands on its own tick, with no second tick from the catalog", () => {
  const sources = [{ id: OAM, name: "x", captureDate: "2023-04-18" }]
  const ticks = ownTicksOf(sources, [], "own")
  const { byRef, extra } = overlayPillsByTick([["A", [OAM]], ["B", [FILE]]], ticks, () => { throw new Error("looked up") })
  assert.deepEqual(extra, [])
  assert.equal(byRef.get(OAM)?.length, 2)
  // And by the user's id when the source is their own entry of that file.
  const mine = [{ id: "custom-basemap-1", name: "x", captureDate: "2023-04-18", url: FILE }]
  noteSourceUrls(mine)
  assert.equal(overlayPillsByTick([["A", ["custom-basemap-1"]]], ownTicksOf(mine, [], "own"), () => undefined).byRef.get("custom-basemap-1")?.length, 1)
})

test("keptAsOverlay: a transient pick becomes the user's, its date filled in, never replaced", () => {
  const src = { id: OAM, role: "basemap", transient: true, captureDate: "2023-04-18" }
  assert.deepEqual(keptAsOverlay([], OAM, src), [{ ...src, role: "overlay", stack: "top", transient: false }])
  assert.equal(keptAsOverlay([{ id: OAM, role: "overlay" } as typeof src], OAM, src)[0].captureDate, "2023-04-18")
  assert.equal(keptAsOverlay([{ ...src, captureDate: "2022-01-02" }], OAM, src)[0].captureDate, "2022-01-02")
  assert.deepEqual(keptAsOverlay<typeof src>([], OAM, undefined), [])
})
