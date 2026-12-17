// node scripts/test-lib.mjs lib/landmark-view.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { modelView, modelsInSight, type CameraPose, type WantedModel } from "./landmark-view"

const pose: CameraPose = { center: [2.35, 48.85], zoom: 16, pitch: 60, bearing: 0, roll: 0, fov: 36.87, width: 1400, height: 850, padding: { left: 0, right: 0, top: 0, bottom: 0 } }
/** A 40 m building this many meters east and north of the center. */
const at = (east: number, north: number): [number, number, number, number] => {
  const lat = 48.85 + north / 111320, lng = 2.35 + east / (111320 * Math.cos(48.85 * Math.PI / 180)), d = 0.0002
  return [lng - d, lat - d, lng + d, lat + d]
}

test("seen: at the center and far ahead. Not: behind the camera, nor beside it", () => {
  const v = modelView(pose)
  assert.ok(v.visible(at(0, 0)))
  assert.ok(v.visible(at(0, 3000)))
  assert.ok(!v.visible(at(0, -2500)))
  assert.ok(!v.visible(at(3000, 0)))
})

test("turning the camera turns what is seen", () => {
  const east = modelView({ ...pose, bearing: 90 })
  assert.ok(east.visible(at(3000, 0)))
  assert.ok(!east.visible(at(0, 3000)))
})

test("a tower whose foot is under the screen still shows its top; a rolled camera leaves nothing out", () => {
  const v = modelView(pose)
  assert.ok(v.visible(at(0, -700)))
  assert.ok(modelView({ ...pose, roll: 10 }).visible(at(3000, 0)))
})

test("the sidebar's padding moves the view to the other side", () => {
  const v = modelView({ ...pose, pitch: 0 }), padded = modelView({ ...pose, pitch: 0, padding: { left: 0, right: 900, top: 0, bottom: 0 } })
  const edge = at(900, 0)
  assert.ok(!v.visible(edge))
  assert.ok(padded.visible(edge))
})

test("apparent zoom: the map's at the center, one less at twice the distance", () => {
  const flat = modelView({ ...pose, pitch: 0 })
  assert.ok(Math.abs(flat.apparentZoom([2.35, 48.85]) - 16) < 1e-6)
  assert.ok(modelView(pose).apparentZoom([2.35, 48.88]) < 14.5)
})

test("the nearest in sight, up to the limit, fine only when near", () => {
  const w = (key: string, b: [number, number, number, number]): WantedModel => ({ key, lod: "detail", entry: { bounds: b, anchor: [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2], detailZoom: 17 } })
  const v = modelView({ ...pose, zoom: 17.2, pitch: 70 })
  const all = [w("near", at(0, 0)), w("behind", at(0, -2500)), w("far", at(0, 2500)), w("farther", at(0, 3000))]
  assert.deepEqual(modelsInSight(all, v, 2, new Set()).map((m) => [m.key, m.lod]), [["near", "detail"], ["far", "low"]])
  const limit = modelView({ ...pose, zoom: 16.8 })
  assert.equal(modelsInSight([all[0]], limit, 9, new Set())[0].lod, "low")
  assert.equal(modelsInSight([all[0]], limit, 9, new Set(["near"]))[0].lod, "detail")
})
