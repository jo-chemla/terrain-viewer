// node scripts/test-lib.mjs lib/parent-auto-on.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { modeOnPatch, parentTargets, withFlagOn, withModeOn } from "./parent-auto-on"
import { basemapFieldFor } from "./grid-layouts"

const grid = { splitStyle: "side-by-side", gridLayout: "2x2", vizSync: false }

test("which view: the edited view, else the selected one, else shared", () => {
  assert.deepEqual(parentTargets(grid, "C", "B"), { views: ["C"], shared: false })
  assert.deepEqual(parentTargets(grid, null, "B"), { views: ["B"], shared: false })
  assert.deepEqual(parentTargets(grid, null, null), { views: [], shared: true })
  // a selected view that is not in the grid is no selection
  assert.deepEqual(parentTargets({ ...grid, gridLayout: "2x1" }, null, "D"), { views: [], shared: true })
  // the overlay split is two views, A and B
  assert.deepEqual(parentTargets({ splitStyle: "overlay", gridLayout: "3x2" }, null, "E"), { views: [], shared: true })
})

test("one view, synced modes or no split: the mode's one switch", () => {
  assert.deepEqual(modeOnPatch({ splitStyle: "off" }, "showSlope", ["C"]), { showSlope: true })
  assert.deepEqual(modeOnPatch({ ...grid, vizSync: true }, "showSlope", ["C"]), { showSlope: true })
  assert.deepEqual(modeOnPatch({ splitStyle: "off", showSlope: true }, "showSlope", [], true), {})
  assert.deepEqual(modeOnPatch(grid, "showSlope", []), {})
})

test("per-view modes: on for the targets only, the rest kept", () => {
  assert.deepEqual(modeOnPatch(grid, "showSlope", ["C"]), { showSlope: true, vizViews: "showSlope:C" })
  assert.deepEqual(modeOnPatch({ ...grid, showSlope: true, vizViews: "showLrm:A;showSlope:B" }, "showSlope", ["C"]), { showSlope: true, vizViews: "showLrm:A;showSlope:BC" })
  assert.deepEqual(modeOnPatch({ ...grid, showSlope: true, vizViews: "showSlope:ABD" }, "showSlope", ["C"]), { showSlope: true, vizViews: "" })
  // shared: everywhere when no view draws it, else untouched
  assert.deepEqual(modeOnPatch(grid, "showSlope", [], true), { showSlope: true, vizViews: "" })
  assert.deepEqual(modeOnPatch({ ...grid, showSlope: true, vizViews: "showSlope:B" }, "showSlope", [], true), {})
})

test("withModeOn / withFlagOn: an explicit value wins, never turned off", () => {
  assert.deepEqual(withModeOn(grid, { x: 1 }, "showSlope", { views: ["B"], shared: false }), { x: 1, showSlope: true, vizViews: "showSlope:B" })
  const u = { x: 1, showSlope: false }
  assert.equal(withModeOn(grid, u, "showSlope", { views: ["B"], shared: false }), u)
  assert.deepEqual(withFlagOn({ showGeoref: false }, { georefOpacity: 0.5 }, "showGeoref"), { georefOpacity: 0.5, showGeoref: true })
  const v = { georefOpacity: 0.5 }
  assert.equal(withFlagOn({ showGeoref: true }, v, "showGeoref"), v)
  const w = { tellsMarkersVisible: false, tellsMethod: "dog" }
  assert.equal(withFlagOn({}, w, "tellsMarkersVisible"), w)
})

test("the basemap field a view reads, split or not", () => {
  assert.equal(basemapFieldFor({ basemapPerView: false }, "A"), "basemapSource")
  assert.equal(basemapFieldFor({ basemapPerView: true }, "A"), "basemapSourceA")
  assert.equal(basemapFieldFor({ basemapPerView: false }, "B"), "basemapSourceB")
  assert.equal(basemapFieldFor({}, "A"), "basemapSource")
})
