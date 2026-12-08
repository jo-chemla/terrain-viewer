// node scripts/test-lib.mjs lib/raster-auto-on.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { rasterContentTargets, rasterBasemapOnPatch, withRasterBasemapOn } from "./raster-auto-on"

const grid = { splitStyle: "side-by-side", gridLayout: "2x2", vizSync: false, basemapPerView: true }

test("targets: a picked basemap or an overlay gaining an id, per view", () => {
  assert.deepEqual(rasterContentTargets(grid, { basemapSourceC: "google" }), { views: ["C"], shared: false })
  // none, or the same value, is not turning anything on
  assert.deepEqual(rasterContentTargets({ ...grid, basemapSourceC: "esri" }, { basemapSourceC: "esri", basemapSourceB: "none" }), { views: [], shared: false })
  assert.deepEqual(rasterContentTargets(grid, { overlayBasemapIdsB: ["x"], vectorOverlayIdsD: ["y"] }), { views: ["B", "D"], shared: false })
  // the plain list is view A's with per-view basemaps, every view's without
  assert.deepEqual(rasterContentTargets(grid, { overlayBasemapIds: ["x"] }), { views: ["A"], shared: false })
  assert.deepEqual(rasterContentTargets({ ...grid, basemapPerView: false }, { overlayBasemapIds: ["x"], basemapSource: "bing" }), { views: [], shared: true })
  // removing an overlay turns nothing on
  assert.deepEqual(rasterContentTargets({ ...grid, overlayBasemapIdsB: ["x", "y"] }, { overlayBasemapIdsB: ["x"] }), { views: [], shared: false })
  // a per-view field nobody reads (single basemap) is ignored
  assert.deepEqual(rasterContentTargets({ ...grid, basemapPerView: false }, { basemapSourceC: "google" }), { views: [], shared: false })
})

test("patch: on for that view only with per-view modes", () => {
  // off everywhere: on for C alone
  assert.deepEqual(rasterBasemapOnPatch({ ...grid, showRasterBasemap: false }, ["C"]), { showRasterBasemap: true, vizViews: "showRasterBasemap:C" })
  // on for A: C added, other modes kept
  assert.deepEqual(rasterBasemapOnPatch({ ...grid, showRasterBasemap: true, vizViews: "showSlope:B;showRasterBasemap:A" }, ["C"]), { showRasterBasemap: true, vizViews: "showSlope:B;showRasterBasemap:AC" })
  // the last missing view: listed everywhere, the entry goes
  assert.deepEqual(rasterBasemapOnPatch({ ...grid, showRasterBasemap: true, vizViews: "showRasterBasemap:ABD" }, ["C"]), { showRasterBasemap: true, vizViews: "" })
  // already drawn there: nothing
  assert.deepEqual(rasterBasemapOnPatch({ ...grid, showRasterBasemap: true }, ["C"]), {})
  assert.deepEqual(rasterBasemapOnPatch({ ...grid, showRasterBasemap: true, vizViews: "showRasterBasemap:C" }, ["C"]), {})
  // a view outside the grid: nothing
  assert.deepEqual(rasterBasemapOnPatch({ ...grid, gridLayout: "2x1", showRasterBasemap: false }, ["D"]), {})
})

test("patch: synced modes or no split flip the one switch; shared content only when nothing shows", () => {
  assert.deepEqual(rasterBasemapOnPatch({ ...grid, vizSync: true, showRasterBasemap: false }, ["C"]), { showRasterBasemap: true })
  assert.deepEqual(rasterBasemapOnPatch({ splitStyle: "off", showRasterBasemap: false }, [], true), { showRasterBasemap: true })
  assert.deepEqual(rasterBasemapOnPatch({ splitStyle: "off", showRasterBasemap: true }, ["A"]), {})
  // shared, mode on for B only: B keeps showing it, A stays as the user left it
  assert.deepEqual(rasterBasemapOnPatch({ ...grid, showRasterBasemap: true, vizViews: "showRasterBasemap:B" }, [], true), {})
  // shared, off everywhere: on everywhere
  assert.deepEqual(rasterBasemapOnPatch({ ...grid, showRasterBasemap: false, vizViews: "showRasterBasemap:B" }, [], true), { showRasterBasemap: true, vizViews: "" })
})

test("withRasterBasemapOn: merges, never turns off, explicit wins", () => {
  assert.deepEqual(withRasterBasemapOn({ ...grid, showRasterBasemap: false }, { overlayBasemapIdsC: ["x"] }), { overlayBasemapIdsC: ["x"], showRasterBasemap: true, vizViews: "showRasterBasemap:C" })
  assert.deepEqual(withRasterBasemapOn({ ...grid, showRasterBasemap: false }, { overlayBasemapIdsC: ["x"], showRasterBasemap: false }), { overlayBasemapIdsC: ["x"], showRasterBasemap: false })
  const off = { overlayBasemapIdsC: [] }
  assert.equal(withRasterBasemapOn({ ...grid, showRasterBasemap: false, overlayBasemapIdsC: ["x"] }, off), off)
})
