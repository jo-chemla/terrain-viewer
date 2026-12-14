// node scripts/test-lib.mjs lib/drawing-link-rule.test.ts   (offline)
import test from "node:test"
import assert from "node:assert/strict"
import { applyDrawingLinkRule, openedFromLink, type RememberedLayer } from "./drawing-link-rule"

const craters = { id: "c", name: "detections", sourceUrl: "https://example.com/craters.csv" }
const mounds = { id: "m", name: "mounds", sourceUrl: "https://example.com/mounds.geojson", hidden: true }
const drawn = { id: "d", name: "My route" }
const blank = { id: "default", name: "Layer 1" }
const layers: RememberedLayer[] = [craters, mounds, drawn, blank]
const isUntouchedDefault = (l: { id: string }) => l.id === "default"

test("a link with its own state: what it names is on, the rest kept but off", () => {
  assert.equal(openedFromLink("?lat=1&lng=2", "navigate"), true)
  const r = applyDrawingLinkRule(layers, { fromLink: true, linkUrls: [mounds.sourceUrl], isUntouchedDefault })
  assert.deepEqual(r.layers.map((l) => [l.id, !!l.hidden]), [["c", true], ["m", false], ["d", true], ["default", false]])
  assert.deepEqual(r.restoreUrls, [])
  assert.equal(r.changed, true)
  // A link with no drawingUrl: every remembered layer off.
  const none = applyDrawingLinkRule(layers, { fromLink: true, linkUrls: [], isUntouchedDefault })
  assert.deepEqual(none.layers.filter((l) => !l.hidden).map((l) => l.id), ["default"])
})

test("a reload, back/forward or the bare address keeps the layers as they were", () => {
  assert.equal(openedFromLink("?lat=1&lng=2", "reload"), false)
  assert.equal(openedFromLink("?lat=1&lng=2", "back_forward"), false)
  assert.equal(openedFromLink("", "navigate"), false)
  assert.equal(openedFromLink("?", "navigate"), false)
  const r = applyDrawingLinkRule(layers, { fromLink: false, linkUrls: [], isUntouchedDefault })
  assert.equal(r.changed, false)
  assert.deepEqual(r.layers, layers)
  // The linked layers that are on are fetched again; the one off is not.
  assert.deepEqual(r.restoreUrls, [craters.sourceUrl])
})
