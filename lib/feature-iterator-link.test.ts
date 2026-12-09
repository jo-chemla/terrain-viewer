// Run with: node scripts/test-lib.mjs lib/feature-iterator-link.test.ts
import test from "node:test"
import assert from "node:assert/strict"
import { linkDrawingUrls, pickLinkIteratorLayer } from "./feature-iterator-link.ts"

const CSV = "https://raw.githubusercontent.com/wrong-nebula/earth-anomalies/refs/heads/main/detections.csv"
const remembered = { id: "kept", name: "Layer 1" }
const rememberedLinked = { id: "kept-linked", name: "old.geojson", sourceUrl: "https://example.com/old.geojson" }
const linked = { id: "csv", name: "detections.csv", sourceUrl: CSV }

test("linkDrawingUrls reads the nuqs list, decoded, in order", () => {
  assert.deepEqual(linkDrawingUrls(new URLSearchParams(`drawingUrl=${encodeURIComponent(CSV)}`)), [CSV])
  assert.deepEqual(linkDrawingUrls(new URLSearchParams(`drawingUrl=https://a/x.csv,https://b/y%252Cz.csv`)), ["https://a/x.csv", "https://b/y,z.csv"])
  assert.deepEqual(linkDrawingUrls(new URLSearchParams("zoom=3")), [])
})

test("a link with a drawingUrl waits for that layer while a remembered layer already has features", () => {
  const has = (l: { id: string }) => l.id !== "csv"
  assert.equal(pickLinkIteratorLayer([remembered], has, { drawingUrls: [CSV] }), undefined)
  assert.equal(pickLinkIteratorLayer([remembered, rememberedLinked], has, { drawingUrls: [CSV] }), undefined)
  // The linked layer exists but its CSV is still being parsed.
  assert.equal(pickLinkIteratorLayer([remembered, rememberedLinked, linked], has, { drawingUrls: [CSV] }), undefined)
})

test("a link with a drawingUrl starts on that layer once it has features", () => {
  const all = () => true
  assert.equal(pickLinkIteratorLayer([remembered, rememberedLinked, linked], all, { drawingUrls: [CSV] }), linked)
})

test("iteratorLayer wins, a remembered layer included", () => {
  const all = () => true
  assert.equal(pickLinkIteratorLayer([remembered, linked], all, { iteratorLayer: "layer 1", drawingUrls: [CSV] }), remembered)
  assert.equal(pickLinkIteratorLayer([remembered, linked], all, { iteratorLayer: CSV, drawingUrls: [] }), linked)
  assert.equal(pickLinkIteratorLayer([remembered, linked], (l) => l.id !== "csv", { iteratorLayer: "csv", drawingUrls: [] }), undefined)
})

test("a link without drawingUrl or iteratorLayer takes the first layer with features", () => {
  assert.equal(pickLinkIteratorLayer([{ id: "e", name: "Empty" }, remembered], (l) => l.id === "kept", { drawingUrls: [] }), remembered)
})
