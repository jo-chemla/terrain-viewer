// node scripts/test-lib.mjs lib/vector-zoom.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { geometriesBounds, overlayLayerIds } from "./vector-zoom"

test("bounds of mixed geometries", () => {
  assert.equal(geometriesBounds([]), null)
  assert.deepEqual(geometriesBounds([{ type: "Point", coordinates: [2, 48] }]), [2, 48, 2, 48])
  assert.deepEqual(geometriesBounds([
    { type: "Point", coordinates: [2, 48] },
    { type: "Polygon", coordinates: [[[1, 47], [3, 47], [3, 49.5], [1, 47]]] },
    null,
  ]), [1, 47, 3, 49.5])
})

test("layers of an overlay, its companions and its style sources", () => {
  const layers = [
    { id: "a-fill", source: "vector-overlay-known-mounds-osm" },
    { id: "a2", source: "vector-overlay-known-mounds-osm--1" },
    { id: "other", source: "vector-overlay-hwai-heritage-osm" },
    { id: "bg" },
  ]
  assert.deepEqual(overlayLayerIds(layers, "known-mounds-osm"), ["a-fill", "a2"])
  // a longer id sharing the prefix is another overlay, except for a whole style
  const more = [...layers, { id: "ov", source: "vector-overlay-known-mounds-osm-x" }]
  assert.deepEqual(overlayLayerIds(more, "known-mounds-osm"), ["a-fill", "a2"])
  assert.deepEqual(overlayLayerIds(more, "known-mounds-osm", true), ["a-fill", "a2", "ov"])
})
