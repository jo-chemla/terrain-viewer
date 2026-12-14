// Run with: node scripts/test-lib.mjs lib/timeline-pills.test.ts
import test from "node:test"
import assert from "node:assert/strict"
import { overlayRefAliases, sameOverlayItem, overlayPillsByTick, stackPills, stackOffsetPx, undatedItemsShown } from "./timeline-pills.ts"

const MAP = "5d6507aaa5f9eb54"
const COVERAGE_ID = `custom-basemap-allmaps-${MAP}`
const ALLMAPS_TICK = `custom-basemap-cat-cat-allmaps--${MAP}`
const RUMSEY_TICK = `custom-basemap-cat-cat-rumsey--${MAP}`

test("an Allmaps map from Sources Coverage names the same item as its catalog ticks", () => {
  assert.deepEqual(new Set(overlayRefAliases(COVERAGE_ID)), new Set([COVERAGE_ID, ALLMAPS_TICK, RUMSEY_TICK]))
  assert.equal(overlayRefAliases(COVERAGE_ID)[0], COVERAGE_ID)
  assert.ok(sameOverlayItem(COVERAGE_ID, ALLMAPS_TICK))
  assert.ok(sameOverlayItem(RUMSEY_TICK, COVERAGE_ID))
  assert.ok(sameOverlayItem(ALLMAPS_TICK, RUMSEY_TICK))
  assert.ok(!sameOverlayItem(COVERAGE_ID, "custom-basemap-allmaps-3e42d986367c3a13"))
  // Other ids name themselves only.
  assert.deepEqual(overlayRefAliases("custom-basemap-cat-cat-oam--abc"), ["custom-basemap-cat-cat-oam--abc"])
  assert.deepEqual(overlayRefAliases("custom-basemap-cat-cat-allmaps--rumsey-RUMSEY_1_2"), ["custom-basemap-cat-cat-allmaps--rumsey-RUMSEY_1_2"])
  assert.ok(!sameOverlayItem(undefined, COVERAGE_ID))
})

test("an overlay added from Sources Coverage gets its pill on the catalog tick", () => {
  const ticks = [{ ref: "custom-basemap-cat-cat-oam--x", dateMs: 1 }, { ref: ALLMAPS_TICK, dateMs: 2 }, { dateMs: 3 }]
  const { byRef, extra } = overlayPillsByTick([["A", [COVERAGE_ID]], ["B", [ALLMAPS_TICK, "custom-basemap-cat-cat-oam--x"]]], ticks, () => undefined)
  assert.deepEqual(byRef.get(ALLMAPS_TICK), [{ id: COVERAGE_ID, side: "A" }, { id: ALLMAPS_TICK, side: "B" }])
  assert.deepEqual(byRef.get("custom-basemap-cat-cat-oam--x"), [{ id: "custom-basemap-cat-cat-oam--x", side: "B" }])
  assert.deepEqual(extra, [])
})

test("an overlay whose item is not among the ticks takes a tick of its own, once; no date, no pill", () => {
  const known = { ref: RUMSEY_TICK, dateMs: 5 }
  const lookups: string[] = []
  const { byRef, extra } = overlayPillsByTick([["A", [COVERAGE_ID, "custom-basemap-wms-undated"]], ["B", [COVERAGE_ID]]], [], (r) => { lookups.push(r); return r === RUMSEY_TICK ? known : undefined })
  assert.deepEqual(extra, [known])
  assert.deepEqual(byRef.get(RUMSEY_TICK), [{ id: COVERAGE_ID, side: "A" }, { id: COVERAGE_ID, side: "B" }])
  assert.equal(byRef.size, 1)
  assert.ok(lookups.includes("custom-basemap-wms-undated"))
})

test("pills on the same tick or edge stack in the order given", () => {
  const s = stackPills([
    { key: "base:A", pos: 40 },
    { key: "base:B", pos: 40.01 },
    { key: "ov:A:x", pos: 40.02 },
    { key: "ov:B:y", pos: 70 },
    { key: "edge:base:C", pos: "left" },
    { key: "edge:ov:A:z", pos: "left" },
    { key: "edge:ov:B:w", pos: "right" },
  ])
  assert.deepEqual(s.get("base:A"), { index: 0, count: 3 })
  assert.deepEqual(s.get("base:B"), { index: 1, count: 3 })
  assert.deepEqual(s.get("ov:A:x"), { index: 2, count: 3 })
  assert.deepEqual(s.get("ov:B:y"), { index: 0, count: 1 })
  assert.deepEqual(s.get("edge:base:C"), { index: 0, count: 2 })
  assert.deepEqual(s.get("edge:ov:A:z"), { index: 1, count: 2 })
  assert.deepEqual(s.get("edge:ov:B:w"), { index: 0, count: 1 })
})

test("a stack is centred on the track and tightens past two pills", () => {
  assert.equal(stackOffsetPx(0, 1), 0)
  assert.deepEqual([0, 1].map((i) => stackOffsetPx(i, 2)), [-9, 9])
  assert.deepEqual([0, 1, 2].map((i) => stackOffsetPx(i, 3)), [-17, 0, 17])
  const four = [0, 1, 2, 3].map((i) => stackOffsetPx(i, 4))
  assert.ok(four[1] - four[0] >= 10 && four[1] - four[0] < 16)
  assert.equal(four[0], -four[3])
  // Never closer than 10 px.
  assert.ok(stackOffsetPx(1, 9) - stackOffsetPx(0, 9) >= 10)
})

test("undated items hide in the timeline-window mode unless asked for", () => {
  assert.equal(undatedItemsShown(false, false), true)
  assert.equal(undatedItemsShown(false, true), true)
  assert.equal(undatedItemsShown(true, false), false)
  assert.equal(undatedItemsShown(true, true), true)
})
