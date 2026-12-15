// Run with: node scripts/test-lib.mjs lib/timeline-item-outlines.test.ts
import test from "node:test"
import assert from "node:assert/strict"
import { outlinesKey, timelineItemOutlines, type Bbox, type OutlineTick } from "./timeline-item-outlines.ts"

const bounds: Record<string, Bbox> = {
  a: [31.2, 30.0, 31.3, 30.1],
  b: [31.25, 30.02, 31.27, 30.05],
  bad: [31.3, 30.0, 31.2, 30.1],
}
const boundsOf = (t: OutlineTick) => (t.ref ? bounds[t.ref] : undefined)
const colorOf = (s: string) => (s === "cat-planet-heritage" ? "#fdba74" : "#888")

test("one rectangle per catalog item in the window, in its catalog's colour", () => {
  const fc = timelineItemOutlines([
    { source: "wayback", label: "2019-01-01", dateMs: 1 },
    { source: "cat-planet-heritage", ref: "a", label: "SkySat 2019", dateMs: 2 },
    { source: "cat-oam", ref: "b", label: "OAM", dateMs: 3 },
    { source: "cat-planet-heritage", ref: "a", label: "duplicate", dateMs: 4 },
    { source: "cat-oam", ref: "bad", label: "inverted bbox", dateMs: 5 },
    { source: "cat-oam", ref: "none", label: "no extent", dateMs: 6 },
  ], boundsOf, colorOf)
  assert.equal(fc.features.length, 2)
  const [a, b] = fc.features
  assert.deepEqual(a.properties, { ref: "a", source: "cat-planet-heritage", label: "SkySat 2019", dateMs: 2, color: "#fdba74" })
  assert.deepEqual(a.geometry.coordinates[0], [[31.2, 30], [31.3, 30], [31.3, 30.1], [31.2, 30.1], [31.2, 30]])
  assert.equal(b.properties?.color, "#888")
  assert.equal(outlinesKey(fc), "a|b")
})

test("an item's own outline is drawn rather than its box; more tiles, another key", () => {
  const diamond = { type: "Polygon" as const, coordinates: [[[31.2, 30.05], [31.25, 30], [31.3, 30.05], [31.25, 30.1], [31.2, 30.05]]] }
  const two = { type: "MultiPolygon" as const, coordinates: [diamond.coordinates, diamond.coordinates] }
  const ticks = [{ source: "cat-oam", ref: "a", label: "", dateMs: 1 }, { source: "cat-oam", ref: "b", label: "", dateMs: 2 }]
  const one = timelineItemOutlines(ticks, boundsOf, colorOf, (t) => (t.ref === "a" ? diamond : undefined))
  assert.equal(one.features[0].geometry, diamond)
  assert.equal(one.features[1].geometry.type, "Polygon")
  assert.notEqual(outlinesKey(one), outlinesKey(timelineItemOutlines(ticks, boundsOf, colorOf, (t) => (t.ref === "a" ? two : undefined))))
})

test("no item, no outline", () => {
  const fc = timelineItemOutlines([], boundsOf, colorOf)
  assert.deepEqual(fc, { type: "FeatureCollection", features: [] })
  assert.equal(outlinesKey(fc), "")
})
