// node scripts/test-lib.mjs lib/vector-roofs-3d.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { findVectorSource, vectorLayerSpecs, vectorStyleOf } from "./vector-sources"
import { overlayDrawsRoofs, overlayExtrusionIds, roofFieldsOf } from "./vector-roofs-3d"

const overture = findVectorSource("overture-buildings")!
const osmRoofs = findVectorSource("osm-buildings-overture")!
const openfreemap = findVectorSource("osm-buildings-openfreemap")!

test("roofs only in 3D with Color by roof shape, on sources with a roof shape", () => {
  assert.equal(overlayDrawsRoofs(overture, { mode: "3d", colorBy: "roof" }), true)
  assert.equal(overlayDrawsRoofs(osmRoofs, { mode: "3d", colorBy: "roof" }), true)
  assert.equal(overlayDrawsRoofs(overture, { mode: "flat", colorBy: "roof" }), false)
  assert.equal(overlayDrawsRoofs(overture, { mode: "3d", colorBy: "height" }), false)
  assert.equal(overlayDrawsRoofs(openfreemap, { mode: "3d", colorBy: "roof" }), false)
})

test("fields: Overture's names map to themselves, a source of your own to its own", () => {
  assert.equal(roofFieldsOf(overture).roof_shape, "roof_shape")
  assert.equal(roofFieldsOf(overture).has_parts, "has_parts")
  assert.deepEqual(roofFieldsOf({ ...overture, roofShapeField: "roof:shape", heightField: "h", minHeightField: undefined, floorsField: undefined, hasPartsField: undefined }), { roof_shape: "roof:shape", height: "h" })
})

test("the walls the roofs sit on: buildings and building parts", () => {
  const style = { ...vectorStyleOf(overture), mode: "3d" as const, colorBy: "roof" as const }
  const ids = overlayExtrusionIds(vectorLayerSpecs(overture, style, "vector-overlay-overture-buildings"))
  assert.deepEqual(ids, ["vector-overlay-overture-buildings-building-3d", "vector-overlay-overture-buildings-building_part-3d"])
})
